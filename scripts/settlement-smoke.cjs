// Same data, same instructions, both web clients. No real clipboard or cloud.
exports.verifySettlement = function verifySettlement(test, expect, url) {
  const trip = {
    id: 'journey', name: 'Weekend', startDate: '2026-07-01', endDate: '2026-07-02',
    homeCurrency: 'HKD', currencies: ['HKD', 'USD'], active: true, budget: 100, version: 1,
    timezones: ['America/New_York'], itinerary: [], createdAt: 1, updatedAt: 1,
  };
  const persons = [{ id: 'a', name: 'Ada', emoji: 'A', color: '#126050' }, { id: 'b', name: 'Bai', emoji: 'B', color: '#284899' }];
  const base = {
    tripId: trip.id, date: trip.startDate, currency: 'USD', personId: 'a', category: 'food', payment: 'cash',
    splitMode: 'shared', exchangeRate: 0.125, createdAt: 1, updatedAt: 1,
  };
  const receivables = [
    { ...base, id: 'lunch', store: 'Lunch', total: 10.01, splitType: 'shares',
      splits: [{ personId: 'a', weight: 3 }, { personId: 'b', weight: 1 }] },
    { ...base, id: 'repay', store: 'Paid back', total: 1.19, splitMode: 'private', recordKind: 'settlement',
      isSettlement: true, personId: 'b', beneficiaryId: 'a' },
    { ...base, id: 'hold', store: '⏳ OCR', total: 800 },
    { ...base, id: 'away', store: 'Not this trip', total: 900, tripId: 'other' },
  ];
  async function open(page, broken, viewer = false) {
    await page.route('**/open.er-api.com/**', route => route.abort());
    await page.addInitScript(seed => {
      window.__disable_supabase_configured = true;
      Object.defineProperty(navigator, 'clipboard', { value: {
        async writeText(text) {
          if (window.denyCopy) throw new Error('simulated permission failure');
          window.planCopied = text;
        },
      } });
      localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 86_400_000 }));
      if (!localStorage.getItem('boss-japan-tracker')) localStorage.setItem('boss-japan-tracker', JSON.stringify(seed));
    }, {
      schemaVersion: 3, autoSync: false, lastTab: 'stats', tripName: trip.name, activeTripId: trip.id,
      trips: [viewer ? { ...trip, sharing: { role: 'viewer' } } : trip, { ...trip, id: 'other', active: false, name: 'Other' }], persons,
      shareRatios: { a: 1, b: 1 }, tripCurrency: 'USD', budget: 100, tripDateRange: { start: trip.startDate, end: trip.endDate },
      receipts: broken ? [...receivables, { ...base, id: 'dup', store: 'Train ticket', total: 20,
        payers: [{ personId: 'a', amount: 12 }, { personId: 'b', amount: 7.99 }] }] : receivables,
    });
    await page.goto(url);
    const panel = page.locator('.settlement-card');
    await expect(panel).toBeVisible();
    return panel;
  }
  test('Cents, partial repayment, private copy and correct expense counts on mobile', async ({ page }, info) => {
    const panel = await open(page, false);
    await expect(page.getByText('1 筆紀錄', { exact: true }).first()).toBeVisible();
    await expect(panel.locator('.transfer-modern')).toContainText('USD 1.31');
    await expect(panel).toContainText('已扣除 1 筆還款');
    await panel.getByText(/每人收支明細/).click();
    await expect(panel.locator('.settlement-balance').first()).toContainText('應收 USD 1.31');
    await expect(panel.locator('.settlement-balance').last()).toContainText('應分攤 USD 2.50');
    await panel.getByRole('button', { name: '複製分帳建議' }).click();
    const expected = '分帳建議 · USD\nBai → Ada  USD 1.31';
    expect(await page.evaluate(() => window.planCopied)).toBe(expected);
    await expect(panel.getByRole('status').filter({ hasText: /已複製/ })).toBeVisible();
    await page.evaluate(() => { window.denyCopy = true; });
    await panel.getByRole('button', { name: '複製分帳建議' }).click();
    await expect(panel.locator('textarea')).toHaveValue(expected);
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 790 });
      await page.emulateMedia({ colorScheme: width === 320 ? 'dark' : 'light', reducedMotion: 'reduce' });
      await panel.screenshot({ path: info.outputPath('plan-' + width + '.png'), animations: 'disabled' });
      expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      expect(await panel.evaluate(el => el.getBoundingClientRect().right)).toBeLessThanOrEqual(width + 1);
    }
  });
  test('An incomplete multi-payer receipt suppresses payment instructions', async ({ page }) => {
    const panel = await open(page, true);
    await expect(panel).toContainText('暫不建議轉帳');
    await expect(panel).toContainText('Train ticket · 付款合計與收據金額不符');
    await expect(panel.locator('.transfer-modern, button, textarea')).toHaveCount(0);
    await expect(panel).not.toContainText('不用轉帳');
  });
  const saved = (page, id) => page.evaluate(id => JSON.parse(localStorage.getItem('boss-japan-tracker'))
    .receipts.find(row => row.id === id || row.note === id), id);
  async function history(page) {
    await page.goto(url.replace('#stats', '#history'));
    await page.reload();
    await expect(page.getByText('Lunch', { exact: true }).first()).toBeVisible();
  }
  test('Record partial and final repayments, review, correct and undo without creating expenses', async ({ page }, info) => {
    const panel = await open(page, false);
    await page.setViewportSize({ width: 320, height: 720 });
    const begin = panel.getByRole('button', { name: /記錄已還款：/ });
    const form = panel.locator('.repayment-form');
    const amount = form.getByLabel('已還金額', { exact: true });
    const confirm = form.getByRole('button', { name: '確認已還款' });
    await begin.click();
    await expect(amount).toHaveValue('1.31');
    for (const v of ['0', '1.32', '-1', '0.311']) {
      await amount.fill(v);
      await expect(confirm).toBeDisabled();
    }
    await form.getByText('取消').click();
    await begin.click();
    await amount.fill('0.31');
    await form.getByLabel(/備註/).fill('Paid today');
    await expect(form).toContainText('尚欠 USD 1.00');
    await form.screenshot({ path: info.outputPath('repay-320.png'), animations: 'disabled' });
    expect(await form.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await confirm.click();
    await expect(panel).toContainText('已扣除 2 筆還款');
    await expect.poll(() => saved(page, 'Paid today')).toMatchObject({
      personId: 'b', beneficiaryId: 'a', recordKind: 'settlement', isSettlement: true, total: 0.31, tripId: 'journey',
    });
    await page.reload();
    await expect(panel.locator('.transfer-modern')).toContainText('USD 1.00');
    await begin.click();
    await expect(amount).toHaveValue('1');
    await form.getByLabel(/備註/).fill('Final');
    await confirm.click();
    await expect(panel).toContainText('已扣除 3 筆還款');
    await expect(panel.locator('.transfer-modern')).toHaveCount(0);
    await expect(page.getByText('1 筆紀錄', { exact: true }).first()).toBeVisible();
    await expect.poll(() => saved(page, 'Final')).toMatchObject({ total: 1 });
    await history(page);
    const title = page.getByText('Paid back', { exact: true }).first();
    await title.click();
    const editor = page.locator('.payment-edit');
    await expect(editor).toBeVisible();
    await expect(page.locator('.fixed-tab-bar')).toBeHidden();
    await expect(editor.getByRole('button', { name: '儲存還款' })).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath('editor-320.png'), animations: 'disabled' });
    expect(await editor.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await editor.getByLabel('收款人').selectOption('b');
    await expect(editor.getByRole('button', { name: '儲存還款' })).toBeDisabled();
    await editor.getByLabel('收款人').selectOption('a');
    await editor.getByLabel('已還金額').fill('1.18');
    await editor.getByRole('button', { name: '刪除' }).click();
    await editor.getByRole('button', { name: '取消' }).click();
    await expect(editor).toBeVisible();
    await editor.getByRole('button', { name: '儲存還款' }).click();
    await expect.poll(() => saved(page, 'repay')).toMatchObject({ total: 1.18, recordKind: 'settlement' });
    await page.getByText('Bai → Ada', { exact: true }).first().click();
    await editor.getByRole('button', { name: '刪除' }).click();
    await editor.getByRole('button', { name: '確認刪除還款' }).click();
    await expect(editor).toHaveCount(0);
    await expect(page.locator('.fixed-tab-bar').first()).toBeVisible();
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('boss-japan-tracker'))
      .receipts.filter(row => row.isSettlement && !row.deletedAt).length)).toBe(2);
    await page.goto(url);
    await page.reload();
    await expect(panel).toContainText('已扣除 2 筆還款');
    await expect(panel.locator('.transfer-modern')).toHaveCount(1);
  });
  test('Customize a receipt with percent splits and multiple payers down to a cent', async ({ page }, info) => {
    await open(page, false);
    await history(page);
    await page.setViewportSize({ width: 390, height: 790 });
    await page.getByText('Lunch', { exact: true }).first().click();
    const box = page.locator('.entry-allocation');
    const method = box.getByLabel('分攤方法', { exact: true });
    await expect(method).toHaveValue('shares');
    await method.selectOption('percent');
    await box.getByLabel('Ada 分攤 %').fill('70');
    await box.getByLabel('補足分攤：Bai').click();
    await expect(box.getByLabel('Bai 分攤 %')).toHaveValue('30');
    await box.getByLabel('多人付款', { exact: true }).check();
    await box.getByLabel('Ada 已付 USD').fill('6.01');
    await box.getByLabel('Bai 已付 USD').fill('3.99');
    const save = page.getByRole('button', { name: '儲存', exact: true });
    await expect(page.locator('.fixed-tab-bar')).toBeHidden();
    await expect(save).toBeInViewport({ ratio: 1 });
    await save.click();
    await expect(box.getByRole('alert')).toContainText('多人付款合計尚欠 USD 0.01');
    expect((await saved(page, 'lunch')).splitType).toBe('shares');
    await box.getByLabel('補足付款：Bai').click();
    await expect(box.getByLabel('Bai 已付 USD')).toHaveValue('4');
    await expect(box).toContainText('USD 7.01');
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 820 });
      await page.emulateMedia({ colorScheme: width === 320 ? 'dark' : 'light', reducedMotion: 'reduce' });
      await box.evaluate(el => el.scrollIntoView({ block: 'start', behavior: 'instant' }));
      await page.screenshot({ path: info.outputPath('split-' + width + '.png'), animations: 'disabled' });
      expect(await box.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    }
    await save.click();
    await expect.poll(() => saved(page, 'lunch')).toMatchObject({
      splitType: 'percent', total: 10.01, splits: [{ personId: 'a', pct: 70 }, { personId: 'b', pct: 30 }],
      payers: [{ personId: 'a', amount: 6.01 }, { personId: 'b', amount: 4 }],
    });
    await page.goto(url);
    await page.reload();
    await expect(page.locator('.settlement-card .transfer-modern')).toContainText('USD 2.19');
    await expect(page.locator('.settlement-card .transfer-modern')).toContainText('Ada');
    expect(await saved(page, 'away')).toMatchObject({ total: 900, tripId: 'other' });
  });
  test('Viewer cannot create a repayment or change a shared allocation', async ({ page }) => {
    const panel = await open(page, false, true);
    await expect(panel.locator('.transfer-modern')).toHaveCount(1);
    await expect(panel.locator('.repayment-start')).toHaveCount(0);
    await history(page);
    await page.getByText('Lunch', { exact: true }).first().click();
    await expect(page.getByRole('button', { name: '儲存', exact: true })).toHaveCount(0);
    await expect(page.locator('.entry-allocation select')).toBeDisabled();
  });
};
