import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

// No real configuration, live endpoints, user files or hooks. Exercise the
// CLI from inside a package against a new throwaway local fixture repository.
test('scan tracked and eligible sources, encoded literals, and ignored public output without leaking matches', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'travel-scan-'));
  const env = { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: '1' };
  const write = (name, text) => writeFileSync(join(cwd, name), text);
  const git = (...args) => execFileSync('git', args, { cwd, env, stdio: 'ignore' });
  const scan = () => {
    const result = spawnSync(process.execPath, ['../scripts/security-scan.mjs'], { cwd: join(cwd, 'app-compact'), env, encoding: 'utf8' });
    return { status: result.status, output: result.stdout + result.stderr };
  };
  try {
    git('init', '-q');
    for (const dir of ['scripts', 'app-compact/dist', 'app-react/dist', 'app-admin-kanban/dist', 'workers/credential-broker/dist', '_site']) {
      mkdirSync(join(cwd, dir), { recursive: true });
    }
    copyFileSync(new URL('./security-scan.mjs', import.meta.url), join(cwd, 'scripts/security-scan.mjs'));
    write('.gitignore', '.env.local\n**/dist/\n_site/\n*.ignored.ts\n');
    git('add', '.gitignore', 'scripts/security-scan.mjs');
    const marker = 'not-for-terminal';
    const sample = 'sk-' + 'x'.repeat(45);
    const encoded = Buffer.from(sample).toString('base64');
    write('.env.local', sample);
    write('fixture.ignored.ts', sample);
    const baseline = scan();
    assert.equal(baseline.status, 0, 'ignored development inputs stay out of the scan: ' + baseline.output);
    const examples = [
      ['claims.js', 'token=' + Buffer.from(JSON.stringify({ role: 'service_' + 'role' })).toString('base64')],
      ['sample.cjs', sample], ['db.sql', sample], ['cli.py', sample], ['app-compact/dist/vendor.js', sample],
      ['app-react/dist/vendor.js.map', '0'.repeat(2_000_100) + ' ' + sample],
      ['app-admin-kanban/dist/index.html', 'atob("' + encoded + '")'],
      ['workers/credential-broker/dist/index.mjs', '"' + sample.slice(0, 6) + '" + "' + sample.slice(6) + '"'],
      ['_site/config.js', '\\x73\\u006b' + sample.slice(2)],
    ];
    for (const [path, value] of examples) write(path, value + ' ' + marker);
    const finding = scan();
    assert.equal(finding.status, 1);
    for (const [path] of examples) assert.ok(finding.output.includes(path), path);
    for (const format of ['[plain]', '[encoded]', '[escaped]', '[split]']) assert.ok(finding.output.includes(format), format);
    for (const privateValue of [sample, encoded, marker]) assert.ok(!finding.output.includes(privateValue));
    for (const [path] of examples) write(path, 'ordinary text');
    git('add', '-f', 'fixture.ignored.ts');
    assert.equal(scan().status, 1, 'a tracked file still matters after being ignored');
    write('fixture.ignored.ts', 'clean');
    assert.equal(scan().status, 0);
    rmSync(join(cwd, 'app-react'), { recursive: true });
    symlinkSync('app-compact', join(cwd, 'app-react'));
    assert.ok(scan().output.includes('incomplete'));
    rmSync(join(cwd, 'app-react'));
    symlinkSync('../.env.local', join(cwd, 'scripts/linked.mjs'));
    const symlink = scan();
    assert.equal(symlink.status, 1);
    assert.ok(symlink.output.includes('incomplete'));
    assert.ok(!symlink.output.includes(sample));
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
