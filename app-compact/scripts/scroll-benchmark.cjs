// Compare locally served Compact production builds using the same disposable itinerary.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const urls = process.argv.slice(2).map(value => new URL(value));
assert(urls.length > 0 && urls.every(url => url.protocol === 'http:' && url.hostname === '127.0.0.1'));
const trials = Number(process.env.SCROLL_TRIALS || 5);
const input = process.env.SCROLL_INPUT || 'mouse';
assert(input === 'mouse' || input === 'touch');
const viewport = { width: 390, height: 844 };

async function measure(browser, url) {
  const context = await browser.newContext({ viewport, hasTouch: input === 'touch', isMobile: input === 'touch', serviceWorkers: 'block' });
  try {
    await context.route('**/*', route => new URL(route.request().url()).origin === url.origin
      ? route.continue() : route.abort());
    await context.addInitScript(() => {
      const date = '2026-12-03';
      const spots = Array.from({ length: 24 }, (_, i) => ({
        name: '測試站 ' + (i + 1), type: 'sightseeing', time: String(i).padStart(2, '0') + ':00',
        address: 'Osaka Station', note: '步行至下一站',
      }));
      window.__disable_supabase_configured = true;
      localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 60000 }));
      localStorage.setItem('boss-japan-tracker', JSON.stringify({
        lastTab: 'timeline', autoSync: false, receipts: [], tripDateRange: { start: date, end: date },
        customItinerary: [{ date, day: 1, region: '大阪', spots }],
      }));
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(new URL('#timeline', url).href);
    await page.getByText('測試站 24', { exact: true }).first().waitFor({ state: 'attached' });
    assert.equal(await page.locator('.planner-stop-group').count(), 24);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(800);
    const client = await context.newCDPSession(page);
    await page.evaluate(() => {
      window.scrollFrames = [];
      function sample(time) {
        window.scrollFrames.push([time, scrollY]);
        window.scrollRequest = requestAnimationFrame(sample);
      }
      window.scrollRequest = requestAnimationFrame(sample);
    });
    // Overshoot the return gesture to absorb touch slop and finish at the top.
    for (const yDistance of [-2200, 2400]) {
      await client.send('Input.synthesizeScrollGesture', {
        x: 160, y: 480, yDistance, speed: 1600, gestureSourceType: input, preventFling: true,
      });
    }
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const frames = await page.evaluate(() => {
      cancelAnimationFrame(window.scrollRequest);
      return window.scrollFrames;
    });
    const intervals = frames.slice(1).flatMap(([t,y], i) => y !== frames[i][1] ? [t - frames[i][0]] : []);
    const maxScroll = Math.max(...frames.map(f => f[1]));
    assert(maxScroll >= 2100 && maxScroll <= 2300 && frames.at(-1)[1] < 10,
      'Incomplete gesture: peak ' + maxScroll + ', final ' + frames.at(-1)[1]);
    assert(intervals.length > 10);
    assert.deepEqual(errors, []);
    intervals.sort((a,b) => a-b);
    return { framesInMotion: intervals.length, p95ms: +intervals[Math.floor(intervals.length * .95)].toFixed(1),
      over25ms: intervals.filter(v => v > 25).length, maxScroll };
  } finally {
    await context.close();
  }
}

(async () => {
  const browser = await chromium.launch({ channel: 'chromium', args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  try {
    for (let n = 0; n < trials; n++) {
      for (const url of n % 2 ? [...urls].reverse() : urls) {
        console.log(JSON.stringify({ build: url.pathname, input, trial: n + 1, ...await measure(browser, url) }));
      }
    }
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
