import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('production Workers contract supports fail-closed outbound fetches', () => {
  // Node accepts redirect:error regardless of the deployed Worker flags.
  const config = JSON.parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
  assert.ok(config.compatibility_flags.includes('fetch_redirect_error'));
  const source = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  assert.match(source, /fetch\('https:\/\/api\.notion\.com[^;]*redirect: 'error'/);
});
