// Shared Compact/React integration tests. A synthetic long till roll rather
// than a personal image, and a reserved HTTPS host intercepted in memory.
module.exports = function viewerSmoke(test, expect, url, samplePng) {
  const shop = '日暮里文具店 · 山手線';
  const trigger = page => page.getByRole('button', { name: '查看 ' + shop + ' 收據相片', exact: true }).first();
  const dialog = page => page.getByRole('dialog', { name: /^收據相片/ });
  const action = (page, name) => dialog(page).getByRole('button', { name });
  const preview = page => dialog(page).getByRole('img', { name: 'Receipt', exact: true });
  const surface = page => dialog(page).locator('.rv-surface');

  async function seed(page, mode = 'local') {
    const requests = [];
    let online = false;
    await page.route('**/secrets.local.js', route => route.fulfill({ contentType: 'application/javascript', body: 'window.DEV_SECRETS = {};' }));
    await page.route('https://photos.example.invalid/**', route => {
      requests.push(route.request().headers().referer || '');
      return online ? route.fulfill({ contentType: 'image/png', body: Buffer.from(samplePng, 'base64') })
        : route.fulfill({ status: 403, contentType: 'text/plain', body: 'Unavailable' });
    });
    await page.addInitScript(({ shop, mode }) => {
      window.__disable_supabase_configured = true;
      const canvas = document.createElement('canvas');
      canvas.width = 600;
      canvas.height = 3300;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fffef9';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#172432';
      ctx.font = 'bold 40px sans-serif';
      ctx.fillText('NIPPORI   /   TOKYO', 48, 92);
      ctx.font = '28px monospace';
      ctx.fillText('2026-04-20        12:00', 48, 164);
      ctx.fillText('----------------------------', 48, 216);
      for (let i = 0; i < 40; i++) ctx.fillText('Notebook  #' + String(i + 1).padStart(2, '0') + '          200', 48, 286 + i * 70);
      ctx.fillText('----------------------------', 48, 3100);
      ctx.font = 'bold 40px monospace';
      ctx.fillText('TOTAL       JPY 8000', 48, 3180);
      const photoThumb = mode === 'remote' ? '' : canvas.toDataURL('image/png');
      const photoUrl = mode === 'local' ? '' : 'https://photos.example.invalid/original.png?sample=short-lived';
      const receipt = { id: 'till-roll', store: shop, total: 8000, currency: 'JPY', date: '2026-04-20', time: '12:00',
        category: 'food', payment: 'cash', personId: 'p_boss', splitMode: 'shared', createdAt: Date.now(), photoThumb, photoUrl };
      localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 86_400_000 }));
      localStorage.setItem('boss-japan-tracker:credential-session:v1', JSON.stringify({
        credentialSession: 'smoke-session', credentialSessionExpiresAt: Date.now() + 60_000,
      }));
      localStorage.setItem('boss-japan-tracker', JSON.stringify({ lastTab: 'history', receipts: [receipt], rateMode: 'fixed', autoSync: false }));
    }, { shop, mode });
    await page.goto(url);
    await page.getByRole('button', { name: '紀錄', exact: true }).first().click();
    await expect(trigger(page)).toBeVisible();
    return { requests, connect() { online = true; } };
  }

  test('long receipt: full width starts at the merchant; reach the total, rotate, reset and return focus', async ({ page }, info) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await seed(page);
    await trigger(page).press('Enter');
    await expect(dialog(page)).toContainText(shop);
    await expect(preview(page)).toHaveJSProperty('naturalHeight', 3300);
    await expect(action(page, '關閉相片')).toBeFocused();
    await expect(action(page, /按闊度/)).toBeVisible();
    await expect.poll(async () => Math.abs((await preview(page).boundingBox()).height - (await surface(page).boundingBox()).height)).toBeLessThan(1);
    await page.screenshot({ path: info.outputPath('roll-fit.png') });
    await page.keyboard.press('Shift+Tab');
    await expect(action(page, /按闊度/)).toBeFocused();
    await page.keyboard.press('Enter');
    const area = await surface(page).boundingBox();
    await expect.poll(async () => Math.round((await preview(page).boundingBox()).width)).toBe(Math.round(area.width));
    expect((await preview(page).boundingBox()).y).toBeCloseTo(area.y, 0);
    await page.screenshot({ path: info.outputPath('roll-read.png') });
    await page.keyboard.press('End');
    const end = await preview(page).boundingBox();
    expect(end.y + end.height).toBeCloseTo(area.y + area.height, 0);
    await page.keyboard.press('r');
    await expect(action(page, /重設方向/)).toContainText('100%');
    await expect.poll(async () => (await preview(page).boundingBox()).height).toBeLessThan(100);
    await page.keyboard.press('0');
    await page.keyboard.press('+');
    await expect(action(page, /重設方向/)).toContainText('150%');
    await page.setViewportSize({ width: 660, height: 320 });
    await expect(action(page, /重設方向/)).toContainText('100%');
    for (const button of await dialog(page).getByRole('button').all()) {
      const box = await button.boundingBox();
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
      expect(box.y + box.height).toBeLessThanOrEqual(320);
      expect(box.x + box.width).toBeLessThanOrEqual(660);
    }
    await action(page, /順時針/).click();
    await page.screenshot({ path: info.outputPath('roll-turned.png') });
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await expect(trigger(page)).toBeFocused();
  });

  test('pinch on paper and continue panning with one finger without moving the ledger', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'real multi-touch input uses CDP');
    await seed(page);
    await trigger(page).click();
    await expect(action(page, /按闊度/)).toBeVisible();
    const before = await preview(page).boundingBox();
    const scroll = await page.evaluate(() => window.scrollY);
    const area = await surface(page).boundingBox();
    const x = area.x + area.width / 2, y = area.y + area.height / 2;
    const session = await page.context().newCDPSession(page);
    const send = (type, ...points) => session.send('Input.dispatchTouchEvent', {
      type, touchPoints: points.map(([x, y], id) => ({ id, x, y, radiusX: 1, radiusY: 1 })),
    });
    try {
      await send('touchStart', [x, y - 35], [x, y + 35]);
      await send('touchMove', [x, y - 70], [x, y + 70]);
      await expect.poll(async () => (await preview(page).boundingBox()).height).toBeGreaterThan(before.height * 1.9);
      await send('touchEnd');
      const enlarged = await preview(page).boundingBox();
      await send('touchStart', [x, y]);
      await send('touchMove', [x, y - 100]);
      await send('touchEnd');
      await expect.poll(async () => (await preview(page).boundingBox()).y).toBeLessThan(enlarged.y - 80);
      await surface(page).dblclick();
      await expect(action(page, /重設方向/)).toContainText('100%');
      expect(await page.evaluate(() => window.scrollY)).toBe(scroll);
    } finally { await session.detach(); }
  });

  async function privatePhotoFixture(page, conflict = false) {
    const root = new URL(url).pathname;
    const owner = '96000000-0000-4000-8000-000000000001';
    await page.route('**/*', route => new URL(route.request().url()).origin === new URL(url).origin
      ? route.continue() : route.abort('blockedbyclient'));
    await page.route('**/src/lib/supabase.ts', route => route.fulfill({ contentType: 'application/javascript', body: `
      export * from '${root}src/lib/supabase.ts?actual';
      const session = { user: { id: '${owner}', email: 'photo@example.invalid' }, access_token: 'synthetic', expires_at: Date.now()/1000 + 3600 };
      export function useSupabaseAuth() { return { session, loading: false, configured: true, signOut: async () => {} }; }
      export async function readReceiptPhoto(account, receipt, signal) {
        if (account !== session || receipt.ownerId !== account.user.id || receipt.supabasePhotoPath !== account.user.id + '/one.png') throw new Error('Unexpected scope');
        window.photoSignal = signal;
        if (window.delayPhoto) await new Promise(resolve => { window.finishPhoto = resolve; });
        return Uint8Array.from(atob('${samplePng}'), ch => ch.charCodeAt(0));
      }
    ` }));
    await page.addInitScript(({ owner, shop, conflict, samplePng }) => {
      window.__disable_supabase_configured = true;
      const trip = { id: 'synthetic-photo', name: 'Private preview', startDate: '2026-04-20', endDate: '2026-04-21',
        timezones: ['Asia/Tokyo'], currencies: ['JPY'], itinerary: [], active: true, version: 1 };
      const row = { id: 'one', supabaseId: '96000000-0000-4000-8000-000000000002', ownerId: owner,
        tripId: trip.id, tripLinkSource: 'explicit', store: shop, total: 24, currency: 'JPY', date: '2026-04-20', category: 'food',
        payment: 'cash', personId: 'p_boss', splitMode: 'private', supabasePhotoPath: owner + '/one.png', _photoSyncedToSupabase: true };
      if (conflict) {
        row._photoChange = { kind: 'replace', expected: owner + '/original.png', conflict: { current: owner + '/one.png' } };
        row.photoThumb = 'data:image/png;base64,' + samplePng;
        row._photoSyncedToSupabase = false;
        delete row.supabasePhotoPath;
      }
      localStorage.setItem('boss-japan-tracker:state:supabase:' + owner, JSON.stringify({
        autoSync: false, rateMode: 'fixed', rate: 20, tripCurrency: 'JPY', lastTab: 'history', activeTripId: trip.id, trips: [trip], receipts: [row],
      }));
      const create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
      window.imageUrls = new Set();
      URL.createObjectURL = file => {
        const url = create(file);
        if (file.type === 'image/png') window.imageUrls.add(url);
        return url;
      };
      URL.revokeObjectURL = url => { window.imageUrls.delete(url); revoke(url); };
    }, { owner, shop, conflict, samplePng });
    await page.goto(url);
    await page.getByRole('button', { name: '紀錄', exact: true }).first().click();
    await expect(trigger(page)).toBeVisible();
    return { owner, read: () => page.evaluate(id => JSON.parse(localStorage.getItem('boss-japan-tracker:state:supabase:' + id)), owner) };
  }

  test('cold start: a private path opens through the active account, releases bytes, and cancels a late read', async ({ page }) => {
    await privatePhotoFixture(page);
    expect(await page.evaluate(() => !!window.photoSignal)).toBe(false);
    await trigger(page).click();
    await expect(preview(page)).toHaveJSProperty('naturalWidth', 150);
    await expect(preview(page)).toHaveAttribute('src', /^blob:/);
    expect(await page.evaluate(() => window.imageUrls.size)).toBe(1);
    await page.keyboard.press('Escape');
    await expect.poll(() => page.evaluate(() => window.imageUrls.size)).toBe(0);
    await page.evaluate(() => { window.delayPhoto = true; });
    await trigger(page).click();
    await page.waitForFunction(() => typeof window.finishPhoto === 'function');
    await action(page, '關閉相片').click();
    await expect.poll(() => page.evaluate(() => window.photoSignal.aborted)).toBe(true);
    await page.evaluate(() => window.finishPhoto());
    await expect(dialog(page)).toHaveCount(0);
    expect(await page.evaluate(() => window.imageUrls.size)).toBe(0);
    expect(await page.evaluate(() => JSON.stringify(localStorage).includes('blob:'))).toBe(false);
  });

  for (const mode of ['unlink', 'replace', 'mine', 'cloud']) {
    test('photo edit: confirm ' + mode + ' without persisting stale pixels or making an automatic write', async ({ page }) => {
      await page.setViewportSize({ width: 336, height: 680 });
      const conflict = mode === 'mine' || mode === 'cloud';
      const { owner, read } = await privatePhotoFixture(page, conflict);
      const initial = await read();
      const open = () => page.getByText(shop, { exact: true }).first().click();
      await open();
      const editor = page.getByRole('dialog', { name: '編輯紀錄' });
      const button = name => editor.getByRole('button', { name, exact: true });
      const save = editor.locator('button[type="submit"]');
      await expect(editor).toBeVisible();
      if (conflict) {
        await expect(save).toBeDisabled();
        await button('查看雲端相片').click();
        await expect(preview(page)).toHaveJSProperty('naturalWidth', 150);
        await action(page, '關閉相片').click();
        await button(mode === 'cloud' ? '保留雲端相片' : '使用本機相片').click();
      } else {
        await button('移除相片').click();
        await expect(editor.getByText(/唔會刪除儲存空間/)).toBeVisible();
        await button('復原相片改動').click();
        await expect(button('查看收據相片')).toBeVisible();
        await button('移除相片').click();
        await button('取消').click();
        expect((await read()).receipts[0].supabasePhotoPath).toBe(owner + '/one.png');
        await open();
        if (mode === 'unlink') await button('移除相片').click();
        else {
          await editor.locator('input[type=file]').setInputFiles({ name: 'other.png', mimeType: 'image/png', buffer: Buffer.from(samplePng, 'base64') });
          await expect(editor.getByText('儲存後會更新收據相片')).toBeVisible();
        }
      }
      await expect(save).toBeEnabled();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
      await save.click();
      await expect(editor).toHaveCount(0);
      await expect.poll(async () => (await read()).syncQueue?.filter(item => item.type === 'receipt').length).toBe(1);
      const next = await read();
      const row = next.receipts[0];
      expect(next.autoSync).toBe(false);
      expect(row.total).toBe(initial.receipts[0].total);
      expect(row.supabaseId).toBe(initial.receipts[0].supabaseId);
      expect(row.photoUrl).toBeFalsy();
      if (mode === 'cloud') {
        expect(row._photoChange).toBeUndefined();
        expect(row.supabasePhotoPath).toBe(owner + '/one.png');
        expect(row.photoThumb).toBeFalsy();
      } else {
        expect(row.supabasePhotoPath).toBeUndefined();
        expect(row._photoChange).toEqual({ kind: mode === 'unlink' ? 'unlink' : 'replace', expected: owner + '/one.png' });
        expect(row._photoSyncedToSupabase).toBe(false);
        expect(Boolean(row.photoThumb)).toBe(mode !== 'unlink');
        await open();
        await expect(editor.getByText('收據已儲存，相片尚待同步')).toBeVisible();
        await expect(button('復原相片改動')).toHaveCount(0);
        await button('取消').click();
      }
    });
  }

  for (const mode of ['backup', 'remote']) {
    test('private image: no passive download, safe failure and retry with ' + mode, async ({ page }, info) => {
      const { requests, connect } = await seed(page, mode);
      expect(requests).toEqual([]);
      await trigger(page).click();
      if (mode === 'backup') {
        await expect(preview(page)).toHaveJSProperty('naturalHeight', 3300);
        await expect(dialog(page)).toContainText('裝置副本');
      } else {
        await expect(dialog(page)).toContainText('未能載入');
        await expect(dialog(page)).not.toContainText('Notion');
      }
      await expect(dialog(page).locator('a')).toHaveCount(0);
      expect(requests).toEqual(['']);
      await page.screenshot({ path: info.outputPath('roll-' + mode + '.png') });
      connect();
      await action(page, /重試/).click();
      await expect(preview(page)).toHaveJSProperty('naturalWidth', 150);
      await expect(dialog(page)).not.toContainText('裝置副本');
      expect(requests).toEqual(['', '']);
      await action(page, '關閉相片').click();
      await expect(trigger(page)).toBeFocused();
    });
  }
};
