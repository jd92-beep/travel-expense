const { test, expect } = require('@playwright/test');
const { openTab } = require('./helpers/journey-navigation.cjs');

const origin = process.env.COMPACT_TEST_ORIGIN || 'http://127.0.0.1:8903';
const owners = [undefined, 'member-a', 'member-b', 'member-c'];
const categories = ['food', 'flight', 'lodging', 'transport'];

for (const [size, includeLarge] of [[4, true], [9, false], [17, true]]) {
  test(`ledger displays every active receipt and preserves member totals across ${size} rows`, async ({ page }) => {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error' && /same key/i.test(message.text())) errors.push(message.text());
    });
    const receipts = Array.from({ length: size }, (_, i) => ({
      id: `row-${i}`, tripId: 'current', store: `Shop ${i}`, total: i + 1, currency: 'JPY',
      date: [undefined, '', null, '2026-09-03'][i % 4], category: categories[i % 4], payment: 'cash',
      ownerId: owners[i % 4], createdByLabel: ['','You','Alex','Alex'][i % 4], createdAt: i + 1,
    }));
    const trips = ['current', 'other'].map(id => ({
      id, name: id, startDate: '2026-09-01', endDate: '2026-09-05', active: id === 'current',
      currencies: ['JPY','HKD'], itinerary: [], sharing: { isShared: true, role: 'owner', members: [] },
    }));
    await page.addInitScript(seed => {
      localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 86400000 }));
      localStorage.setItem('boss-japan-tracker', JSON.stringify(seed));
    }, { schemaVersion: 4, trips, activeTripId: 'current', tripCurrency: 'JPY', autoSync: false, rateMode: 'fixed', rate: 20.36, rateTable: { JPY: { perHkd: 20.36 } },
      statsIncludeTransportLodging: includeLarge, receipts: [...receipts, { ...receipts[0], id: 'foreign', tripId: 'other', total: 9999 }] });
    await page.goto(origin + '/travel-expense/compact/#history');
    const undated = page.locator('.history-expandable-group').filter({ has: page.getByRole('heading', { name: '未設定日期' }) });
    await expect(undated.locator('.receipt-row')).toHaveCount(receipts.filter(row => !row.date).length);
    await expect(page.locator('.receipt-row')).toHaveCount(size);
    await openTab(page, '統計');
    const included = receipts.filter(row => includeLarge || row.category === 'food');
    await expect(page.locator('.stats-record-pill')).toHaveText(`${size} 筆紀錄`);
    await expect(page.locator('.pace-scope').first()).toContainText(`${included.length} 筆紀錄`);
    const bars = page.getByLabel('共享成員記帳歸屬', { exact: true }).locator('.bar-row');
    await expect(bars).toHaveCount(owners.length);
    const expected = owners.map((owner, i) => {
      const rows = receipts.filter(row => row.ownerId === owner);
      const sum = rows.reduce((acc, row) => acc + row.total, 0);
      return `${['本機紀錄','你','Alex','Alex'][i]} · ${rows.length} 筆: ¥${sum} / HK$ ${(rows.reduce((n, row) => n + Math.round(row.total * 100 / 20.36), 0) / 100).toFixed(2)}`;
    });
    expect((await bars.evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-label')))).sort()).toEqual(expected.sort());
    expect(errors).toEqual([]);
  });
}
