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
  async function open(page, broken) {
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
      localStorage.setItem('boss-japan-tracker', JSON.stringify(seed));
    }, {
      schemaVersion: 3, autoSync: false, lastTab: 'stats', tripName: trip.name, activeTripId: trip.id,
      trips: [trip, { ...trip, id: 'other', active: false, name: 'Other' }], persons,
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
};
