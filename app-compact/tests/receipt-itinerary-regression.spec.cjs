const { test, expect } = require('@playwright/test');
const origin = process.env.COMPACT_TEST_ORIGIN || 'http://127.0.0.1:8903';
test.use({ viewport: { width: 390, height: 844 } });
const ymd = offset => new Date(Date.UTC(2026, 9, 29 + offset)).toISOString().slice(0, 10);
async function seed(page, days, index) {
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.fulfill({ status: 200, json: {} }));
  await page.addInitScript(({ dates, date }) => {
    window.__disable_supabase_configured = true;
    Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true });
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 60_000 }));
    const itinerary = dates.map((date, i) => ({ date, day: i + 1, region: '香港', timezone: 'Asia/Hong_Kong', spots: [{ name: `Original ${i}`, time: '09:00', type: 'food' }] }));
    localStorage.setItem('boss-japan-tracker', JSON.stringify({
      autoSync: false, lastTab: 'history', activeTripId: 't1', tripName: 'Receipt dates',
      tripDateRange: { start: itinerary[0].date, end: itinerary.at(-1).date }, customItinerary: itinerary,
      trips: [{ id: 't1', name: 'Receipt dates', startDate: itinerary[0].date, endDate: itinerary.at(-1).date, active: true, version: 1, itineraryVersion: 1, itinerary, currencies: ['HKD'], timezones: ['Asia/Hong_Kong'] }],
      receipts: [{ id: 'r1', tripId: 't1', store: 'Exact day receipt', date, time: '12:00', total: 12, currency: 'HKD', category: 'food', payment: 'cash', createdAt: 1 }],
    }));
  }, { dates: Array.from({ length: days }, (_, i) => ymd(i)), date: ymd(index) });
  await page.goto(`${origin}/travel-expense/compact/#history`);
  await page.locator('.history-ledger-row').filter({ hasText: 'Exact day receipt' }).click();
}
for (const [days, index] of [[1, 0], [2, 1], [4, 0], [5, 2], [7, 6], [1, -1], [5, 5], [8, -3]]) {
  test('receipt-to-itinerary preserves every date for ' + days + ' days, offset ' + index, async ({ page }) => {
    await seed(page, days, index);
    const save = page.getByRole('button', { name: '加入行程', exact: true });
    const readState = () => page.evaluate(() => JSON.parse(localStorage.getItem('boss-japan-tracker')));
    const original = await readState();
    if (index < 0 || index >= days) {
      const dialog = page.waitForEvent('dialog');
      const click = save.click();
      const alert = await dialog;
      expect(alert.message()).toContain('收據日期不在目前行程內');
      await alert.accept(); await click;
      await expect(page.getByRole('dialog', { name: '編輯紀錄' })).toBeVisible();
      const state = await readState();
      expect(state.trips[0].itineraryVersion).toBe(original.trips[0].itineraryVersion);
      expect(state.trips[0].itinerary).toEqual(original.trips[0].itinerary);
      expect(state.syncQueue).toEqual(original.syncQueue);
      return;
    }
    await save.click();
    await expect.poll(async () => (await readState()).trips[0].itineraryVersion).toBe(2);
    const state = await readState();
    expect(state.trips[0].itinerary.map(day => day.date)).toEqual(Array.from({ length: days }, (_, i) => ymd(i)));
    for (const [i, day] of state.trips[0].itinerary.entries()) {
      expect(day.spots.map(spot => spot.name)).toEqual(i === index ? ['Original ' + i, 'Exact day receipt'] : ['Original ' + i]);
    }
    expect(state.syncQueue.map(q => q.type).sort()).toEqual(['settings', 'trip']);
  });
}
