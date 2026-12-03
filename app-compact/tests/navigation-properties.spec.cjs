const { test, expect } = require('@playwright/test');
const { openTab } = require('./helpers/journey-navigation.cjs');

const origin = process.env.COMPACT_TEST_ORIGIN || 'http://localhost:8903';
const base = origin + '/travel-expense/compact/';
const tabs = [
  ['dashboard', '主頁', '[aria-label="旅程總覽"]'], ['history', '紀錄', '.history-screen'],
  ['timeline', '行程', '.timeline-screen'], ['scan', '記帳', '.scan-page'],
  ['weather', '天氣', '.wx-station'], ['stats', '統計', '.stats-screen'], ['settings', '設定', '.settings-screen'],
];

async function setup(page) {
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.addInitScript(() => {
    window.__disable_supabase_configured = true;
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 86400000 }));
    if (!localStorage.getItem('boss-japan-tracker')) {
      const trip = { id: 'nav', active: true, name: '測試旅程', startDate: '2026-08-01', endDate: '2026-08-01', itinerary: [] };
      localStorage.setItem('boss-japan-tracker', JSON.stringify({ trips: [trip], activeTripId: trip.id, rateMode: 'fixed', autoSync: false }));
    }
  });
  await page.goto(base + '#scan');
  await expect(page.locator('.scan-page')).toBeVisible();
}

for (const [width, reducedMotion, seed] of [[360, 'reduce', 407], [390, 'no-preference', 962], [1280, 'reduce', 128], [1280, 'no-preference', 905]]) {
  test(`navigation history matches generated actions at ${width}px, ${reducedMotion}, seed ${seed}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ reducedMotion });
    await setup(page);
    const history = [3];
    let cursor = 0;
    let random = seed;
    const next = max => { random = (Math.imul(random, 1664525) + 1013904223) >>> 0; return random % max; };
    for (let step = 0; step < 24; step++) {
      const action = next(4);
      if (action === 0 && cursor > 0) {
        await page.goBack(); cursor--;
      } else if (action === 1 && cursor < history.length - 1) {
        await page.goForward(); cursor++;
      } else {
        const target = next(tabs.length);
        await openTab(page, tabs[target][1]);
        if (target !== history[cursor]) {
          history.splice(++cursor, Infinity, target);
        }
      }
      const [id,,selector] = tabs[history[cursor]];
      await expect(page).toHaveURL(base + '#' + id);
      await expect(page.locator('.journey-shell')).toHaveAttribute('data-active-tab', id);
      await expect(page.locator(selector)).toBeVisible();
    }
  });
}

test('a slow page keeps the current screen usable and its late response respects the latest destination', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await setup(page);
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  await page.route(/\/(?:tabs\/Settings\.tsx|assets\/Settings-[^/]+\.js)(?:\?.*)?$/, async route => {
    await hold;
    await route.continue();
  });
  try {
    await openTab(page, '設定');
    await expect(page.locator('.compact-route-pending')).toHaveText('載入分頁');
    await expect(page.locator('.scan-page')).toBeVisible();
    await openTab(page, '紀錄');
    await expect(page.locator('.history-screen')).toBeVisible();
  } finally {
    release();
  }
  await expect(page.locator('.compact-route-pending')).toHaveCount(0);
  await expect(page.locator('.journey-shell')).toHaveAttribute('data-active-tab', 'history');
  await page.goBack();
  await expect(page.locator('.settings-screen')).toBeVisible();
});
