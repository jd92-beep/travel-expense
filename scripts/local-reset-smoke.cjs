// Every destructive interaction targets a fresh Playwright profile and a
// generated ledger. Nothing except the local test server may receive a call.
exports.resetScenarios = (test, expect, base) => {
  const local = 'boss-japan-tracker';
  const other = local + ':state:supabase:another-user';
  const checklist = 'travel-ledger:checklist:v1:local:';
  const marker = 'travel-expense:local-reset:v1:local';
  const trust = 'travel-expense-react:device-trust:v1';
  const cache = local + ':react-currency';
  const button = (scope, title) => scope.getByRole('button', { name: title, exact: true });
  const read = (page, key) => page.evaluate(k => localStorage.getItem(k), key);

  async function indexed(page, seed = false) {
    return page.evaluate(write => new Promise((resolve, reject) => {
      const req = indexedDB.open('travel-expense-react', 1);
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('state', write ? 'readwrite' : 'readonly');
        const store = tx.objectStore('state');
        if (write) store.put('unrelated', 'app-state:supabase:another-user');
        const snapshot = store.get('app-state');
        const other = store.get('app-state:supabase:another-user');
        tx.oncomplete = () => { db.close(); resolve([snapshot.result?.receipts?.length || 0, other.result]); };
        tx.onabort = () => reject(tx.error);
      };
    }), seed);
  }

  async function boot(page, context) {
    await context.route('**/*', route => new URL(route.request().url()).origin === new URL(base).origin
      ? route.continue() : route.abort());
    await context.addInitScript(({ local, other, checklist, trust, cache }) => {
      window.__disable_supabase_configured = true;
      if (localStorage.getItem('reset-seeded')) return;
      localStorage.setItem('reset-seeded', 'yes');
      const date = '2026-12-28';
      const trips = ['海邊漫步', '山城散步', '已封存'].map((name, i) => ({
        id: 'trip-' + i, name, startDate: date, endDate: date, active: i === 0, archived: i === 2,
        homeCurrency: 'HKD', currencies: ['HKD', 'USD'], timezones: ['Asia/Hong_Kong'], itinerary: [],
      }));
      const receipts = trips.map((trip, i) => ({
        id: 'row-' + i, sourceId: 'key-' + i, tripId: trip.id, store: 'local-' + i,
        date, total: 145, currency: 'HKD', category: 'food', personId: 'one', payment: 'cash',
      }));
      localStorage.setItem(local, JSON.stringify({
        trips, receipts, activeTripId: trips[0].id, rateMode: 'fixed', lastTab: 'settings', autoSync: false,
        persons: [{ id: 'one', name: '晴' }], shareRatios: { one: 1 }, schemaVersion: 4,
      }));
      localStorage.setItem(trust, JSON.stringify({ ok: true, exp: Date.now() + 86400000 }));
      localStorage.setItem(other, 'unrelated');
      localStorage.setItem(cache, 'fixture');
      localStorage.setItem(checklist + 'trip-1', 'packing one');
      localStorage.setItem(checklist + 'missing', 'orphaned packing');
      localStorage.setItem(checklist.replace('local:', 'local-extra:') + 'trip-1', 'unrelated');
    }, { local, other, checklist, trust, cache });
    await page.setViewportSize({ width: 320, height: 609 });
    await page.goto(base + '#settings');
    await expect(page.locator('[aria-controls="settings-data-panel"]')).toBeVisible();
    await expect.poll(async () => (await indexed(page, true))[0]).toBe(3);
  }

  async function review(page) {
    const panel = page.locator('[aria-controls="settings-data-panel"]');
    if (await panel.getAttribute('aria-expanded') !== 'true') await panel.click();
    await page.locator('#settings-data-panel').getByRole('button', { name: /清除本地資料/ }).click();
    const dialog = page.getByRole('dialog', { name: '清除本機帳本？' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('目前行程：海邊漫步');
    await expect(dialog).toContainText('全部 3 個行程 · 3 筆紀錄');
    await expect(dialog).toContainText('6 項未確認同步');
    const erase = button(dialog, '確認清除本機帳本');
    await expect(erase).toBeDisabled();
    return { dialog, erase, ack: dialog.getByRole('checkbox') };
  }

  async function cleared(page) {
    await expect(page.getByRole('status')).toHaveText('本機帳本已清除');
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    for (const key of [local, trust, cache, checklist + 'trip-1', checklist + 'missing']) expect(await read(page, key)).toBeNull();
    expect(await read(page, other)).toBe('unrelated');
    expect(await read(page, checklist.replace('local:', 'local-extra:') + 'trip-1')).toBe('unrelated');
    expect(await indexed(page)).toEqual([0, 'unrelated']);
  }

  test('all-trip footprint, cancel, explicit local reset and a late background tab', async ({ page, context }, info) => {
    await boot(page, context);
    const peer = await context.newPage();
    // A second, previously unlocked tab has the same scope but its own session.
    await peer.addInitScript(() => sessionStorage.setItem('travel-expense-react:device-trust:flag-only:v1', '1'));
    await peer.goto(base + '#settings');
    await review(peer);
    const { dialog, ack, erase } = await review(page);
    await expect(dialog.getByRole('heading')).toBeFocused();
    await page.screenshot({ path: info.outputPath('reset-320.png') });
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    expect(JSON.parse(await read(page, local)).receipts.length).toBe(3);
    expect(await read(page, marker)).toBeNull();
    await review(page);
    await ack.check();
    await expect(erase).toBeEnabled();
    await erase.click();
    await cleared(page);
    await expect(peer.getByRole('status')).toContainText('另一個分頁');
    await peer.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await cleared(page);
  });

  test('a storage removal failure is not success, and reopening only offers a manual retry', async ({ page, context }) => {
    await boot(page, context);
    const { ack, erase } = await review(page);
    await page.evaluate(key => {
      const remove = Storage.prototype.removeItem;
      Storage.prototype.removeItem = function (k) { if (k !== key) remove.call(this, k); };
    }, local);
    await ack.check();
    await erase.click();
    await expect(page.getByRole('alert')).toHaveText('未能確認清除所有本機副本');
    expect(await read(page, marker)).toMatch(/^clearing:/);
    await page.reload();
    await expect(page.getByRole('alert')).toHaveText('未能確認清除所有本機副本');
    expect(JSON.parse(await read(page, local)).receipts.length).toBe(3);
    expect(await indexed(page)).toEqual([0, 'unrelated']);
    const retry = button(page, '重試清除本機帳本');
    await expect(retry).toBeDisabled();
    await page.getByRole('checkbox').check();
    await retry.click();
    await cleared(page);
  });

  test('cannot establish a reset barrier: no deletion and no success', async ({ page, context }) => {
    await boot(page, context);
    const { dialog, ack, erase } = await review(page);
    // Legacy flags are consumed on unlock. Check actual data still present at confirmation.
    const before = await read(page, trust);
    await page.evaluate(key => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) { if (k === key) throw new Error('fixture'); set.call(this, k, v); };
    }, marker);
    await ack.check();
    await erase.click();
    await expect(dialog.getByRole('alert')).toContainText('尚未清除');
    await button(dialog, '取消').click();
    expect(await read(page, marker)).toBeNull();
    expect(JSON.parse(await read(page, local)).receipts.length).toBe(3);
    expect(await indexed(page)).toEqual([3, 'unrelated']);
    expect(await read(page, trust)).toBe(before);
    expect(await read(page, checklist + 'trip-1')).toBe('packing one');
  });
};

exports.resetAccountCopy = (test, expect, { harness, uid, owner, key, base, authKey, email }) => {
  test('reset-account-copy: leave the login and the second profile intact without cloud writes', async ({ page }, info) => {
    const log = await harness(page, { signedIn: true, ledger: {
      lastTab: 'settings', receipts: [{
        id: 'draft-reset', tripId: 'overlap', sourceId: 'local-source',
        store: '未同步小食', total: 200, currency: 'JPY', date: '2026-08-01',
        personId: 'prior-guest', payment: 'cash', category: 'food', updatedAt: Date.now(),
      }],
    } });
    const other = key.replace(uid, owner);
    const marker = 'travel-expense:local-reset:v1:' + encodeURIComponent('supabase:' + uid);
    const pack = id => 'travel-ledger:checklist:v1:' + encodeURIComponent('supabase:' + id) + ':test-trip';
    const beat = 'travel-expense:heartbeat:' + uid + ':android:v4';
    const keep = [other, pack(owner), 'boss-japan-tracker', 'travel-ledger:checklist:v1:local:test-trip'];
    const remove = [pack(uid), beat];
    await page.setViewportSize({ width: 320, height: 610 });
    await page.goto(base + '#settings');
    const panel = page.locator('[aria-controls="settings-data-panel"]');
    await expect(panel).toBeVisible();
    if (await panel.getAttribute('aria-expanded') !== 'true') await panel.click();
    await page.evaluate(keys => keys.forEach(k => localStorage.setItem(k, 'sentinel')), [...keep, ...remove]);
    await page.locator('#settings-data-panel').getByRole('button', { name: /清除本地資料/ }).click();
    const dialog = page.getByRole('dialog', { name: '清除本機帳本？' });
    await expect(dialog).toContainText(email);
    await expect(dialog).toContainText('1 筆紀錄');
    await expect(dialog).toContainText('不會登出');
    await expect(dialog).toContainText('本機 AI 金鑰');
    await expect(dialog).toContainText('重新開啟後可能再次同步');
    await expect(dialog.getByRole('checkbox')).toBeInViewport();
    await page.screenshot({ path: info.outputPath('account-reset-320.png') });
    const confirm = dialog.getByRole('button', { name: '確認清除本機帳本' });
    await expect(confirm).toBeDisabled();
    const approved = dialog.getByRole('checkbox');
    await approved.check();
    await expect(approved).toBeInViewport();
    await expect(confirm).toBeInViewport();
    const start = log.writes.length;
    await confirm.click();
    await expect(page.getByRole('status')).toHaveText('本機帳本已清除');
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    const read = k => page.evaluate(k => localStorage.getItem(k), k);
    for (const k of [...remove, key]) expect(await read(k)).toBeNull();
    for (const k of keep) expect(await read(k)).toBe('sentinel');
    expect(await read(marker)).toMatch(/^cleared:/);
    expect(JSON.parse(await read(authKey)).user.id).toBe(uid);
    expect(log.auth.some(([method]) => method === 'logout')).toBe(false);
    expect(log.writes.slice(start)).toEqual([]);
    expect(log.errors).toEqual([]);
  });
};
