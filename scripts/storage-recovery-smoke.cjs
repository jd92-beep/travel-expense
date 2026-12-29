// The same faults hit both real applications. Each test gets fresh storage;
// the local app is the only host that can receive a request.
exports.storageRecovery = (test, expect, origin, client, openTab) => {
  const compact = client === 'compact';
  const url = origin + '/travel-expense/' + client + '/#scan';
  const key = 'boss-japan-tracker';

  test.use({ viewport: { width: 320, height: 720 }, reducedMotion: 'reduce' });

  async function setup(page, mode = '') {
    await page.route('**/*', route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.fulfill({ json: {} }));
    await page.addInitScript(({ mode, key }) => {
      window.__disable_supabase_configured = true;
      if (!sessionStorage.getItem('seeded')) {
        sessionStorage.setItem('seeded', '1');
        localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 86400000 }));
        localStorage.setItem(key, JSON.stringify({
          tripName: '復原測試', autoSync: false, rateMode: 'fixed', rate: 20, tripCurrency: 'JPY',
          activeTripId: 'recover', trips: [{ id: 'recover', name: '復原測試', active: true, currencies: ['JPY'],
            startDate: '2026-12-01', endDate: '2026-12-31', itinerary: [], version: 1 }],
          receipts: [{ id: 'kept', tripId: 'recover', store: '出發前', date: '2026-12-01', total: 320, currency: 'JPY' }],
        }));
        window.fault = mode;
      }
      const get = Storage.prototype.getItem;
      const set = Storage.prototype.setItem;
      const put = IDBObjectStore.prototype.put;
      const read = IDBObjectStore.prototype.get;
      window.readOriginal = () => JSON.parse(get.call(localStorage, key));
      window.mirrorWrites = 0;
      Storage.prototype.getItem = function(k) {
        if (key === k && window.fault === 'read') throw new DOMException('fixture', 'SecurityError');
        return get.call(this, k);
      };
      Storage.prototype.setItem = function(k, v) {
        if (key === k) {
          window.mirrorWrites++;
          if (window.fault === 'silent') return;
          if (['local', 'both'].includes(window.fault)) throw new DOMException('fixture', 'QuotaExceededError');
        }
        return set.call(this, k, v);
      };
      IDBObjectStore.prototype.put = function(...args) {
        if (this.name === 'state' && args[1] === 'app-state' && ['indexed', 'both', 'silent'].includes(window.fault))
          throw new DOMException('fixture', 'QuotaExceededError');
        const result = put.apply(this, args);
      if (this.name === 'state' && args[1] === 'app-state' && window.fault === 'commit-abort') {
        const tx = this.transaction;
        result.addEventListener('success', () => tx.abort());
      }
      return result;
      };
      IDBObjectStore.prototype.get = function(k) {
        if (k === 'app-state' && ['read', 'protect'].includes(window.fault)) throw new DOMException('fixture', 'SecurityError');
        return read.call(this, k);
      };
    }, { mode, key });
    await page.goto(url);
    if (!compact && mode !== 'read') await openTab(page, '記帳');
  }

  async function record(page, store) {
    await page.getByRole('button', { name: '手動', exact: true }).click();
    const editor = page.getByRole('dialog', { name: '手動記一筆' });
    await editor.getByLabel('店名 / 項目').fill(store);
    await editor.getByLabel('金額', { exact: true }).fill('800');
    await editor.getByRole('button', { name: '儲存', exact: true }).click();
    await expect(editor).toHaveCount(0);
  }

  test('a failed read never writes empty defaults, and retry recovers without reloading', async ({ page }) => {
    await setup(page, 'read');
    await expect(page.getByRole('alert')).toContainText('未能讀取本機帳本');
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    expect(await page.evaluate(() => window.mirrorWrites)).toBe(0);
    await page.evaluate(() => { window.fault = ''; });
    await page.getByRole('button', { name: '重新讀取' }).click();
    await openTab(page, '紀錄');
    await expect(page.getByText('出發前', { exact: true }).first()).toBeVisible();
  });

  test('double write failure offers an active trip export, then retries the latest state', async ({ page }, info) => {
    await setup(page, 'both');
    await record(page, '巴士');
    const notice = page.locator('.storage-notice');
    await expect(notice).toContainText('最新改動未能儲存到本機');
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await expect(page.getByText(/資料會繼續保存在本機/)).toHaveCount(0);
    await expect(notice).toBeInViewport();
    await page.screenshot({ path: info.outputPath('save-warning.png') });
    expect(await page.evaluate(() => window.readOriginal().receipts.length)).toBe(1);
    const emergency = notice.getByRole('button', { name: '備份此旅程' });
    if (compact) await emergency.click();
    const backup = compact ? page.getByRole('button', { name: '匯出 Backup' }) : emergency;
    await expect(backup).toBeVisible();
    const [download] = await Promise.all([page.waitForEvent('download'), backup.click()]);
    const data = JSON.parse(require('node:fs').readFileSync(await download.path(), 'utf8'));
    expect(JSON.stringify(data)).toContain('巴士');
    expect(JSON.stringify(data)).not.toContain('__compactWrite');
    await openTab(page, '記帳');
    await record(page, '車站午餐');
    // Release quota at the retry click itself. An outstanding IndexedDB
    // transaction must not succeed early and remove the control under test.
    const retry = notice.getByRole('button', { name: '重試儲存' });
    await retry.evaluate(button => button.addEventListener('click', () => { window.fault = ''; }, { capture: true, once: true }));
    await retry.click();
    await expect(notice).toHaveCount(0);
    await page.reload();
    await openTab(page, '紀錄');
    await expect(page.locator('.history-screen .receipt-row')).toHaveCount(3);
    const saved = await page.evaluate(() => window.readOriginal());
    expect(saved.receipts.map(r => r.store).sort()).toEqual(['出發前', '巴士', '車站午餐'].sort());
  });

  for (const mode of ['local', 'indexed', 'commit-abort']) {
    test('either surviving mirror retains a new receipt after restart: ' + mode, async ({ page }) => {
      await setup(page, mode);
      await record(page, '早餐');
      await openTab(page, '設定');
      await expect(page.locator('.storage-notice')).toContainText('成功儲存一份副本');
      await page.reload();
      await openTab(page, '紀錄');
      await expect(page.locator('.history-screen .receipt-row')).toHaveCount(2);
      await expect(page.locator('.history-screen .receipt-row').filter({ hasText: '早餐' })).toHaveCount(1);
    });
  }

  test('a protected mirror stays intact until it can be read', async ({ page }) => {
    await setup(page, 'protect');
    await expect(page.locator('.storage-notice')).toContainText('只載入可讀取的副本');
    await record(page, '可儲存至本機');
    await expect.poll(() => page.evaluate(() => window.readOriginal().receipts.length)).toBe(2);
    // No write may be queued against the unreadable store, even on pagehide.
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    const result = await page.evaluate(() => new Promise((resolve, reject) => {
      const request = indexedDB.open('travel-expense-react', 1);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction('state', 'readonly');
        const count = tx.objectStore('state').count('app-state');
        tx.oncomplete = () => { db.close(); resolve(count.result); };
        tx.onabort = () => reject(tx.error);
      };
      request.onerror = () => reject(request.error);
    }));
    expect(result).toBe(0);
    await page.reload();
    await openTab(page, '紀錄');
    await expect(page.getByText('可儲存至本機', { exact: true }).first()).toBeVisible();
    await expect(page.locator('.storage-notice')).toHaveCount(0);
  });

  test('a stalled database open cannot leave a fresh account spinning or paint a demo', async ({ page }) => {
    await page.route('**/*', route => new URL(route.request().url()).origin === origin
      ? route.continue() : route.abort());
    await page.addInitScript(() => {
      window.__disable_supabase_configured = true;
      localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 86400000 }));
      const open = IDBFactory.prototype.open;
      IDBFactory.prototype.open = function(name, ...args) {
        if (name !== 'travel-expense-react') return open.call(this, name, ...args);
        return window.__stalledOpen = {};
      };
    });
    await page.goto(url);
    await expect(page.locator('.storage-recovery')).toContainText('未能讀取本機帳本', { timeout: 14_000 });
    expect(await page.evaluate(key => localStorage.getItem(key), key)).toBeNull();
    expect(await page.evaluate(() => {
      let closed = false;
      window.__stalledOpen.result = { close: () => { closed = true; } };
      window.__stalledOpen.onsuccess();
      return closed;
    })).toBe(true);
    await expect(page.getByRole('button', { name: '重新讀取' })).toBeVisible();
  });

  test('a silent local discard is not a successful save', async ({ page }) => {
    await setup(page, 'silent');
    await record(page, '行李寄存');
    await expect(page.locator('.storage-notice')).toContainText('最新改動未能儲存到本機');
    expect(await page.evaluate(() => window.readOriginal().receipts.length)).toBe(1);
    if (!compact) {
      await openTab(page, '設定');
      const panel = page.locator('[aria-controls="settings-notion-panel"]');
      if (await panel.getAttribute('aria-expanded') !== 'true') await panel.click();
      const save = page.getByRole('button', { name: 'Save Local Settings' });
      await save.click();
      await expect(page.getByText(/未能儲存本機設定/)).toBeVisible();
      await expect(page.getByText(/本機設定已保存/)).toHaveCount(0);
      await page.evaluate(() => { window.fault = ''; });
      await save.click();
      await expect(page.getByText(/本機設定已保存/)).toBeVisible();
    } else {
      await page.evaluate(() => { window.fault = ''; });
      await page.getByRole('button', { name: '重試儲存' }).click();
    }
    await expect(page.locator('.storage-notice')).toHaveCount(0);
    await page.reload();
    await openTab(page, '紀錄');
    await expect(page.getByText('行李寄存', { exact: true }).first()).toBeVisible();
  });
};
