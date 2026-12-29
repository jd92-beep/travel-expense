const { test, expect } = require('@playwright/test');
const { createHash } = require('node:crypto');
const { openTab } = require('./helpers/journey-navigation.cjs');

const origin = process.env.COMPACT_TEST_ORIGIN || 'http://127.0.0.1:8903';
const replay = process.env.PROPERTY_SEED || 'compact-ui-2026-12-02';
const dates = ['2026-12-01', '2026-12-02', '2026-12-03'];
const profiles = ['pocket_planner', 'alpine_postcard', 'night_ledger'];
const tripCurrencies = [['KRW', '₩'], ['EUR', '€'], ['GBP', '£']];

// A separate stream per property and profile keeps failures replayable if a sibling grows.
function generator(name) {
  let state = createHash('sha256').update(replay + ':' + name).digest().readUInt32LE();
  return (limit) => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return Math.floor(state / 2 ** 32 * limit);
  };
}

function shuffled(values, next) {
  const result = [...values];
  for (let end = result.length - 1; end > 0; end--) {
    const other = next(end + 1);
    [result[other], result[end]] = [result[end], result[other]];
  }
  return result;
}

const hourText = (hour) => String(hour).padStart(2, '0') + ':00';

async function seedPage(page, theme, hour, cities = ['Seoul', 'Jeju', 'Seogwipo'], today = dates[1]) {
  await page.clock.setFixedTime(new Date(today + 'T' + hourText(hour - 9) + ':20Z'));
  const itinerary = dates.map((date, i) => ({
    date, day: i + 1, region: cities[i], city: cities[i], country: 'KR', timezone: 'Asia/Seoul',
    spots: Array.from({ length: 12 }, (_, j) => ({
      id: 's-' + i + '-' + j, time: hourText(j + 8), name: '旅程 ' + (i + 1) + ' 站 ' + j, type: 'sightseeing',
    })),
  }));
  const trip = { id: 'ui-property-trip', name: '沿途試行', startDate: dates[0], endDate: dates.at(-1),
    active: true, version: 1, budget: 7000, currencies: [tripCurrencies[profiles.indexOf(theme)][0]], homeCurrency: 'HKD', timezones: ['Asia/Seoul'], itinerary };
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.addInitScript(({ trip, theme }) => {
    window.__disable_supabase_configured = true;
    // Occluded WebViews can withhold all intersection callbacks until a later foreground session.
    window.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } };
    if (sessionStorage.getItem('historical-ui-seeded')) return;
    sessionStorage.setItem('historical-ui-seeded', '1');
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 86_400_000 }));
    const currency = trip.currencies[0];
    const receipts = trip.itinerary.map((day, i) => ({ id: 'r' + i, sourceId: 'src' + i, tripId: trip.id, date: day.date,
      store: '測試餐點', currency, total: 101 + i, originalAmount: 101 + i, originalCurrency: currency, hkdAmount: 2 + i, category: 'food', createdAt: 1 }));
    localStorage.setItem('boss-japan-tracker', JSON.stringify({ schemaVersion: 4, activeTripId: trip.id, trips: [trip],
      globalSyncStatus: { pocket_planner: 'error', alpine_postcard: 'pushing', night_ledger: 'pulling' }[theme],
      syncError: 'Synthetic stale offline error', syncQueue: [],
      autoSync: false, receipts, tripCurrency: currency, rateMode: 'fixed', themePreference: theme, customItinerary: trip.itinerary }));
  }, { trip, theme });
}

function fullyPainted(element) {
  for (let node = element; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.visibility !== 'visible' || parseFloat(style.opacity) < .99) return false;
  }
  return element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0;
}

test.describe.configure({ mode: 'parallel' });

const routes = [
  ['主頁', '.journey-overview'], ['行程', '.timeline-screen'], ['記帳', '.scan-ledger'],
  ['紀錄', '.history-chip-rail'], ['天氣', '.wx-station'], ['統計', '.stats-command'], ['設定', '.settings-preview-controls'],
];

for (const [profileIndex, theme] of profiles.entries()) {
  test('all routes survive unavailable observers, viewport changes and foreground navigation in ' + theme, async ({ page }) => {
    const next = generator('shell:' + theme);
    const widths = shuffled([320 + next(48), 390 + next(90), 767, 768, 1024 + next(200), 1440 + next(280), 820 + next(130)], next);
    await seedPage(page, theme, 13);
    await page.goto(origin + '/travel-expense/compact/#dashboard');
    for (const [i, [label, panel]] of shuffled(routes, next).entries()) {
      const width = widths[i];
      await test.step(label + ' at ' + width, async () => {
        await page.setViewportSize({ width, height: 700 + next(160) });
        await page.emulateMedia({ reducedMotion: i % 2 ? 'reduce' : 'no-preference' });
        await openTab(page, label);
        const visible = page.locator(panel).first();
        await expect.poll(() => visible.evaluate(fullyPainted)).toBe(true);
        await expect(page.locator('.sync-status-indicator')).toHaveCount(1);
        const indicator = page.locator('.journey-topbar .sync-status-indicator');
        await expect(indicator).toHaveCount(1);
        await expect(indicator).not.toHaveText(/同步失敗|上傳中|下載中/);
        await expect(page.getByText('Synthetic stale offline error', { exact: false })).toHaveCount(0);
        const routeMotion = await page.locator('.compact-route').evaluate(element => ({
          duration: parseFloat(getComputedStyle(element).animationDuration),
          name: getComputedStyle(element).animationName,
          lite: document.documentElement.classList.contains('fx-lite'),
          direction: Number(element.dataset.direction),
        }));
        if (i % 2 || routeMotion.lite) expect(routeMotion.name).toBe('none');
        else if (routeMotion.direction) {
          expect(routeMotion.name).not.toBe('none');
          expect(routeMotion.duration).toBeGreaterThan(0);
          expect(routeMotion.duration).toBeLessThan(.5);
        }
        // On the smallest screens the design gives space to the trip switcher; sync errors still have their banner.
        if (width > 380) await expect(indicator).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
        if (label === '主頁') {
          const headline = page.locator('.pocket-focus');
          const numbers = page.locator('.pocket-tools');
          const a = await headline.boundingBox(), b = await numbers.boundingBox();
          expect(a.x).toBeGreaterThanOrEqual(0);
          expect(a.x + a.width).toBeLessThanOrEqual(width + 1);
          expect(a.x + a.width <= b.x + 1 || a.y + a.height <= b.y + 1).toBe(true);
        }
        if (label === '記帳') {
          for (const mode of ['語音', 'Email', '手動']) {
            const action = page.getByRole('button', { name: mode, exact: true });
            const bounds = await action.boundingBox();
            expect(bounds.x).toBeGreaterThanOrEqual(-1);
            expect(bounds.x + bounds.width).toBeLessThanOrEqual(width + 1);
          }
        }
        // An open trip selector must win hit testing over cards under the header.
        const trigger = page.getByRole('button', { name: '切換旅程 (Switch Trip)' }).first();
        await trigger.click();
        const item = page.locator('.journey-trip-menu:visible button').first();
        await item.click({ trial: true, timeout: 3000 });
        await page.keyboard.press('Escape');
        await expect(trigger).toBeFocused();
      });
    }
  });

  test('live-stop navigation and start/end edits follow the chosen spot in ' + theme, async ({ page }) => {
    const next = generator('timeline:' + theme);
    const liveHour = 11 + next(7);
    await seedPage(page, theme, liveHour);
    await page.setViewportSize({ width: [360 + next(90), 820 + next(180), 1280 + next(200)][profileIndex], height: 720 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(origin + '/travel-expense/compact/#timeline');
    const live = page.locator('.timeline-event.is-live');
    await expect(live).toContainText('旅程 2 站 ' + (liveHour - 8));
    await page.getByRole('button', { name: '查看目前行程' }).click();
    await expect(live).toBeInViewport();
    const userY = await page.evaluate(() => { window.scrollTo(0, 123); return window.scrollY; });
    await page.waitForTimeout(1450); // Historical correction timers also fired at 520, 900 and 1320 ms.
    expect(await page.evaluate(() => window.scrollY)).toBe(userY);

    for (const i of shuffled([0, 1, 2], next)) {
      const day = 1 + next(3), index = next(10);
      const name = '旅程 ' + day + ' 站 ' + index;
      const start = hourText(8 + next(10)), end = i === 0 ? '' : hourText(19 + next(4));
      await page.getByRole('group', { name: '選擇行程日子' }).getByRole('button', { name: new RegExp('^Day ' + day + ' ·') }).click();
      // Expenses belong to the ledger, never to the planned stops or map.
      await expect(page.locator('.timeline-day')).not.toContainText('測試餐點');
      const edit = page.getByLabel('Route actions for ' + name, { exact: true }).getByRole('button', { name: '編輯' });
      await edit.click();
      const sheet = page.getByRole('dialog', { name: '編輯行程點' });
      await sheet.getByLabel('開始時間').fill(start);
      await sheet.getByLabel('結束時間').fill(end);
      await sheet.getByRole('button', { name: '儲存', exact: true }).click();
      await expect(sheet).toHaveCount(0);
      await edit.click();
      await expect(sheet.getByLabel('開始時間')).toHaveValue(start);
      await expect(sheet.getByLabel('結束時間')).toHaveValue(end);
      await page.keyboard.press('Escape');
    }
    await openTab(page, '紀錄');
    for (const day of [1, 2, 3]) {
      const group = page.locator('.history-expandable-group').filter({ hasText: '2026年12月' + day + '日' });
      const row = group.locator('.history-ledger-amount');
      await expect(row).toContainText(tripCurrencies[profileIndex][1] + (100 + day));
      await expect(row).toContainText('HKD $' + (day + 1));
      await expect(group.locator('.history-day-subtotal')).toContainText(tripCurrencies[profileIndex][0] + ' ' + (100 + day));
    }
  });

  test('unsaved edits in each spot detail field can be kept or discarded in ' + theme, async ({ page }) => {
    const next = generator('spot-draft:' + theme);
    await seedPage(page, theme, 13);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 350 + next(190), height: 780 });
    await page.goto(origin + '/travel-expense/compact/#timeline');
    const day = page.getByRole('dialog', { name: '編輯 Day 2 行程' });
    await page.getByRole('button', { name: '編輯 Day 2 行程', exact: true }).click();
    const initialRegion = await day.getByLabel('地區').inputValue();
    await day.getByLabel('地區').fill('未儲存的地區');
    const spot = page.getByRole('dialog', { name: '編輯行程點' });
    for (const field of shuffled(['訂位編號', '名稱', '地址', '備註'], next)) {
      await day.getByRole('button', { name: '詳情', exact: true }).nth(next(10)).click();
      const input = spot.getByLabel(field, { exact: true });
      const draft = '草稿 ' + next(10000);
      await input.fill(draft);
      page.once('dialog', dialog => dialog.dismiss());
      await page.keyboard.press('Escape');
      await expect(input).toHaveValue(draft);
      page.once('dialog', dialog => dialog.accept());
      await spot.getByRole('button', { name: '取消', exact: true }).click();
      await expect(day.getByLabel('地區')).toHaveValue('未儲存的地區');
    }
    page.once('dialog', dialog => dialog.accept());
    await day.getByRole('button', { name: '取消', exact: true }).click();
    await page.getByRole('button', { name: '編輯 Day 2 行程', exact: true }).click();
    await expect(day.getByLabel('地區')).toHaveValue(initialRegion);
  });

  test('weather keeps place language, current hour, metric text and scroll position in ' + theme, async ({ page }) => {
    const next = generator('weather:' + theme);
    const hour = 10 + next(8);
    const unknown = ['春川市', '原州市', '忠州市'][profileIndex];
    const english = ['Chuncheon', 'Wonju', 'Chungju'][profileIndex];
    const cities = ['Seoul', 'Jeju', unknown];
    const labels = ['首爾', '濟州', unknown];
    await seedPage(page, theme, hour, cities, dates[0]);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: [320 + next(40), 420 + next(80), 1024 + next(450)][profileIndex], height: 750 });
    await page.route('https://geocoding-api.open-meteo.com/**', route => route.fulfill({ json: {
      results: [{ name: english, country_code: 'KR', latitude: 37.1, longitude: 127.5, timezone: 'Asia/Seoul' }],
    } }));
    const times = dates.flatMap(date => Array.from({ length: 24 }, (_, h) => date + 'T' + hourText(h)));
    const winds = times.map(() => 10 + next(80));
    await page.route('https://api.open-meteo.com/**', route => route.fulfill({ json: {
      timezone: 'Asia/Seoul', hourly: { time: times, temperature_2m: times.map((_, j) => j % 30), weather_code: times.map(() => 2),
        precipitation_probability: times.map(() => 100), relative_humidity_2m: times.map(() => 100), wind_speed_10m: winds,
        wind_gusts_10m: winds, uv_index: times.map(() => 10), cloud_cover: times.map(() => 100) },
    } }));
    await page.goto(origin + '/travel-expense/compact/#weather');
    for (const i of shuffled([0, 1, 2], next)) {
      await page.getByRole('button', { name: new RegExp('^Day ' + (i + 1) + ' ') }).click();
      await expect(page.locator('.wx-hours .wx-hour[aria-pressed="true"] time')).toHaveAttribute('datetime', dates[i] + 'T' + hourText(hour));
      await expect.poll(() => page.locator('.wx-hour[aria-pressed="true"]').evaluate(chip => {
        const item = chip.getBoundingClientRect(), rail = chip.parentElement.getBoundingClientRect();
        return item.left >= rail.left - 1 && item.right <= rail.right + 1;
      })).toBe(true);
      await expect(page.locator('.wx-places button[aria-pressed="true"]')).toHaveText(labels[i]);
      const headerFits = await page.locator('.wx-overview').evaluate(section =>
        ['.wx-overview-top', '.wx-condition'].every(selector => {
          const [a, b] = [...section.querySelector(selector).children].map(node => node.getBoundingClientRect());
          return a.right <= b.left + 1 || a.bottom <= b.top + 1;
        }));
      expect(headerFits).toBe(true);
      const chosen = next(24);
      await page.locator('.wx-hour').nth(chosen).click();
      await expect(page.locator('.wx-detail-title time')).toHaveAttribute('datetime', dates[i] + 'T' + hourText(chosen));
      await expect(page.locator('.wx-metrics dd')).toHaveText(['—', '100%', winds[i * 24 + chosen] + ' km/h', '100%']);
      expect(await page.locator('.wx-metrics dd, .wx-extra-readings > span').evaluateAll(values => values.every(value =>
        value.scrollWidth <= value.clientWidth + 1 && value.scrollHeight <= value.clientHeight + 1))).toBe(true);
      const settled = await page.evaluate(() => { window.scrollTo(0, 160); return window.scrollY; });
      await page.waitForTimeout(1400);
      expect(await page.evaluate(() => window.scrollY)).toBe(settled);
    }
    await openTab(page, '主頁');
    const summary = page.getByLabel('今日天氣摘要');
    await expect(summary).toHaveAttribute('title', /首爾/);
    await expect(summary).toContainText(hour + '°');
  });
}
