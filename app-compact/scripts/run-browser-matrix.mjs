import { readdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const cloud = [
  'account-scope-regression', 'app-account-isolation-smoke', 'session-persistence-smoke',
  'supabase-backfill-smoke', 'supabase-notion-mirror-smoke', 'supabase-trip-active-smoke', 'sync-regression-smoke',
];
const specs = readdirSync('tests').filter(name => name.endsWith('.spec.cjs'));
const isCloud = name => cloud.includes(name.replace('.spec.cjs', ''));

const pilots = new Set(['google-receipt-ocr-smoke.spec.cjs', 'google-maps-mcp-smoke.spec.cjs', 'itinerary-route-times-smoke.spec.cjs', 'itinerary-layout-smoke.spec.cjs']);
const output = mkdtempSync(join(tmpdir(), 'compact-browser-matrix-'));
console.log('Browser artifacts:', output);
let failed = false;
for (const mode of ['local', 'cloud', 'pilots']) {
  // Security exercises both auth modes. Only the mocked pilot specs get the
  // feature flags; the default build must keep the opt-in integrations off.
  const configured = mode === 'cloud';
  const selected = specs.filter(file => {
    if (mode === 'pilots') return pilots.has(file);
    return configured ? isCloud(file) || file === 'security-smoke.spec.cjs' : !isCloud(file) && !pilots.has(file);
  });
  const pilotFlag = mode === 'pilots' ? '1' : '';
  const command = ['scripts/run-with-dev-server.mjs', ...(configured ? ['--cloud-fixtures'] : []), '--',
    process.execPath, 'node_modules/@playwright/test/cli.js', 'test', ...selected, '--workers=3', '--reporter=line', '--output=' + join(output, mode)];
  const result = spawnSync(process.execPath, command, {
    stdio: 'inherit',
    env: { ...process.env, COMPACT_SMOKE_BASE_URL: '', VITE_SUPABASE_URL: '', VITE_SUPABASE_PUBLISHABLE_KEY: '', SUPABASE_REDIRECT_SMOKE: '',
      VITE_GOOGLE_RECEIPT_OCR: pilotFlag, VITE_GOOGLE_MAPS_MCP: pilotFlag, VITE_GOOGLE_MAPS_MCP_ROUTES: pilotFlag },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) failed = true;
}
if (failed) process.exitCode = 1;
