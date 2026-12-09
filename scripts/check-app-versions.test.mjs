import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const checker = join(dirname(fileURLToPath(import.meta.url)), 'check-app-versions.mjs');

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'vercheck-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' }).toString().trim();
  git('init', '-q');
  git('config', 'user.email', 't@example.invalid');
  git('config', 'user.name', 't');
  const write = (rel, text) => { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), text); };
  const setVersion = (app, constVer, pkgVer = constVer) => {
    write(`${app}/src/lib/constants.ts`, `export const APP_VERSION = '${constVer}';\n`);
    write(`${app}/package.json`, JSON.stringify({ name: app, version: pkgVer }));
  };
  const commit = () => { git('add', '-A'); git('commit', '-q', '-m', 'c'); return git('rev-parse', 'HEAD'); };
  const check = (...a) => spawnSync('node', [checker, ...a], { env: { ...process.env, VERSION_CHECK_ROOT: dir }, encoding: 'utf8' });
  setVersion('app-compact', '1.0.0');
  setVersion('app-react', '2.0.0');
  return { dir, git, write, setVersion, commit, check, base: commit() };
}

const cases = {
  'in-sync tree passes': (r) => assert.equal(r.check().status, 0),
  'APP_VERSION != package.json fails': (r) => {
    r.setVersion('app-compact', '1.0.1', '1.0.0');
    assert.match(r.check().stderr, /app-compact: APP_VERSION 1\.0\.1 != package\.json 1\.0\.0/);
  },
  'code change without bump fails in range mode': (r) => {
    r.write('app-compact/src/x.ts', 'export {};\n'); r.commit();
    const res = r.check('--base', r.base);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /app-compact: 1 file\(s\) changed/);
    assert.ok(!res.stderr.includes('app-react'), 'untouched app needs no bump');
  },
  'code change with matching bump passes': (r) => {
    r.write('app-compact/src/x.ts', 'export {};\n'); r.setVersion('app-compact', '1.0.1'); r.commit();
    assert.equal(r.check('--base', r.base).status, 0);
  },
  'docs-only change needs no bump': (r) => {
    r.write('app-compact/README.md', '# x\n'); r.commit();
    assert.equal(r.check('--base', r.base).status, 0);
  },
  '--staged checks the index': (r) => {
    r.write('app-react/src/y.ts', 'export {};\n'); r.git('add', '-A');
    assert.equal(r.check('--staged').status, 1);
    r.setVersion('app-react', '2.0.1'); r.git('add', '-A');
    assert.equal(r.check('--staged').status, 0);
  },
  '--worktree checks uncommitted changes (what typecheck runs)': (r) => {
    assert.equal(r.check('--worktree').status, 0);
    r.write('app-compact/src/z.ts', 'export {};\n');
    assert.match(r.check('--worktree').stderr, /app-compact: 1 file\(s\) changed/);
    r.setVersion('app-compact', '1.0.1');
    assert.equal(r.check('--worktree').status, 0);
  },
  '--worktree outside git skips instead of failing a build': (r) => {
    rmSync(join(r.dir, '.git'), { recursive: true, force: true });
    const res = r.check('--worktree');
    assert.equal(res.status, 0);
    assert.match(res.stdout, /skipped: not a git checkout/);
  },
};

let failed = 0;
for (const [name, fn] of Object.entries(cases)) {
  const r = repo();
  try { fn(r); console.log(`ok - ${name}`); } catch (e) { failed++; console.log(`not ok - ${name}\n  ${e.message}`); } finally { rmSync(r.dir, { recursive: true, force: true }); }
}
process.exit(failed ? 1 : 0);
