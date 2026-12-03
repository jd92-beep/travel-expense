import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { preview } from 'vite';

const base = '/travel-expense/compact/';
const folders = process.argv.slice(2);
if (!folders.length) folders.push('dist');
const pages = [
  ['dashboard', '主頁', '[aria-label="旅程總覽"]'],
  ['timeline', '行程', '.timeline-screen'],
  ['history', '紀錄', '.history-screen'],
  ['weather', '天氣', '.wx-station'],
  ['stats', '統計', '.stats-screen'],
  ['settings', '設定', '.settings-screen'],
  ['scan', '記帳', '.scan-page'],
];

function seed() {
  const date = '2026-11-20';
  const day = { date, day: 1, region: '京都', currency: 'JPY', timezone: 'Asia/Tokyo', spots: [{ id: 'a', name: '京都駅', time: '09:00' }] };
  const trip = { id: 'fixture', name: '京都旅程', startDate: date, endDate: date, itinerary: [day], active: true, currencies: ['HKD','JPY'] };
  localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 86400000 }));
  localStorage.setItem('boss-japan-tracker', JSON.stringify({ schemaVersion: 4, trips: [trip], activeTripId: trip.id, customItinerary: [day], receipts: [], rateMode: 'fixed', autoSync: false, themePreference: 'pocket_planner' }));
}

async function measure(page, [id, label, selector]) {
  const nav = page.getByRole('navigation', { name: '主要分頁', exact: true });
  let button = nav.getByRole('button', { name: label, exact: true });
  if (!await button.count()) {
    await nav.getByRole('button', { name: '更多', exact: true }).click();
    button = page.getByRole('dialog', { name: '更多旅程工具' }).getByRole('button', { name: new RegExp('^' + label) });
  }
  // Start on dispatch, so Playwright's locator/stability polling is outside the measurement.
  return button.evaluate((button, { id, selector }) => new Promise((done, reject) => {
    const start = performance.now();
    button.click();
    function sample() {
      const content = document.querySelector(selector);
      if (location.hash === '#' + id && content?.getBoundingClientRect().height > 0) {
        if (document.documentElement.scrollWidth > innerWidth + 1) return reject(new Error('Horizontal overflow on ' + id));
        return requestAnimationFrame(() => done(performance.now() - start));
      }
      if (performance.now() > start + 8000) return reject(new Error('Missing page ' + id));
      requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  }), { id, selector });
}

const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
try {
  for (const folder of folders) {
    const server = await preview({ configFile: false, envDir: false, base, logLevel: 'error', build: { outDir: resolve(folder) }, preview: { host: '127.0.0.1', port: 0 } });
    try {
      const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
      for (const width of [390, 1280]) {
        for (const reducedMotion of ['no-preference', 'reduce']) {
          const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 }, reducedMotion, serviceWorkers: 'block' });
          await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
          await context.addInitScript(seed);
          const page = await context.newPage();
          const errors = [];
          page.on('pageerror', e => errors.push(e.message));
          await page.goto(origin + base + '#scan');
          await page.locator('.scan-page').waitFor();
          const rounds = [];
          for (let i = 0; i < 3; i++) {
            const samples = [];
            for (const route of pages) samples.push(Math.round(await measure(page, route)));
            rounds.push(samples);
          }
          await page.goBack();
          await page.locator('.settings-screen').waitFor();
          await page.goForward();
          await page.locator('.scan-page').waitFor();
          assert.deepEqual(errors, []);
          console.log(JSON.stringify({ folder, width, reducedMotion, routes: pages.map(([id]) => id), milliseconds: rounds }));
          await context.close();
        }
      }
    } finally {
      await server.close();
    }
  }
} finally {
  await browser.close();
}
