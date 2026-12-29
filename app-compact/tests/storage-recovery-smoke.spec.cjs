const { test, expect } = require('@playwright/test');
const { openTab } = require('./helpers/journey-navigation.cjs');
const origin = process.env.COMPACT_TEST_ORIGIN || 'http://127.0.0.1:8903';
const url = origin + '/travel-expense/compact/#scan';
const key = 'boss-japan-tracker';

test.use({ viewport: { width: 320, height: 720 }, reducedMotion: 'reduce' });

async function setup(page, mode = '') {
  await page.route('**/*', route => new URL(route.request().url()).origin === origin
    ? route.continue() : route.fulfill({ json: {} }));
  await page.addInitScript(({ mode, key }) => {
    window.__disable_supabase_configured = true;
    if (!sessionStorage.getItem('seeded')) {
      sessionStorage.setItem('seeded', '1');
      localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 86400000 }));
      localStorage.setItem(key, JSON.stringify({
        tripName: '復原測試', autoSync: false, rateMode: 'fixed', rate: 20, tripCurrency: 'JPY',
        activeTripId: 'recover', trips: [{ id: 'recover', name: '復原測試', active: true, currencies: ['JPY'],
          startDate: '2026-12-01', endDate: '2026-12-31', itinerary: [], version: 1 }],
        receipts: [{ id: 'kept', tripId: 'recover', store: '出發前', date: '2026-12-01', total: 320, currency: 'JPY' }],
      }));
      window.fault = mode;
    }
    const get = Storage.prototype.getItem;
    const set = Storage.prototype.setItem;
    const put = IDBObjectStore.prototype.put;
    const read = IDBObjectStore.prototype.get;
    window.readOriginal = () => JSON.parse(get.call(localStorage, key));
    window.mirrorWrites = 0;
    Storage.prototype.getItem = function(k) {
      if (key === k && window.fault === 'read') throw new DOMException('fixture', 'SecurityError');
      return get.call(this, k);
    };
    Storage.prototype.setItem = function(k, v) {
      if (key === k) {
        window.mirrorWrites++;
        if (['local', 'both'].includes(window.fault)) throw new DOMException('fixture', 'QuotaExceededError');
      }
      return set.call(this, k, v);
    };
    IDBObjectStore.prototype.put = function(...args) {
      if (this.name === 'state' && args[1] === 'app-state' && ['indexed', 'both'].includes(window.fault))
        throw new DOMException('fixture', 'QuotaExceededError');
      return put.apply(this, args);
    };
    IDBObjectStore.prototype.get = function(k) {
      if (k === 'app-state' && window.fault === 'read') throw new DOMException('fixture', 'SecurityError');
      return read.call(this, k);
    };
  }, { mode, key });
  await page.goto(url);
}

async function record(page, store) {
  await page.getByRole('button', { name: '手動', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '手動記一筆' });
  await editor.getByLabel('店名 / 項目').fill(store);
  await editor.getByLabel('金額', { exact: true }).fill('800');
  await editor.getByRole('button', { name: '儲存', exact: true }).click();
  await expect(editor).toHaveCount(0);
}

test('a failed read never writes empty defaults, and retry recovers without reloading', async ({ page }) => {
  await setup(page, 'read');
  await expect(page.getByRole('alert')).toContainText('未能讀取本機帳本');
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  expect(await page.evaluate(() => window.mirrorWrites)).toBe(0);
  await page.evaluate(() => { window.fault = ''; });
  await page.getByRole('button', { name: '重新讀取' }).click();
  await openTab(page, '紀錄');
  await expect(page.getByText('出發前', { exact: true }).first()).toBeVisible();
});

test('double write failure offers an active trip export, then retries the latest state', async ({ page }, info) => {
  await setup(page, 'both');
  await record(page, '巴士');
  const notice = page.locator('.storage-notice');
  await expect(notice).toContainText('最新改動未能儲存到本機');
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await expect(page.getByText(/資料會繼續保存在本機/)).toHaveCount(0);
  await expect(notice).toBeInViewport();
  await page.screenshot({ path: info.outputPath('save-warning.png') });
  expect(await page.evaluate(() => window.readOriginal().receipts.length)).toBe(1);
  await notice.getByRole('button', { name: '備份此旅程' }).click();
  const backup = page.getByRole('button', { name: '匯出 Backup' });
  await expect(backup).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), backup.click()]);
  const data = JSON.parse(require('node:fs').readFileSync(await download.path(), 'utf8'));
  expect(JSON.stringify(data)).toContain('巴士');
  expect(JSON.stringify(data)).not.toContain('__compactWrite');
  await openTab(page, '記帳');
  await record(page, '車站午餐');
  // Release quota at the retry click itself. An outstanding IndexedDB
  // transaction must not succeed early and remove the control under test.
  const retry = notice.getByRole('button', { name: '重試儲存' });
  await retry.evaluate(button => button.addEventListener('click', () => { window.fault = ''; }, { capture: true, once: true }));
  await retry.click();
  await expect(notice).toHaveCount(0);
  await page.reload();
  await openTab(page, '紀錄');
  await expect(page.locator('.receipt-row')).toHaveCount(3);
  const saved = await page.evaluate(() => window.readOriginal());
  expect(saved.receipts.map(r => r.store).sort()).toEqual(['出發前', '巴士', '車站午餐'].sort());
});

for (const mode of ['local', 'indexed']) {
  test('either surviving mirror retains a new receipt after restart: ' + mode, async ({ page }) => {
    await setup(page, mode);
    await record(page, '早餐');
    await openTab(page, '設定');
    await expect(page.locator('.storage-notice')).toContainText('成功儲存一份副本');
    await page.reload();
    await openTab(page, '紀錄');
    await expect(page.locator('.receipt-row')).toHaveCount(2);
    await expect(page.locator('.receipt-row').filter({ hasText: '早餐' })).toHaveCount(1);
  });
}
