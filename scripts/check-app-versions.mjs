// Build Versioning Rule as code: each web app's APP_VERSION equals its package.json version,
// and any change to an app's files bumps that version.
//   node scripts/check-app-versions.mjs              sync check on the working tree
//   node scripts/check-app-versions.mjs --staged     pre-commit: staged app changes need a staged bump
//   node scripts/check-app-versions.mjs --base REF   pre-push / CI: REF..HEAD app changes need a bump
//   node scripts/check-app-versions.mjs --worktree   each app's `typecheck`: uncommitted app changes need a bump
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = process.env.VERSION_CHECK_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..');
const apps = ['app-compact', 'app-react'];
const args = process.argv.slice(2);
const base = args.includes('--base') ? args[args.indexOf('--base') + 1] : null;
const staged = args.includes('--staged');
const worktree = args.includes('--worktree');

const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
// rev: null = working tree, ':' = index, otherwise a commit.
const read = (rev, rel) => {
  try { return rev === null ? readFileSync(join(root, rel), 'utf8') : git('show', `${rev}${rev === ':' ? '' : ':'}${rel}`); } catch { return null; }
};
const versions = (rev, app) => {
  const constants = read(rev, `${app}/src/lib/constants.ts`);
  const pkg = read(rev, `${app}/package.json`);
  return {
    app: constants?.match(/export const APP_VERSION = ['"]([^'"]+)['"]/)?.[1] ?? null,
    pkg: pkg ? JSON.parse(pkg).version : null,
  };
};

if (worktree) {
  try { git('rev-parse', '--is-inside-work-tree'); } catch {
    console.log('Version check skipped: not a git checkout (tarball build)');
    process.exit(0);
  }
}

const errors = [];
const head = staged ? ':' : base ? 'HEAD' : null;
const changed = staged ? git('diff', '--cached', '--name-only')
  : base ? git('diff', '--name-only', `${base}...HEAD`)
  : worktree ? git('diff', '--name-only', 'HEAD') + git('ls-files', '--others', '--exclude-standard')
  : '';
const changedFiles = changed.split('\n').filter(Boolean);

for (const app of apps) {
  const now = versions(head, app);
  if (!now.app || !now.pkg) { errors.push(`${app}: APP_VERSION or package.json version not found`); continue; }
  if (now.app !== now.pkg) errors.push(`${app}: APP_VERSION ${now.app} != package.json ${now.pkg}`);
  if (!staged && !base && !worktree) continue;
  const touched = changedFiles.filter((f) => f.startsWith(`${app}/`) && !f.endsWith('.md'));
  if (!touched.length) continue;
  const before = versions(staged || worktree ? 'HEAD' : base, app).app;
  if (before !== null && before === now.app) {
    errors.push(`${app}: ${touched.length} file(s) changed (e.g. ${touched[0]}) but APP_VERSION is still ${now.app}; bump it and package.json together`);
  }
}

if (errors.length) {
  console.error(`Version check failed:\n${errors.map((e) => `- ${e}`).join('\n')}`);
  process.exit(1);
}
console.log('Version check passed');
