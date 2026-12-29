const {installPersonalAi} = require('./helpers/personal-ai.cjs');
const { openTab } = require('./helpers/journey-navigation.cjs');
const { test, expect } = require('@playwright/test');

const APP_ORIGIN = process.env.COMPACT_TEST_ORIGIN || 'http://localhost:8903';

test.use({ viewport: { width: 390, height: 844 } });

async function openDashboard(page, statsIncludeTransportLodging, extraState = {}) {
  await page.clock.install({ time: new Date('2026-05-08T10:00:00+08:00') });
  await page.addInitScript(({ includeToggle, extraState: extra }) => {
    window.__disable_supabase_configured = true;
    const fixedNow = new Date('2026-05-08T10:00:00+08:00').valueOf();
    localStorage.clear();
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 31_536_000_000 }));
    if (extra.credentialSession) {
      localStorage.setItem('boss-japan-tracker:credential-session:v1', JSON.stringify({
        credentialSession: extra.credentialSession,
        credentialSessionExpiresAt: extra.credentialSessionExpiresAt || fixedNow + 60_000,
      }));
    }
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
      ...extra,
    }));
  }, { includeToggle: statsIncludeTransportLodging, extraState });
  await page.goto(`${APP_ORIGIN}/travel-expense/compact/#dashboard`);
  await expect(page.getByLabel('旅程總覽')).toBeVisible();
  await expect(page.locator('.today-itinerary-card').getByText('今日行程')).toHaveCount(1);
  await expect(page.getByText('Budget Settings')).toHaveCount(0);
  await expect(page.getByText('Notifications')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '更多操作' })).toHaveCount(0);
  await expect(page.locator('.compact-mobile-action.has-alert')).toHaveCount(0);
  await expect(page.getByText('預算控制')).toHaveCount(0);
  await expect(page.getByText('預算提醒')).toHaveCount(0);
  await expect(page.locator('.trip-pocket')).toBeVisible();
  await expect(page.locator('.washi-today-stats-card .today-verdict')).toBeVisible();
  await expect(page.locator('.washi-today-stats-card .preview-dashboard-today-chart')).toBeVisible();
  // 今日狀態 shows the budget percentage once (ring only).
  expect(await page.locator('.washi-today-stats-card').evaluate((card) => (card.textContent || '').match(/\d+%/g)?.length || 0)).toBe(1);
}

test('today’s itinerary keeps its title readable beside map and receipt actions as the page resizes', async ({ page }) => {
  await openDashboard(page, true, {
    themePreference: 'pocket_planner',
    receipts: [{ id: 'matched-food', store: 'Dashboard Food', total: 13600, date: '2026-05-08', category: 'food', payment: 'cash', personId: 'p_boss', splitMode: 'shared', createdAt: 1 }],
  });
  const row = page.locator('.dashboard-compact-itinerary-row').filter({ hasText: 'Dashboard Food' });
  await expect(row.locator('.dashboard-compact-itinerary-actions button')).toHaveCount(2);
  for (const width of [320, 390, 740, 1440, 320]) {
    await page.setViewportSize({ width, height: 850 });
    const layout = await row.evaluate(row => {
      const title = row.querySelector('.dashboard-compact-itinerary-main strong');
      const actions = Array.from(row.querySelectorAll('.dashboard-compact-itinerary-actions button'));
      const rowBox = row.getBoundingClientRect();
      return {
        titleWidth: title.clientWidth,
        titleOverflow: title.scrollWidth - title.clientWidth,
        reachableActions: actions.every(button => {
          const box = button.getBoundingClientRect();
          return box.height >= 44 && box.left >= rowBox.left && box.right <= rowBox.right;
        }),
      };
    });
    expect(layout.titleWidth, `${width}px`).toBeGreaterThanOrEqual(100);
    expect(layout.titleOverflow, `${width}px`).toBeLessThanOrEqual(1);
    expect(layout.reachableActions, `${width}px`).toBe(true);
  }
});

test('Dashboard spending toggle matches legacy semantics for today stats but budget is consistent', async ({ browser }) => {
  const defaultContext = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  const defaultPage = await defaultContext.newPage();
  await openDashboard(defaultPage, false);
  await expect(defaultPage.locator('.washi-today-stats-card').filter({ hasText: '今日支出' })).toContainText(/HK\$ (48|49|50)/);
  await expect(defaultPage.locator('.pocket-totals .is-used')).toContainText('HK$ 500');
  await defaultContext.close();

  const flippedContext = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  const flippedPage = await flippedContext.newPage();
  await openDashboard(flippedPage, true);
  await expect(flippedPage.locator('.washi-today-stats-card').filter({ hasText: '今日支出' })).toContainText(/HK\$ (48\d|490|500)/);
  await expect(flippedPage.locator('.pocket-totals .is-used')).toContainText('HK$ 500');
  await flippedContext.close();
});

test('Dashboard keeps Home simple without travel-day diagnostic cards', async ({ page }) => {
  await openDashboard(page, false);
  await expect(page.getByLabel('Travel day widgets')).toHaveCount(0);
  await expect(page.getByLabel('Itinerary receipt reconciliation')).toHaveCount(0);
  await expect(page.getByLabel('Trip snapshot')).toHaveCount(0);
  await expect(page.getByLabel('Departure checklist')).toHaveCount(0);
  await expect(page.getByLabel('Day-end closeout')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /旅程提醒/ })).toHaveCount(0);
  await expect(page.getByText('預算分析')).toHaveCount(0);
  await expect(page.getByText('行程時間線')).toHaveCount(0);
  await expect(page.locator('.dashboard-ai-coach')).toHaveCount(0);
  await expect(page.getByText('Local AI Coach')).toHaveCount(0);
  await expect(page.getByLabel('Broker AI assistant')).toHaveCount(0);
  await expect(page.locator('.today-itinerary-card')).toBeVisible();
});

test('Dashboard trip name opens the trip dropdown menu', async ({ page }) => {
  await openDashboard(page, false);
  await page.getByRole('button', { name: '切換旅程 (Switch Trip)', exact: true }).click();
  await expect(page.getByText('我的旅程', {exact:true}).filter({visible:true}).last()).toBeVisible();
  await expect(page.locator('.journey-trip-menu').getByRole('button', { name: /Dashboard Test/ })).toBeVisible();
});

test('Dashboard budget currency toggle follows active Korea trip currency', async ({ page }) => {
  await openDashboard(page, false, {
    budget: 1750000,
    tripCurrency: 'KRW',
    displayCurrency: 'JPY',
    activeTripId: 'dash_jeju_trip',
    tripName: '濟州2026',
    tripDateRange: { start: '2026-05-08', end: '2026-05-08' },
    customItinerary: [{
      date: '2026-05-08',
      day: 1,
      region: 'Jeju City',
      city: 'Jeju',
      country: 'South Korea',
      timezone: 'Asia/Seoul',
      currency: 'KRW',
      spots: [{ time: '10:00', name: 'Dongmun Market', type: 'food' }],
    }],
    trips: [{
      id: 'dash_jeju_trip',
      name: '濟州2026',
      destinationSummary: 'Jeju, South Korea',
      startDate: '2026-05-08',
      endDate: '2026-05-08',
      homeCurrency: 'HKD',
      currencies: ['HKD', 'KRW'],
      timezones: ['Asia/Seoul'],
      version: 1,
      active: true,
      itinerary: [{
        date: '2026-05-08',
        day: 1,
        region: 'Jeju City',
        city: 'Jeju',
        country: 'South Korea',
        timezone: 'Asia/Seoul',
        currency: 'KRW',
        spots: [{ time: '10:00', name: 'Dongmun Market', type: 'food' }],
      }],
      intelligence: { countryCode: 'KR', countryName: 'South Korea', primaryCurrency: 'KRW', themeKey: 'korea_editorial', timezone: 'Asia/Seoul', weatherRegion: 'Jeju' },
      createdAt: 1,
      updatedAt: 1,
    }],
    receipts: [
      { id: 'dash_krw_food', store: 'Dongmun Market', total: 175000, currency: 'KRW', originalCurrency: 'KRW', date: '2026-05-08', category: 'food', payment: 'cash', personId: 'p_boss', splitMode: 'shared', createdAt: 1 },
    ],
  });

  const budgetCard = page.locator('.trip-pocket');
  await expect(budgetCard.locator('.pocket-currency')).toContainText('HKD');
  await expect(budgetCard.locator('.pocket-currency')).toContainText('KRW');
  await expect(budgetCard.locator('.pocket-currency')).not.toContainText('JPY');
  await expect(budgetCard.locator('.pocket-tools .pocket-currency')).toHaveCSS('flex-direction', 'row');
  await expect(budgetCard).toContainText('₩ 175,000');
  const todayCard = page.locator('.washi-today-stats-card');
  await expect(todayCard.locator('.preview-dashboard-today-currency')).toContainText('HKD');
  await expect(todayCard.locator('.preview-dashboard-today-currency')).toContainText('KRW');
  await expect(todayCard).toContainText('₩ 175,000');
  await expect(todayCard).toContainText('HK$ 1,000');
  await expect(todayCard.locator('.preview-dashboard-today-chart')).toContainText('10%');
  await budgetCard.getByText('HKD').click();
  await expect(budgetCard).toContainText('HK$ 1,000');
  await expect(todayCard).toContainText('HK$ 1,000');
  await page.getByRole('button', { name: '記一筆' }).click();
  await expect(page.getByText('手動記一筆')).toBeVisible();
  await expect(page.getByRole('dialog', { name: '手動記一筆' }).getByLabel('貨幣', { exact: true })).toHaveValue('KRW');
});

test('Dashboard new trip wizard lets users choose trip days on step two', async ({ page }) => {
  await installPersonalAi(page,['kimi','google','mimo','openrouter','opencode'],false);
  const tripIntelligenceCalls = [];
  await page.route('https://zh.wikivoyage.org/w/api.php**', async (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      query: {
        search: [
          { title: '城山日出峰', snippet: '濟州島著名火山口日出景點' },
          { title: '牛島', snippet: '濟州近海小島，適合踩單車和海岸線行程' },
        ],
      },
    }),
  }));
  await page.route('https://en.wikivoyage.org/w/api.php**', async (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ query: { search: [] } }),
  }));
  await page.route('**/openrouter/json', async (route) => {
    const body = route.request().postDataJSON();
    tripIntelligenceCalls.push(body);
    const isStage1 = body.input?.task === 'organize';
    if (isStage1) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          data: {
            organizedItinerary: `Day 1 (2026-05-08): Nagoya to Jeju.
Day 2 (2026-05-09): Jeju City.`,
          },
        }),
      });
    } else {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          data: {
            trip: {
              name: '濟州2026',
              destinationSummary: 'Jeju, South Korea',
              startDate: '2026-05-08',
              endDate: '2026-05-17',
              homeCurrency: 'HKD',
              currencies: ['HKD', 'KRW'],
              intelligence: {
                countryCode: 'KR',
                countryName: 'South Korea',
                primaryCurrency: 'KRW',
                themeKey: 'korea_editorial',
                locale: 'ko-KR',
                timezone: 'Asia/Seoul',
                weatherRegion: 'Jeju',
                confidence: 'high',
              },
              itinerary: [
                {
                  date: '2026-05-08',
                  day: 1,
                  region: '濟州東部',
                  city: 'Jeju',
                  country: 'South Korea',
                  timezone: 'Asia/Seoul',
                  currency: 'KRW',
                  highlight: '火山口與海岸',
                  spots: [
                    { time: '09:00', name: '城山日出峰', type: 'sightseeing', lat: 33.4580, lon: 126.9425, timezone: 'Asia/Seoul', note: '日出火山口' },
                    { time: '13:00', name: '牛島', type: 'localtour', lat: 33.5066, lon: 126.9534, timezone: 'Asia/Seoul', note: '海岸線' },
                  ],
                },
              ],
            },
            summary: 'Created Jeju day-by-day itinerary',
            warnings: [],
            changes: ['Generated Jeju itinerary from wizard details.'],
          },
        }),
      });
    }
  });

  await openDashboard(page, false, {
    credentialSession: 'wizard-trip-session',
    credentialSessionExpiresAt: new Date('2026-05-08T10:00:00+08:00').valueOf() + 60_000,
  });
  await page.getByRole('button', { name: '切換旅程 (Switch Trip)', exact: true }).click();
  await page.getByRole('button', { name: /建立新旅程/ }).click();
  await expect(page.getByText('Step 1 of 4')).toBeVisible();

  await page.getByLabel('旅程名稱', { exact: true }).fill('Seoul Spring Trip');
  await page.getByPlaceholder('例如：濟州、首爾、名古屋、東京').fill('濟州');
  await page.getByRole('button', { name: '用 Wikivoyage 搜尋景點' }).click();
  await expect(page.getByText('網上景點建議')).toBeVisible();
  await expect(page.getByRole('button', { name: '城山日出峰' }).first()).toBeVisible();
  await page.getByRole('button', { name: '城山日出峰' }).first().click();
  await page.getByRole('button', { name: '下一步' }).click();
  await expect(page.getByText('Step 2 of 4')).toBeVisible();

  const dateInputs = page.locator('input[type="date"]');
  await expect(dateInputs.nth(0)).toHaveValue('2026-05-08');
  await expect(dateInputs.nth(1)).toHaveValue('2026-05-14');

  const daySelect = page.getByLabel('選擇旅程日數');
  await expect(daySelect).toHaveValue('7');
  await daySelect.selectOption('10');
  await expect(daySelect).toHaveValue('10');
  await expect(dateInputs.nth(1)).toHaveValue('2026-05-17');
  await expect(page.getByText('10 天').last()).toBeVisible();

  await page.getByRole('button', { name: '增加旅程日數' }).click();
  await expect(daySelect).toHaveValue('11');
  await expect(dateInputs.nth(1)).toHaveValue('2026-05-18');

  await page.getByRole('button', { name: '減少旅程日數' }).click();
  await expect(daySelect).toHaveValue('10');
  await expect(dateInputs.nth(1)).toHaveValue('2026-05-17');

  await page.getByRole('button', { name: '下一步' }).click();
  await expect(page.getByText('Step 3 of 4')).toBeVisible();
  await expect(page.getByLabel('主結算幣種')).toHaveValue('KRW');

  await page.getByRole('button', { name: '下一步' }).click();
  await expect(page.getByText('Step 4 of 4')).toBeVisible();
  await expect(page.getByText('濟州 景點靈感')).toBeVisible();
  await expect(page.locator('textarea')).toContainText('城山日出峰');
  await page.getByRole('button', { name: /用 AI 排行程並建立/ }).click();
  await expect(page.getByText('Step 4 of 4')).toHaveCount(0);

  expect(tripIntelligenceCalls.length).toBe(1);
  expect(tripIntelligenceCalls[0].input.source).toContain('濟州');
  expect(tripIntelligenceCalls[0].model).toBe('deepseek/deepseek-v4.1-flash-1214');

  const created = await page.evaluate(() => {
    const raw = localStorage.getItem('boss-japan-tracker');
    const state = raw ? JSON.parse(raw) : {};
    const trip = state.trips?.find((item) => item.id === state.activeTripId);
    return {
      activeTripId: state.activeTripId,
      tripName: state.tripName,
      tripCurrency: state.tripCurrency,
      itinerary: trip?.itinerary,
      customItinerary: state.customItinerary,
      syncQueue: state.syncQueue,
      countryCode: trip?.intelligence?.countryCode,
    };
  });
  // The AI suggested a different name, but user-entered metadata wins.
  expect(created.tripName).toBe('Seoul Spring Trip');
  expect(created.tripCurrency).toBe('KRW');
  expect(created.countryCode).toBe('KR');
  expect(created.itinerary).toHaveLength(10);
  expect(created.itinerary[0].spots[0]).toMatchObject({ name: '城山日出峰', lat: 33.458, lon: 126.9425 });
  expect(created.customItinerary[0].spots[0].name).toBe('城山日出峰');
  expect(created.syncQueue.some((item) => item.type === 'trip' && item.op === 'create' && item.entityId === created.activeTripId && item.payload?.tripId === created.activeTripId)).toBe(true);

  await page.getByLabel('主要分頁').getByRole('button', { name: '行程', exact: true }).click();
  await expect(page.getByText('城山日出峰').first()).toBeVisible();
  await openTab(page, '天氣');
  await expect(page.getByText(/城山日出峰|濟州東部|Jeju/).first()).toBeVisible();
});

test('Dashboard new trip wizard uses the selected Qwen model for itinerary generation', async ({ page }) => {
  await installPersonalAi(page,['kimi','google','mimo','openrouter','opencode'],false);
  const calls = [];
  await page.route('https://zh.wikivoyage.org/w/api.php**', async (route) => route.fulfill({ json: { query: { search: [] } } }));
  await page.route('https://en.wikivoyage.org/w/api.php**', async (route) => route.fulfill({ json: { query: { search: [] } } }));

  await page.route('**/openrouter/json', async (route) => {
    const body = route.request().postDataJSON();
    calls.push({ path: 'openrouter', model: body.model });
    const isStage1 = body.input?.task === 'organize';
    if (isStage1) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          data: {
            organizedItinerary: `Day 1 (2026-05-08): Nagoya to Jeju.
Day 2 (2026-05-09): Jeju City.`,
          },
        }),
      });
    } else {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          data: {
            trip: {
              name: '濟州2026',
              destinationSummary: 'Jeju, South Korea',
              startDate: '2026-05-08',
              endDate: '2026-05-10',
              homeCurrency: 'HKD',
              currencies: ['HKD', 'KRW'],
              intelligence: {
                countryCode: 'KR',
                countryName: 'South Korea',
                primaryCurrency: 'KRW',
                themeKey: 'korea_editorial',
                locale: 'ko-KR',
                timezone: 'Asia/Seoul',
                weatherRegion: 'Jeju',
                confidence: 'medium',
              },
              itinerary: [{
                date: '2026-05-08',
                day: 1,
                region: 'LLM Jeju',
                city: 'Jeju',
                country: 'South Korea',
                timezone: 'Asia/Seoul',
                currency: 'KRW',
                spots: [{ time: '10:00', name: 'Qwen Jeju Observatory', type: 'sightseeing', lat: 33.4996, lon: 126.5312, timezone: 'Asia/Seoul' }],
              }],
            },
            summary: 'Selected Qwen model created Jeju itinerary',
            warnings: [],
            changes: ['Used the explicitly selected model.'],
          },
        }),
      });
    }
  });

  await openDashboard(page, false, {
    credentialSession: 'wizard-selected-session',
    credentialSessionExpiresAt: new Date('2026-05-08T10:00:00+08:00').valueOf() + 60_000,
    tripUpdateModel: 'openrouter/qwen/qwen3.7-flash',
  });
  await page.getByRole('button', { name: '切換旅程 (Switch Trip)', exact: true }).click();
  await page.getByRole('button', { name: /建立新旅程/ }).click();
  await page.getByLabel('旅程名稱', { exact: true }).fill('濟州2026');
  await page.getByPlaceholder('例如：濟州、首爾、名古屋、東京').fill('濟州');
  await page.getByRole('button', { name: '下一步' }).click();
  await page.getByLabel('選擇旅程日數').selectOption('3');
  await page.getByRole('button', { name: '下一步' }).click();
  await page.getByRole('button', { name: '下一步' }).click();
  await page.locator('textarea').fill('想去濟州自然景點同咖啡店，請安排每日行程。');
  await page.getByRole('button', { name: /用 AI 排行程並建立/ }).click();
  await expect(page.getByText('Step 4 of 4')).toHaveCount(0);

  expect(calls.map((call) => call.path)).toEqual(['openrouter']);
  expect(calls.map((call) => call.model)).toEqual(['qwen/qwen3.7-flash']);
  expect(calls.every((call) => call.model)).toBe(true);
  const created = await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('boss-japan-tracker') || '{}');
    const trip = state.trips?.find((item) => item.id === state.activeTripId);
    return {
      tripCurrency: state.tripCurrency,
      firstSpot: trip?.itinerary?.[0]?.spots?.[0]?.name,
      syncQueued: state.syncQueue?.some((item) => item.type === 'trip' && item.op === 'create' && item.entityId === state.activeTripId),
    };
  });
  expect(created.tripCurrency).toBe('KRW');
  expect(created.firstSpot).toBe('Qwen Jeju Observatory');
  expect(created.syncQueued).toBe(true);
});

test('Dashboard new trip wizard uses destination suggestions after non-quota model failures', async ({ page }) => {
  await installPersonalAi(page,['kimi','google','mimo','openrouter','opencode'],false);
  const calls = [];
  await page.route('https://zh.wikivoyage.org/w/api.php**', async (route) => route.fulfill({ json: { query: { search: [] } } }));
  await page.route('https://en.wikivoyage.org/w/api.php**', async (route) => route.fulfill({ json: { query: { search: [] } } }));
  await page.route('**/openrouter/json', async (route) => {
    calls.push(route.request().postDataJSON().model);
    await route.fulfill({ status: 500, json: { ok: false, error: 'temporary model unavailable' } });
  });

  await openDashboard(page, false, {
    credentialSession: 'wizard-quota-session',
    credentialSessionExpiresAt: new Date('2026-05-08T10:00:00+08:00').valueOf() + 60_000,
  });
  await page.getByRole('button', { name: '切換旅程 (Switch Trip)', exact: true }).click();
  await page.getByRole('button', { name: /建立新旅程/ }).click();
  await page.getByLabel('旅程名稱', { exact: true }).fill('濟州2026');
  await page.getByPlaceholder('例如：濟州、首爾、名古屋、東京').fill('濟州');
  await page.getByRole('button', { name: '下一步' }).click();
  await page.getByRole('button', { name: '下一步' }).click();
  await page.getByRole('button', { name: '下一步' }).click();
  await page.locator('textarea').fill('濟州行程需要 AI 安排。');
  await page.getByRole('button', { name: /用 AI 排行程並建立/ }).click();

  await expect(page.getByText('Step 4 of 4')).toHaveCount(0);
  expect(calls).toEqual(['deepseek/deepseek-v4.1-flash-1214']);
  const created = await page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('boss-japan-tracker') || '{}');
    const trip = state.trips?.find((item) => item.id === state.activeTripId);
    return {
      tripName: state.tripName,
      tripCurrency: state.tripCurrency,
      firstSpot: trip?.itinerary?.[0]?.spots?.[0]?.name,
      hasTripCreate: state.syncQueue?.some((item) => item.type === 'trip' && item.op === 'create'),
    };
  });
  expect(created.tripName).toBe('濟州2026');
  expect(created.tripCurrency).toBe('KRW');
  expect(created.firstSpot).toBeTruthy();
  expect(created.hasTripCreate).toBe(true);
});

test('Dashboard compact itinerary and recent expenses show denser Home information', async ({ page }) => {
  await page.addInitScript(() => {
    window.__disable_supabase_configured = true;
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
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: fixedNow + 31_536_000_000 }));
    const itinerary = [{
      date: '2026-05-08',
      day: 1,
      region: 'Compact Home',
      spots: [
        { time: '09:00', name: 'Station Coffee', type: 'food', note: 'Breakfast before train', address: 'Central Station' },
        { time: '10:30', name: 'Museum Gate', type: 'ticket', note: 'Booking QR ready', address: 'Museum Road' },
        { time: '13:00', name: 'Market Lunch', type: 'food', note: 'Seafood lane', address: 'Market Street' },
        { time: '16:00', name: 'Souvenir Shop', type: 'shopping', note: 'Gifts', address: 'Old Town' },
      ],
    }];
    localStorage.setItem('boss-japan-tracker', JSON.stringify({
      schemaVersion: 3,
      lastTab: 'dashboard',
      budget: 20000,
      rate: 20,
      activeTripId: 'compact_home_trip',
      tripName: 'Compact Home Test',
      tripDateRange: { start: '2026-05-08', end: '2026-05-08' },
      customItinerary: itinerary,
      trips: [{
        id: 'compact_home_trip',
        name: 'Compact Home Test',
        destinationSummary: 'Compact Home',
        startDate: '2026-05-08',
        endDate: '2026-05-08',
        homeCurrency: 'HKD',
        currencies: ['HKD', 'JPY'],
        timezones: ['Asia/Hong_Kong'],
        version: 1,
        active: true,
        itinerary,
        createdAt: 1,
        updatedAt: 1,
      }],
      receipts: [
        { id: 'recent_1', store: 'Station Coffee', total: 600, date: '2026-05-08', time: '09:05', category: 'food', payment: 'cash', personId: 'p_boss', splitMode: 'shared', createdAt: 6 },
        { id: 'recent_2', store: 'Museum Gate', total: 1200, date: '2026-05-08', time: '10:35', category: 'ticket', payment: 'credit', personId: 'p_boss', splitMode: 'shared', createdAt: 5 },
        { id: 'recent_3', store: 'Market Lunch', total: 1800, date: '2026-05-08', time: '13:10', category: 'food', payment: 'cash', personId: 'p_boss', splitMode: 'shared', createdAt: 4 },
        { id: 'recent_4', store: 'Souvenir Shop', total: 2200, date: '2026-05-08', time: '16:05', category: 'shopping', payment: 'credit', personId: 'p_boss', splitMode: 'shared', createdAt: 3 },
        { id: 'recent_5', store: 'Evening Snack', total: 500, date: '2026-05-08', time: '18:30', category: 'food', payment: 'cash', personId: 'p_boss', splitMode: 'shared', createdAt: 2 },
        { id: 'recent_6', store: 'Hotel Water', total: 300, date: '2026-05-08', time: '21:00', category: 'other', payment: 'cash', personId: 'p_boss', splitMode: 'shared', createdAt: 1 },
      ],
    }));
  });

  await page.goto(`${APP_ORIGIN}/travel-expense/compact/#dashboard`);
  await expect(page.locator('.dashboard-compact-itinerary-row')).toHaveCount(4);
  await expect(page.locator('.dashboard-compact-itinerary-row').first()).toContainText('09:00');
  await expect(page.locator('.dashboard-compact-itinerary-row').first()).toContainText('Station Coffee');
  await expect(page.locator('.dashboard-compact-itinerary-row').first()).toContainText('Breakfast before train');
  await expect(page.locator('.dashboard-compact-itinerary-row').first()).toContainText('¥ 600');
  await expect(page.locator('.dashboard-compact-recent-row')).toHaveCount(6);
  await expect(page.locator('.dashboard-compact-recent-row').first()).toContainText('Hotel Water');
  await expect(page.locator('.dashboard-compact-recent-row').last()).toContainText('Station Coffee');
});

test('every tab creates in place, preserves drafts on Back and never transmits typed destinations by default', async ({ page }) => {
  const calls = [];
  await page.route('**/*wikivoyage.org/**', route => { calls.push('search'); return route.abort(); });
  await page.route('**/openrouter/json', route => { calls.push('plan'); return route.abort(); });
  await openDashboard(page, false, { autoSync: false, persons: [{ id: 'prior', name: 'Old traveller', color: '#125869', emoji: 'A' }], shareRatios: { prior: 80 } });
  const trigger = page.getByRole('button', { name: '切換旅程 (Switch Trip)' });
  const dialog = page.getByRole('dialog', { name: '旅程資料' });
  for (const tab of ['行程', '紀錄', '天氣', '統計', '設定', '記帳']) {
    await openTab(page, tab);
    await trigger.click();
    await page.getByRole('button', { name: /建立新旅程/ }).click();
    await expect(dialog).toBeVisible();
    if (tab === '記帳') break;
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
  }
  await dialog.getByLabel('旅程名稱').fill('Summer');
  await dialog.getByLabel('目的地（選填）').fill('Australia');
  await expect(dialog.getByText(/AUD · 未設預算/)).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '繼續填寫' }).click();
  await expect(dialog.getByLabel('旅程名稱')).toHaveValue('Summer');
  const next = page.getByRole('button', { name: '下一步' });
  await next.click();
  await page.getByLabel('回程日期', { exact: true }).fill('2026-05-01');
  await expect(next).toBeDisabled();
  await page.getByLabel('選擇旅程日數').selectOption('3');
  await next.click();
  await page.getByLabel('主結算幣種').selectOption('HKD');
  await page.getByLabel('旅程總預算 · HKD').fill('123.456');
  await expect(next).toBeDisabled();
  await page.getByLabel('旅程總預算 · HKD').fill('123.45');
  await expect(page.getByText('每日約 HKD 41.15')).toBeVisible();
  await page.getByRole('button', { name: '上一步' }).click();
  await page.getByRole('button', { name: '上一步' }).click();
  await dialog.getByLabel('目的地（選填）').fill('Seoul');
  await expect(dialog.getByText(/HKD · 預算 123.45/)).toBeVisible();
  await dialog.getByRole('button', { name: '直接建立' }).click();
  await expect(trigger).toContainText('Summer');
  await expect(page.locator('.journey-shell')).toHaveAttribute('data-active-tab', 'scan');
  await expect.poll(() => page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('boss-japan-tracker'));
    return [state.trips.length, state.trips.filter(t => t.active).length, state.tripName, state.tripCurrency, state.budget,
      state.customItinerary.length, state.persons.some(p => p.id === 'prior'), state.peopleByTripId?.dash_trip?.[0]?.id,
      state.syncQueue.filter(x => x.type === 'trip' && x.entityId === state.activeTripId).length];
  })).toEqual([2, 1, 'Summer', 'HKD', 123.45, 3, false, 'prior', 1]);
  await expect(page.locator('.scan-amount-launch')).toContainText('HKD · 記帳');
  await page.getByRole('button', { name: '手動', exact: true }).click();
  await expect(page.getByRole('dialog').getByLabel('貨幣', { exact: true })).toHaveValue('HKD');
  expect(calls).toEqual([]);
});

test('a cancelled itinerary cannot create a trip when the service replies late', async ({ page }) => {
  await installPersonalAi(page,['kimi','google','mimo','openrouter','opencode'],false);
  let release, received;
  const pending = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { received = resolve; });
  await page.route('**/openrouter/json', async route => {
    received();
    await pending;
    await route.fulfill({ status: 500, json: { ok: false, error: 'temporary model unavailable' } });
  });
  await openDashboard(page, false, {
    credentialSession: 'wizard-cancellation-session',
    credentialSessionExpiresAt: new Date('2026-05-08T10:00:00+08:00').valueOf() + 60_000,
  });
  const trigger = page.getByRole('button', { name: '切換旅程 (Switch Trip)' });
  await trigger.click();
  await page.getByRole('button', { name: /建立新旅程/ }).click();
  await page.getByLabel('旅程名稱', { exact: true }).fill('Do not add');
  for (let step = 1; step <= 3; step++) await page.getByRole('button', { name: '下一步' }).click();
  await page.getByRole('button', { name: /用 AI 排行程並建立/ }).click();
  await started;
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '放棄草稿' }).click();
  const settled = page.waitForResponse(response => response.url().includes('/openrouter/json'));
  release();
  await settled;
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await openTab(page, '記帳');
  await expect(trigger).toContainText('Dashboard Test');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('boss-japan-tracker')).trips.length)).toBe(1);
});

test('a wizard quota rejection is a hard stop; manual creation remains an explicit option', async ({ page }) => {
  await installPersonalAi(page,['kimi','google','mimo','openrouter','opencode'],false);
  let attempts = 0;
  await page.route('**/openrouter/json', route => { attempts++; return route.fulfill({ status: 429, json: { ok: false, error: 'Quota' } }); });
  await openDashboard(page, false, {
    credentialSession: 'wizard-quota-session',
    credentialSessionExpiresAt: new Date('2026-05-08T10:00:00+08:00').valueOf() + 60_000,
  });
  await page.getByRole('button', { name: '切換旅程 (Switch Trip)' }).click();
  await page.getByRole('button', { name: /建立新旅程/ }).click();
  await page.getByLabel('旅程名稱', { exact: true }).fill('春天');
  await page.getByLabel('目的地（選填）').fill('Jeju');
  for (let step = 1; step <= 3; step++) await page.getByRole('button', { name: '下一步' }).click();
  await page.getByRole('dialog').locator('textarea').fill('日出');
  await page.getByRole('button', { name: /用 AI 排行程並建立/ }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('quota');
  await expect(page.getByRole('dialog').locator('textarea')).toHaveValue('日出');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('boss-japan-tracker')).trips.length)).toBe(1);
  await page.getByRole('button', { name: '建立旅程', exact: true }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('boss-japan-tracker')).customItinerary[0].note)).toBe('日出');
  expect(attempts).toBe(1);
});
