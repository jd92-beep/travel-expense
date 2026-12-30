// One set of real form interactions, two client adapters. Everything except
// the local dev server is blocked or intercepted by an explicit fixture.
const { installPersonalAi } = require('../app-compact/tests/helpers/personal-ai.cjs');
exports.receiptBatch = (test, expect, url, client) => {
  const day = '2026-12-28';
  const saved = page => page.evaluate(() => JSON.parse(localStorage.getItem('boss-japan-tracker')).receipts);
  const sheet = page => page.locator('dialog.receipt-batch[open]');
  const rows = page => sheet(page).locator('.rb-row');
  const save = page => sheet(page).getByRole('button', { name: /全部儲存|儲存已選/ });
  const titles = page => rows(page).getByLabel('店名', { exact: true });
  const email = page => page.getByRole('button', { name: 'Email', exact: true });
  const nav = (page, name) => page.getByLabel('主要分頁').getByRole('button', { name, exact: true });

  async function open(page, reply, viewer = false, usd = false) {
    await page.setViewportSize({ width: 336, height: 680 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const calls = [];
    await page.route('**/*', route => {
      const req = route.request();
      const dest = new URL(req.url());
      if (dest.origin === new URL(url).origin) return route.fallback();
      if (req.method() === 'POST') {
        calls.push(dest.pathname);
        if (/\/json$/.test(dest.pathname) && reply) return route.fulfill(reply(req.postDataJSON()));
      }
      return route.abort();
    });
    await installPersonalAi(page, ['openrouter', 'google', 'kimi', 'mimo', 'opencode', 'volcano'], false, client);
    await page.addInitScript(({ day, viewer, usd }) => {
      window.__disable_supabase_configured = true;
      if (sessionStorage.getItem('seed-batch')) return;
      sessionStorage.setItem('seed-batch', 'yes');
      const currency = usd ? 'USD' : 'JPY';
      const trip = (id, active) => ({
        id, active, name: active ? '京都 • 民宿之旅' : '同行另一團', version: 1, itineraryVersion: 1,
        startDate: day, endDate: day, currencies: ['HKD', currency], homeCurrency: 'HKD', timezones: ['Asia/Tokyo'],
        itinerary: [{ date: day, day: 1, currency, timezone: 'Asia/Tokyo', region: '京都', spots: [] }],
        ...(viewer && active ? { sharing: { role: 'viewer', members: [] } } : {}),
      });
      localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 86400000 }));
      localStorage.setItem('boss-japan-tracker', JSON.stringify({
        activeTripId: 'trip_default', tripCurrency: currency, tripName: '京都 • 民宿之旅', lastTab: 'scan',
        autoSync: false, rateMode: 'fixed', rate: usd ? 0.13 : 20, trips: [trip('other', false), trip('trip_default', true)],
        ...(usd && { rateTable: { USD: { currency, perHkd: 0.13, source: 'manual', fetchedAt: Date.now() } } }),
        persons: [{ id: 'a', name: '阿晴' }, { id: 'b', name: '阿朗' }], shareRatios: { a: 1, b: 1 },
        receipts: [{ id: 'other-row', tripId: 'other', store: '電車', total: 320, currency: 'JPY',
          date: day, personId: 'a', category: 'transport', payment: 'cash' }],
      }));
    }, { day, viewer, usd });
    await page.goto(url + '#scan');
    await expect(email(page)).toBeVisible();
    return calls;
  }

  test('Quick lines: offline totals, duplicate consent, mobile recovery and one scoped post per selection', async ({ page }, info) => {
    const calls = await open(page);
    await page.locator('.rb-quick summary').click();
    const input = page.getByLabel('逐行輸入開支');
    const lines = ['電車 320', '咖啡 12.37 USD', '電車 320 JPY', '茶點 12.25 JPY', '船票 18 HKD'];
    await input.fill(lines.map(s => day + ' ' + s).join('\n'));
    await page.getByRole('button', { name: '核對開支' }).click();
    await expect(rows(page)).toHaveCount(5);
    await expect(save(page)).toContainText('(3)');
    await expect(sheet(page).locator('.rb-totals')).toHaveText('JPY 320USD 12.37HKD 18.00');
    await expect(rows(page).nth(3)).toContainText('整數');
    await expect(rows(page).nth(2)).toContainText('可能重複');
    expect(await sheet(page).evaluate(el => Array.from(el.querySelectorAll('.tf-body,.tf-actions,.rb-row'))
      .every(node => node.scrollWidth <= node.clientWidth + 1))).toBe(true);
    await page.screenshot({ path: info.outputPath('review.png') });
    await rows(page).nth(0).getByLabel('付款人').selectOption('b');
    await rows(page).nth(0).getByLabel('類別').selectOption('transport');
    await rows(page).nth(4).getByRole('checkbox').uncheck();
    await rows(page).nth(3).getByLabel('金額', { exact: true }).fill('12.');
    await rows(page).nth(3).getByLabel('金額', { exact: true }).fill('12.1');
    await page.keyboard.press('Escape');
    await expect(sheet(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: /繼續核對 · 5 筆/ })).toBeVisible();
    await nav(page, '紀錄').click();
    // An immediate second tap can cancel a pending lazy navigation. Establish
    // that we really left the capture surface before testing draft recovery.
    await expect(page.locator('.history-filters .search-field input')).toBeVisible();
    await expect(page.locator('.rb-resume')).toHaveCount(0);
    await nav(page, '記帳').click();
    await expect(rows(page).nth(3).getByLabel('金額', { exact: true })).toHaveValue('12.1');
    await expect(save(page)).toContainText('(2)');
    await save(page).click();
    await expect(rows(page)).toHaveCount(3);
    await expect.poll(async () => (await saved(page)).length).toBe(3);
    const partial = await saved(page);
    expect(partial.find(r => r.store === '電車' && r.id !== 'other-row')).toMatchObject({
      tripId: 'trip_default', category: 'transport', personId: 'b', total: 320, originalAmount: 320, currency: 'JPY',
    });
    expect(partial.find(r => r.store === '咖啡')).toMatchObject({ tripId: 'trip_default', total: 12.37, originalCurrency: 'USD' });
    await expect(rows(page).nth(2).getByRole('checkbox')).not.toBeChecked();
    await rows(page).first().getByLabel(/確認係另一筆/).check();
    await expect(save(page)).toContainText('(1)');
    await rows(page).first().getByLabel('店名').fill('巴士');
    await rows(page).first().getByLabel('店名').fill('電車');
    await expect(save(page)).toBeDisabled();
    await rows(page).first().getByLabel(/確認係另一筆/).check();
    await rows(page).nth(1).getByLabel('幣種').selectOption('USD');
    await sheet(page).getByRole('button', { name: '全選', exact: true }).click();
    await save(page).click();
    await expect(sheet(page)).toHaveCount(0);
    await expect.poll(async () => (await saved(page)).length).toBe(6);
    await page.reload();
    await expect(email(page)).toBeVisible();
    const all = await saved(page);
    expect(all.find(r => r.id === 'other-row')).toMatchObject({ tripId: 'other', total: 320 });
    const own = all.filter(r => r.tripId === 'trip_default');
    expect(own).toHaveLength(5);
    expect(own.filter(r => r.store === '電車')).toHaveLength(2);
    expect(own.find(r => r.store === '茶點')).toMatchObject({ currency: 'USD', originalAmount: 12.1 });
    expect(own.some(r => 'selected' in r || 'input' in r || 'acceptDuplicate' in r)).toBe(false);
    expect(new Set(all.map(r => r.id)).size).toBe(6);
    expect(calls).toEqual([]);
  });

  test('Capture: a voice response with two entries survives review, and a failed email never becomes a note', async ({ page }) => {
    // Tokyo is already on the 28th while Hong Kong is still on the 27th.
    await page.clock.setFixedTime(new Date('2026-12-27T15:30:00Z'));
    const captures = [];
    const calls = await open(page, body => {
      captures.push([body.kind, body.input?.localDay]);
      return body.kind === 'voice' ? {
        json: { ok: true, data: [
          { store: '早餐', date: day, total: '￥１，２３０', currency: 'JPY', bookingRef: 'Ref-1' },
          { store: '租車', date: day, total: '$10.50', currency: 'USD', bookingRef: ' REF-1 ' },
        ] },
      } : { status: 429, json: { ok: false, error: 'Daily quota exceeded' } };
    });
    await page.getByRole('button', { name: '語音', exact: true }).click();
    await page.getByPlaceholder(/例：.*全家/).fill('早餐同租車');
    await page.getByRole('button', { name: '解析', exact: true }).click();
    await expect(titles(page)).toHaveCount(2);
    await expect(rows(page).first().getByLabel('金額', { exact: true })).toHaveValue('1230');
    await expect(save(page)).toContainText('(1)');
    await rows(page).last().getByLabel('訂單編號').fill('Ref-2');
    await expect(save(page)).toContainText('(2)');
    await save(page).click();
    await expect.poll(async () => (await saved(page)).length).toBe(3);
    expect((await saved(page)).filter(r => r.store.startsWith('⏳ ')).map(r => r.total)).toEqual([1230, 10.5]);
    await email(page).click();
    const prose = page.getByPlaceholder(/貼.*(預訂|booking)/);
    await prose.fill('Private fixture booking 1200 JPY');
    await page.getByRole('button', { name: '解析文字' }).click();
    await expect(page.getByText(/Daily quota exceeded/i).first()).toBeVisible();
    await expect(prose).toHaveValue('Private fixture booking 1200 JPY');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(JSON.stringify(await saved(page))).not.toContain('Private fixture');
    expect(calls).toHaveLength(2);
    expect(captures).toEqual([['voice', day], ['email', day]]);
  });

  test('Capture: quota halts a screenshot batch, keeps the first image and allows manual repair', async ({ page }) => {
    const calls = await open(page, () => ({ status: 429, json: { ok: false, error: 'rate limit' } }));
    await email(page).click();
    const png = await page.evaluate(() => document.createElement('canvas').toDataURL().split(',')[1]);
    await page.locator('#scan-email-image-input').setInputFiles([1, 2, 3].map(n => ({
      name: 'booking-' + n + '.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64'),
    })));
    await expect(rows(page)).toHaveCount(1);
    await expect(sheet(page)).toContainText('尚有 2 張未處理');
    await expect(save(page)).toBeDisabled();
    const row = rows(page).first();
    await row.getByText('查看相片').click();
    await expect.poll(() => row.locator('img').evaluate(img => img.src.startsWith('data:image/jpeg;base64,') && img.naturalWidth > 0)).toBe(true);
    await expect(row.getByLabel('幣種')).toHaveValue('');
    await row.getByLabel('幣種').selectOption('JPY');
    await row.getByLabel('店名').fill('茶室');
    await row.getByLabel('金額', { exact: true }).fill('550');
    await row.getByLabel('日期').fill(day);
    await save(page).click();
    await expect.poll(async () => (await saved(page)).length).toBe(2);
    const repaired = (await saved(page)).find(r => r.store === '⏳ 茶室');
    expect(repaired.total).toBe(550);
    expect(repaired.photoThumb.length).toBeGreaterThan(0);
    expect(repaired.note || '').toBe('');
    expect(JSON.stringify(repaired)).not.toContain('booking-');
    expect(calls).toHaveLength(1);
  });

  test('Quick lines: USD fixed rate cannot price JPY and the calculator closes independently', async ({ page }) => {
    const calls = await open(page, undefined, false, true);
    await page.locator('.rb-quick summary').click();
    await page.getByLabel('逐行輸入開支').fill(day + ' 電車 300 JPY\n' + day + ' 咖啡 10.08 USD');
    await page.getByRole('button', { name: '核對開支' }).click();
    await expect(rows(page)).toHaveCount(2);
    if (client === 'compact') {
      for (const method of ['escape', 'android']) {
        await rows(page).first().getByRole('button', { name: '批次金額計數機' }).click();
        const calculator = page.locator('dialog.amount-calc-layer[open]');
        await expect(calculator).toContainText('HKD 14.73');
        await expect(calculator).toContainText('參考匯率');
        await expect(calculator).toContainText('20.36 JPY');
        if (method === 'escape') await page.keyboard.press('Escape');
        else await calculator.evaluate(el => el.dispatchEvent(new Event('cancel', { cancelable: true })));
        await expect(calculator).toHaveCount(0);
        await expect(rows(page)).toHaveCount(2);
        await expect(page.locator('.rb-resume')).toHaveCount(0);
      }
    }
    await save(page).click();
    await expect.poll(async () => (await saved(page)).length).toBe(3);
    for (const attempt of [1, 2]) {
      if (attempt === 2) {
        await page.reload();
        await expect(email(page)).toBeVisible();
      }
      const own = (await saved(page)).filter(r => r.tripId === 'trip_default');
      expect(own.find(r => r.currency === 'JPY')).toMatchObject({ total: 300, exchangeRate: 20.36, hkdAmount: 14.73 });
      expect(own.find(r => r.currency === 'USD')).toMatchObject({ total: 10.08, exchangeRate: 0.13, hkdAmount: 77.54 });
    }
    expect(calls).toEqual([]);
  });

  test('Capture: viewers cannot start any AI or multi-row import', async ({ page }) => {
    const calls = await open(page, undefined, true);
    await expect(email(page)).toBeDisabled();
    await expect(page.getByRole('button', { name: '語音', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: '手動', exact: true })).toBeDisabled();
    await expect(page.locator('#scan-gallery-input')).toBeDisabled();
    await expect(page.locator('.rb-quick')).toHaveCount(0);
    expect(calls).toEqual([]);
  });
};
