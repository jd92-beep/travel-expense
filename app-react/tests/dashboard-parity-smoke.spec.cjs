const { test, expect } = require('@playwright/test');

test.use({ viewport: { width: 390, height: 844 } });

async function openDashboard(page, statsIncludeTransportLodging) {
  await page.addInitScript((includeToggle) => {
    window.__disable_supabase_configured = true;
    
    // Synchronously disable IndexedDB to prevent persistent Nagoya trip database pollution
    Object.defineProperty(window, 'indexedDB', {
      value: undefined,
      writable: true,
      configurable: true
    });

    const fixedNow = new Date('2026-05-08T10:00:00+08:00').valueOf();
    const RealDate = Date;
    class MockDate extends RealDate {
      constructor(...args) {
        super(...(args.length ? args : [fixedNow]));
      }
      static now() {
        return fixedNow;
      }
    }
    window.Date = MockDate;
    localStorage.clear();
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 31_536_000_000 }));
    localStorage.setItem('boss-japan-tracker', JSON.stringify({
      schemaVersion: 3,
      lastTab: 'dashboard',
      budget: 20000,
      rate: 20,
      activeTripId: 'dash_trip',
      tripName: 'Dashboard Test',
      tripDateRange: { start: '2026-05-08', end: '2026-05-08' },
      customItinerary: [{ date: '2026-05-08', day: 1, region: 'Dashboard Test', spots: [{ time: '10:00', name: 'Dashboard Food', type: 'food' }] }],
      trips: [{
        id: 'dash_trip',
        name: 'Dashboard Test',
        destinationSummary: 'Dashboard Test',
        startDate: '2026-05-08',
        endDate: '2026-05-08',
        homeCurrency: 'HKD',
        currencies: ['HKD', 'JPY'],
        timezones: ['Asia/Hong_Kong'],
        version: 1,
        active: true,
        itinerary: [{ date: '2026-05-08', day: 1, region: 'Dashboard Test', spots: [{ time: '10:00', name: 'Dashboard Food', type: 'food' }] }],
        createdAt: 1,
        updatedAt: 1,
      }],
      statsIncludeTransportLodging: includeToggle,
      receipts: [
        { id: 'dash_food', store: 'Dashboard Food', total: 1000, date: '2026-05-08', category: 'food', payment: 'cash', personId: 'p_boss', splitMode: 'shared', createdAt: 1 },
        { id: 'dash_flight', store: 'Dashboard Flight', total: 9000, date: '2026-05-08', category: 'flight', payment: 'credit', personId: 'p_boss', splitMode: 'shared', createdAt: 2 },
      ],
    }));
  }, statsIncludeTransportLodging);
  await page.goto('http://localhost:8902/travel-expense/react/');
  await page.getByLabel('主要分頁').getByRole('button', { name: '主頁', exact: true }).click();
  await expect(page.getByLabel('旅程總覽')).toBeVisible();
  await expect(page.locator('.today-itinerary-card').getByText('今日行程')).toHaveCount(1);
  await expect(page.getByText('Budget Settings')).toHaveCount(0);
  await expect(page.getByText('Notifications')).toHaveCount(0);
  await expect(page.locator('.washi-budget-card')).toBeVisible();
  await expect(page.locator('.washi-today-stats-card .washi-stat-block')).toHaveCount(2);
}

test('Dashboard spending toggle matches legacy total/daily semantics for today stats but budget is global', async ({ browser }) => {
  const defaultContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const defaultPage = await defaultContext.newPage();
  await openDashboard(defaultPage, false);
  await expect(defaultPage.locator('.washi-today-stats-card').filter({ hasText: 'Today Spent' })).toContainText('¥1,000');
  await expect(defaultPage.locator('.washi-budget-card').filter({ hasText: 'Spent' })).toContainText('¥10,000');
  await defaultContext.close();

  const flippedContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const flippedPage = await flippedContext.newPage();
  await openDashboard(flippedPage, true);
  await expect(flippedPage.locator('.washi-today-stats-card').filter({ hasText: 'Today Spent' })).toContainText('¥10,000');
  await expect(flippedPage.locator('.washi-budget-card').filter({ hasText: 'Spent' })).toContainText('¥10,000');
  await flippedContext.close();
});


test('Dashboard travel reminders expose useful actions', async ({ page }) => {
  await openDashboard(page, false);
  await page.getByRole('button', { name: /旅程提醒/ }).click();
  await expect(page.getByText('今日記帳狀態')).toBeVisible();
  await expect(page.getByText('今日已有 2 筆紀錄')).toBeVisible();
  await page.getByRole('button', { name: '立即記帳' }).click();
  await expect(page.getByText('手動記一筆')).toBeVisible();
  await page.getByRole('button', { name: '取消' }).click();
  await page.getByRole('button', { name: '查看紀錄' }).click();
  await expect(page).toHaveURL(/#history/);
});

test('create another ledger with exact dates, currency, notes and a single pending write', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await openDashboard(page, false);
  await page.getByRole('button', { name: 'Dashboard Test', exact: true }).first().click();
  await page.getByRole('button', { name: /建立新旅程/ }).click();
  await page.getByLabel('旅程名稱', { exact: true }).fill('Winter break');
  await page.getByLabel('目的地（選填）').fill('Singapore');
  const next = page.getByRole('button', { name: '下一步' });
  await next.click();
  await page.getByLabel('出發日期', { exact: true }).fill('2028-02-28');
  await page.getByLabel('選擇旅程日數').selectOption('3');
  await expect(page.getByLabel('回程日期', { exact: true })).toHaveValue('2028-03-01');
  await next.click();
  await expect(page.getByLabel('主結算幣種')).toHaveValue('SGD');
  await page.getByLabel('旅程總預算 · SGD').fill('72.345');
  await expect(next).toBeDisabled();
  await page.getByLabel('旅程總預算 · SGD').fill('72.34');
  await next.click();
  await page.getByRole('dialog').locator('textarea').fill('Check in');
  await page.getByRole('button', { name: '建立旅程', exact: true }).click();
  await expect.poll(() => page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('boss-japan-tracker'));
    return [s.trips.length, s.tripName, s.tripCurrency, s.budget, s.customItinerary?.[0].note,
      s.syncQueue?.filter(q => q.type === 'trip' && q.entityId === s.activeTripId).length];
  })).toEqual([2, 'Winter break', 'SGD', 72.34, 'Check in', 1]);
});
