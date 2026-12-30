const { openTab } = require('./helpers/journey-navigation.cjs');
const { test, expect } = require('@playwright/test');
const APP_ORIGIN = process.env.COMPACT_TEST_ORIGIN || 'http://localhost:8903';

test.use({ viewport: { width: 390, height: 844 } });

test.skip(process.env.SUPABASE_MIRROR_SMOKE !== '1', 'Set SUPABASE_MIRROR_SMOKE=1 and start Vite with fake Supabase env for this focused integration smoke.');

const { ownerScenario, probe } = require('../../scripts/notebook-connection-smoke.cjs');
ownerScenario(test, expect, APP_ORIGIN + '/travel-expense/compact/');

const userId = '11111111-1111-4111-8111-111111111111';
const tripUuid = '22222222-2222-4222-8222-222222222222';
const receiptUuid = '33333333-3333-4333-8333-333333333333';

const schema = {
  properties: {
    '店名': { type: 'title' },
    '金額': { type: 'number' },
    '日期': { type: 'date' },
    '類別': { type: 'select' },
    '支付': { type: 'select' },
    '地區': { type: 'rich_text' },
    '品項': { type: 'rich_text' },
    '備註': { type: 'rich_text' },
    '旅伴': { type: 'rich_text' },
    'SourceID': { type: 'rich_text' },
    'HKD': { type: 'number' },
    '⏰ 時間': { type: 'rich_text' },
    '🗺️ 地址': { type: 'rich_text' },
    '🎫 Booking Ref': { type: 'rich_text' },
    'Currency': { type: 'select' },
    'Original Amount': { type: 'number' },
    'Exchange Rate': { type: 'number' },
    'Map URL': { type: 'url' },
    'Object Type': { type: 'select' },
    'TripID': { type: 'rich_text' },
    'Trip Version': { type: 'number' },
    '🔒 類型': { type: 'select' },
    '📷 相片 URL': { type: 'url' },
  },
};

function text(content) {
  return { type: 'rich_text', rich_text: content ? [{ plain_text: content, text: { content } }] : [] };
}

function pageFixture(id, properties) {
  return {
    id,
    object: 'page',
    url: `https://www.notion.so/${id}`,
    created_time: '2026-05-26T00:00:00.000Z',
    last_edited_time: '2026-05-26T00:00:00.000Z',
    archived: false,
    in_trash: false,
    properties,
  };
}

function profileGetBody(url, appSettings) {
  return url.searchParams.get('select') === 'app_settings'
    ? { app_settings: appSettings }
    : [];
}

function cloudTripRow({
  legacySourceId,
  name,
  destination,
  startDate,
  endDate,
  notionDatabaseId = null,
  now = Date.now(),
}) {
  return {
    id: tripUuid,
    owner_id: userId,
    name,
    destination_summary: destination,
    start_date: startDate,
    end_date: endDate,
    home_currency: 'HKD',
    trip_currency: 'JPY',
    timezones: ['Asia/Tokyo'],
    budget_amount: 0,
    budget_currency: 'HKD',
    active: true,
    legacy_source_id: legacySourceId,
    itinerary: [],
    app_metadata: { sourceId: `trip_${legacySourceId}` },
    version: 1,
    archived: false,
    notion_page_id: null,
    notion_database_id: notionDatabaseId,
    created_at: new Date(now).toISOString(),
    updated_at: new Date(now).toISOString(),
  };
}

function cloudReceiptRow({
  id,
  sourceId,
  store,
  total,
  date,
  now = Date.now(),
}) {
  return {
    id,
    trip_id: tripUuid,
    owner_id: userId,
    source_id: sourceId,
    store,
    amount: total,
    original_amount: total,
    currency: 'JPY',
    hkd_amount: total / 20,
    record_date: date,
    category: 'food',
    payment: 'cash',
    record_kind: 'expense',
    version: 1,
    deleted_at: null,
    created_at: new Date(now).toISOString(),
    updated_at: new Date(now).toISOString(),
  };
}

async function setAccordion(page, title, expanded = true) {
  const label = title === 'Credentials & Connection' ? '連線（進階）' : title;
  const button = page.locator('.accordion-summary', { hasText: new RegExp(label) }).first();
  if ((await button.getAttribute('aria-expanded')) !== String(expanded)) await button.click();
  await expect(button).toHaveAttribute('aria-expanded', String(expanded));
}

function historyHeader(page) {
  return page.getByRole('banner', { name: '紀錄中心' });
}

function sessionPayload() {
  return {
    access_token: 'test-access-token',
    refresh_token: 'test-refresh-token',
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    expires_in: 3600,
    token_type: 'bearer',
    user: {
      id: userId,
      aud: 'authenticated',
      role: 'authenticated',
      email: 'mirror@example.com',
      app_metadata: { provider: 'email', providers: ['email'] },
      user_metadata: { email: 'mirror@example.com' },
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
  };
}

test.beforeEach(async ({ page }) => {
  await page.route('**/travel-expense/secrets.local.js', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/javascript', body: 'window.DEV_SECRETS = {};' });
  });
});

test('Supabase public mirror status stays scoped before Personal Notion is connected', async ({ page }) => {
  const notionRequests = [];
  let profileReads = 0;


  await page.route('https://test-travel-expense.supabase.co/auth/v1/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user: sessionPayload().user }) });
  });

  await page.route('https://test-travel-expense.supabase.co/rest/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const table = url.pathname.split('/').pop();
    const method = route.request().method();
    const body = route.request().postDataJSON?.();
    if (table === 'profiles' && method === 'POST') {
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify([{ id: userId }]) });
      return;
    }
    if (table === 'profiles' && method === 'GET') {
      profileReads += 1;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ app_settings: {} }) });
      return;
    }
    if (table === 'profiles' && method === 'PATCH') {
      await route.fulfill({ status: 204, body: '' });
      return;
    }
    if (table === 'trips' && method === 'GET') {
      if (url.searchParams.get('select') === 'id') {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: tripUuid }) });
      } else {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      }
      return;
    }
    if (table === 'trips' && method === 'POST') {
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ ...body, id: tripUuid, owner_id: userId }),
      });
      return;
    }
    if (table === 'receipts' && method === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });

  await page.route('**/notion/request', async (route) => {
    notionRequests.push(route.request().postDataJSON());
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'Notion should not be called before Personal Notion is connected' }) });
  });

  await page.addInitScript(({ userId, session }) => {
    const now = Date.now();
    localStorage.clear();
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 31_536_000_000 }));
    localStorage.setItem('travel-expense:supabase-auth:v1', JSON.stringify(session));
    localStorage.setItem(`boss-japan-tracker:state:supabase:${userId}`, JSON.stringify({
      lastTab: 'settings',
      autoSync: true,
      activeTripId: 'trip_supabase_only',
      notionDb: '3438d94d5f7c81878221fcda6d65d39d',
      personalNotionConnected: false,
      themePreference: 'japan_washi',
      trips: [{
        id: 'trip_supabase_only',
        name: 'Supabase Only Trip',
        destinationSummary: 'Supabase City',
        startDate: '2026-09-01',
        endDate: '2026-09-02',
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
      syncQueue: [],
    }));
  }, { userId, session: sessionPayload() });

  await page.goto(`${APP_ORIGIN}/travel-expense/compact/#settings`);
  await openTab(page, '設定');
  await expect(page.getByRole('banner', {name:'設定控制中心',exact:true})).toBeVisible();
  await setAccordion(page, 'Credentials & Connection');

  const credentials = page.locator('#settings-credentials-panel');
  await expect(page.getByLabel('Database ID', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Notion Sync/ })).toHaveCount(0);
  await expect(credentials).toContainText('未連接');
  await expect(page.locator('[aria-controls="settings-credentials-panel"]')).toContainText('Notion 未連接');
  await expect.poll(() => profileReads).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate((userId) => {
    const state = JSON.parse(localStorage.getItem(`boss-japan-tracker:state:supabase:${userId}`) || '{}');
    return state.themePreference;
  }, userId)).toBe('japan_washi');
  expect(notionRequests).toHaveLength(0);
});

test('Supabase public email intake stays out of the shared Gmail inbox', async ({ page }) => {

  await page.route('https://test-travel-expense.supabase.co/auth/v1/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user: sessionPayload().user }) });
  });

  await page.route('https://test-travel-expense.supabase.co/rest/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const table = url.pathname.split('/').pop();
    const method = route.request().method();
    if (table === 'profiles' && method === 'POST') {
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify([{ id: userId }]) });
      return;
    }
    if (table === 'profiles' && method === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ app_settings: {} }) });
      return;
    }
    if (table === 'trips' && method === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      return;
    }
    if (table === 'receipts' && method === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });

  await page.addInitScript(({ userId, session }) => {
    const now = Date.now();
    localStorage.clear();
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 31_536_000_000 }));
    localStorage.setItem('travel-expense:supabase-auth:v1', JSON.stringify(session));
    localStorage.setItem(`boss-japan-tracker:state:supabase:${userId}`, JSON.stringify({
      lastTab: 'scan',
      autoSync: true,
      activeTripId: 'trip_old_notion',
      notionDb: '3438d94d5f7c81878221fcda6d65d39d',
      personalNotionConnected: false,
      trips: [{
        id: 'trip_old_notion',
        name: 'Old Notion Trip',
        destinationSummary: 'Old City',
        startDate: '2026-08-01',
        endDate: '2026-08-02',
        homeCurrency: 'HKD',
        currencies: ['HKD', 'JPY'],
        timezones: ['Asia/Tokyo'],
        version: 1,
        active: true,
        notionDb: 'old_trip_db',
        itinerary: [],
        createdAt: now,
        updatedAt: now,
      }],
      receipts: [],
      syncQueue: [],
    }));
  }, { userId, session: sessionPayload() });

  await page.goto(`${APP_ORIGIN}/travel-expense/compact/#scan`);
  await expect(page.getByRole('banner', { name: '收據掃描工作室' })).toBeVisible();
  await page.getByRole('button', { name: 'Email' }).click();
  await expect(page.getByText(/不讀取共享信箱/)).toBeVisible();
  await expect(page.getByRole('button', { name: /複製 Gmail/ })).toHaveCount(0);
  await expect(page.getByPlaceholder('貼上預訂確認信')).toBeVisible();
});

test('Supabase Personal Notion connect persists database scope and queues settings', async ({ page }) => {
  const notebook = await probe(page, expect);
  const connectRequests = [];
  const cloudTrip = cloudTripRow({
    legacySourceId: 'trip_personal_connect',
    name: 'Personal Notion Trip',
    destination: 'Personal City',
    startDate: '2026-08-01',
    endDate: '2026-08-02',
  });

  await page.route('https://test-travel-expense.supabase.co/auth/v1/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user: sessionPayload().user }) });
  });

  await page.route('https://test-travel-expense.supabase.co/rest/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const table = url.pathname.split('/').pop();
    const method = route.request().method();
    if (table === 'profiles' && method === 'POST') {
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify([{ id: userId }]) });
      return;
    }
    if (table === 'profiles' && method === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(profileGetBody(url, {})) });
      return;
    }
    if (table === 'trips' && method === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([cloudTrip]) });
      return;
    }
    if (table === 'receipts' && method === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });

  await page.route('**/integrations/notion/connect', async (route) => {
    connectRequests.push({
      supabaseAuth: route.request().headers()['x-supabase-auth'] || '',
      brokerSession: route.request().headers()['x-travel-session'] || '',
      body: route.request().postDataJSON(),
    });
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        status: {
          provider: 'notion',
          status: 'connected',
          databaseId: 'aaaaaaaabbbb4ccc8dddeeeeeeeeeeee',
          updatedAt: Date.now(),
        },
      }),
    });
  });

  await page.addInitScript(({ userId, session }) => {
    const now = Date.now();
    localStorage.clear();
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 31_536_000_000 }));
    localStorage.setItem('travel-expense:supabase-auth:v1', JSON.stringify(session));
    localStorage.setItem(`boss-japan-tracker:state:supabase:${userId}`, JSON.stringify({
      lastTab: 'settings',
      autoSync: false,
      activeTripId: 'trip_personal_connect',
      notionDb: '3438d94d5f7c81878221fcda6d65d39d',
      personalNotionConnected: false,
      trips: [{
        id: 'trip_personal_connect',
        name: 'Personal Notion Trip',
        destinationSummary: 'Personal City',
        startDate: '2026-08-01',
        endDate: '2026-08-02',
        homeCurrency: 'HKD',
        currencies: ['HKD', 'JPY'],
        timezones: ['Asia/Tokyo'],
        version: 1,
        active: true,
        notionDb: 'stale_trip_db',
        supabaseId: '22222222-2222-4222-8222-222222222222',
        itinerary: [],
        createdAt: now,
        updatedAt: now,
      }],
      receipts: [],
      syncQueue: [],
    }));
  }, { userId, session: sessionPayload() });

  await page.goto(`${APP_ORIGIN}/travel-expense/compact/#settings`);
  await expect(page.getByRole('banner', {name:'設定控制中心',exact:true})).toBeVisible();
  await setAccordion(page, 'Credentials & Connection');
  const credentials = page.locator('#settings-credentials-panel');
  await notebook.setup('aaaaaaaabbbb4ccc8dddeeeeeeeeeeee', true, test.info());
  await credentials.getByLabel('Integration secret', { exact: true }).fill('ntn_test_personal_secret');
  await credentials.getByRole('button', { name: '連接', exact: true }).click();
  await expect(page.getByText(/已連接 Notion。自動同步已關閉/)).toBeVisible();

  expect(connectRequests).toHaveLength(1);
  expect(connectRequests[0].supabaseAuth).toBe('Bearer test-access-token');
  expect(connectRequests[0].brokerSession).toBe('');
  expect(connectRequests[0].body.databaseId).toBe('aaaaaaaabbbb4ccc8dddeeeeeeeeeeee');

  await expect.poll(() => page.evaluate((userId) => {
    const state = JSON.parse(localStorage.getItem(`boss-japan-tracker:state:supabase:${userId}`) || '{}');
    const activeTrip = (state.trips || []).find((trip) => trip.id === 'trip_personal_connect');
    return {
      notionDb: state.notionDb,
      personalNotionConnected: state.personalNotionConnected,
      activeTripNotionDb: activeTrip?.notionDb,
      queuedTypes: (state.syncQueue || []).map((item) => `${item.type}:${item.entityId}`).sort(),
    };
  }, userId), { timeout: 10000 }).toEqual({
    notionDb: 'aaaaaaaabbbb4ccc8dddeeeeeeeeeeee',
    personalNotionConnected: true,
    activeTripNotionDb: undefined,
    queuedTypes: ['settings:app-settings'],
  });
  await notebook.finish('aaaaaaaabbbb4ccc8dddeeeeeeeeeeee', userId, test.info());
});

test('Supabase shared-trip owner drains the Personal Notion outbox without a broker password session', async ({ page }) => {
  const receiptUpserts = [];
  const notionRequests = [];
  const profilePatches = [];
  const finishedJobs = [];
  const cloudTrip = cloudTripRow({
    legacySourceId: 'trip_mirror',
    name: 'Mirror Trip',
    destination: 'Mirror City',
    startDate: '2026-08-01',
    endDate: '2026-08-02',
    notionDatabaseId: 'db_mirror',
  });
  const mirroredReceipt = cloudReceiptRow({
    id: receiptUuid,
    sourceId: 'receipt_mirror_source',
    store: 'Mirror Cafe',
    total: 1800,
    date: '2026-08-01',
  });
  let claimed = false;

  await page.route('**/travel-expense/secrets.local.js', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/javascript', body: 'window.DEV_SECRETS = {};' });
  });

  await page.route('https://test-travel-expense.supabase.co/auth/v1/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user: sessionPayload().user }) });
  });

  await page.route('https://test-travel-expense.supabase.co/rest/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const table = url.pathname.split('/').pop();
    const method = route.request().method();
    const body = route.request().postDataJSON?.();

    if (table === 'profiles' && method === 'POST') {
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify([{ id: userId }]) });
      return;
    }
    if (table === 'profiles' && method === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(profileGetBody(url, {})) });
      return;
    }
    if (table === 'profiles' && method === 'PATCH') {
      profilePatches.push(body);
      await route.fulfill({ status: 204, body: '' });
      return;
    }
    if (table === 'trips' && method === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([cloudTrip]) });
      return;
    }
    if (table === 'trips' && method === 'POST') {
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          ...body,
          id: tripUuid,
          owner_id: userId,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }),
      });
      return;
    }
    if (table === 'upsert_shared_trip_receipt' && method === 'POST') {
      receiptUpserts.push(body);
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mirroredReceipt) });
      return;
    }
    if (table === 'receipts' && method === 'GET') {
      if (url.searchParams.get('id') === `eq.${receiptUuid}`) {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mirroredReceipt) });
      } else if (url.searchParams.get('select') === 'id') {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(null) });
      } else {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      }
      return;
    }
    if (table === 'trip_backend_links' && method === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([{ trip_id: tripUuid, sync_mode: 'dual_write', status: 'active', notion_database_ref: 'db_mirror' }]),
      });
      return;
    }
    if (table === 'claim_receipt_sync_jobs' && method === 'POST') {
      const jobs = claimed || !receiptUpserts.length ? [] : [{
        id: 'job_mirror_receipt',
        trip_id: tripUuid,
        receipt_id: receiptUuid,
        operation: 'update',
        payload: { sourceId: 'receipt_mirror_source' },
      }];
      claimed = claimed || jobs.length > 0;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(jobs) });
      return;
    }
    if (table === 'finish_receipt_sync_job' && method === 'POST') {
      finishedJobs.push(route.request().postDataJSON());
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });

  await page.route('**/notion/request', async (route) => {
    const payload = route.request().postDataJSON();
    notionRequests.push({
      supabaseAuth: route.request().headers()['x-supabase-auth'] || '',
      brokerSession: route.request().headers()['x-travel-session'] || '',
      databaseId: payload.databaseId || '',
      method: payload.method || 'GET',
      path: payload.path || '',
      body: JSON.stringify(payload.body || {}),
      afterClaim: claimed,
    });
    const path = String(payload.path || '');
    const method = String(payload.method || 'GET');
    const isMirrorReceiptWrite = path === '/pages'
      && claimed
      && JSON.stringify(payload.body || {}).includes('receipt_mirror_source');
    if (isMirrorReceiptWrite && payload.databaseId !== 'db_mirror') {
      await route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({ ok: false, error: 'Personal Notion request outside registered database' }),
      });
      return;
    }
    let data = { ok: true };
    if (method === 'GET' && /\/databases\//.test(path)) {
      data = schema;
    } else if (method === 'POST' && path.endsWith('/query')) {
      data = { results: [], has_more: false };
    } else if (method === 'POST' && path === '/pages') {
      data = { id: 'notion_page_after_mirror' };
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, data }) });
  });

  await page.addInitScript(({ userId, session }) => {
    const now = Date.now();
    localStorage.clear();
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 31_536_000_000 }));
    localStorage.setItem('travel-expense:supabase-auth:v1', JSON.stringify(session));
    localStorage.setItem(`boss-japan-tracker:state:supabase:${userId}`, JSON.stringify({
      lastTab: 'history',
      autoSync: true,
      activeTripId: 'trip_mirror',
      notionDb: 'db_personal_root',
      personalNotionConnected: true,
      trips: [{
        id: 'trip_mirror',
        name: 'Mirror Trip',
        destinationSummary: 'Mirror City',
        startDate: '2026-08-01',
        endDate: '2026-08-02',
        homeCurrency: 'HKD',
        currencies: ['HKD', 'JPY'],
        timezones: ['Asia/Tokyo'],
        version: 2,
        active: true,
        notionDb: 'db_mirror',
        supabaseId: '22222222-2222-4222-8222-222222222222',
        itinerary: [{ date: '2026-08-01', day: 1, region: 'Mirror City', spots: [] }],
        createdAt: now,
        updatedAt: now,
      }],
      receipts: [{
        id: 'receipt_mirror',
        tripId: 'trip_mirror',
        tripVersion: 2,
        store: 'Mirror Cafe',
        total: 1800,
        date: '2026-08-01',
        category: 'food',
        payment: 'cash',
        sourceId: 'receipt_mirror_source',
        createdAt: now,
        updatedAt: now,
        syncStatus: 'queued',
      }],
      syncQueue: [{
        id: 'sync_mirror_receipt',
        type: 'receipt',
        entityId: 'receipt_mirror',
        op: 'create',
        status: 'queued',
        attempts: 0,
        createdAt: now,
        updatedAt: now,
        payload: { sourceId: 'receipt_mirror_source', updatedAt: now },
      }, {
        id: 'sync_mirror_settings',
        type: 'settings',
        entityId: 'app-settings',
        op: 'upsert',
        status: 'queued',
        attempts: 0,
        createdAt: now + 1,
        updatedAt: now + 1,
        payload: { updatedAt: now + 1 },
      }],
    }));
  }, { userId, session: sessionPayload() });

  await page.goto(`${APP_ORIGIN}/travel-expense/compact/#history`);
  await expect(historyHeader(page)).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));

  await expect.poll(() => receiptUpserts.length, { timeout: 10000 }).toBeGreaterThanOrEqual(1);
  await expect.poll(() => finishedJobs.length, { timeout: 10000 }).toBe(1);
  const mirrorWrites = notionRequests.filter((request) =>
    request.method === 'POST'
    && request.path === '/pages'
    && request.afterClaim
    && request.body.includes('receipt_mirror_source'));
  expect(mirrorWrites.length).toBeGreaterThan(0);
  expect(mirrorWrites.every((request) => request.supabaseAuth === 'Bearer test-access-token')).toBe(true);
  expect(mirrorWrites.every((request) => !request.brokerSession)).toBe(true);
  expect(mirrorWrites.every((request) => request.databaseId === 'db_mirror')).toBe(true);
  expect(finishedJobs[0]).toMatchObject({ p_job_id: 'job_mirror_receipt', p_status: 'succeeded', p_error: null });
  await expect.poll(() => profilePatches.some((patch) => patch?.app_settings?.notionDb === 'db_personal_root'), { timeout: 10000 }).toBe(true);
  expect(profilePatches.every((patch) => patch?.app_settings?.notionDb !== 'db_mirror')).toBe(true);
  expect(receiptUpserts.every((call) => call.p_receipt?.notion_page_id === undefined)).toBe(true);
  expect(receiptUpserts.every((call) => call.p_receipt?.notion_database_id === undefined)).toBe(true);
});

test('Supabase profile settings stay authoritative over stale Notion meta in public mode', async ({ page }) => {
  const now = Date.now();
  let settingsMetaQueries = 0;
  const supabaseTripRow = {
    id: tripUuid,
    owner_id: userId,
    name: 'Supabase Trip',
    destination_summary: 'Supabase City',
    start_date: '2026-08-01',
    end_date: '2026-08-02',
    home_currency: 'HKD',
    trip_currency: 'JPY',
    timezones: ['Asia/Tokyo'],
    budget_amount: 0,
    budget_currency: 'HKD',
    active: true,
    legacy_source_id: 'trip_supabase',
    itinerary: [],
    app_metadata: { sourceId: 'trip_trip_supabase' },
    version: 1,
    archived: false,
    notion_page_id: null,
    notion_database_id: 'db_mirror',
    created_at: new Date(now).toISOString(),
    updated_at: new Date(now).toISOString(),
  };
  const notionMetaPage = pageFixture('notion_meta_settings', {
    '備註': text(JSON.stringify({
      activeTripId: 'notion_foreign_trip',
      trips: [{
        id: 'notion_foreign_trip',
        name: 'Foreign Notion Trip',
        destinationSummary: 'Other Account',
        startDate: '2026-12-01',
        endDate: '2026-12-02',
        homeCurrency: 'HKD',
        currencies: ['HKD', 'JPY'],
        timezones: ['Asia/Tokyo'],
        active: true,
        itinerary: [],
      }],
      settingsUpdatedAt: now + 100_000,
    })),
  });

  await page.route('**/travel-expense/secrets.local.js', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/javascript', body: 'window.DEV_SECRETS = {};' });
  });

  await page.route('https://test-travel-expense.supabase.co/auth/v1/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user: sessionPayload().user }) });
  });

  await page.route('https://test-travel-expense.supabase.co/rest/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const table = url.pathname.split('/').pop();
    const method = route.request().method();
    if (table === 'profiles' && method === 'POST') {
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify([{ id: userId }]) });
      return;
    }
    if (table === 'profiles' && method === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(profileGetBody(url, {
          activeTripId: 'trip_supabase',
          themePreference: 'europe_rail',
          settingsUpdatedAt: now + 1_000,
        })),
      });
      return;
    }
    if (table === 'trips' && method === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([supabaseTripRow]) });
      return;
    }
    if (table === 'receipts' && method === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });

  let denyMirror = true;
  await page.route('**/notion/request', async (route) => {
    if (denyMirror) return route.fulfill({ status: 403, json: { ok: false, error: 'permission denied' } });
    const payload = route.request().postDataJSON();
    const path = String(payload.path || '');
    const method = String(payload.method || 'GET');
    const bodyText = JSON.stringify(payload.body || {});
    let data = { ok: true };
    if (method === 'GET' && /\/databases\//.test(path)) {
      data = schema;
    } else if (method === 'POST' && path.endsWith('/query') && bodyText.includes('__meta_settings__')) {
      settingsMetaQueries += 1;
      data = { results: [notionMetaPage], has_more: false };
    } else if (method === 'GET' && path === '/pages/notion_meta_settings') {
      data = notionMetaPage;
    } else if (method === 'POST' && path.endsWith('/query')) {
      data = { results: [], has_more: false };
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, data }) });
  });

  await page.addInitScript(({ userId, session, now }) => {
    localStorage.clear();
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 31_536_000_000 }));
    localStorage.setItem('travel-expense:supabase-auth:v1', JSON.stringify(session));
    localStorage.setItem(`boss-japan-tracker:state:supabase:${userId}`, JSON.stringify({
      lastTab: 'history',
      autoSync: false,
      activeTripId: 'trip_local',
      notionDb: 'default_db',
      personalNotionConnected: true,
      budget: 765,
      customItinerary: [{ day: 1, date: '2026-08-01', region: 'Local only', spots: [] }],
      themePreference: 'japan_washi',
      settingsUpdatedAt: now,
      trips: [{
        id: 'trip_local',
        name: 'Local Trip',
        destinationSummary: 'Local City',
        startDate: '2026-08-01',
        endDate: '2026-08-02',
        homeCurrency: 'HKD',
        currencies: ['HKD', 'JPY'],
        timezones: ['Asia/Tokyo'],
        version: 1,
        active: true,
        notionDb: 'db_mirror',
        itinerary: [],
        createdAt: now,
        updatedAt: now,
      }],
      receipts: [],
      syncQueue: [],
    }));
  }, { userId, session: sessionPayload(), now });

  await page.goto(`${APP_ORIGIN}/travel-expense/compact/#history`);
  await expect(historyHeader(page)).toBeVisible();
  await page.getByRole('button', { name: '重新同步' }).click();

  await expect.poll(() => page.evaluate((userId) => {
    const state = JSON.parse(localStorage.getItem(`boss-japan-tracker:state:supabase:${userId}`) || '{}');
    return {
      activeTripId: state.activeTripId, themePreference: state.themePreference,
      tripNames: (state.trips || []).map((trip) => trip.name), budget: state.budget, tripName: state.tripName,
      inherited: JSON.stringify(state.customItinerary || []).includes('Local only'),
    };
  }, userId), { timeout: 10000 }).toEqual({
    activeTripId: 'trip_supabase',
    themePreference: 'europe_rail',
    tripNames: ['Local Trip', 'Supabase Trip'],
    budget: 0, tripName: 'Supabase Trip', inherited: false,
  });
  const tripNames = await page.evaluate((userId) => {
    const state = JSON.parse(localStorage.getItem(`boss-japan-tracker:state:supabase:${userId}`) || '{}');
    return (state.trips || []).map((trip) => trip.name);
  }, userId);
  expect(tripNames).not.toContain('Foreign Notion Trip');
  expect(settingsMetaQueries).toBe(0);
  // The primary pull succeeded despite a rejected mirror. Acknowledging is
  // not a retry, and another poll of the same error must not reopen it.
  const notice = page.locator('.sync-problem-notice');
  await expect(notice).toContainText('Notion 副本未同步');
  await notice.getByRole('button', { name: '確認提示' }).click();
  await expect(notice).toHaveCount(0);
  const syncStatus = () => page.evaluate(userId => {
    const snapshot = JSON.parse(localStorage.getItem('boss-japan-tracker:state:supabase:' + userId));
    return [snapshot.globalSyncStatus, !!snapshot.syncNoticeAcknowledged];
  }, userId);
  await expect.poll(syncStatus).toEqual(['error', true]);
  const rejected = page.waitForResponse(res => res.url().endsWith('/notion/request') && res.status() === 403);
  await page.getByRole('button', { name: /同步失敗.*重新同步/ }).first().click();
  await rejected;
  await expect.poll(syncStatus).toEqual(['error', true]);
  await expect(notice).toHaveCount(0);
  denyMirror = false;
  await page.getByRole('button', { name: /同步失敗.*重新同步/ }).first().click();
  await expect.poll(syncStatus).toEqual(['synced', false]);
});

test('Supabase pull ignores stale profile activeTripId that is not in the user trip list', async ({ page }) => {
  const now = Date.now();
  const supabaseTripRow = {
    id: tripUuid,
    owner_id: userId,
    name: 'Valid Supabase Trip',
    destination_summary: 'Valid City',
    start_date: '2026-10-01',
    end_date: '2026-10-03',
    home_currency: 'HKD',
    trip_currency: 'JPY',
    timezones: ['Asia/Tokyo'],
    budget_amount: 0,
    budget_currency: 'HKD',
    active: true,
    legacy_source_id: 'trip_valid_supabase',
    itinerary: [],
    app_metadata: { sourceId: 'trip_trip_valid_supabase' },
    version: 1,
    archived: false,
    notion_page_id: null,
    notion_database_id: null,
    created_at: new Date(now).toISOString(),
    updated_at: new Date(now).toISOString(),
  };

  await page.route('**/travel-expense/secrets.local.js', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/javascript', body: 'window.DEV_SECRETS = {};' });
  });

  await page.route('https://test-travel-expense.supabase.co/auth/v1/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user: sessionPayload().user }) });
  });

  await page.route('https://test-travel-expense.supabase.co/rest/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const table = url.pathname.split('/').pop();
    const method = route.request().method();
    if (table === 'profiles' && method === 'POST') {
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify([{ id: userId }]) });
      return;
    }
    if (table === 'profiles' && method === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(profileGetBody(url, {
          activeTripId: 'foreign_or_deleted_trip',
          itineraryOverrides: { unknown: { name: 'Foreign itinerary' } },
          persons: [{ id: 'foreign-member', name: 'Other trip' }],
          shareRatios: { 'foreign-member': 27 },
          budget: 999,
          tripCurrency: 'EUR',
          themePreference: 'not-a-theme',
          settingsUpdatedAt: now + 10_000,
        })),
      });
      return;
    }
    if (table === 'trips' && method === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([supabaseTripRow]) });
      return;
    }
    if (table === 'trip_accounting_people' && method === 'GET') {
      await route.fulfill({ json: [{ trip_id: tripUuid, person_id: 'cloud-member', name: 'Travel member', share_ratio: 3 }] });
      return;
    }
    if (table === 'receipts' && method === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });

  await page.addInitScript(({ userId, session, now }) => {
    localStorage.clear();
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 31_536_000_000 }));
    localStorage.setItem('travel-expense:supabase-auth:v1', JSON.stringify(session));
    localStorage.setItem(`boss-japan-tracker:state:supabase:${userId}`, JSON.stringify({
      lastTab: 'history',
      autoSync: false,
      activeTripId: 'trip_local',
      themePreference: 'japan_washi',
      budget: 111,
      tripCurrency: 'JPY',
      persons: [{ id: 'p_boss', name: 'Local member', emoji: '', color: '#000' }],
      shareRatios: { p_boss: 1 },
      settingsUpdatedAt: now,
      trips: [{
        id: 'trip_local',
        name: 'Local Trip',
        destinationSummary: 'Local City',
        startDate: '2026-09-01',
        endDate: '2026-09-02',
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
      syncQueue: [],
    }));
  }, { userId, session: sessionPayload(), now });

  await page.goto(`${APP_ORIGIN}/travel-expense/compact/#history`);
  await expect(historyHeader(page)).toBeVisible();
  await page.getByRole('button', { name: '重新同步' }).click();

  await expect.poll(() => page.evaluate((userId) => {
    const state = JSON.parse(localStorage.getItem(`boss-japan-tracker:state:supabase:${userId}`) || '{}');
    return {
      activeTripId: state.activeTripId,
      themePreference: state.themePreference,
      budget: state.budget,
      currency: state.tripCurrency,
      people: state.persons?.map((person) => person.id),
      ratios: state.shareRatios,
      otherMembers: state.peopleByTripId?.trip_valid_supabase?.map((person) => person.name),
      otherRatios: state.shareRatiosByTripId?.trip_valid_supabase,
      overrides: state.itineraryOverrides,
      activeFlags: (state.trips || []).map((trip) => ({ id: trip.id, active: trip.active, archived: !!trip.archived })),
    };
  }, userId), { timeout: 10000 }).toEqual({
    activeTripId: 'trip_local',
    themePreference: 'japan_washi',
    budget: 111,
    currency: 'JPY',
    people: ['p_boss'],
    ratios: { p_boss: 1 },
    otherMembers: ['Travel member'],
    otherRatios: { 'cloud-member': 3 },
    overrides: {},
    activeFlags: [
      { id: 'trip_local', active: true, archived: false },
      { id: 'trip_valid_supabase', active: false, archived: false },
    ],
  });
});

test('Supabase public account without own Notion database does not use shared Notion mirror', async ({ page }) => {
  const receiptUpserts = [];
  const notionRequests = [];
  const cloudTrip = cloudTripRow({
    legacySourceId: 'trip_public_only',
    name: 'Public Only Trip',
    destination: 'Public City',
    startDate: '2026-09-01',
    endDate: '2026-09-02',
  });

  await page.route('**/travel-expense/secrets.local.js', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/javascript', body: 'window.DEV_SECRETS = {};' });
  });

  await page.route('https://test-travel-expense.supabase.co/auth/v1/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user: sessionPayload().user }) });
  });

  await page.route('https://test-travel-expense.supabase.co/rest/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const table = url.pathname.split('/').pop();
    const method = route.request().method();
    const body = route.request().postDataJSON?.();

    if (table === 'profiles' && method === 'POST') {
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify([{ id: userId }]) });
      return;
    }
    if (table === 'profiles' && method === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(profileGetBody(url, {})) });
      return;
    }
    if (table === 'trips' && method === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([cloudTrip]) });
      return;
    }
    if (table === 'trips' && method === 'POST') {
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          ...body,
          id: tripUuid,
          owner_id: userId,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }),
      });
      return;
    }
    if (table === 'upsert_shared_trip_receipt' && method === 'POST') {
      receiptUpserts.push(body);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(cloudReceiptRow({
          id: receiptUuid,
          sourceId: 'receipt_public_source',
          store: 'Public Cafe',
          total: 1200,
          date: '2026-09-01',
        })),
      });
      return;
    }
    if (table === 'receipts' && method === 'GET') {
      if (url.searchParams.get('select') === 'id') {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(null) });
      } else {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      }
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });

  await page.route('**/notion/request', async (route) => {
    notionRequests.push(route.request().postDataJSON());
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'Notion should not be called without a user-scoped DB' }) });
  });

  await page.addInitScript(({ userId, session }) => {
    const now = Date.now();
    localStorage.clear();
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 31_536_000_000 }));
    localStorage.setItem('travel-expense:supabase-auth:v1', JSON.stringify(session));
    localStorage.setItem(`boss-japan-tracker:state:supabase:${userId}`, JSON.stringify({
      lastTab: 'history',
      autoSync: true,
      activeTripId: 'trip_public_only',
      notionDb: '3438d94d5f7c81878221fcda6d65d39d',
      credentialSession: 'public-user-broker-session',
      credentialSessionExpiresAt: now + 60_000,
      trips: [{
        id: 'trip_public_only',
        name: 'Public Only Trip',
        destinationSummary: 'Public City',
        startDate: '2026-09-01',
        endDate: '2026-09-02',
        homeCurrency: 'HKD',
        currencies: ['HKD', 'JPY'],
        timezones: ['Asia/Tokyo'],
        version: 1,
        active: true,
        supabaseId: '22222222-2222-4222-8222-222222222222',
        itinerary: [{ date: '2026-09-01', day: 1, region: 'Public City', spots: [] }],
        createdAt: now,
        updatedAt: now,
      }],
      receipts: [{
        id: 'receipt_public_only',
        tripId: 'trip_public_only',
        tripVersion: 1,
        store: 'Public Cafe',
        total: 1200,
        date: '2026-09-01',
        category: 'food',
        payment: 'cash',
        sourceId: 'receipt_public_source',
        createdAt: now,
        updatedAt: now,
        syncStatus: 'queued',
      }],
      syncQueue: [{
        id: 'sync_public_receipt',
        type: 'receipt',
        entityId: 'receipt_public_only',
        op: 'create',
        status: 'queued',
        attempts: 0,
        createdAt: now,
        updatedAt: now,
        payload: { sourceId: 'receipt_public_source', updatedAt: now },
      }],
    }));
  }, { userId, session: sessionPayload() });

  await page.goto(`${APP_ORIGIN}/travel-expense/compact/#history`);
  await expect(historyHeader(page)).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));

  await expect.poll(() => receiptUpserts.length, { timeout: 10000 }).toBeGreaterThanOrEqual(1);
  await page.waitForTimeout(1500);
  expect(notionRequests).toHaveLength(0);
  expect(receiptUpserts.every((call) => call.p_receipt?.notion_page_id === undefined)).toBe(true);
  expect(receiptUpserts.every((call) => call.p_receipt?.notion_database_id === undefined)).toBe(true);
});
