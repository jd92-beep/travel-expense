const { test, expect } = require('@playwright/test');
const { readFile } = require('node:fs/promises');
const origin = process.env.COMPACT_TEST_ORIGIN || 'http://localhost:8903';
const db = '1'.repeat(32);
const preview = page => page.getByRole('button', { name: '備份到 Notion', exact: true });
const sheet = page => page.getByRole('dialog');

async function boot(page, connected, fail = false) {
  const requests = [];
  await page.setViewportSize({ width: 320, height: 720 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === new URL(origin).origin && request.method() === 'GET') return route.continue();
    if (!url.pathname.endsWith('/notion/request')) return route.abort();
    const payload = request.postDataJSON();
    requests.push(payload);
    const { path, method } = payload;
    const reply = data => route.fulfill({ json: { ok: true, data } });
    if (path === '/databases/' + db) return reply({ properties: {
      'Object Type': { type: 'select' }, TripID: { type: 'rich_text' }, SourceID: { type: 'rich_text' },
      Store: { type: 'title' }, Note: { type: 'rich_text' }, 'Updated At': { type: 'date' },
    } });
    if (path.endsWith('/query')) return reply({ results: [], has_more: false });
    if (path === '/pages' && method === 'POST') {
      if (fail) return route.fulfill({ status: 503, json: { ok: false, error: 'synthetic-write-failure' } });
      return reply({ id: 'new-backup' });
    }
    return route.abort();
  });
  await page.addInitScript(({ connected, db }) => {
    window.__disable_supabase_configured = true;
    const now = Date.now();
    const trip = { id: 'here', name: '京都小旅行', homeCurrency: 'HKD', currencies: ['HKD','JPY'],
      startDate: '2026-12-28', endDate: '2026-12-30', active: true, itinerary: [] };
    const row = { id: 'a', tripId: trip.id, date: '2026-12-29', store: 'Cafe', total: 14, currency: 'HKD',
      createdAt: now, category: 'food', payment: 'cash' };
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: now + 86400_000 }));
    if (connected) localStorage.setItem('boss-japan-tracker:credential-session:v1', JSON.stringify({
      credentialSession: 'local-mirror-test', credentialSessionExpiresAt: now + 300_000,
    }));
    localStorage.setItem('boss-japan-tracker', JSON.stringify({
      schemaVersion: 4, lastTab: 'settings', autoSync: false, activeTripId: trip.id, trips: [trip,
        { ...trip, id: 'there', name: 'ForeignTrip', active: false }],
      tripName: trip.name, tripCurrency: 'JPY', globalSyncStatus: 'synced', lastSyncedAt: now,
      notionDb: connected ? db : '', personalNotionConnected: connected,
      storeTranslations: { SecretCafe: { t: 'ConfidentialTranslation', at: now } },
      receipts: [
        { ...row, photoThumb: 'data:image/jpeg;base64,LocalPhoto' },
        { ...row, id: 'b', store: 'SecretCafe', visibility: 'private' },
        { ...row, id: 'c', store: '⏳ NotReviewed' },
        { ...row, id: 'd', store: 'OtherStore', tripId: 'there' },
      ],
    }));
  }, { connected, db });
  await page.goto(origin + '/travel-expense/compact/#settings');
  const button = page.locator('[aria-controls="settings-data-panel"]');
  await expect(button).toBeVisible();
  if (await button.getAttribute('aria-expanded') !== 'true') await button.click();
  await preview(page).click();
  await expect(sheet(page)).toBeVisible();
  return requests;
}

test('Missing connection offers setup and local JSON, with no automatic upload', async ({ page }, info) => {
  const requests = await boot(page, false);
  await expect(sheet(page)).toContainText('未連接資料庫');
  await page.screenshot({ path: info.outputPath('connect.png') });
  await sheet(page).getByRole('button', { name: '前往連線設定' }).click();
  await expect(page.locator('#settings-credentials-panel')).toBeVisible();
  await expect(page.locator('[aria-controls=settings-credentials-panel]')).toBeFocused();
  await preview(page).click();
  const [file] = await Promise.all([page.waitForEvent('download'), sheet(page).getByText('下載本機', { exact: false }).click()]);
  const copy = JSON.parse(await readFile(await file.path(), 'utf8'));
  expect(copy.receipts.map(r => r.store)).toEqual(expect.arrayContaining(['SecretCafe', 'Cafe','⏳ NotReviewed']));
  expect(copy.trips.map(t => t.name)).toEqual(['京都小旅行']);
  expect(requests).toEqual([]);
});

test('Scoped preview, Escape and one deliberate upload never export private or pending records', async ({ page }, info) => {
  const requests = await boot(page, true);
  await expect(sheet(page)).toContainText('京都小旅行');
  await expect(sheet(page)).toContainText('1 筆開支');
  await expect(sheet(page)).toContainText('1 筆私人紀錄 · 1 筆待確認紀錄');
  await expect(sheet(page)).toContainText('個人資料庫');
  expect(await sheet(page).evaluate(d => d.scrollWidth <= d.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath('mirror.png') });
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  await expect(preview(page)).toBeFocused();
  await preview(page).click();
  expect(requests).toEqual([]);
  await sheet(page).getByRole('button', { name: '確認備份' }).click();
  await expect(page.getByText('已備份到 Notion：1 筆紀錄，不含相片。')).toBeVisible();
  const writes = requests.filter(r => r.path === '/pages');
  expect(writes).toHaveLength(1);
  expect(writes[0].databaseId).toBe(db);
  expect(writes[0].body.properties.SourceID.rich_text[0].text.content).toBe('__meta_backup__:here');
  const payload = JSON.parse(writes[0].body.children[0].code.rich_text.map(r => r.text.content).join('')).payload;
  expect(payload.receipts.map(r => r.store)).toEqual(['Cafe']);
  expect(JSON.stringify(requests)).not.toMatch(/ForeignTrip|OtherStore|SecretCafe|NotReviewed|ConfidentialTranslation|LocalPhoto|local-mirror-test/);
});

test('Provider failure stays in the review sheet with a usable fallback', async ({ page }, info) => {
  const requests = await boot(page, true, true);
  await page.setViewportSize({ width: 620, height: 340 });
  const confirm = sheet(page).getByRole('button', { name: '確認備份' });
  await confirm.click();
  await expect(sheet(page).getByRole('alert')).toContainText('未能確認備份成功');
  await expect(confirm).toBeInViewport();
  await expect(sheet(page).getByRole('alert')).toBeInViewport();
  await expect(page.getByText('已備份到 Notion', { exact: false })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('recovery.png') });
  expect(requests.filter(r => r.path === '/pages')).toHaveLength(1);
});
