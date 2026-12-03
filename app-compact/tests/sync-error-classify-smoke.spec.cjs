const { test, expect } = require('@playwright/test');
const origin = process.env.COMPACT_TEST_ORIGIN || 'http://localhost:8903';

for (const online of [true, false]) {
  test('sync failure classification survives alternate message representations while ' + (online ? 'online' : 'offline'), async ({ page }) => {
    await page.addInitScript(online => {
      window.__disable_supabase_configured = true;
      Object.defineProperty(navigator, 'onLine', { value: online, configurable: true });
    }, online);
    await page.goto(origin + '/travel-expense/compact/#dashboard');
    const fixture = {
      network: ['Failed to fetch', 'NetworkError when attempting to fetch resource', 'Load failed', 'Request timeout after 30000ms', 'net::ERR_CONNECTION_RESET', 'fetch failed', '502', '503 Service Unavailable', '504'],
      actionable: ['登入憑證已失效，請重新登入後再同步', '401 Unauthorized', 'new row violates row-level security policy', '40001 version conflict', 'duplicate key value violates unique constraint'],
    };
    const mismatches = await page.evaluate(async ({ fixture, online }) => {
      const { isTransientSyncError } = await import('/travel-expense/compact/src/lib/useSyncEngine.ts');
      const mismatches = [];
      for (const [kind, messages] of Object.entries(fixture)) {
        for (const message of messages) {
          for (const text of [message, 'Sync failed: ' + message.toUpperCase()]) {
            for (const error of [text, new TypeError(text), { message: text }]) {
              if (isTransientSyncError(error) !== (!online || kind === 'network')) mismatches.push(text);
            }
          }
        }
      }
      return mismatches;
    }, { fixture, online });
    expect(mismatches).toEqual([]);
  });
}
