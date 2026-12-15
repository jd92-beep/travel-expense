const { test, expect } = require('@playwright/test');
const origin = process.env.COMPACT_TEST_ORIGIN || 'http://127.0.0.1:8903';
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const calculator = page => page.getByRole('dialog', { name: '金額計數機', exact: true });
const manual = page => page.getByRole('dialog', { name: '手動記一筆', exact: true });
const receipts = page => page.evaluate(() => JSON.parse(localStorage.getItem('boss-japan-tracker')).receipts);
const confirmResult = page => button(page, '確認填入').click();

test.use({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
test.beforeEach(async ({ page }) => {
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.addInitScript(() => {
    window.__disable_supabase_configured = true;
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 3600000 }));
    localStorage.setItem('boss-japan-tracker', JSON.stringify({
      autoSync: false, lastTab: 'scan', tripCurrency: 'JPY', rateMode: 'fixed', rate: 20, receipts: [],
      rateTable: { JPY: { currency: 'JPY', perHkd: 20, source: 'manual', fetchedAt: Date.now() } },
    }));
  });
  await page.goto(origin + '/travel-expense/compact/#scan');
  await expect(button(page, '手動')).toBeVisible();
});

test('Scan calculator fills a new manual draft; only Save creates a receipt', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await button(page, '金額計數機').click();
  const calc = calculator(page);
  await expect(button(calc, '=')).toBeInViewport({ ratio: 1 });
  await page.keyboard.type('2+3*4');
  await expect(calc.locator('output')).toHaveText('2 + 3 × 4');
  await page.keyboard.type('=');
  await expect(calc.locator('output')).toHaveText('合計');
  await expect(calc.locator('strong')).toHaveText('14');
  await expect(button(calc, '確認填入')).toHaveText('→');
  await expect(button(calc, '確認填入')).toBeInViewport({ ratio: 1 });
  expect(await receipts(page)).toHaveLength(0);
  await confirmResult(page);
  await expect(calc).toHaveCount(0);
  const editor = manual(page);
  await expect(editor.getByLabel('金額', { exact: true })).toHaveValue('14');
  expect(await receipts(page)).toHaveLength(0);
  await editor.getByLabel('店名 / 項目').fill('早餐');
  await button(editor, '儲存').click();
  await expect(editor).toHaveCount(0);
  await expect.poll(() => receipts(page)).toEqual([expect.objectContaining({ store: '早餐', total: 14, originalAmount: 14 })]);
  await button(page, '手動').click();
  await expect(manual(page).getByLabel('金額', { exact: true })).toHaveValue('');
});

test('amount icon continues a grouped amount, replaces on fresh input, and cancels an invalid expression', async ({ page }) => {
  await button(page, '手動').click();
  const editor = manual(page);
  const amount = editor.getByLabel('金額', { exact: true });
  const trigger = button(editor, '金額計數機');
  const calc = calculator(page);
  await amount.fill('1,200');
  await trigger.click();
  await page.keyboard.type('+10%=');
  await expect(page.locator('#receipt-total')).toHaveValue('1,200');
  await confirmResult(page);
  await expect(amount).toHaveValue('1320');
  await trigger.click();
  for (const key of ['2', '.', '5', '×', '3', '=']) await button(calc, key).click();
  await expect(calc.locator('strong')).toHaveText('7.5');
  await confirmResult(page);
  await expect(amount).toHaveValue('7.5');
  await trigger.click();
  await page.keyboard.type('/0=');
  await expect(calc).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(calc).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(amount).toHaveValue('7.5');
  expect(await receipts(page)).toHaveLength(0);
});

test('editing a result cancels confirmation, and Escape discards even a reviewed total', async ({ page }) => {
  await button(page, '手動').click();
  const editor = manual(page);
  const calc = calculator(page);
  await editor.getByLabel('金額', { exact: true }).fill('25');
  await button(editor, '金額計數機').click();
  await page.keyboard.type('2+3=');
  await expect(button(calc, '確認填入')).toBeVisible();
  await page.keyboard.type('*4');
  await expect(button(calc, '=')).toBeVisible();
  await page.keyboard.type('=');
  await expect(calc.locator('strong')).toHaveText('20');
  await page.keyboard.type('6');
  await expect(button(calc, '=')).toBeVisible();
  await page.keyboard.type('=');
  await expect(calc.locator('strong')).toHaveText('6');
  await page.keyboard.press('Escape');
  await expect(editor.getByLabel('金額', { exact: true })).toHaveValue('25');
  expect(await receipts(page)).toHaveLength(0);
});

test('item calculators preserve the typed description, quantity and independent receipt total', async ({ page }) => {
  await button(page, '手動').click();
  const editor = manual(page);
  await editor.getByLabel('金額', { exact: true }).fill('500');
  await editor.getByLabel('新品項', { exact: true }).fill('飯糰 x 2');
  await button(editor, '新品項計數機').click();
  await page.keyboard.type('120*2=');
  await confirmResult(page);
  await button(editor, '新增品項').click();
  await button(editor, '品項 1計數機').click();
  await page.keyboard.type('+10=');
  await confirmResult(page);
  await expect(editor.getByLabel('金額', { exact: true })).toHaveValue('500');
  await button(editor, '儲存').click();
  await expect.poll(async () => (await receipts(page))[0]).toMatchObject({
    total: 500, lineItems: [{ desc: '飯糰', qty: 2, amount: 250 }],
  });
});

test('an invalid result never replaces the draft; Back dismisses just the keypad', async ({ page }) => {
  await button(page, '手動').click();
  const editor = manual(page);
  const amount = editor.getByLabel('金額', { exact: true });
  await amount.fill('25.50');
  await button(editor, '金額計數機').click();
  const calc = calculator(page);
  for (const expression of ['10+', '0-1', '1000000001', '0.001/3']) {
    await button(calc, '清除').click();
    await page.keyboard.type(expression + '=');
    await expect(calc.getByRole('alert')).toBeVisible();
    await expect(button(calc, '確認填入')).toHaveCount(0);
  }
  // Android's shell dispatches a click to the topmost backdrop on Back.
  await page.locator('.modal-backdrop').last().evaluate(el => el.click());
  await expect(amount).toHaveValue('25.50');
  await button(editor, '金額計數機').click();
  await page.keyboard.type('100/3');
  await page.keyboard.press('Enter');
  await expect(button(calc, '確認填入')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(amount).toHaveValue('33.33');
  await button(editor, '金額計數機').click();
  await page.keyboard.type('0==');
  await expect(amount).toHaveValue('0');
  await button(editor, '取消').click();
  expect(await receipts(page)).toHaveLength(0);
});

test('conversion and receipt-rate calculations only update the selected draft', async ({ page }) => {
  await button(page, '匯率 Exchange Rate').click();
  await button(page, '換算金額計數機').click();
  await page.keyboard.type('500*2=');
  await confirmResult(page);
  await expect(page.locator('.scan-fx-result strong')).toHaveText('50 HKD');
  await page.keyboard.press('Escape');
  await button(page, '手動').click();
  const editor = manual(page);
  await editor.getByLabel('金額', { exact: true }).fill('120');
  await editor.getByRole('tab', { name: '鎖定匯率' }).click();
  await button(editor, '鎖定匯率計數機').click();
  await page.keyboard.type('30/0=');
  await expect(page.getByRole('alert')).toBeVisible();
  await page.keyboard.press('Backspace');
  await page.keyboard.type('8=');
  await expect(page.locator('.receipt-rate-input input')).toHaveValue('20');
  await confirmResult(page);
  await expect(editor.getByLabel('鎖定匯率（1 HKD = JPY）')).toHaveValue('3.75');
  await expect(editor.getByLabel('金額', { exact: true })).toHaveValue('120');
  await button(editor, '儲存').click();
  await expect.poll(async () => (await receipts(page))[0]).toMatchObject({ total: 120, hkdAmount: 32, exchangeRate: 3.75 });
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('boss-japan-tracker')).rate)).toBe(20);
});

test('local amount stays exact through display swaps, cents in history match the saved receipt', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 562 });
  for (const trigger of [button(page, '金額計數機'), page.locator('.scan-calc-launch')]) {
    const rect = await trigger.boundingBox();
    const dock = await page.getByLabel('主要分頁').boundingBox();
    expect(rect.y + rect.height).toBeLessThanOrEqual(dock.y);
  }
  await page.locator('.scan-calc-launch').click();
  await expect(button(page.getByRole('dialog', { name: '貨幣計數機' }), '=')).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await button(page, '金額計數機').click();
  const calc = calculator(page);
  await expect(button(calc, '=')).toBeInViewport({ ratio: 1 });
  const screen = calc.locator('.amount-calc-screen');
  const primary = screen.locator('.amount-primary');
  const secondary = screen.locator('.amount-secondary');
  await expect(primary.locator('span')).toHaveText('JPY');
  await expect(screen.getByRole('button')).toHaveCount(1);
  const swap = button(screen, '切換至 HKD 計算');
  await expect(swap).toHaveText('');
  await expect(screen.locator('select')).toHaveCount(0);
  await page.keyboard.type('1.00');
  await expect(primary.locator('strong')).toHaveText('1.00');
  await button(calc, '清除').click();
  await page.keyboard.type('100/3');
  const [left, top, bottom] = await Promise.all([swap, primary, secondary].map(el => el.boundingBox()));
  expect(left.width).toBeGreaterThanOrEqual(44);
  expect(left.x + left.width).toBeLessThanOrEqual(top.x);
  expect(top.y + top.height).toBeLessThanOrEqual(bottom.y);
  await expect(calc.locator('.amount-counterpart')).toHaveText('HKD 1.67');
  await button(calc, '=').click();
  await expect(button(calc, '確認填入')).toBeVisible();
  await button(calc, '切換至 HKD 計算').click();
  await expect(primary.locator('span')).toHaveText('HKD');
  await expect(button(calc, '=')).toBeVisible();
  await expect(calc.locator('strong')).toHaveText('1.67');
  await expect(calc.locator('.amount-counterpart')).toHaveText('JPY 33.33');
  await button(calc, '切換至 JPY 計算').click();
  await expect(calc.locator('strong')).toHaveText('33.33');
  await button(calc, '=').click();
  await confirmResult(page);
  const editor = manual(page);
  await expect(editor.getByLabel('金額', { exact: true })).toHaveValue('33.33');
  await editor.getByLabel('店名 / 項目').fill('Split');
  await button(editor, '儲存').click();
  await expect.poll(async () => (await receipts(page))[0]).toMatchObject({ total: 33.33, hkdAmount: 1.67, exchangeRate: 20 });
  await expect(page.locator('.scan-stamp').filter({ hasText: 'Split' })).toContainText('33.33');
  await page.getByRole('button', { name: '紀錄', exact: true }).click();
  const row = page.locator('.history-ledger-row').filter({ hasText: 'Split' });
  await expect(row).toContainText('33.33');
  await expect(row).toContainText('1.67');
});

test('HKD calculation applies in receipt currency, respects an explicit market rate, and leaves global settings alone', async ({ page }) => {
  await page.route('https://open.er-api.com/v6/latest/HKD', route => route.fulfill({
    json: { result: 'success', base_code: 'HKD', rates: { HKD: 1, JPY: 22.5 } },
  }));
  await button(page, '手動').click();
  const editor = manual(page);
  await editor.getByLabel('店名 / 項目').fill('Tea');
  await button(editor, '金額計數機').click();
  const calc = calculator(page);
  await button(calc, '切換至 HKD 計算').click();
  await page.keyboard.type('10+10%=');
  await expect(calc.locator('.amount-counterpart')).toHaveText('JPY 220');
  await expect(button(calc, '確認填入')).toBeVisible();
  await calc.getByLabel('計算用匯率').selectOption('live');
  await expect(calc.locator('.amount-quote')).toContainText('22.5');
  await expect(button(calc, '=')).toBeVisible();
  await expect(calc.locator('.amount-counterpart')).toHaveText('JPY 247.5');
  await button(calc, '=').click();
  await expect(calc.locator('.amount-secondary')).toContainText('填入');
  await expect(page.locator('#receipt-total')).toHaveValue('');
  await expect(page.locator('.receipt-rate-input input')).toHaveCount(0);
  await confirmResult(page);
  await expect(editor.getByLabel('金額', { exact: true })).toHaveValue('247.5');
  await expect(editor.getByLabel('鎖定匯率（1 HKD = JPY）')).toHaveValue('22.5');
  await button(editor, '儲存').click();
  await expect.poll(async () => (await receipts(page))[0]).toMatchObject({
    total: 247.5, currency: 'JPY', hkdAmount: 11, exchangeRate: 22.5, exchangeRatePinned: true,
  });
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('boss-japan-tracker')).rate)).toBe(20);
});

test('failed quotes keep the chosen rate, cancel preserves input, and cents round only once', async ({ page }) => {
  await button(page, '手動').click();
  const editor = manual(page);
  await editor.getByLabel('金額', { exact: true }).fill('33.33');
  await button(editor, '金額計數機').click();
  const calc = calculator(page);
  await calc.getByLabel('計算用匯率').selectOption('live');
  await expect(calc.getByRole('alert')).toContainText('保留原匯率');
  await expect(calc.getByLabel('計算用匯率')).toHaveValue('fixed');
  await expect(calc.locator('.amount-counterpart')).toHaveText('HKD 1.67');
  await button(calc, '切換至 HKD 計算').click();
  await page.keyboard.type('90');
  await page.keyboard.press('Escape');
  await expect(editor.getByLabel('金額', { exact: true })).toHaveValue('33.33');
  await button(editor, '金額計數機').click();
  await page.keyboard.type('1.00499999999+0=');
  await confirmResult(page);
  await expect(editor.getByLabel('金額', { exact: true })).toHaveValue('1');
});
