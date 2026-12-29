const { test, expect } = require('@playwright/test');
const { openTab, expectCurrentTab, openTripTools } = require('./helpers/journey-navigation.cjs');
const fs = require('node:fs');
const path = require('node:path');

const APP_ORIGIN = process.env.COMPACT_TEST_ORIGIN || 'http://127.0.0.1:8903';
const APP_URL = `${APP_ORIGIN}/travel-expense/compact/`;
const QA_DIR = process.env.COMPACT_QA_SCREENSHOT_DIR || '';

async function seedState(page, themePreference = 'alpine_postcard') {
  await page.route(/https:\/\/(?:open\.er-api\.com|[^/]*open-meteo\.com|www\.jma\.go\.jp|fonts\.googleapis\.com|fonts\.gstatic\.com)\//, (route) =>
    route.fulfill({ status: 200, json: { rates: { HKD: 1, JPY: 20 }, results: [] } }));
  await page.route('**/secrets.local.js', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: 'window.DEV_SECRETS = {};' }));
  await page.addInitScript((theme) => {
    window.__disable_supabase_configured = true;
    if (sessionStorage.getItem('upgrade-fixture-seeded')) return;
    sessionStorage.setItem('upgrade-fixture-seeded', '1');
    localStorage.clear();
    const spotsDay1 = Array.from({ length: 12 }, (_, idx) => ({
      id: `spot-d1-${idx}`,
      name: `名古屋行程站點 ${idx + 1}`,
      type: idx === 0 ? 'transport' : idx % 3 === 0 ? 'food' : 'sightseeing',
      time: `${String(8 + idx).padStart(2, '0')}:00`,
      address: `Nagoya Spot ${idx + 1}`,
      note: '備註資料用來增加行程卡高度確保可以向下捲動頁面',
    }));
    const itinerary = [
      { date: '2026-12-03', day: 1, region: '名古屋市區', timezone: 'Asia/Tokyo', spots: spotsDay1 },
      { date: '2026-12-04', day: 2, region: '京都嵐山', timezone: 'Asia/Tokyo', spots: [{ id: 'spot-d2-1', name: '嵐山竹林', type: 'sightseeing', time: '09:30' }] },
      { date: '2026-12-05', day: 3, region: '大阪難波', timezone: 'Asia/Tokyo', spots: [{ id: 'spot-d3-1', name: '心齋橋', type: 'shopping', time: '14:00' }] },
    ];
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 31_536_000_000 }));
    localStorage.setItem('boss-japan-tracker', JSON.stringify({
      schemaVersion: 4,
      autoSync: false,
      themePreference: theme,
      activeTripId: 'trip_upgrade_0450',
      tripName: '名古屋南島測試',
      tripDateRange: { start: '2026-12-03', end: '2026-12-05' },
      trips: [{
        id: 'trip_upgrade_0450',
        name: '名古屋南島測試',
        destinationSummary: '名古屋 / 京都 / 大阪',
        startDate: '2026-12-03',
        endDate: '2026-12-05',
        homeCurrency: 'HKD',
        currencies: ['HKD', 'JPY'],
        timezones: ['Asia/Tokyo'],
        budget: 50000,
        version: 1,
        active: true,
        itinerary,
        createdAt: 1,
        updatedAt: 1,
      }],
      customItinerary: itinerary,
      persons: [{ id: 'p_boss', name: 'Boss', emoji: 'B', color: '#286774' }],
      receipts: [],
      lastTab: 'timeline',
    }));
  }, themePreference);
}

test('alpine_postcard itinerary day rail scrolls upward with the page across schedule, calendar, and route views', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedState(page, 'alpine_postcard');
  await page.goto(`${APP_URL}#timeline`);
  const rail = page.locator('.timeline-screen .journey-day-rail');
  await expect(rail).toBeVisible();

  for (const viewLabel of ['日程', '多日', '地圖']) {
    await page.getByLabel('行程工具', { exact: true }).getByRole('button', { name: viewLabel, exact: true }).click();
    await page.evaluate(() => window.scrollTo(0, 0));
    const position = await rail.evaluate((el) => getComputedStyle(el).position);
    expect(position, `${viewLabel} day rail position`).not.toBe('sticky');

    const beforeTop = await rail.evaluate((el) => el.getBoundingClientRect().top);
    await page.evaluate(() => window.scrollTo(0, 260));
    const afterTop = await rail.evaluate((el) => el.getBoundingClientRect().top);
    expect(afterTop, `${viewLabel} day rail should scroll upward`).toBeLessThan(beforeTop - 150);
  }

  if (QA_DIR) {
    fs.mkdirSync(QA_DIR, { recursive: true });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.getByLabel('行程工具', { exact: true }).getByRole('button', { name: '日程', exact: true }).click();
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(QA_DIR, 'alpine-itinerary-mobile.png') });
  }
});

test('7-tab bottom bar keeps 記帳 centered, renders custom SVG icons across themes, and moves 旅程工具 into Settings', async ({ page }) => {
  await seedState(page, 'japan_washi');
  await page.goto(`${APP_URL}#scan`);
  const nav = page.getByRole('navigation', { name: '主要分頁', exact: true });
  const buttons = nav.getByRole('button');
  await expect(buttons).toHaveCount(7);
  await expect(page.getByRole('button', { name: '更多', exact: true })).toHaveCount(0);

  const expected = ['主頁', '行程', '紀錄', '記帳', '天氣', '統計', '設定'];
  for (let i = 0; i < expected.length; i += 1) {
    await expect(buttons.nth(i)).toHaveAttribute('aria-label', expected[i]);
  }
  await expect(buttons.nth(3)).toHaveClass(/journey-dock-center/);

  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    expect(overflow, `horizontal overflow at ${width}px`).toBeLessThanOrEqual(0);
    const hasCustomIcons = await nav.evaluate((el) => el.querySelectorAll('svg.theme-tab-ico').length === 7);
    expect(hasCustomIcons, `custom theme SVG icons at ${width}px`).toBe(true);
  }

  if (QA_DIR) {
    fs.mkdirSync(QA_DIR, { recursive: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: path.join(QA_DIR, 'dock-390-japan_washi.png') });
    await page.setViewportSize({ width: 320, height: 667 });
    await page.screenshot({ path: path.join(QA_DIR, 'dock-320-japan_washi.png') });
  }

  await page.setViewportSize({ width: 390, height: 844 });
  const tools = await openTripTools(page);
  await expect(tools).toBeVisible();
  if (QA_DIR) {
    await page.screenshot({ path: path.join(QA_DIR, 'settings-trip-tools.png') });
  }

  for (const [label, view] of [['航班', 'flights'], ['住宿', 'stays'], ['清單', 'checklist'], ['小遊戲', 'play'], ['地圖', 'route']]) {
    const section = await openTripTools(page);
    await section.getByRole('button', { name: label, exact: true }).click();
    await expectCurrentTab(page, 'timeline');
    await expect(page.locator('.timeline-screen')).toHaveAttribute('data-planner-view', view);
  }

  // Verify themed SVG icons also swap cleanly when switching to dark and style themes via Settings UI.
  await openTab(page, '設定');
  const themeToggle = page.locator('[aria-controls="settings-theme-panel"]');
  if ((await themeToggle.getAttribute('aria-expanded')) !== 'true') {
    await themeToggle.click();
  }
  await expect(page.locator('#settings-theme-panel')).toBeVisible();
  for (const theme of ['tokyo_neon', 'tropical_candy', 'pixel_quest']) {
    const radio = page.locator(`input[name="app-theme"][value="${theme}"]`);
    await page.locator('label.theme-option').filter({ has: radio }).click();
    await expect(page.locator('html')).toHaveAttribute('data-app-theme', theme);
    await expect(nav.locator('svg.theme-tab-ico')).toHaveCount(7);
    if (QA_DIR && theme === 'tokyo_neon') {
      await page.screenshot({ path: path.join(QA_DIR, 'dock-390-tokyo_neon.png') });
    }
  }
});

test('before-login screen shows Nano Banana 3 hero and supports live theme switching without overflow', async ({ page }) => {
  await page.route(/https:\/\/fonts\.googleapis\.com\//, (route) => route.fulfill({ status: 200, body: '' }));
  await page.addInitScript(() => {
    window.__disable_supabase_configured = true;
    localStorage.clear();
    localStorage.setItem('boss-japan-tracker', JSON.stringify({ schemaVersion: 4, themePreference: 'japan_washi' }));
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(APP_URL);
  const panel = page.getByLabel('Travel Expense unlock');
  await expect(panel).toBeVisible();

  const hero = panel.locator('.entry-hero');
  await expect(hero).toHaveAttribute('data-hero-source', 'nano3');
  await expect.poll(() => hero.locator('img').evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);

  if (QA_DIR) {
    fs.mkdirSync(QA_DIR, { recursive: true });
    await page.screenshot({ path: path.join(QA_DIR, 'login-mobile-japan_washi.png') });
  }

  // Live theme switch on the login screen
  await page.getByRole('button', { name: '切換登入頁主題', exact: true }).click();
  const picker = page.getByRole('region', { name: '預覽外觀主題', exact: true });
  await expect(picker).toBeVisible();
  await picker.getByRole('button', { name: '東京霓虹', exact: true }).click();
  await expect(picker).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('data-app-theme', 'tokyo_neon');
  await expect(hero).toHaveAttribute('data-hero-source', 'nano3');
  await expect.poll(() => hero.locator('img').evaluate((img) => img.naturalWidth)).toBeGreaterThan(0);
  await hero.locator('img').evaluate((img) => img.decode());
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  if (QA_DIR) {
    await page.screenshot({ path: path.join(QA_DIR, 'login-mobile-tokyo_neon.png') });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.screenshot({ path: path.join(QA_DIR, 'login-desktop-tokyo_neon.png') });
  }
});
