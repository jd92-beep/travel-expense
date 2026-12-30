const { test, expect } = require('@playwright/test');

const APP_ORIGIN = process.env.COMPACT_TEST_ORIGIN || 'http://127.0.0.1:8903';
const COLD_START_PATH = process.env.COMPACT_COLD_START_PATH || '/travel-expense/compact/';
const userId = '44444444-4444-4444-8444-444444444444';
const scopedStorageKey = `boss-japan-tracker:state:supabase:${userId}`;
const scopedIndexedKey = `app-state:supabase:${userId}`;

test.use({ viewport: { width: 390, height: 844 } });
test.setTimeout(90_000);

function sessionPayload() {
  return {
    access_token: 'sync-regression-access-token',
    refresh_token: 'sync-regression-refresh-token',
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    expires_in: 3600,
    token_type: 'bearer',
    user: {
      id: userId,
      aud: 'authenticated',
      role: 'authenticated',
      email: 'sync-regression@example.com',
      app_metadata: { provider: 'email', providers: ['email'] },
      user_metadata: {},
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
  };
}

test('denied guide trip stays local with one actionable, terminal failure even after reload', async ({ page }) => {
  await page.route('https://test-travel-expense.supabase.co/auth/v1/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user: sessionPayload().user }) });
  });
  await page.route('https://test-travel-expense.supabase.co/rest/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const table = url.pathname.split('/').pop();
    const method = route.request().method();
    if (table === 'profiles') {
      await route.fulfill({ status: method === 'POST' ? 201 : 200, contentType: 'application/json', body: JSON.stringify([]) });
      return;
    }
    if (table === 'trips' && method === 'POST') {
      await route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({ code: '42501', message: 'new row violates row-level security policy' }),
      });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });

  await page.addInitScript(({ session, key }) => {
    if (sessionStorage.getItem('fixture-loaded')) return;
    sessionStorage.setItem('fixture-loaded', '1');
    localStorage.clear();
    indexedDB.deleteDatabase('travel-expense-react');
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 31_536_000_000 }));
    localStorage.setItem('travel-expense:supabase-auth:v1', JSON.stringify(session));
    localStorage.setItem(key, JSON.stringify({ autoSync: false }));
  }, { session: sessionPayload(), key: scopedStorageKey });

  await page.goto(`${APP_ORIGIN}/travel-expense/compact/`);
  await expect(page.getByText('旅伴與分帳比例')).toBeVisible();
  await page.getByRole('button', { name: /手動輸入旅行細節/ }).click();
  await page.getByLabel('旅行名稱').fill('Queued guide trip');
  await page.getByLabel('目的地國家/城市').fill('Seoul Korea');
  await page.getByRole('button', { name: /建立並進入 App/ }).click();

  await expect.poll(async () => page.evaluate((key) => {
    const state = JSON.parse(localStorage.getItem(key) || '{}');
    const trip = state.trips?.[0];
    const queuedTrips = (state.syncQueue || []).filter((item) => item.type === 'trip' && item.entityId === trip?.id);
    return {
      queue: queuedTrips.map((item) => ({ status: item.status, attempts: item.attempts, error: item.error })),
      globalSyncStatus: state.globalSyncStatus,
      syncError: state.syncError,
    };
  }, scopedStorageKey)).toEqual({
    queue: [expect.objectContaining({ status: 'error', attempts: 1, error: expect.stringContaining('旅程存取權不足') })],
    globalSyncStatus: 'error',
    syncError: expect.stringContaining('旅程存取權不足'),
  });
  await expect(page.getByRole('button', { name: /同步失敗/ })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: /同步失敗/ })).toBeVisible();
  const restored = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), scopedStorageKey);
  expect(restored.trips[0].name).toBe('Queued guide trip');
  expect(restored.syncQueue.filter(q => q.type === 'trip')).toMatchObject([{ status: 'error', attempts: 1 }]);
  expect(JSON.stringify(restored)).not.toContain('row-level security');
});

test('IndexedDB-only scoped snapshot requeues a recoverable sync failure without the generic banner', async ({ page }) => {
  await page.addInitScript(() => { window.__disable_supabase_configured = true; });
  await page.route('**/storage-fixture', route => route.fulfill({ contentType: 'text/html', body: '<div>Storage fixture</div>' }));
  await page.goto(`${APP_ORIGIN}/storage-fixture`);
  await page.evaluate(async () => {
    localStorage.clear();
    await new Promise((resolve, reject) => {
      const deletion = indexedDB.deleteDatabase('travel-expense-react');
      deletion.onsuccess = () => resolve();
      deletion.onerror = () => reject(deletion.error);
      deletion.onblocked = () => resolve();
    });
    await new Promise((resolve, reject) => {
      const request = indexedDB.open('travel-expense-react', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('state');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const transaction = request.result.transaction('state', 'readwrite');
        transaction.objectStore('state').put({
          autoSync: false,
          globalSyncStatus: 'error',
          syncError: '503 service unavailable',
          syncQueue: [{
            id: 'sync_recoverable_snapshot',
            type: 'trip',
            entityId: 'trip_snapshot',
            op: 'upsert',
            status: 'error',
            attempts: 1,
            error: '503 service unavailable',
            createdAt: 1,
            updatedAt: 1,
          }],
        }, 'app-state');
        transaction.oncomplete = () => { request.result.close(); resolve(); };
        transaction.onerror = () => reject(transaction.error);
      };
    });
  });

  await page.goto(`${APP_ORIGIN}/travel-expense/compact/`);
  await expect.poll(async () => page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('boss-japan-tracker') || '{}');
    const item = state.syncQueue?.find((entry) => entry.id === 'sync_recoverable_snapshot');
    return { status: item?.status, attempts: item?.attempts, error: item?.error, globalSyncStatus: state.globalSyncStatus, syncError: state.syncError };
  })).toEqual({ status: 'queued', attempts: 1, error: undefined, globalSyncStatus: 'queued', syncError: '' });
  await expect(page.getByRole('button', { name: /同步失敗/ })).toHaveCount(0);
});

test('cold open preserves exhausted transient failure until an explicit retry', async ({ page }) => {
  await page.route('https://test-travel-expense.supabase.co/auth/v1/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user: sessionPayload().user }) });
  });
  await page.route('https://test-travel-expense.supabase.co/rest/v1/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });

  const now = Date.now();
  const staleTransientState = {
    autoSync: false,
    activeTripId: 'trip_exhausted_transient',
    trips: [{
      id: 'trip_exhausted_transient',
      name: 'Exhausted transient trip',
      destinationSummary: 'Tokyo',
      startDate: '2026-08-08',
      endDate: '2026-08-10',
      homeCurrency: 'HKD',
      currencies: ['HKD', 'JPY'],
      timezones: ['Asia/Tokyo'],
      version: 1,
      active: true,
      itinerary: [],
      createdAt: now,
      updatedAt: now,
    }],
    receipts: [],
    syncQueue: [{
      id: 'sync_exhausted_transient',
      type: 'trip',
      entityId: 'trip_exhausted_transient',
      op: 'upsert',
      status: 'error',
      attempts: 3,
      error: 'Supabase network is unavailable. Please try again.',
      createdAt: now - 1_000,
      updatedAt: now - 1_000,
    }],
  };

  await page.goto(`${APP_ORIGIN}${COLD_START_PATH}`);
  const loadedScriptPath = await page.locator('script[type="module"][src]').first().getAttribute('src');
  expect(loadedScriptPath).toBeTruthy();
  await page.route('**/*__compact_deploy_check*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: `<!doctype html><html><head><script type="module" src="${loadedScriptPath}"></script></head><body></body></html>`,
    });
  });
  await page.evaluate(async ({ session, localKey, indexedKey, state }) => {
    localStorage.clear();
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 31_536_000_000 }));
    localStorage.setItem('travel-expense:supabase-auth:v1', JSON.stringify(session));
    localStorage.setItem(localKey, JSON.stringify(state));
    await new Promise((resolve, reject) => {
      const deletion = indexedDB.deleteDatabase('travel-expense-react');
      deletion.onsuccess = () => resolve();
      deletion.onerror = () => reject(deletion.error);
      deletion.onblocked = () => resolve();
    });
    await new Promise((resolve, reject) => {
      const request = indexedDB.open('travel-expense-react', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('state');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const transaction = request.result.transaction('state', 'readwrite');
        transaction.objectStore('state').put(state, indexedKey);
        transaction.oncomplete = () => { request.result.close(); resolve(); };
        transaction.onerror = () => reject(transaction.error);
      };
    });
  }, {
    session: sessionPayload(),
    localKey: scopedStorageKey,
    indexedKey: scopedIndexedKey,
    state: staleTransientState,
  });

  await page.reload();
  await expect(page.locator('.app-shell')).toBeVisible();
  await expect(page.getByText('發現新版本')).toHaveCount(0);
  await expect.poll(async () => page.evaluate((key) => {
    const state = JSON.parse(localStorage.getItem(key) || '{}');
    const item = state.syncQueue?.find((entry) => entry.id === 'sync_exhausted_transient');
    return {
      status: item?.status,
      attempts: item?.attempts,
      error: item?.error,
      globalSyncStatus: state.globalSyncStatus,
      syncError: state.syncError,
    };
  }, scopedStorageKey)).toEqual({
    status: 'error',
    attempts: 3,
    error: 'Supabase network is unavailable. Please try again.',
    globalSyncStatus: 'error',
    syncError: 'Supabase network is unavailable. Please try again.',
  });
  const serviceWorkers = await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length);
  expect(serviceWorkers).toBe(0);
});

test('cold-open keeps a version conflict as durable terminal evidence', async ({ page }) => {
  await page.addInitScript(() => {
    window.__disable_supabase_configured = true;
    Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true });
    localStorage.clear();
    localStorage.setItem('boss-japan-tracker', JSON.stringify({
      autoSync: false,
      syncQueue: [{
        id: 'sync_conflict',
        type: 'receipt',
        entityId: 'conflict',
        op: 'update',
        status: 'error',
        attempts: 3,
        error: '40001 version conflict',
        createdAt: 1,
        updatedAt: 1,
      }],
    }));
  });

  await page.goto(`${APP_ORIGIN}/travel-expense/compact/`);
  const restored = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('boss-japan-tracker') || '{}'));
  expect(restored.syncQueue.find((item) => item.entityId === 'conflict').status).toBe('error');
  expect(restored.syncQueue.find((item) => item.entityId === 'conflict').attempts).toBe(3);
});

test('new guide trip retries a legacy-schema insert without RETURNING when SELECT RLS cannot read it', async ({ page }) => {
  const tripPosts = [];
  let insertedTrip = null;
  let listedAfterInsert = false;
  await page.route('https://test-travel-expense.supabase.co/auth/v1/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user: sessionPayload().user }) });
  });
  await page.route('https://test-travel-expense.supabase.co/rest/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const table = url.pathname.split('/').pop();
    const method = route.request().method();
    if (table === 'profiles') {
      await route.fulfill({ status: method === 'POST' ? 201 : 200, contentType: 'application/json', body: JSON.stringify([]) });
      return;
    }
    // RETURNING is unavailable during insert. After the transaction commits
    // the owner can list the new trip. Returning [] here would simulate a
    // revocation whenever the 800ms boot pull happens after the write.
    if (table === 'trips' && method === 'GET' && url.searchParams.get('select') === '*') {
      if (insertedTrip) listedAfterInsert = true;
      await route.fulfill({ json: insertedTrip ? [insertedTrip] : [] });
      return;
    }
    if (table === 'trips' && method === 'POST') {
      const body = route.request().postDataJSON();
      tripPosts.push({ url: route.request().url(), body });
      if (body.country_code || body.theme_key || body.locale || body.weather_region || body.trip_intelligence) {
        await route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({ code: 'PGRST204', message: "Could not find the 'country_code' column of 'trips' in the schema cache" }),
        });
        return;
      }
      if (url.searchParams.get('select') === '*') {
        await route.fulfill({
          status: 403,
          contentType: 'application/json',
          body: JSON.stringify({ code: '42501', message: 'new row violates row-level security policy' }),
        });
        return;
      }
      insertedTrip = body;
      await route.fulfill({ status: 201, body: '' });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });

  await page.addInitScript((session) => {
    localStorage.clear();
    indexedDB.deleteDatabase('travel-expense-react');
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 31_536_000_000 }));
    localStorage.setItem('travel-expense:supabase-auth:v1', JSON.stringify(session));
  }, sessionPayload());

  await page.goto(`${APP_ORIGIN}/travel-expense/compact/`);
  await expect(page.getByText('旅伴與分帳比例')).toBeVisible();
  await page.getByRole('button', { name: /手動輸入旅行細節/ }).click();
  await page.getByLabel('旅行名稱').fill('Legacy schema trip');
  await page.getByLabel('目的地國家/城市').fill('Seoul Korea');
  await page.getByRole('button', { name: /建立並進入 App/ }).click();

  await expect.poll(async () => page.evaluate((key) => {
    const state = JSON.parse(localStorage.getItem(key) || '{}');
    return {
      trip: state.trips?.[0] && { name: state.trips[0].name, supabaseId: state.trips[0].supabaseId },
      queuedTrips: (state.syncQueue || []).filter((item) => item.type === 'trip'),
      syncError: state.syncError,
    };
  }, scopedStorageKey)).toEqual({
    trip: expect.objectContaining({ name: 'Legacy schema trip', supabaseId: expect.any(String) }),
    queuedTrips: [],
    syncError: '',
  });
  expect(tripPosts).toHaveLength(2);
  expect(tripPosts[0].body).toEqual(expect.objectContaining({ country_code: expect.any(String) }));
  expect(new URL(tripPosts[1].url).searchParams.get('select')).toBeNull();
  await page.getByRole('navigation', { name: '主要分頁', exact: true }).getByRole('button', { name: '紀錄', exact: true }).click();
  const refresh = page.getByRole('button', { name: '重新同步', exact: true });
  await refresh.click();
  await expect.poll(() => listedAfterInsert).toBe(true);
  await expect(refresh).toBeEnabled();
  await expect.poll(() => page.evaluate(key => {
    const state = JSON.parse(localStorage.getItem(key) || '{}');
    return {
      ids: state.trips?.map(trip => trip.supabaseId),
      removed: state.syncPurgedTripCount || 0,
      refreshing: state.globalSyncStatus === 'pulling',
    };
  }, scopedStorageKey)).toEqual({ ids: [insertedTrip.id], removed: 0, refreshing: false });
  expect(tripPosts).toHaveLength(2);
  await expect(page.getByRole('button', { name: /同步失敗/ })).toHaveCount(0);
});

test('authoritative empty pull backfills a local-only owner trip once and auto-syncs it', async ({ page }) => {
  const tripPosts = [];
  let insertedTrip = null;
  await page.route('https://test-travel-expense.supabase.co/auth/v1/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user: sessionPayload().user }) });
  });
  await page.route('https://test-travel-expense.supabase.co/rest/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const table = url.pathname.split('/').pop();
    const method = route.request().method();
    if (table === 'profiles') {
      await route.fulfill({ status: method === 'POST' ? 201 : 200, contentType: 'application/json', body: JSON.stringify([]) });
      return;
    }
    if (table === 'trips' && method === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(insertedTrip ? [insertedTrip] : []) });
      return;
    }
    if (table === 'trips' && method === 'POST') {
      const body = route.request().postDataJSON();
      tripPosts.push({ url: route.request().url(), body });
      if (body.country_code || body.theme_key || body.locale || body.weather_region || body.trip_intelligence) {
        await route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({ code: 'PGRST204', message: "Could not find the 'country_code' column of 'trips' in the schema cache" }),
        });
        return;
      }
      if (url.searchParams.get('select') === '*') {
        await route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ code: '42501', message: 'new row violates row-level security policy' }) });
        return;
      }
      insertedTrip = body;
      await route.fulfill({ status: 201, body: '' });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });

  await page.addInitScript(({ session, key }) => {
    const now = Date.now();
    localStorage.clear();
    indexedDB.deleteDatabase('travel-expense-react');
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: now + 31_536_000_000 }));
    localStorage.setItem('travel-expense:supabase-auth:v1', JSON.stringify(session));
    localStorage.setItem(key, JSON.stringify({
      autoSync: true,
      activeTripId: 'trip_local_recovery',
      trips: [{
        id: 'trip_local_recovery',
        name: 'Recovered local trip',
        destinationSummary: 'Seoul Korea',
        startDate: '2026-08-01',
        endDate: '2026-08-03',
        homeCurrency: 'HKD',
        currencies: ['HKD', 'KRW'],
        timezones: ['Asia/Seoul'],
        version: 1,
        active: true,
        itinerary: [],
        createdAt: now,
        updatedAt: now,
      }],
      receipts: [],
      syncQueue: [],
    }));
  }, { session: sessionPayload(), key: scopedStorageKey });

  await page.goto(`${APP_ORIGIN}/travel-expense/compact/`);
  await expect.poll(async () => page.evaluate((key) => {
    const state = JSON.parse(localStorage.getItem(key) || '{}');
    const trip = state.trips?.find((entry) => entry.id === 'trip_local_recovery');
    return {
      supabaseId: trip?.supabaseId,
      queuedTrips: (state.syncQueue || []).filter((item) => item.type === 'trip').length,
      syncError: state.syncError,
    };
  }, scopedStorageKey), { timeout: 15_000 }).toEqual({ supabaseId: expect.any(String), queuedTrips: 0, syncError: '' });
  expect(tripPosts).toHaveLength(2);

  await page.reload();
  await page.waitForTimeout(1_500);
  const afterReload = await page.evaluate((key) => {
    const state = JSON.parse(localStorage.getItem(key) || '{}');
    return (state.syncQueue || []).filter((item) => item.type === 'trip').length;
  }, scopedStorageKey);
  expect(afterReload).toBe(0);
  expect(tripPosts).toHaveLength(2);
  await expect(page.getByRole('button', { name: /同步失敗/ })).toHaveCount(0);
});

test('stale deployment is detected without a service worker and takes priority over sync errors', async ({ page }) => {
  await page.route('**/*__compact_deploy_check*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><html><head><script type="module" src="/assets/index-next.js"></script></head><body></body></html>',
    });
  });
  await page.route('https://test-travel-expense.supabase.co/auth/v1/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user: sessionPayload().user }) });
  });
  await page.route('https://test-travel-expense.supabase.co/rest/v1/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });

  await page.addInitScript(({ session, key }) => {
    const now = Date.now();
    localStorage.clear();
    indexedDB.deleteDatabase('travel-expense-react');
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: now + 31_536_000_000 }));
    localStorage.setItem('travel-expense:supabase-auth:v1', JSON.stringify(session));
    localStorage.setItem(key, JSON.stringify({
      autoSync: false,
      activeTripId: 'trip_stale_deployment',
      trips: [{
        id: 'trip_stale_deployment',
        name: 'Stale deployment trip',
        destinationSummary: 'Tokyo',
        startDate: '2026-08-01',
        endDate: '2026-08-03',
        homeCurrency: 'HKD',
        currencies: ['HKD', 'JPY'],
        timezones: ['Asia/Tokyo'],
        version: 1,
        active: true,
        itinerary: [],
        createdAt: now,
        updatedAt: now,
      }],
      receipts: [],
      globalSyncStatus: 'error',
      syncError: 'legacy stale runtime failure',
      syncQueue: [{
        id: 'sync_stale_deployment',
        type: 'trip',
        entityId: 'trip_stale_deployment',
        op: 'upsert',
        status: 'error',
        attempts: 3,
        error: 'legacy stale runtime failure',
        createdAt: now - 1_000,
        updatedAt: now - 1_000,
      }],
    }));
  }, { session: sessionPayload(), key: scopedStorageKey });

  await page.goto(`${APP_ORIGIN}/travel-expense/compact/`);
  await expect(page.getByText('發現新版本')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(/有資料同步失敗/)).toHaveCount(0);
  const serviceWorkers = await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length);
  expect(serviceWorkers).toBe(0);
});

test('successful stale trip push retains newer local content and applies the Supabase identity', async ({ page }) => {
  const tripPosts = [];
  await page.route('https://test-travel-expense.supabase.co/auth/v1/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user: sessionPayload().user }) });
  });
  await page.route('https://test-travel-expense.supabase.co/rest/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const table = url.pathname.split('/').pop();
    const method = route.request().method();
    if (table === 'profiles') {
      await route.fulfill({ status: method === 'POST' ? 201 : 200, contentType: 'application/json', body: JSON.stringify([]) });
      return;
    }
    if (table === 'trips' && method === 'POST') {
      const body = route.request().postDataJSON();
      tripPosts.push(body);
      if (body.country_code || body.theme_key || body.locale || body.weather_region || body.trip_intelligence) {
        await route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({ code: 'PGRST204', message: "Could not find the 'country_code' column of 'trips' in the schema cache" }),
        });
        return;
      }
      await route.fulfill({ status: 201, body: '' });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });

  await page.addInitScript(({ session, key }) => {
    const now = Date.now();
    localStorage.clear();
    indexedDB.deleteDatabase('travel-expense-react');
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: now + 31_536_000_000 }));
    localStorage.setItem('travel-expense:supabase-auth:v1', JSON.stringify(session));
    localStorage.setItem(key, JSON.stringify({
      autoSync: true,
      activeTripId: 'trip_stale_identity',
      trips: [{
        id: 'trip_stale_identity',
        name: 'Newer local name',
        destinationSummary: 'Osaka',
        startDate: '2026-09-01',
        endDate: '2026-09-03',
        homeCurrency: 'HKD',
        currencies: ['HKD', 'JPY'],
        timezones: ['Asia/Tokyo'],
        version: 1,
        active: true,
        itinerary: [],
        createdAt: now - 20_000,
        updatedAt: now,
      }],
      receipts: [],
      syncQueue: [{
        id: 'sync_stale_identity',
        type: 'trip',
        entityId: 'trip_stale_identity',
        op: 'upsert',
        status: 'queued',
        attempts: 0,
        createdAt: now - 10_000,
        updatedAt: now - 10_000,
        payload: { sourceId: 'trip_stale_identity', updatedAt: now - 10_000 },
      }],
    }));
  }, { session: sessionPayload(), key: scopedStorageKey });

  await page.goto(`${APP_ORIGIN}/travel-expense/compact/`);
  await expect.poll(async () => page.evaluate((key) => {
    const state = JSON.parse(localStorage.getItem(key) || '{}');
    const trip = state.trips?.find((entry) => entry.id === 'trip_stale_identity');
    return {
      name: trip?.name,
      supabaseId: trip?.supabaseId,
      queuedTrips: (state.syncQueue || []).filter((item) => item.type === 'trip').length,
    };
  }, scopedStorageKey), { timeout: 15_000 }).toEqual({
    name: 'Newer local name',
    supabaseId: expect.any(String),
    queuedTrips: 0,
  });
  expect(tripPosts).toHaveLength(2);
});

for (const conflict of [false, true]) test(conflict
  ? '40001 followed by a newer pull retains the receipt draft until explicit resolution'
  : 'successful stale receipt push retains newer local content and applies the Supabase identity', async ({ page }) => {
  const tripUuid = '33333333-3333-4333-8333-333333333333';
  let receiptWrites = 0, receiptReads = 0;
  const receiptUuid = '55555555-5555-4555-8555-555555555555';
  const now = Date.now();
  const serverTrip = {
    id: tripUuid,
    owner_id: userId,
    name: 'Receipt identity trip',
    destination_summary: 'Tokyo',
    start_date: '2026-08-01',
    end_date: '2026-08-03',
    home_currency: 'HKD',
    trip_currency: 'JPY',
    timezones: ['Asia/Tokyo'],
    budget_amount: null,
    budget_currency: 'HKD',
    active: false,
    legacy_source_id: 'trip_receipt_identity',
    itinerary: [],
    app_metadata: { localTripId: 'trip_receipt_identity' },
    version: 1,
    itinerary_version: 1,
    archived: false,
    notion_page_id: null,
    notion_database_id: null,
    created_at: new Date(now - 20_000).toISOString(),
    updated_at: new Date(now - 10_000).toISOString(),
  };
  const serverReceipt = {
    id: receiptUuid,
    trip_id: tripUuid,
    owner_id: userId,
    store: 'Queued older store',
    record_date: '2026-08-01',
    record_time: null,
    category: 'other',
    record_kind: 'expense',
    payment_method: 'cash',
    amount: 300,
    currency: 'JPY',
    home_amount: null,
    home_currency: 'HKD',
    original_amount: null,
    original_currency: null,
    exchange_rate: null,
    items_text: '',
    note: '',
    address: '',
    booking_ref: '',
    source_id: 'receipt_identity',
    status: 'confirmed',
    confidence: null,
    map_url: null,
    visibility: 'trip',
    split_mode: 'shared',
    split_type: null,
    splits: null,
    payers: null,
    person_id: null,
    beneficiary_id: null,
    notion_page_id: null,
    notion_database_id: null,
    version: 1,
    sync_revision: 1,
    created_at: new Date(now - 20_000).toISOString(),
    updated_at: new Date(now - 10_000).toISOString(),
    deleted_at: null,
  };

  await page.route('https://test-travel-expense.supabase.co/auth/v1/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user: sessionPayload().user }) });
  });
  await page.route('https://test-travel-expense.supabase.co/rest/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const table = url.pathname.split('/').pop();
    const method = route.request().method();
    if (table === 'upsert_shared_trip_receipt' && method === 'POST') {
      receiptWrites++;
      if (conflict) {
        await route.fulfill({ status: 409, json: { code: '40001', message: 'Concurrent update' } });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(serverReceipt) });
      return;
    }
    if (conflict && table === 'receipts' && method === 'GET') {
      receiptReads++;
      await route.fulfill({ json: [{ ...serverReceipt, version: 7, store: 'Different device', updated_at: new Date(now + 10_000).toISOString() }] });
      return;
    }
    if (table === 'trips' && method === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([serverTrip]) });
      return;
    }
    if (table === 'profiles') {
      await route.fulfill({ status: method === 'POST' ? 201 : 200, contentType: 'application/json', body: JSON.stringify([]) });
      return;
    }
    await route.fulfill({ status: method === 'POST' ? 201 : 200, contentType: 'application/json', body: JSON.stringify([]) });
  });

  await page.addInitScript(({ session, key, now, tripUuid }) => {
    localStorage.clear();
    indexedDB.deleteDatabase('travel-expense-react');
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: now + 31_536_000_000 }));
    localStorage.setItem('travel-expense:supabase-auth:v1', JSON.stringify(session));
    localStorage.setItem(key, JSON.stringify({
      autoSync: true,
      activeTripId: 'trip_receipt_identity',
      trips: [{
        id: 'trip_receipt_identity', supabaseId: tripUuid, name: 'Receipt identity trip', destinationSummary: 'Tokyo',
        startDate: '2026-08-01', endDate: '2026-08-03', homeCurrency: 'HKD', currencies: ['HKD', 'JPY'],
        timezones: ['Asia/Tokyo'], version: 1, active: true, itinerary: [], createdAt: now - 20_000, updatedAt: now,
      }],
      receipts: [{
        id: 'receipt_identity', sourceId: 'receipt_identity', tripId: 'trip_receipt_identity', store: 'Newer local store',
        total: 300, date: '2026-08-01', category: 'other', payment: 'cash', currency: 'JPY',
        createdAt: now - 20_000, updatedAt: now,
      }],
      syncQueue: [{
        id: 'sync_receipt_identity', type: 'receipt', entityId: 'receipt_identity', op: 'update', status: 'queued', attempts: 0,
        createdAt: now - 10_000, updatedAt: now - 10_000,
        payload: { tripId: 'trip_receipt_identity', sourceId: 'receipt_identity', updatedAt: now - 10_000 },
      }],
    }));
  }, { session: sessionPayload(), key: scopedStorageKey, now, tripUuid });

  await page.goto(`${APP_ORIGIN}/travel-expense/compact/`);
  if (conflict) {
    await expect.poll(() => page.evaluate((key) => {
      const state = JSON.parse(localStorage.getItem(key) || '{}');
      const receipt = state.receipts?.find((entry) => entry.id === 'receipt_identity');
      const item = state.syncQueue?.find((entry) => entry.entityId === 'receipt_identity');
      return [receipt?.store, receipt?.version, receipt?.supabaseId, item?.status, item?.payload?.conflictVersion];
    }, scopedStorageKey)).toEqual(['Newer local store', 1, receiptUuid, 'error', 7]);
    const banner = page.locator('.sync-problem-notice');
    await expect(banner).toContainText('版本有衝突');
    const reads = receiptReads;
    await banner.getByRole('button', {name:'手動重試'}).click();
    await expect.poll(() => receiptReads).toBeGreaterThan(reads);
    await expect(banner).toContainText('版本有衝突');
    expect(receiptWrites).toBe(1);
    const failed = await page.evaluate(key => JSON.parse(localStorage.getItem(key)).syncQueue.find(item => item.entityId === 'receipt_identity'), scopedStorageKey);
    expect([failed.status, failed.attempts, failed.payload.conflictVersion]).toEqual(['error', 1, 7]);
    return;
  }
  await expect.poll(async () => page.evaluate((key) => {
    const state = JSON.parse(localStorage.getItem(key) || '{}');
    const receipt = state.receipts?.find((entry) => entry.id === 'receipt_identity');
    return {
      store: receipt?.store,
      supabaseId: receipt?.supabaseId,
      queuedReceipts: (state.syncQueue || []).filter((item) => item.type === 'receipt' && item.entityId === 'receipt_identity').length,
    };
  }, scopedStorageKey), { timeout: 15_000 }).toEqual({
    store: 'Newer local store',
    supabaseId: receiptUuid,
    queuedReceipts: 0,
  });
});

test('re-homed trip keeps its stable local id and receipt links', async ({ page }) => {
  const receiptUuid = '66666666-6666-4666-8666-666666666666';
  const now = Date.now();
  let rehomedRow = null;

  await page.route('https://test-travel-expense.supabase.co/auth/v1/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user: sessionPayload().user }) });
  });
  await page.route('https://test-travel-expense.supabase.co/rest/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const table = url.pathname.split('/').pop();
    const method = route.request().method();
    const single = String(route.request().headers().accept || '').includes('pgrst.object');
    if (table === 'profiles') {
      await route.fulfill({ status: method === 'POST' ? 201 : 200, contentType: 'application/json', body: JSON.stringify([]) });
      return;
    }
    if (table === 'trips' && method === 'GET') {
      const select = url.searchParams.get('select') || '';
      const value = select === 'id' || !rehomedRow ? null : rehomedRow;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(single ? value : value ? [value] : []),
      });
      return;
    }
    if (table === 'trips' && method === 'POST') {
      const body = route.request().postDataJSON();
      if (!String(body.legacy_source_id || '').includes('__u_')) {
        await route.fulfill({
          status: 403,
          contentType: 'application/json',
          body: JSON.stringify({ code: '42501', message: 'new row violates row-level security policy' }),
        });
        return;
      }
      rehomedRow = body;
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify(single ? body : [body]) });
      return;
    }
    await route.fulfill({ status: method === 'POST' ? 201 : 200, contentType: 'application/json', body: JSON.stringify([]) });
  });

  await page.addInitScript(({ session, key, now, receiptUuid }) => {
    localStorage.clear();
    indexedDB.deleteDatabase('travel-expense-react');
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: now + 31_536_000_000 }));
    localStorage.setItem('travel-expense:supabase-auth:v1', JSON.stringify(session));
    localStorage.setItem(key, JSON.stringify({
      autoSync: true,
      activeTripId: 'trip_rehome',
      trips: [{
        id: 'trip_rehome', name: 'Re-home trip', destinationSummary: 'Seoul', startDate: '2026-08-01', endDate: '2026-08-03',
        homeCurrency: 'HKD', currencies: ['HKD', 'KRW'], timezones: ['Asia/Seoul'], version: 1, active: true,
        itinerary: [], createdAt: now - 20_000, updatedAt: now,
      }],
      receipts: [{
        id: 'linked_receipt', supabaseId: receiptUuid, sourceId: 'linked_receipt', tripId: 'trip_rehome', store: 'Linked receipt',
        total: 100, date: '2026-08-01', category: 'other', payment: 'cash', createdAt: now, updatedAt: now,
      }],
      syncQueue: [{
        id: 'sync_trip_rehome', type: 'trip', entityId: 'trip_rehome', op: 'upsert', status: 'queued', attempts: 0,
        createdAt: now, updatedAt: now, payload: { sourceId: 'trip_rehome', updatedAt: now },
      }],
    }));
  }, { session: sessionPayload(), key: scopedStorageKey, now, receiptUuid });

  await page.goto(`${APP_ORIGIN}/travel-expense/compact/`);
  await expect.poll(async () => page.evaluate((key) => {
    const state = JSON.parse(localStorage.getItem(key) || '{}');
    const trip = state.trips?.find((entry) => entry.supabaseId);
    const receipt = state.receipts?.find((entry) => entry.id === 'linked_receipt');
    return {
      rehomed: !!trip?.supabaseId,
      tripId: trip?.id,
      activeTripId: state.activeTripId,
      receiptTripId: receipt?.tripId,
      queuedTrips: (state.syncQueue || []).filter((item) => item.type === 'trip').length,
    };
  }, scopedStorageKey), { timeout: 15_000 }).toEqual({
    rehomed: true,
    tripId: 'trip_rehome',
    activeTripId: 'trip_rehome',
    receiptTripId: 'trip_rehome',
    queuedTrips: 0,
  });
  expect(rehomedRow?.legacy_source_id).toMatch(/^trip_rehome__u_/);
  expect(rehomedRow?.app_metadata?.localTripId).toBe('trip_rehome');
});

test('photo upload abort becomes terminal after three retries', async ({ page }) => {
  const tripUuid = '11111111-1111-4111-8111-111111111111';
  const receiptUuid = '22222222-2222-4222-8222-222222222222';
  let uploadAttempts = 0;
  let receiptWrites = 0;
  let storedPhoto;
  let manualUploadInFlight = false;
  let pullOverlappedManualUpload = false;
  const now = Date.now();
  const serverTrip = {
    id: tripUuid,
    owner_id: userId,
    name: 'Upload retry trip',
    destination_summary: 'Tokyo',
    start_date: '2026-08-01',
    end_date: '2026-08-03',
    home_currency: 'HKD',
    trip_currency: 'JPY',
    timezones: ['Asia/Tokyo'],
    budget_amount: null,
    budget_currency: 'HKD',
    active: true,
    legacy_source_id: 'trip_upload',
    itinerary: [],
    app_metadata: {},
    version: 1,
    itinerary_version: 1,
    archived: false,
    notion_page_id: null,
    notion_database_id: null,
    created_at: new Date(now).toISOString(),
    updated_at: new Date(now).toISOString(),
  };
  const serverReceipt = {
    id: receiptUuid,
    trip_id: tripUuid,
    owner_id: userId,
    store: 'Photo retry',
    record_date: '2026-08-01',
    record_time: null,
    category: 'other',
    record_kind: 'expense',
    payment_method: 'cash',
    amount: 200,
    currency: 'JPY',
    home_amount: null,
    home_currency: 'HKD',
    original_amount: null,
    original_currency: null,
    exchange_rate: null,
    items_text: '',
    note: '',
    address: '',
    booking_ref: '',
    source_id: 'upload-cut',
    status: 'confirmed',
    confidence: null,
    map_url: null,
    visibility: 'trip',
    split_mode: 'shared',
    split_type: null,
    splits: null,
    payers: null,
    person_id: null,
    beneficiary_id: null,
    notion_page_id: null,
    notion_database_id: null,
    version: 1,
    sync_revision: 1,
    created_at: new Date(now).toISOString(),
    updated_at: new Date(now).toISOString(),
    deleted_at: null,
  };

  await page.route('https://test-travel-expense.supabase.co/auth/v1/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user: sessionPayload().user }) });
  });
  await page.route('https://test-travel-expense.supabase.co/storage/v1/object/**', async (route) => {
    uploadAttempts += 1;
    if (uploadAttempts <= 3) {
      await route.abort('internetdisconnected');
      return;
    }
    manualUploadInFlight = true;
    await new Promise((resolve) => setTimeout(resolve, 400));
    manualUploadInFlight = false;
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ Key: new URL(route.request().url()).pathname.slice('/storage/v1/object/'.length) }) });
  });
  await page.route('https://test-travel-expense.supabase.co/storage/v1/object/sign/**', async (route) => {
    const paths = route.request().postDataJSON()?.paths;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(paths
        ? paths.map((path) => ({ path, signedURL: '/object/sign/receipt-photos/' + path + '?token=test' }))
        : { signedURL: '/object/sign/receipt-photos/upload-cut.jpg?token=test' }),
    });
  });
  await page.route('https://test-travel-expense.supabase.co/rest/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const table = url.pathname.split('/').pop();
    const method = route.request().method();
    if (method === 'GET' && manualUploadInFlight) pullOverlappedManualUpload = true;
    const single = String(route.request().headers().accept || '').includes('pgrst.object');
    const body = route.request().postDataJSON?.() || {};
    const response = (value) => JSON.stringify(single ? value : [value]);
    if (table === 'upsert_shared_trip_receipt' && method === 'POST') {
      // The real RPC advances updated_at and version on every accepted edit.
      receiptWrites++;
      serverReceipt.updated_at = new Date(now + receiptWrites * 1000).toISOString();
      serverReceipt.version++;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(serverReceipt),
      });
      return;
    }
    if (table === 'trips' && method === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([serverTrip]) });
      return;
    }
    if (table === 'receipts' && method === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([serverReceipt]) });
      return;
    }
    if (table === 'receipt_photos' && method === 'POST') {
      storedPhoto = { ...body, id: receiptUuid, updated_at: new Date().toISOString() };
      await route.fulfill({ status: 201, json: [storedPhoto] });
      return;
    }
    if (table === 'receipt_photos' && method === 'GET') {
      await route.fulfill({ json: storedPhoto ? [storedPhoto] : [] });
      return;
    }
    if (table === 'profiles' && method === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: response({ app_settings: {} }) });
      return;
    }
    if (table === 'app_usage_events' && method === 'POST') {
      await route.fulfill({ status: 201, contentType: 'application/json', body: '[]' });
      return;
    }
    if (method === 'POST') {
      await route.fulfill({ status: 201, contentType: 'application/json', body: response(body) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: single ? 'null' : '[]' });
  });

  await page.addInitScript(({ session, key, now, tripUuid, receiptUuid }) => {
    localStorage.clear();
    indexedDB.deleteDatabase('travel-expense-react');
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: now + 31_536_000_000 }));
    localStorage.setItem('travel-expense:supabase-auth:v1', JSON.stringify(session));
    localStorage.setItem(key, JSON.stringify({
      autoSync: true,
      activeTripId: 'trip_upload',
      trips: [{
        id: 'trip_upload',
        supabaseId: tripUuid,
        name: 'Upload retry trip',
        destinationSummary: 'Tokyo',
        startDate: '2026-08-01',
        endDate: '2026-08-03',
        homeCurrency: 'HKD',
        currencies: ['HKD', 'JPY'],
        timezones: ['Asia/Tokyo'],
        version: 1,
        active: true,
        itinerary: [],
        createdAt: now,
        updatedAt: now,
      }],
      receipts: [{
        id: 'upload-cut',
        supabaseId: receiptUuid,
        tripId: 'trip_upload',
        store: 'Photo retry',
        total: 200,
        date: '2026-08-01',
        category: 'other',
        payment: 'cash',
        currency: 'JPY',
        photoThumb: 'data:image/jpeg;base64,/9j/2Q==',
        createdAt: now,
        updatedAt: now,
      }],
      syncQueue: [{
        id: 'sync_upload_cut',
        type: 'receipt',
        entityId: 'upload-cut',
        op: 'update',
        status: 'queued',
        attempts: 0,
        createdAt: now,
        updatedAt: now,
        payload: { supabaseId: receiptUuid, tripId: 'trip_upload', sourceId: 'upload-cut', updatedAt: now },
      }],
    }));
  }, { session: sessionPayload(), key: scopedStorageKey, now, tripUuid, receiptUuid });

  await page.goto(`${APP_ORIGIN}/travel-expense/compact/`);
  await expect.poll(() => uploadAttempts).toBe(1);
  for (const attempt of [2, 3]) {
    // Wait for the prior push/pull cycle to release the online listener's sync guard.
    await page.waitForTimeout(250);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect.poll(() => uploadAttempts).toBe(attempt);
  }
  await expect.poll(async () => page.evaluate((key) => {
    const queue = JSON.parse(localStorage.getItem(key) || '{}').syncQueue || [];
    return queue.filter((item) => item.type === 'receipt' && item.entityId === 'upload-cut')
      .map((item) => ({ status: item.status, attempts: item.attempts, error: item.error }));
  }, scopedStorageKey)).toEqual([
    expect.objectContaining({ status: 'error', attempts: 3, error: expect.any(String) }),
  ]);
  expect(receiptWrites).toBe(1);
  await page.getByRole('button', { name: '手動重試' }).click();
  await expect.poll(() => uploadAttempts).toBe(4);
  await expect.poll(async () => page.evaluate((key) => {
    const state = JSON.parse(localStorage.getItem(key) || '{}');
    const receipt = state.receipts?.find((item) => item.id === 'upload-cut');
    return {
      queue: state.syncQueue?.filter((item) => item.type === 'receipt' && item.entityId === 'upload-cut'),
      photoSynced: receipt?._photoSyncedToSupabase,
      photoAttempts: receipt?._photoSyncAttempts,
    };
  }, scopedStorageKey)).toEqual({ queue: [], photoSynced: true, photoAttempts: 0 });
  expect(pullOverlappedManualUpload).toBe(false);
  expect(receiptWrites).toBe(1);
});

test('purged shared-trip notice names removed trip, allows dismissal, and does not resurrect stale settings.trips', async ({ page }) => {
  const activeUuid = '11111111-1111-4111-8111-111111111111';
  const revokedUuid = '22222222-2222-4222-8222-222222222222';
  const now = Date.now();
  const futureSettingsTs = now + 60_000;

  await page.route('https://test-travel-expense.supabase.co/auth/v1/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user: sessionPayload().user }) });
  });
  await page.route('https://test-travel-expense.supabase.co/rest/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const table = url.pathname.split('/').pop();
    if (table === 'profiles') {
      const accept = route.request().headers()['accept'] || '';
      const row = {
        id: userId,
        display_name: 'Sync Tester',
        home_currency: 'HKD',
        locale: 'zh-HK',
        app_settings: {
          activeTripId: 'trip_revoked',
          settingsUpdatedAt: futureSettingsTs,
          trips: [{
            id: 'trip_revoked',
            supabaseId: revokedUuid,
            name: '已失效共享旅程',
            startDate: '2026-06-01',
            endDate: '2026-06-03',
            homeCurrency: 'HKD',
            currencies: ['HKD', 'JPY'],
            timezones: ['Asia/Tokyo'],
            version: 1,
            itinerary: [],
            createdAt: now,
            updatedAt: now,
          }],
        },
      };
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(accept.includes('vnd.pgrst.object+json') ? row : [row]),
      });
      return;
    }
    if (table === 'trips') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([{
          id: activeUuid,
          owner_id: userId,
          name: '保留雲端旅程',
          destination_summary: 'Tokyo',
          start_date: '2026-08-01',
          end_date: '2026-08-03',
          home_currency: 'HKD',
          trip_currency: 'JPY',
          timezones: ['Asia/Tokyo'],
          budget_amount: 50000,
          budget_currency: 'HKD',
          version: 1,
          itinerary_version: 1,
          itinerary: [],
          app_metadata: { localTripId: 'trip_active' },
          created_at: new Date(now).toISOString(),
          updated_at: new Date(now).toISOString(),
        }]),
      });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });

  await page.addInitScript(({ session, key, now, activeUuid, revokedUuid }) => {
    localStorage.clear();
    indexedDB.deleteDatabase('travel-expense-react');
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 31_536_000_000 }));
    localStorage.setItem('travel-expense:supabase-auth:v1', JSON.stringify(session));
    localStorage.setItem(key, JSON.stringify({
      schemaVersion: 4,
      autoSync: true,
      activeTripId: 'trip_active',
      trips: [
        {
          id: 'trip_active',
          supabaseId: activeUuid,
          name: '保留雲端旅程',
          startDate: '2026-08-01',
          endDate: '2026-08-03',
          homeCurrency: 'HKD',
          currencies: ['HKD', 'JPY'],
          timezones: ['Asia/Tokyo'],
          version: 1,
          active: true,
          itinerary: [],
          createdAt: now,
          updatedAt: now,
        },
        {
          id: 'trip_revoked',
          supabaseId: revokedUuid,
          name: '已失效共享旅程',
          startDate: '2026-06-01',
          endDate: '2026-06-03',
          homeCurrency: 'HKD',
          currencies: ['HKD', 'JPY'],
          timezones: ['Asia/Tokyo'],
          version: 1,
          active: false,
          itinerary: [],
          createdAt: now,
          updatedAt: now,
        },
      ],
      exchangeLotsByTripId: {
        trip_active: { JPY: { rate: 20 } },
        trip_revoked: { JPY: { rate: 25 } },
      },
      storeTranslations: { '已撤權商戶': { t: 'revoked', at: now }, '現有商戶': { t: 'current', at: now } },
      receipts: [
        { id: 'remove', tripId: 'trip_revoked', store: '已撤權商戶', total: 200, date: '2026-06-01' },
        { id: 'retain', tripId: 'trip_active', store: '現有商戶', total: 20, date: '2026-08-01' },
      ],
      syncQueue: [],
    }));
  }, { session: sessionPayload(), key: scopedStorageKey, now, activeUuid, revokedUuid });

  await page.goto(`${APP_ORIGIN}/travel-expense/compact/#dashboard`);
  const notice = page.locator('.purged-trip-notice');
  await expect(notice).toBeVisible();
  await expect.poll(() => page.evaluate(key => {
    const stored = JSON.parse(localStorage.getItem(key));
    return {
      exchange: Object.keys(stored.exchangeLotsByTripId || {}),
      stores: Object.keys(stored.storeTranslations || {}),
      includesRevoked: JSON.stringify(stored).includes('已撤權商戶'),
    };
  }, scopedStorageKey)).toEqual({ exchange: ['trip_active'], stores: ['現有商戶'], includesRevoked: false });
  await expect(notice).toContainText('已失效共享旅程');
  await expect(notice.getByRole('button', { name: '重新同步', exact: true })).toBeVisible();
  await expect(notice.getByRole('button', { name: '管理旅程', exact: true })).toBeVisible();

  await notice.getByRole('button', { name: '知道了', exact: true }).click();
  await expect(notice).toHaveCount(0);

  // Trigger another pull: stale settings.trips must NOT resurrect the revoked trip or re-show the banner.
  await page.getByRole('navigation', { name: '主要分頁', exact: true }).getByRole('button', { name: '紀錄', exact: true }).click();
  await page.getByRole('button', { name: '重新同步', exact: true }).click();
  await page.waitForTimeout(350);
  await expect(notice).toHaveCount(0);
});
