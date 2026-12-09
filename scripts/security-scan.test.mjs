import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const scanner = join(dirname(fileURLToPath(import.meta.url)), 'security-scan.mjs');
// Synthetic key built at runtime so this file never holds a key-shaped literal.
const key = ['sk', 'or', 'v1', 'f'.repeat(64)].join('-');

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'secscan-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  git('init', '-q');
  git('config', 'user.email', 't@example.invalid');
  git('config', 'user.name', 't');
  const write = (rel, text) => { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), text); };
  const commit = (msg) => { git('add', '-A'); git('commit', '-q', '--allow-empty', '-m', msg); return git('rev-parse', 'HEAD').toString().trim(); };
  const scan = (...a) => {
    const r = spawnSync('node', [scanner, ...a], { cwd: dir, env: { ...process.env, SECURITY_SCAN_ROOT: dir }, encoding: 'utf8' });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  return { dir, git, write, commit, scan };
}

const cases = {
  'clean tree passes': (r) => { r.write('a.js', 'const x = 1;\n'); assert.equal(r.scan().code, 0); },
  'plain key fails once, value redacted': (r) => {
    r.write('a.js', `const k = '${key}';\n`);
    const { code, out } = r.scan();
    assert.equal(code, 1);
    assert.equal(out.match(/Generic long sk key/g).length, 1, 'decoded views must not double-report raw hits');
    assert.ok(!out.includes(key));
  },
  'atob base64 literal fails (Oct 2026 incident shape)': (r) => {
    r.write('index.html', `<script>const k = atob("${Buffer.from(key).toString('base64')}");</script>\n`);
    const { code, out } = r.scan();
    assert.equal(code, 1);
    assert.match(out, /Generic long sk key \(encoded\)/);
  },
  'split string literal fails': (r) => {
    r.write('a.js', `const k = '${key.slice(0, 20)}' + '${key.slice(20)}';\n`);
    assert.match(r.scan().out, /\(encoded\)/);
  },
  '\\x-escaped literal fails': (r) => {
    r.write('a.js', `const k = "${[...key].map((c) => '\\x' + c.charCodeAt(0).toString(16)).join('')}";\n`);
    assert.match(r.scan().out, /\(encoded\)/);
  },
  '--staged scans the index, not the working tree': (r) => {
    r.write('a.js', `const k = '${key}';\n`);
    r.git('add', 'a.js');
    r.write('a.js', 'const k = process.env.K;\n');
    assert.equal(r.scan().code, 0);
    assert.equal(r.scan('--staged').code, 1);
  },
  '--range catches a key added then deleted': (r) => {
    const base = r.commit('base');
    r.write('a.js', `const k = '${key}';\n`); r.commit('add');
    r.write('a.js', 'const k = process.env.K;\n'); r.commit('remove');
    assert.equal(r.scan().code, 0);
    const { code, out } = r.scan('--range', `${base}..HEAD`);
    assert.equal(code, 1);
    assert.match(out, /commit [0-9a-f]{12}/);
  },
  '--range accepts multi-arg rev specs (new branch push)': (r) => {
    r.write('a.js', `const k = '${key}';\n`); r.commit('only');
    assert.equal(r.scan('--range', 'HEAD --not --all').code, 0);
    assert.equal(r.scan('--range', 'HEAD').code, 1);
  },
  'public build gets the extra Notion prompt rule': (r) => {
    r.write('_site/x.html', 'Paste your Notion Integration Token\n');
    r.write('src/x.html', 'Paste your Notion Integration Token\n');
    const { out } = r.scan();
    assert.match(out, /_site\/x\.html/);
    assert.ok(!out.includes('src/x.html'));
  },
};

let failed = 0;
for (const [name, fn] of Object.entries(cases)) {
  const r = repo();
  try { fn(r); console.log(`ok - ${name}`); } catch (e) { failed++; console.log(`not ok - ${name}\n  ${e.message}`); } finally { rmSync(r.dir, { recursive: true, force: true }); }
}
process.exit(failed ? 1 : 0);
