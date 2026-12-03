import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const cloud = [
  'account-scope-regression', 'app-account-isolation-smoke', 'session-persistence-smoke',
  'supabase-backfill-smoke', 'supabase-notion-mirror-smoke', 'supabase-trip-active-smoke', 'sync-regression-smoke',
];
const specs = readdirSync('tests').filter(name => name.endsWith('.spec.cjs'));
const isCloud = name => cloud.includes(name.replace('.spec.cjs', ''));

for (const configured of [false, true]) {
  // Security has separate configured-session and local-storage cases in the same file.
  const selected = specs.filter(file => configured ? isCloud(file) || file === 'security-smoke.spec.cjs' : !isCloud(file));
  const command = ['scripts/run-with-dev-server.mjs', ...(configured ? ['--cloud-fixtures'] : []), '--',
    process.execPath, 'node_modules/@playwright/test/cli.js', 'test', ...selected, '--workers=3', '--reporter=line'];
  const result = spawnSync(process.execPath, command, {
    stdio: 'inherit',
    env: { ...process.env, COMPACT_SMOKE_BASE_URL: '', VITE_SUPABASE_URL: '', VITE_SUPABASE_PUBLISHABLE_KEY: '', SUPABASE_REDIRECT_SMOKE: '' },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
