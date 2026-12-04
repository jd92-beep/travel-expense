import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';

// Serve both production builds locally. Pass the two entry URLs, including their base paths.
const cpuRate = Number(process.env.COMPACT_BENCH_CPU_RATE || 1);
assert.ok(Number.isInteger(cpuRate) && cpuRate >= 1);
const urls = process.argv.slice(2).map(value => new URL(value));
assert.equal(urls.length, 2);
for (const url of urls) {
  assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname));
  assert.ok(url.protocol === 'http:' && !url.username && !url.password && !url.search && !url.hash);
}

function seed() {
  window.__disable_supabase_configured = true;
  const itinerary = Array.from({ length: 14 }, (_, day) => ({
    day: day + 1, date: '2026-12-' + String(day + 1).padStart(2, '0'), region: '京都',
    currency: 'JPY', timezone: 'Asia/Tokyo',
    spots: Array.from({ length: 8 }, (_, i) => ({
      id: day + '-' + i, name: '京都駅 ' + i, type: 'food', time: String(i + 8).padStart(2, '0') + ':00',
    })),
  }));
  const trip = { id: 'fixture', name: '京都', startDate: itinerary[0].date,
    endDate: itinerary.at(-1).date, active: true, itinerary, currencies: ['JPY', 'HKD'] };
  localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 86400000 }));
  localStorage.setItem('boss-japan-tracker', JSON.stringify({ schemaVersion: 4, trips: [trip],
    activeTripId: trip.id, customItinerary: itinerary, receipts: [], autoSync: false, themePreference: 'pocket_planner' }));
}

async function measure(browser, url) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    await context.route('**/*', async route => {
      const request = route.request();
      const headers = await request.allHeaders();
      if (new URL(request.url()).origin !== url.origin || request.method() !== 'GET' || headers.authorization || headers.cookie) {
        return route.abort();
      }
      return route.continue();
    });
    await context.routeWebSocket('**/*', socket => socket.close());
    await context.addInitScript(seed);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url.href + '#timeline');
    await page.getByRole('button', { name: '多日', exact: true }).click();
    const grid = page.locator('.planner-grid-scroll');
    await grid.waitFor();
    assert.equal(await grid.locator('.planner-time-block').count(), 112);
    await page.waitForTimeout(400);
    const point = await grid.evaluate(el => {
      el.scrollLeft = 0;
      window.scrollTo(0, el.getBoundingClientRect().top + scrollY - 50);
      const box = el.getBoundingClientRect();
      const point = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + 160) };
      if (!el.contains(document.elementFromPoint(point.x, point.y))) throw Error('Scroll target covered');
      return point;
    });
    await page.waitForTimeout(150);
    const pager = page.locator('.planner-calendar-pager span');
    const initial = await pager.textContent();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuRate });
    await cdp.send('Performance.enable');
    const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
    const before = await metrics();
    await grid.evaluate(el => {
      const block = el.querySelector('.planner-time-block');
      const props = Object.keys(block).find(key => key.startsWith('__reactProps$'));
      if (!props) throw Error('React host property instrumentation unavailable');
      let previous = block[props], changes = 0, start, frame;
      const frames = [];
      function sample(now) {
        if (start !== undefined) frames.push(now - start);
        start = now;
        if (previous !== block[props]) changes++;
        previous = block[props];
        frame = requestAnimationFrame(sample);
      }
      frame = requestAnimationFrame(sample);
      window.finishCalendarSample = () => {
        cancelAnimationFrame(frame); frames.sort((a, b) => a - b);
        return { x: el.scrollLeft, sampledPropChanges: changes, frames: frames.length,
          p95Ms: Number(frames[Math.floor(frames.length * .95)].toFixed(1)) };
      };
    });
    await cdp.send('Input.synthesizeScrollGesture', { ...point, xDistance: -800, speed: 800, gestureSourceType: 'mouse' });
    const sample = await page.evaluate(() => window.finishCalendarSample());
    const after = await metrics();
    assert.ok(Math.abs(sample.x - 800) <= 2 && sample.frames > 10, JSON.stringify(sample));
    assert.notEqual(await pager.textContent(), initial);
    assert.deepEqual(errors, []);
    return { ...sample, taskMs: Math.round((after.TaskDuration - before.TaskDuration) * 1000),
      scriptMs: Math.round((after.ScriptDuration - before.ScriptDuration) * 1000), label: await pager.textContent() };
  } finally { await context.close(); }
}

const browser = await chromium.launch();
try {
  for (let trial = 1; trial <= 5; trial++) {
    for (const url of urls) console.log(JSON.stringify({ trial, cpuRate, build: url.pathname, ...await measure(browser, url) }));
  }
} finally { await browser.close(); }
