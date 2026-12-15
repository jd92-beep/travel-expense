const { test, expect } = require('@playwright/test');
const origin = process.env.COMPACT_TEST_ORIGIN || 'http://127.0.0.1:8903';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const stored = page => page.evaluate(() => JSON.parse(localStorage.getItem('boss-japan-tracker')));
test.use({ viewport: { width: 320, height: 640 }, reducedMotion: 'reduce' });

test('Exchange lots: confirm weighted rate, edit from Settings and reuse after switching to live', async ({ page }) => {
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.route('https://open.er-api.com/v6/latest/HKD', route =>
    route.fulfill({ json: { result: 'success', rates: { HKD: 1, JPY: 23 } } }));
  await page.addInitScript(() => {
    window.__disable_supabase_configured = true;
    if (sessionStorage.getItem('exchange-lots-seeded')) return;
    sessionStorage.setItem('exchange-lots-seeded', '1');
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 3600000 }));
    localStorage.setItem('boss-japan-tracker', JSON.stringify({
      autoSync: false, lastTab: 'scan', tripCurrency: 'JPY', rateMode: 'fixed', rate: 20, receipts: [],
      rateTable: { JPY: { currency: 'JPY', perHkd: 20, source: 'manual', fetchedAt: Date.now() } },
    }));
  });
  await page.goto(origin + '/travel-expense/compact/#scan');
  await button(page, '匯率 Exchange Rate').click();
  await button(page, '多筆兌換').click();
  await page.getByLabel('第 1 筆金額（HKD）').fill('1000');
  await page.getByLabel('第 1 筆匯率（1 HKD 兌 JPY）').fill('18');
  await button(page, '新增一筆').click();
  const apply = button(page, '套用平均匯率');
  await expect(apply).toBeDisabled();
  await page.getByLabel('第 2 筆金額（HKD）').fill('3000');
  const rate = page.getByLabel('第 2 筆匯率（1 HKD 兌 JPY）');
  await rate.fill('0');
  await expect(apply).toBeDisabled();
  await rate.fill('20');
  await expect(page.locator('.lot-total')).toContainText('HKD 4,000 ≈ JPY 78,000');
  await expect(page.locator('.lot-total')).toContainText('1 HKD = 19.5 JPY');
  await expect(page.locator('.lot-total')).toContainText('1 JPY ≈ 0.0512820513 HKD');
  expect((await stored(page)).rate).toBe(20);
  expect(await page.locator('.scan-fx-modal').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await apply.click();
  await expect.poll(async () => (await stored(page)).rate).toBe(19.5);
  expect((await stored(page)).rateTable.JPY).toEqual({ currency: 'JPY', perHkd: 19.5, source: 'manual', fetchedAt: expect.any(Number) });
  await page.getByRole('tab', { name: '即時匯率', exact: true }).click();
  await expect.poll(async () => (await stored(page)).rate).toBe(23);
  await button(page, '關閉').click();
  await page.goto(origin + '/travel-expense/compact/#settings');
  await page.reload();
  await page.locator('[aria-controls="settings-exchange-rates-panel"]').click();
  const form = page.locator('.settings-exchange-form');
  await form.getByRole('tab', { name: '固定匯率', exact: true }).click();
  await expect(form.getByLabel('固定匯率（1 HKD = JPY）')).toHaveValue('19.5');
  await button(form, '多筆兌換').click();
  await expect(form.getByLabel('第 1 筆金額（HKD）')).toHaveValue('1000');
  await button(form, '移除第 2 筆').click();
  await button(form, '第 1 筆金額單位 HKD，切換貨幣').click();
  await form.getByLabel('第 1 筆金額（JPY）').fill('1800');
  await form.getByLabel('第 1 筆金額（JPY）').press('Enter');
  await expect(form.locator('.lot-total')).toContainText('HKD 100 ≈ JPY 1,800');
  expect((await stored(page)).rate).toBe(23);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await apply.click();
  await expect.poll(async () => (await stored(page)).rate).toBe(18);
});
