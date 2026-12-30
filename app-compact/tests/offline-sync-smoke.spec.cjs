const mirrorSchema = require('../../scripts/mirror-schema-fixture.cjs');
const { test, expect } = require('@playwright/test');

test.use({ viewport: { width: 390, height: 844 } });

const APP_ORIGIN = process.env.COMPACT_TEST_ORIGIN || 'http://localhost:8903';

// Offline-first contract: a receipt edited while offline must (1) persist locally,
// (2) sit in the sync queue, (3) trigger an automatic sync attempt the moment the
// browser fires 'online' — no manual sync tap, no waiting for the 120s interval.
// Hermetic rig: fake broker session satisfies the enqueue/push gates; every
// non-localhost request is aborted so no real backend is ever contacted.

const PERSONS = [
  { id: 'p_boss', name: 'A', emoji: '👤', color: '#CC2929' },
  { id: 'p2', name: 'B', emoji: '🧳', color: '#1E4D6B' },
];

for (const edits of [[120], [28, 48, 77], [901, 6, 83, 10, 3]]) {
test('offline receipt survives ' + edits.length + ' edits and reconnect with one queued identity', async ({ page }) => {
  const logs = [];
  const offlineWrites = [];
  let offline = false;
  page.on('request', request => {
    if (offline && request.url().endsWith('/notion/request') && request.postDataJSON()?.method === 'POST') offlineWrites.push(request.url());
  });
  page.on('console', (msg) => logs.push(msg.text()));
  // Abort everything that is not the local dev server (Notion/broker/Supabase/fonts…).
  await page.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, (route) => route.abort());

  await page.addInitScript((payload) => {
    window.__disable_supabase_configured = true;
    // Controllable navigator.onLine so the engine's offline gate + 'online' listener
    // can be exercised without killing the dev-server connection.
    let fakeOnline = true;
    Object.defineProperty(navigator, 'onLine', { get: () => fakeOnline, configurable: true });
    window.__setOnline = (v) => {
      fakeOnline = v;
      window.dispatchEvent(new Event(v ? 'online' : 'offline'));
    };
    localStorage.clear();
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 31_536_000_000 }));
    // Broker session hydrates from its own key, not the state blob (storage.ts BROKER_SESSION_KEY).
    localStorage.setItem('boss-japan-tracker:credential-session:v1', JSON.stringify({
      credentialSession: 'smoke_session_token',
      credentialSessionExpiresAt: Date.now() + 86_400_000,
    }));
    localStorage.setItem('boss-japan-tracker', JSON.stringify(payload));
  }, {
    budget: 100000, rate: 20.36, tripCurrency: 'JPY', persons: PERSONS,
    shareRatios: { p_boss: 50, p2: 50 },
    autoSync: true,
    // Fake broker session → hasCredentialBrokerSession() true → receipts enqueue and
    // push() engages even with Supabase disabled. All its network calls are aborted above.
    credentialSession: 'smoke_session_token',
    credentialSessionExpiresAt: Date.now() + 86_400_000,
    lastTab: 'history',
    receipts: [{
      id: 'r_off', store: '離線便利店', total: 1200, currency: 'JPY', originalCurrency: 'JPY',
      date: '2026-04-21', category: 'food', payment: 'cash',
      personId: 'p_boss', splitMode: 'shared', createdAt: Date.now(), updatedAt: Date.now(),
    }],
  });

  await page.goto(`${APP_ORIGIN}/travel-expense/compact/#history`);
  await expect(page.locator('.receipt-main', { hasText: '離線便利店' }).first()).toBeVisible();

  // ---- Go offline, then edit + save the receipt ----
  await page.evaluate(() => window.__setOnline(false));
  offline = true;
  await page.locator('.receipt-main', { hasText: '離線便利店' }).first().click();
  await expect(page.getByRole('heading', { name: '編輯紀錄' })).toBeVisible();
  await page.getByLabel('分帳', { exact: true }).selectOption('private');
  await page.getByRole('button', { name: '儲存' }).click();

  // Saved locally + queued despite being offline.
  await expect.poll(async () => page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('boss-japan-tracker') || '{}');
    const r = (s.receipts || []).find((x) => x.id === 'r_off');
    return { split: r?.splitMode, queued: (s.syncQueue || []).filter((q) => q.type === 'receipt' && q.status !== 'synced').length };
  })).toEqual({ split: 'private', queued: 1 });

  for (const amount of edits) {
    await page.locator('.receipt-main', { hasText: '離線便利店' }).first().click();
    await page.getByLabel('金額', { exact: true }).fill(String(amount));
    await page.getByRole('button', { name: '儲存' }).click();
    await expect.poll(() => page.evaluate(() => {
      const state = JSON.parse(localStorage.getItem('boss-japan-tracker'));
      return {
        amount: state.receipts.find(receipt => receipt.id === 'r_off')?.total,
        pending: state.syncQueue.filter(item => item.type === 'receipt' && item.entityId === 'r_off').length,
      };
    })).toEqual({ amount, pending: 1 });
  }

  expect(offlineWrites).toEqual([]);
  offline = false;

  // ---- Reconnect: the 'online' event alone must kick off a sync ----
  const before = logs.length;
  await page.evaluate(() => window.__setOnline(true));
  await expect.poll(() => logs.slice(before).some((l) => l.includes('sync() started')), { timeout: 5_000 }).toBe(true);
  await expect.poll(() => logs.slice(before).some((l) => l.includes('push() started')), { timeout: 5_000 }).toBe(true);

  // Backend unreachable (routes aborted) → item must stay in the queue for retry, not vanish.
  const queueAfter = await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('boss-japan-tracker') || '{}');
    return (s.syncQueue || []).filter((q) => q.type === 'receipt' && q.status !== 'synced').length;
  });
  expect(queueAfter).toBe(1);
});
}

test('boot retries a persisted retryable error with auto auth recovery', async ({ page }) => {
  let pageCreateAttempts = 0;
  await page.route('**/notion/request', async (route) => {
    const payload = route.request().postDataJSON();
    if (payload.method === 'POST' && payload.path === '/pages') {
      pageCreateAttempts += 1;
      if (pageCreateAttempts === 1) {
        return route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ ok: false, error: 'session expired' }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, data: { id: 'recovered-notion-page' } }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, data: route.request().postDataJSON().method === 'GET'
        ? mirrorSchema : { results: [], has_more: false } }),
    });
  });

  await page.addInitScript(() => {
    const now = Date.now();
    window.__disable_supabase_configured = true;
    localStorage.clear();
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: now + 31_536_000_000 }));
    localStorage.setItem('boss-japan-tracker:credential-session:v1', JSON.stringify({
      credentialSession: 'boot-retry-session',
      credentialSessionExpiresAt: now + 60 * 60_000,
    }));
    localStorage.setItem('boss-japan-tracker', JSON.stringify({
      autoSync: true,
      receipts: [{
        id: 'boot_retry_receipt',
        store: 'Boot Retry Store',
        total: 500,
        date: '2026-01-01',
        category: 'other',
        payment: 'cash',
        createdAt: now - 60_000,
        updatedAt: now - 60_000,
      }],
      syncQueue: [{
        id: 'boot_retry_queue',
        type: 'receipt',
        entityId: 'boot_retry_receipt',
        op: 'create',
        status: 'error',
        attempts: 1,
        error: '503 service unavailable',
        createdAt: now - 60_000,
        updatedAt: now - 60_000,
      }],
      settingsUpdatedAt: now + 31_536_000_000,
      schemaVersion: 3,
    }));
  });

  await page.goto(`${APP_ORIGIN}/travel-expense/compact/`);
  await expect.poll(() => pageCreateAttempts, { timeout: 8_000 }).toBe(2);
  await expect.poll(() => page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('boss-japan-tracker') || '{}');
    return { queueLength: state.syncQueue?.length || 0, status: state.globalSyncStatus };
  }), { timeout: 5_000 }).toEqual({ queueLength: 0, status: 'synced' });
  await expect(page.getByRole('button', { name: /同步失敗/ })).toHaveCount(0);
});

test('boot preserves a permission error until an explicit retry after access is restored', async ({ page }) => {
  let pageCreateAttempts = 0;
  await page.route('**/notion/request', async (route) => {
    const payload = route.request().postDataJSON();
    if (payload.method === 'POST' && payload.path === '/pages') {
      pageCreateAttempts += 1;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ok: true, data: { id: 'restored-access-notion-page' } }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, data: route.request().postDataJSON().method === 'GET'
        ? mirrorSchema : { results: [], has_more: false } }),
    });
  });
  await page.addInitScript(() => {
    const now = Date.now();
    window.__disable_supabase_configured = true;
    localStorage.clear();
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: now + 31_536_000_000 }));
    localStorage.setItem('boss-japan-tracker:credential-session:v1', JSON.stringify({
      credentialSession: 'restored-access-session',
      credentialSessionExpiresAt: now + 60 * 60_000,
    }));
    localStorage.setItem('boss-japan-tracker', JSON.stringify({
      autoSync: true,
      receipts: [{
        id: 'restored_access_receipt',
        store: 'Restored Access Store',
        total: 500,
        date: '2026-01-01',
        category: 'other',
        payment: 'cash',
        createdAt: now - 60_000,
        updatedAt: now - 60_000,
      }],
      syncQueue: [{
        id: 'restored_access_queue',
        type: 'receipt',
        entityId: 'restored_access_receipt',
        op: 'create',
        status: 'error',
        attempts: 1,
        error: 'permission denied',
        createdAt: now - 60_000,
        updatedAt: now - 60_000,
      }],
      settingsUpdatedAt: now + 31_536_000_000,
      schemaVersion: 3,
    }));
  });

  await page.goto(`${APP_ORIGIN}/travel-expense/compact/`);
  await expect(page.getByRole('button', { name: '手動重試', exact: true })).toBeVisible();
  expect(pageCreateAttempts).toBe(0);
  await page.getByRole('button', { name: '手動重試', exact: true }).click();
  await expect.poll(() => pageCreateAttempts, { timeout: 5_000 }).toBe(1);
  await expect.poll(() => page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('boss-japan-tracker') || '{}');
    return { queueLength: state.syncQueue?.length || 0, status: state.globalSyncStatus };
  }), { timeout: 5_000 }).toEqual({ queueLength: 0, status: 'synced' });
  await expect(page.getByRole('button', { name: '手動重試', exact: true })).toHaveCount(0);
});

test('boot keeps exhausted permission errors visible for manual retry', async ({ page }) => {
  await page.route('**/notion/request', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ ok: true, data: route.request().postDataJSON().method === 'GET'
        ? mirrorSchema : { results: [], has_more: false } }),
  }));
  await page.addInitScript(() => {
    const now = Date.now();
    window.__disable_supabase_configured = true;
    if (localStorage.getItem('seeded-permission')) return;
    localStorage.clear();
    localStorage.setItem('seeded-permission', '1');
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: now + 31_536_000_000 }));
    localStorage.setItem('boss-japan-tracker:credential-session:v1', JSON.stringify({
      credentialSession: 'exhausted-permission-session',
      credentialSessionExpiresAt: now + 60 * 60_000,
    }));
    localStorage.setItem('boss-japan-tracker', JSON.stringify({
      autoSync: true,
      receipts: [{
        id: 'exhausted_permission_receipt',
        store: 'Exhausted Permission Store',
        total: 500,
        date: '2026-01-01',
        category: 'other',
        payment: 'cash',
        createdAt: now - 60_000,
        updatedAt: now - 60_000,
      }],
      syncQueue: [{
        id: 'exhausted_permission_queue',
        type: 'receipt',
        entityId: 'exhausted_permission_receipt',
        op: 'create',
        status: 'error',
        attempts: 3,
        error: 'permission denied',
        createdAt: now - 60_000,
        updatedAt: now - 60_000,
      }],
      settingsUpdatedAt: now + 31_536_000_000,
      schemaVersion: 3,
    }));
  });

  await page.goto(`${APP_ORIGIN}/travel-expense/compact/`);
  await page.waitForTimeout(1_500);
  await expect.poll(() => page.evaluate(() => {
    const item = JSON.parse(localStorage.getItem('boss-japan-tracker') || '{}').syncQueue?.[0];
    return item && { status: item.status, attempts: item.attempts, error: item.error };
  })).toEqual({ status: 'error', attempts: 3, error: 'permission denied' });
  await expect(page.getByText(/請檢查旅程權限/)).toBeVisible();
  await expect(page.getByRole('button', { name: '手動重試' })).toBeVisible();
  await page.getByRole('button', { name: '確認提示' }).click();
  await expect.poll(() => page.evaluate(() => !!JSON.parse(localStorage.getItem('boss-japan-tracker')).syncNoticeAcknowledged)).toBe(true);
  await page.reload();
  await expect(page.getByRole('button', { name: /同步失敗/ }).first()).toBeVisible();
  await expect(page.locator('.sync-problem-notice')).toHaveCount(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('boss-japan-tracker')).syncQueue[0].attempts)).toBe(3);
});
