import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { openTab, openTripTools, expectCurrentTab } from '../tests/helpers/journey-navigation.cjs';

const theme = process.env.COMPACT_CONTACT_SHEET_THEME || 'auto';
const out = process.env.COMPACT_CONTACT_SHEET_OUT || path.join('/tmp', 'compact-contact-sheet-' + Date.now());
const width = Number(process.env.COMPACT_CONTACT_WIDTH || 390);
const base = process.env.COMPACT_CONTACT_SHEET_BASE_URL;
const motion = process.env.COMPACT_CONTACT_MOTION || 'reduce';
if (!base && process.argv[2] !== '--capture') {
  // Use the same disposable server as the browser tests. Never load .env.local.
  const result = spawnSync(process.execPath, ['scripts/run-with-dev-server.mjs', '--', process.execPath,
    fileURLToPath(import.meta.url), '--capture', theme, out, String(width), motion], { stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}
const url = new URL(base || process.env.COMPACT_TEST_ORIGIN + '/travel-expense/compact/');
if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Contact sheet needs a local fixture server');
const [, , , selectedTheme = theme, output = out, captureWidth = String(width), reducedMotion = motion] = process.argv;
const mobile = Number(captureWidth) < 768;
const viewport = { width: Number(captureWidth), height: !mobile ? 960 : Number(captureWidth) < 370 ? 720 : 844 };
const tabs = [
  ['dashboard', '主頁', '.journey-cover img'], ['scan', '記帳', '.scan-stamp-shutter'],
  ['history', '紀錄', '.history-ledger-row'], ['weather', '天氣', '.wx-overview'],
  ['stats', '統計', '.stats-screen'], ['settings', '設定', '.settings-screen'], ['timeline', '行程', '.timeline-day'],
];
function seed(themePreference) {
  window.__disable_supabase_configured = true;
  const itinerary = [
    { date: '2026-12-03', day: 1, region: '名古屋市區', country: 'JP', timezone: 'Asia/Tokyo', currency: 'JPY',
      lodging: { name: '名古屋花園酒店', address: '名古屋市中村區', checkIn: '15:00', checkOut: '11:00', bookingRef: 'EXAMPLE-STAY' },
      spots: [
        { id: 'arrive', name: '香港 HKG → 名古屋 NGO', type: 'flight', time: '08:30', timeEnd: '11:50', address: '中部國際機場', note: '抵埗後先買交通卡。' },
        { id: 'lunch', name: '名古屋站・手羽先午餐', type: 'food', time: '13:30', address: 'Nagoya Station' },
        { id: 'walk', name: '榮町夜景散步', type: 'sightseeing', time: '18:00' },
      ] },
    { date: '2026-12-04', day: 2, region: '京都', timezone: 'Asia/Tokyo', spots: [{ name: '清水寺', type: 'sightseeing', time: '10:00' }] },
    { date: '2026-12-05', day: 3, region: '嵐山', timezone: 'Asia/Tokyo', spots: [] },
    { date: '2026-12-06', day: 4, region: '大阪', timezone: 'Asia/Tokyo', spots: [] },
    { date: '2026-12-07', day: 5, region: '關西機場', timezone: 'Asia/Tokyo', spots: [] },
  ];
  const trip = { id: 'visual_trip', name: '名古屋・京都慢遊', destinationSummary: '名古屋 / 京都', startDate: itinerary[0].date,
    endDate: itinerary.at(-1).date, budget: 12000, homeCurrency: 'HKD', currencies: ['JPY', 'HKD'], timezones: ['Asia/Tokyo'],
    itinerary, version: 1, active: true, createdAt: 1, updatedAt: 1 };
  localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 86400000 }));
  localStorage.setItem('boss-japan-tracker', JSON.stringify({
    schemaVersion: 4, lastTab: 'dashboard', autoSync: false, themePreference, activeTripId: trip.id, trips: [trip],
    customItinerary: itinerary, tripDateRange: { start: trip.startDate, end: trip.endDate },
    budget: trip.budget, rate: 20, rateMode: 'fixed', tripCurrency: 'JPY',
    persons: [{ id: 'a', name: '阿晴', color: '#286774' }, { id: 'b', name: '小明', color: '#674974' }],
    shareRatios: { a: 1, b: 1 },
    receipts: [['名古屋駅弁', 2800, 'food', '10:45'], ['JR Ticket Counter', 8800, 'transport', '14:10'],
      ['名古屋花園酒店', 22000, 'lodging', '15:30'], ['榮町珈琲店', 1600, 'food', '17:30']].map(([store, total, category, time], i) =>
      ({ id: 'r' + i, sourceId: 'visual_r' + i, tripId: trip.id, store, total, category, time, date: trip.startDate,
        payment: i % 2 ? 'credit' : 'cash', personId: i % 2 ? 'a' : 'b', currency: 'JPY', hkdAmount: total / 20, splitMode: 'shared', createdAt: i + 1 })),
  }));
}

const browser = await chromium.launch();
try {
  await mkdir(output, { recursive: true });
  const page = await browser.newPage({ viewport, isMobile: mobile, hasTouch: mobile, reducedMotion, serviceWorkers: 'block' });
  const failures = [];
  page.on('pageerror', e => failures.push(e.message));
  page.on('console', msg => {
    if (['warning', 'error'].includes(msg.type()) && !/Reduced Motion enabled|NO_COLOR/.test(msg.text())) failures.push(msg.text());
  });
  page.on('response', r => { if (r.status() >= 400) failures.push(r.status() + ' ' + new URL(r.url()).pathname); });
  const date = '2026-12-03';
  const time = Array.from({ length: 24 }, (_, i) => date + 'T' + String(i).padStart(2, '0') + ':00');
  await page.clock.setFixedTime(new Date(date + 'T02:00:00Z'));
  await page.route('**/*', route => {
    const target = new URL(route.request().url());
    if (target.origin === url.origin) return route.continue();
    if (target.hostname === 'api.open-meteo.com') return route.fulfill({ json: {
      timezone: 'Asia/Tokyo',
      hourly: { time, temperature_2m: time.map((_, i) => 14 + Math.round(8 * Math.sin(i / 8))), weather_code: time.map(() => 2),
        precipitation_probability: time.map(() => 10), relative_humidity_2m: time.map(() => 65), wind_speed_10m: time.map(() => 12) },
      daily: { time: [date], temperature_2m_min: [14], temperature_2m_max: [22], weather_code: [2], sunrise: [date + 'T06:42'], sunset: [date + 'T16:41'] },
    } });
    return route.fulfill({ json: {} });
  });
  await page.addInitScript(seed, selectedTheme);
  await page.goto(url.href, { waitUntil: 'networkidle' });
  const captures = [];
  async function capture(id, label) {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(reducedMotion === 'reduce' ? 100 : 480);
    if (id === 'dashboard') {
      const motion = await page.locator('.journey-cover').first().evaluate(async cover => {
        const style = getComputedStyle(cover, '::after');
        const flight = cover.getAnimations({ subtree: true }).find(a => a.animationName === 'journey-flyover');
        if (flight) { flight.pause(); await flight.ready; flight.currentTime = 2100; }
        return { name: style.animationName, asset: style.backgroundImage.includes('sky-express'), lite: document.documentElement.classList.contains('fx-lite') };
      });
      const enabled = reducedMotion !== 'reduce' && !motion.lite;
      if (enabled !== motion.asset || enabled !== (motion.name === 'journey-flyover')) failures.push('cover: incorrect motion preference');
    }
    const file = id + '.png';
    await page.screenshot({ path: path.join(output, file) });
    const metrics = await page.evaluate(() => {
      const dock = Array.from(document.querySelectorAll('[aria-label="主要分頁"]')).find(n => n.offsetWidth)?.getBoundingClientRect();
      const rail = document.querySelector('.timeline-rail-beam')?.getBoundingClientRect();
      const main = document.querySelector('.timeline-main')?.getBoundingClientRect();
      return { theme: document.documentElement.dataset.appTheme, scrollWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
        dockVisible: Boolean(dock && dock.top < innerHeight && dock.bottom > 0),
        timelineRailClear: !rail || !main || rail.right <= main.left + 1 };
    });
    captures.push({ id, label, file, ...metrics });
    if (selectedTheme !== 'auto' && metrics.theme !== selectedTheme) failures.push(id + ': wrong theme');
    if (metrics.scrollWidth > viewport.width + 1 || !metrics.dockVisible || !metrics.timelineRailClear) failures.push(id + ': layout');
  }
  for (const [id, label, selector] of tabs) {
    await openTab(page, label);
    await expectCurrentTab(page, id);
    await page.locator(selector).first().waitFor({ state: 'visible', timeout: 10000 });
    await capture(id, label);
    if (id === 'dashboard') {
      // This five-day fixture must fit before any touch. Longer trips still scroll.
      const visible = await page.locator('.journey-overview .journey-day-rail').evaluate(rail => {
        const box = rail.getBoundingClientRect();
        return [...rail.querySelectorAll('button')].filter(item => {
          const rect = item.getBoundingClientRect();
          return rect.left >= box.left - 1 && rect.right <= box.right + 1 && rect.width >= 44;
        }).length;
      });
      if (viewport.width >= 320 && visible !== 5) failures.push('home: visible date targets ' + visible);
    }
    if (id === 'history') {
      const contrast = await page.locator('.history-chip.active').first().evaluate(chip => {
        const luma = css => {
          const ctx = document.createElement('canvas').getContext('2d');
          ctx.fillStyle = css;
          ctx.fillRect(0,0,1,1);
          const rgb = [...ctx.getImageData(0,0,1,1).data].slice(0,3).map(v => v / 255)
            .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
          return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
        };
        const style = getComputedStyle(chip), a = luma(style.color), b = luma(style.backgroundColor);
        return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
      });
      if (!(contrast >= 4.5)) failures.push('history: active category contrast ' + contrast.toFixed(2));
    }
    if (id === 'weather') {
      const sunlight = page.locator('.wx-sunlight');
      await sunlight.waitFor({ state: 'visible', timeout: 6000 });
      if ((await sunlight.locator('time').allTextContents()).join('/') !== '06:42/16:41') failures.push('weather: daylight');
      await page.locator('.wx-overview').first().evaluate(card => card.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await page.locator('.wx-overview').first().screenshot({ path: path.join(output, 'daylight.png'), animations: 'disabled' });
      await page.locator('.wx-trend').first().screenshot({ path: path.join(output, 'trend.png'), animations: 'disabled' });
    }
    if (id === 'scan') {
      await page.getByRole('button', { name: '手動', exact: true }).click();
      await page.getByRole('dialog', { name: '手動記一筆' }).waitFor();
      await capture('editor', '手動記帳');
      await page.keyboard.press('Escape');
    }
  }
  for (const [id, label] of [['calendar', '多日'], ['map', '地圖'], ['flights', '航班'], ['stays', '住宿'], ['list', '清單'], ['play', '小遊戲']]) {
    const group = ['calendar', 'map'].includes(id) ? page.getByLabel('行程工具', { exact: true }) : await openTripTools(page);
    await group.getByRole('button', { name: label, exact: true }).click();
    await page.getByRole('dialog', { name: '旅程工具面板' }).waitFor({ state: 'hidden' });
    await capture(id, label);
  }
  const columns = mobile ? 4 : 2;
  const thumb = Math.min(640, viewport.width);
  const html = '<!doctype html><meta charset="utf-8"><title>沿途</title><style>body{margin:16px;background:#e2e9eb;color:#203f44;font:600 16px/2 system-ui;display:grid;gap:16px;grid-template-columns:repeat(' + columns + ',' + thumb + 'px)}figure{margin:0}img{width:100%;display:block}</style>' +
    captures.map(x => '<figure><figcaption>' + x.label + '</figcaption><img src="' + x.file + '"></figure>').join('');
  const contactHtml = path.join(output, 'contact.html');
  await writeFile(contactHtml, html);
  const sheet = await browser.newPage({ viewport: { width: (thumb + 16) * columns + 16, height: 600 } });
  await sheet.goto('file://' + path.resolve(contactHtml));
  const contactSheet = path.join(output, 'mobile-contact-sheet.png');
  await sheet.screenshot({ path: contactSheet, fullPage: true });
  console.log(JSON.stringify({ viewport, contactSheet, captures, failures }, null, 2));
  if (failures.length) process.exitCode = 1;
} finally {
  await browser.close();
}
