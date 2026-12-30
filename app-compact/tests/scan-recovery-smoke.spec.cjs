const {installPersonalAi} = require('./helpers/personal-ai.cjs');
const { test, expect } = require('@playwright/test');
const ORIGIN = process.env.COMPACT_TEST_ORIGIN || 'http://127.0.0.1:8903';
const APP = `${ORIGIN}/travel-expense/compact/`;
const STATE = 'boss-japan-tracker';
const otherReceipt = { id: 'osaka-dinner', sourceId: 'osaka-source', tripId: 'entry-osaka', store: '大阪晚餐', date: '2026-11-02', total: 3600, currency: 'JPY', originalCurrency: 'JPY', originalAmount: 3600, exchangeRate: 20, hkdAmount: 180, category: 'food', payment: 'cash', personId: 'p_boss', createdAt: 1 };
const savedCafe = { id: 'tokyo-cafe', sourceId: 'cafe-source', supabaseId: '11111111-1111-4111-8111-111111111111', tripId: 'entry-tokyo', store: '東京咖啡', date: '2026-10-20', total: 680, originalAmount: 680, currency: 'JPY', originalCurrency: 'JPY', exchangeRate: 10, hkdAmount: 68, category: 'food', payment: 'cash', personId: 'p_boss', createdAt: 2 };
test.use({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce', timezoneId: 'Asia/Hong_Kong' });

async function seed(page, receipts = [], statePatch = {}) {
  await installPersonalAi(page,['openrouter'],false);
  await page.route('**/*', route => new URL(route.request().url()).origin === ORIGIN ? route.fallback() : route.abort());
  await page.clock.setFixedTime(new Date('2026-10-20T04:00:00Z'));
  await page.addInitScript(({ receipts, otherReceipt, statePatch }) => {
    window.__disable_supabase_configured = true;
    if (localStorage.getItem('entry-seeded')) return;
    localStorage.setItem('entry-seeded', '1');
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 86400000 }));
    localStorage.setItem('boss-japan-tracker:credential-session:v1', JSON.stringify({ credentialSession: 'disposable-entry-session', credentialSessionExpiresAt: Date.now() + 86400000 }));
    const trip = (id, name, date, active) => ({ id, name, active, startDate: date, endDate: date, version: 1, itineraryVersion: 1, currencies: ['JPY'], timezones: ['Asia/Tokyo'], itinerary: [{ date, day: 1, currency: 'JPY', region: '東京', timezone: 'Asia/Tokyo', spots: [] }] });
    localStorage.setItem('boss-japan-tracker', JSON.stringify({
      autoSync: false, lastTab: 'scan', activeTripId: 'entry-tokyo', tripName: '東京 · 記帳測試', tripCurrency: 'JPY', rate: 20, rateMode: 'fixed',
      rateTable: { JPY: { currency: 'JPY', perHkd: 20, source: 'manual', fetchedAt: Date.now() }, USD: { currency: 'USD', perHkd: 0.128, source: 'manual', fetchedAt: Date.now() } },
      trips: [trip('entry-tokyo', '東京 · 記帳測試', '2026-10-20', true), trip('entry-osaka', '大阪 · 隔離測試', '2026-11-02', false)],
      receipts: [...receipts, otherReceipt],
      ...statePatch,
    }));
  }, { receipts, otherReceipt, statePatch });
  await page.goto(`${APP}#scan`);
  await expect(page.getByRole('button', { name: '手動', exact: true })).toBeVisible();
}
async function manual(page) {
  await page.getByRole('button', { name: '手動', exact: true }).click();
  return page.getByRole('dialog', { name: '手動記一筆' });
}
const saved = page => page.evaluate(key => JSON.parse(localStorage.getItem(key)), STATE);
async function openReceipt(page, name) {
  await page.getByLabel('主要分頁').getByRole('button', { name: '紀錄', exact: true }).click();
  await page.locator('.receipt-row').filter({ hasText: name }).first().click();
  return page.getByRole('dialog', { name: '編輯紀錄' });
}

for (const [size, mask] of [[2, 2], [5, 13], [7, 72]]) {
  test('partially saved batches retain selected incomplete rows for correction (' + size + ' rows)', async ({ page }) => {
    await seed(page);
    const dates = '2026-10-20';
    const rows = Array.from({ length: size }, (_, i) => ({ store: '測試餐點 ' + i,
      date: mask & (1 << i) ? '' : dates, total: 12.25 + i, currency: 'HKD', category: 'food', payment: 'cash' }));
    await page.route('**/openrouter/json', route => route.fulfill({ json: { ok: true, data: rows } }));
    await page.getByRole('button', { name: 'Email', exact: true }).click();
    await page.getByPlaceholder('貼上預訂確認信').fill('午餐及咖啡收據');
    await page.getByRole('button', { name: '解析文字' }).click();
    const review = page.locator('.batch-item');
    await expect(review).toHaveCount(size);
    const incomplete = rows.filter(r => !r.date);
    const complete = rows.filter(r => r.date);
    await page.getByRole('button', { name: /全部儲存|儲存已選/ }).click();
    await expect(review).toHaveCount(incomplete.length);
    const own = async () => (await saved(page)).receipts.filter(r => r.store.includes('測試餐點'));
    await expect.poll(async () => (await own()).map(r => r.total).sort((a, b) => a - b)).toEqual(complete.map(r => r.total));
    for (const [index, item] of incomplete.entries()) {
      await expect(review.nth(index).getByLabel('店名', { exact: true })).toHaveValue('⏳ ' + item.store);
      await review.nth(index).getByLabel('日期', { exact: true }).fill(dates);
    }
    await page.getByRole('button', { name: /全部儲存|儲存已選/ }).click();
    await expect(review).toHaveCount(0);
    const savedRows = await own();
    expect(savedRows.map(r => r.total).sort((a, b) => a - b)).toEqual(rows.map(r => r.total));
    expect(new Set(savedRows.map(r => r.id)).size).toBe(size);
    expect(savedRows.every(r => r.tripId === 'entry-tokyo' && r.date === dates)).toBe(true);
  });
}

for (const switches of [0, 1, 2, 3]) {
  test(`delayed OCR ${switches ? 'cannot populate another trip' : 'still completes after same-trip tab navigation'} (${switches} switches)`, async ({ page }) => {
    await seed(page);
    let release;
    let requested;
    const requestSeen = new Promise(resolve => { requested = resolve; });
    await page.route('**/openrouter/json', async route => {
      requested();
      await new Promise(resolve => { release = resolve; });
      await route.fulfill({ status: 200, json: { ok: true, data: { store: '延遲東京收據', date: '2026-10-20', total: 1000, currency: 'JPY', category: 'food', payment: 'cash' } } });
    });
    await page.locator('#scan-camera-input').setInputFiles({ name: 'delayed.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=', 'base64') });
    await requestSeen;
    await page.getByLabel('主要分頁').getByRole('button', { name: '紀錄', exact: true }).click();
    for (let i = 0; i < switches; i++) {
      await page.locator('.journey-trip-trigger:visible').click();
      await page.getByRole('button', { name: i % 2 ? /東京 · 記帳測試/ : /大阪 · 隔離測試/ }).click();
    }
    const response = page.waitForResponse('**/openrouter/json');
    release();
    await response;
    await expect(page.locator('.global-ocr-floating-badge')).toHaveCount(0);
    if (switches) {
      await expect(page.getByRole('dialog', { name: '編輯紀錄' })).toHaveCount(0);
      expect((await saved(page)).receipts.filter(r => r.store === '延遲東京收據')).toHaveLength(0);
    } else {
      const editor = page.getByRole('dialog', { name: '編輯紀錄' });
      await expect(editor.getByLabel('店名 / 項目')).toHaveValue('延遲東京收據');
      await editor.getByRole('button', { name: '儲存', exact: true }).click();
      expect((await saved(page)).receipts.find(r => r.store === '延遲東京收據')).toMatchObject({ tripId: 'entry-tokyo', total: 1000, hkdAmount: 50 });
    }
  });
}

test('batch imports stay in selected trip when another trip has the same dates', async ({ page }) => {
  const trip = (id, name, active) => ({ id, name, active, startDate: '2026-10-20', endDate: '2026-10-20', version: 1, currencies: ['JPY'], timezones: ['Asia/Tokyo'], itinerary: [{ date: '2026-10-20', day: 1, currency: 'JPY', spots: [] }] });
  await seed(page, [], { activeTripId: 'entry-osaka', tripName: '大阪 · 隔離測試', trips: [trip('entry-tokyo', '東京 · 記帳測試', false), trip('entry-osaka', '大阪 · 隔離測試', true)] });
  await page.route('**/openrouter/json', route => route.fulfill({ status: 200, json: { ok: true, data: [{ store: '大阪批次午餐', date: '2026-10-20', total: 1000, currency: 'JPY', category: 'food', payment: 'cash' }] } }));
  await page.getByRole('button', { name: 'Email', exact: true }).click();
  await page.getByPlaceholder('貼上預訂確認信').fill('大阪批次午餐收據');
  await page.getByRole('button', { name: '解析文字' }).click();
  await expect(page.locator('.batch-item')).toHaveCount(1);
  await page.getByRole('button', { name: /全部儲存|儲存已選/ }).click();
  await expect(page.locator('.batch-item')).toHaveCount(0);
  await expect.poll(async () => (await saved(page)).receipts.find(r => r.store.includes('大阪批次午餐'))).toMatchObject({ tripId: 'entry-osaka', tripLinkSource: 'explicit', total: 1000 });
});

test('Scan rate sheet remains in the viewport with normal tab animations', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await seed(page);
  await page.getByRole('button', { name: '匯率 Exchange Rate', exact: true }).click();
  const sheet = page.getByRole('dialog').locator('.modal');
  await expect(sheet).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath('scan-rate-contained.png'), animations: 'disabled' });
});

test('large JPEG is decoded once, scrubbed and bounded; late OCR does not replace a manual draft', async ({ page }) => {
  await seed(page);
  const bytes = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 3024; canvas.height = 4032;
    const context = canvas.getContext('2d');
    context.fillStyle = 'white'; context.fillRect(0, 0, 3024, 4032);
    context.fillStyle = 'black'; context.font = '104px sans-serif'; context.fillText('Sample 1234', 100, 200);
    const decode = window.createImageBitmap.bind(window);
    window.decodeCount = 0;
    window.draws = [];
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (...args) {
      if (args[0] instanceof ImageBitmap) window.draws.push([this.canvas.width, this.canvas.height]);
      return draw.apply(this, args);
    };
    const encode = HTMLCanvasElement.prototype.toBlob;
    window.retries = 0;
    HTMLCanvasElement.prototype.toBlob = function (done, type, quality) {
      if (type === 'image/jpeg' && (quality === .88 || quality === .7)) {
        window.retries++;
        return done(new Blob([new Uint8Array(quality === .88 ? 2500001 : 0)], { type }));
      }
      return encode.call(this, done, type, quality);
    };
    window.createImageBitmap = (...args) => { ++window.decodeCount; return decode(...args); };
    return canvas.toDataURL('image/jpeg', .96).split(',')[1];
  });
  const raw = Buffer.concat([Buffer.from(bytes, 'base64'), Buffer.from('synthetic-private-trailer')]);
  let release;
  const ready = new Promise(resolve => { release = resolve; });
  const pending = page.waitForRequest('**/openrouter/json');
  await page.route('**/openrouter/json', async route => {
    await ready;
    await route.fulfill({ json: { ok: true, data: { store: '相片午餐', total: 1234, date: '2026-10-20', category: 'food', payment: 'cash' } } });
  });
  await page.locator('#scan-camera-input').setInputFiles({ name: 'example.jpg', mimeType: 'image/jpeg', buffer: raw });
  const { image } = (await pending).postDataJSON();
  expect(await page.evaluate(() => window.decodeCount)).toBe(1);
  expect(await page.evaluate(() => window.retries)).toBe(2);
  expect(await page.evaluate(() => window.draws)).toEqual([[480,640],[1512,2016]]);
  const raster = Buffer.from(image.base64, 'base64');
  expect(raster.includes(Buffer.from('synthetic-private-trailer'))).toBe(false);
  expect(raster.length).toBeLessThan(raw.length);
  expect(await page.evaluate(async data => {
    const img = new Image();
    img.src = 'data:image/jpeg;base64,' + data;
    await img.decode();
    return [img.naturalWidth, img.naturalHeight];
  }, image.base64)).toEqual([1512, 2016]);
  console.log('Synthetic JPEG bytes, source → OCR:', raw.length, raster.length);
  const editor = await manual(page);
  await editor.getByLabel('店名 / 項目').fill('保留手動草稿');
  release();
  await expect(page.locator('.global-ocr-floating-badge')).toHaveCount(0);
  await expect(editor.getByLabel('店名 / 項目')).toHaveValue('保留手動草稿');
  await editor.getByRole('button', { name: '取消' }).click();
  await expect(page.getByLabel('店名 / 項目')).toHaveValue('相片午餐');
  await expect(page.locator('.photo-thumb img')).toHaveJSProperty('naturalWidth', 480);
});

test('bad image never leaves device and a batch stops at the first quota response', async ({ page }) => {
  await seed(page);
  let calls = 0;
  await page.route('**/openrouter/json', route => {
    calls++;
    return route.fulfill({ status: 429, json: { ok: false, error: 'Daily quota exceeded' } });
  });
  await page.locator('#scan-camera-input').setInputFiles({ name: 'bad.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('corrupt') });
  await expect(page.getByLabel('店名 / 項目')).toHaveValue('');
  expect(calls).toBe(0);
  await page.getByRole('button', { name: '取消' }).click();
  await page.getByRole('button', { name: 'Email', exact: true }).click();
  const data = await page.evaluate(() => document.createElement('canvas').toDataURL('image/png').split(',')[1]);
  await page.locator('#scan-email-image-input').setInputFiles([1, 2, 3].map(n => ({ name: n + '.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') })));
  await expect(page.locator('.batch-item')).toHaveCount(1);
  expect(calls).toBe(1);
  await expect(page.getByText(/尚有 2 張未處理/)).toBeVisible();
});

test('reloading a shared ledger does not add a third phantom payer', async ({ page }) => {
  await seed(page, [], { persons: [{ id: 'a', name: '阿晴' }, { id: 'b', name: '明' }], shareRatios: { a: 1, b: 1 } });
  await page.reload();
  const editor = await manual(page);
  await expect(editor.getByLabel('付款人').locator('option')).toHaveText(['阿晴', '明']);
});

test('the batch keypad changes only its selected receipt and leaves the review open', async ({ page }) => {
  await seed(page);
  const rows = ['車費', '早餐'].map(store => ({ store, date: '2026-10-20', total: 125, currency: 'JPY' }));
  await page.route('**/openrouter/json', route => route.fulfill({ json: { ok: true, data: rows } }));
  await page.getByRole('button', { name: 'Email', exact: true }).click();
  await page.getByPlaceholder('貼上預訂確認信').fill('車票及早餐收據');
  await page.getByRole('button', { name: '解析文字' }).click();
  const items = page.locator('.batch-item');
  await expect(items).toHaveCount(2);
  await items.last().getByRole('button', { name: '批次金額計數機' }).click();
  await page.keyboard.type('+25=');
  await expect(items.last().getByLabel('金額', { exact: true })).toHaveValue('125');
  await page.getByRole('button', { name: '確認填入', exact: true }).click();
  await expect(items.first().getByLabel('金額', { exact: true })).toHaveValue('125');
  await expect(items.last().getByLabel('金額', { exact: true })).toHaveValue('150');
  expect((await saved(page)).receipts).toHaveLength(1); // only the unrelated trip fixture
  await page.getByRole('button', { name: /全部儲存|儲存已選/ }).click();
  await expect(items).toHaveCount(0);
  await expect.poll(async () => (await saved(page)).receipts.find(r => r.store === '⏳ 早餐')).toMatchObject({
    total: 150, originalAmount: 150, currency: 'JPY', hkdAmount: 7.5, tripId: 'entry-tokyo',
  });
});

const samplePhoto = name => ({ name: name + '.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=', 'base64') });

test('gallery reviews independent dates, currencies and payments before posting', async ({ page }) => {
  await seed(page);
  const data = [
    { store: 'Harbour', total: '$18.0', payment: '八達通付款', date: '19/10/2026', time: '08:30' },
    { store: 'Bistro', total: '€1.240,50', date: '2026-10-20' },
    { store: 'Kiosk', total: 'CHF 9.20', date: '2026-10-21' },
  ];
  await page.route('**/*/json', route => route.fulfill({ json: { ok: true, data: data.shift() } }));
  await page.locator('#scan-gallery-input').setInputFiles(['a','b','c'].map(samplePhoto));
  const rows = page.locator('.batch-item');
  await expect(rows).toHaveCount(3);
  const own = () => page.evaluate(() => JSON.parse(localStorage.getItem('boss-japan-tracker')).receipts.filter(r => ['Harbour','Bistro','Kiosk'].includes(r.store)));
  expect(await own()).toHaveLength(0);
  await expect(rows.first().getByLabel('付款方式')).toHaveValue('octopus');
  for (const [i, iso] of ['HKD','EUR','CHF'].entries()) {
    await expect(rows.nth(i).getByLabel('幣種')).toHaveValue(iso);
    await expect(rows.nth(i).getByLabel('日期')).toHaveValue('2026-10-' + (19+i));
  }
  await page.getByRole('button', { name: /全部儲存/ }).click();
  await expect.poll(own).toHaveLength(3);
  expect(await own()).toEqual(expect.arrayContaining([
    expect.objectContaining({ store:'Harbour', payment:'octopus', originalCurrency:'HKD', hkdAmount:18, total:18 }),
    expect.objectContaining({ store:'Bistro', currency:'EUR', originalAmount:1240.5 }),
    expect.objectContaining({ store:'Kiosk', currency:'CHF', total:9.2 }),
  ]));
});

test('ambiguous dollars never inherit the trip currency on a date change', async ({ page }) => {
  await seed(page);
  await page.route('**/openrouter/json', route => route.fulfill({ json: { ok:true, data:{
    store:'Coffee', total:'$19.50', date:'2026-10-19',
  } } }));
  await page.locator('#scan-gallery-input').setInputFiles(samplePhoto('single'));
  const dialog = page.getByRole('dialog', { name:'編輯紀錄' });
  await expect(dialog.getByLabel('貨幣')).toHaveValue('');
  await dialog.locator('input[type=date]').first().fill('2026-10-20');
  await expect(dialog.getByLabel('貨幣')).toHaveValue('');
  await expect(dialog.locator('button[type=submit]')).toBeDisabled();
  await dialog.getByLabel('貨幣').selectOption('HKD');
  await dialog.locator('button[type=submit]').click();
  await expect.poll(async () => (await saved(page)).receipts.find(r => r.store === 'Coffee')?.hkdAmount).toBe(19.5);
});
