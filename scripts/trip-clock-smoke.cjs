// Both stores display the same New York ledger, regardless of the device zone.
exports.tripClockScenarios = (test, expect, base, compact) => {
  async function boot(page, tab) {
    await page.setViewportSize({ width: 320, height: 760 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.route('**/*', route => new URL(route.request().url()).origin === new URL(base).origin
      ? route.continue() : route.abort());
    await page.clock.setFixedTime(new Date('2026-12-29T21:24:30Z'));
    await page.addInitScript(tab => {
      window.__disable_supabase_configured = true;
      if (sessionStorage.getItem('clock-test')) return;
      sessionStorage.setItem('clock-test', 'seeded');
      const now = Date.now(), date = '2026-12-29';
      const trip = {
        id: 'ny-trip', active: true, name: '紐約', destinationSummary: 'New York', budget: 700,
        homeCurrency: 'HKD', currencies: ['USD', 'HKD'], timezones: ['America/New_York'],
        startDate: date, endDate: '2026-12-30',
        itinerary: [date, '2026-12-30'].map((day, i) => ({
          day: i + 1, date: day, timezone: 'America/New_York', currency: 'USD', region: '紐約', spots: [],
        })),
      };
      const receipt = (store, hour, time) => ({
        id: store, sourceId: store, store, tripId: trip.id, date, time, category: 'food', payment: 'cash',
        total: 2, currency: 'USD', hkdAmount: 16, exchangeRate: 8, createdAt: Date.parse(date + 'T' + hour + ':00Z'),
      });
      localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: now + 86400_000 }));
      localStorage.setItem('boss-japan-tracker', JSON.stringify({
        schemaVersion: 4, lastTab: tab, autoSync: false, activeTripId: trip.id, trips: [trip],
        tripName: trip.name, tripCurrency: 'USD', rateMode: 'fixed', rate: 20,
        rateTable: { USD: { currency: 'USD', perHkd: 0.125, source: 'manual', fetchedAt: now } },
        receipts: [
          receipt('早上博物館', '15:33'),
          receipt('中午咖啡店', '22:30', '12:30'),
          receipt('下午寄存處', '21:24'),
        ],
      }));
    }, tab);
    await page.goto(base + '#' + tab);
  }

  for (const timezoneId of ['Asia/Taipei', 'America/Los_Angeles', 'Pacific/Honolulu']) {
    test.describe('Same dated ledger in ' + timezoneId, () => {
      test.use({ timezoneId });
      test('an explicit receipt time outranks its creation time; missing clocks use the trip, not the phone', async ({ page }) => {
        await boot(page, 'history');
        await expect(page.getByText('下午寄存處', { exact: true }).first()).toBeVisible();
        const stores = ['下午寄存處', '中午咖啡店', '早上博物館'];
        const order = await page.locator('body').innerText();
        const positions = stores.map(store => order.indexOf(store));
        expect(positions.every(position => position >= 0)).toBe(true);
        expect(positions).toEqual([...positions].sort((a, b) => a - b));
      });
    });
  }

  test('a draft survives midnight and the user chooses when to copy trip time', async ({ page }, info) => {
    await boot(page, 'scan');
    await page.getByRole('button', { name: '手動', exact: true }).first().click();
    const sheet = page.getByRole('dialog');
    const stamp = sheet.locator('.travel-now');
    const useNow = stamp.getByRole('button');
    const date = sheet.locator('input[type=date]').first(), time = sheet.locator('input[type=time]').first();
    const store = sheet.getByLabel('店名 / 項目');
    await store.fill('跨日測試');
    await sheet.getByLabel('金額', { exact: true }).fill('3.45');
    await expect(date).toHaveValue('2026-12-29');
    await expect(stamp).toContainText('12/29 16:24');
    await expect(stamp).toContainText('UTC−5');
    await time.fill('12:55');
    await page.clock.setFixedTime(new Date('2026-12-30T05:03:15Z'));
    await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));
    await expect(stamp).toContainText('12/30 00:03');
    await expect(date).toHaveValue('2026-12-29');
    await expect(time).toHaveValue('12:55');
    await useNow.scrollIntoViewIfNeeded();
    await expect(useNow).toBeInViewport({ ratio: .96 });
    await page.screenshot({ path: info.outputPath('trip-now.png') });
    await useNow.click();
    await expect(date).toHaveValue('2026-12-30');
    await expect(time).toHaveValue('00:03');
    await expect(store).toHaveValue('跨日測試');
    await sheet.getByRole('button', { name: '儲存', exact: true }).click();
    await expect(sheet).toBeHidden();
    const saved = () => page.evaluate(() => {
      const state = JSON.parse(localStorage.getItem('boss-japan-tracker'));
      return state.receipts.filter(r => r.store === '跨日測試').map(r => [r.tripId, r.total, r.date, r.time]);
    });
    await expect.poll(saved).toEqual([['ny-trip', 3.45, '2026-12-30', '00:03']]);
    if (compact) await expect(page.locator('.scan-stamps')).toContainText('跨日測試');
    await page.reload();
    await expect(page.getByRole('button', { name: '手動', exact: true }).first()).toBeVisible();
    await expect.poll(saved).toEqual([['ny-trip', 3.45, '2026-12-30', '00:03']]);
  });
};
