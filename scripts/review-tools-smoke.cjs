// These switches used to persist across accounts. Neither should alter the
// network, unlock controls, or write to a real trip when Settings is loaded.
exports.reviewScenarios = (test, expect, base, compact) => {
  async function boot(page, preview = false) {
    await page.setViewportSize({ width: 320, height: 760 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const calls = [];
    await page.route('**/*', route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== new URL(base).origin || request.method() !== 'GET') {
        calls.push([request.method(), url.host]);
        return route.abort();
      }
      if (url.pathname.endsWith('/notion-probe')) return route.fulfill({ status: 204 });
      return route.continue();
    });
    await page.addInitScript(preview => {
      window.__disable_supabase_configured = true;
      window.__travel_review_fixture = preview;
      window.initialNetwork = window.fetch;
      localStorage.setItem('__stress_panel_unlocked', 'true');
      localStorage.setItem('__stress_latency', 'true');
      localStorage.setItem('__stress_fault', 'true');
      if (sessionStorage.getItem('lab-test')) return;
      sessionStorage.setItem('lab-test', 'ready');
      const now = Date.now();
      const trip = { id: 'practice', name: '練習旅程', homeCurrency: 'HKD', tripCurrency: 'HKD', currencies: ['HKD'] };
      localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: now + 86400_000 }));
      localStorage.setItem('boss-japan-tracker', JSON.stringify({
        schemaVersion: 4, lastTab: 'settings', autoSync: false, activeTripId: trip.id, trips: [trip],
        tripName: trip.name, tripCurrency: 'HKD', globalSyncStatus: 'synced', lastSyncedAt: now,
        receipts: [{ id: 'existing', sourceId: 'existing', tripId: trip.id, date: '2026-12-29', store: '早餐',
          total: 12.75, currency: 'HKD', createdAt: now, category: 'food', payment: 'cash' }],
      }));
    }, preview);
    await page.goto(base + '#settings');
    const data = page.locator('[aria-controls="settings-data-panel"]');
    await expect(data).toBeVisible();
    if (await data.getAttribute('aria-expanded') !== 'true') await data.click();
    await expect(page.locator('#settings-data-panel')).toBeVisible();
    return calls;
  }

  const snapshot = page => page.evaluate(() => {
    const { activeTripId, receipts, syncQueue } = JSON.parse(localStorage.getItem('boss-japan-tracker'));
    return { activeTripId, rows: receipts.map(r => [r.id, r.total]), syncQueue };
  });

  test('old persistent test switches cannot replace fetch, expose diagnostics or delay Notion', async ({ page }) => {
    await boot(page);
    await expect(page.locator('#maintainer-tools, [aria-controls=settings-stress-test-panel]')).toHaveCount(0);
    await expect(page.getByText('Preview diagnostics', { exact: false })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /版本 v/ })).toHaveCount(0);
    expect(await page.evaluate(() => window.fetch === window.initialNetwork)).toBe(true);
    expect(await page.evaluate(async () => (await fetch('./notion-probe')).status)).toBe(204);
    expect((await snapshot(page)).rows).toEqual([['existing', 12.75]]);
  });

  test('diagnostic calculations and retry faults stay entirely in memory', async ({ page }, info) => {
    const calls = await boot(page, true);
    const lab = page.locator('#maintainer-tools');
    await expect(lab).toBeVisible();
    await expect(page.locator('#settings-stress-test-panel')).toHaveCount(0);
    const before = await snapshot(page);
    expect(before.rows).toEqual([['existing', 12.75]]);
    calls.length = 0;
    await lab.getByRole('button', { name: /1,000/ }).click();
    await expect(lab.getByRole('status')).toContainText('1000 筆總額一致，首頁 60 筆');
    await lab.getByRole('button', { name: /模擬延遲/ }).click();
    await expect(lab.getByRole('status')).toContainText('版本衝突仍待處理');
    expect(await page.evaluate(() => window.fetch === window.initialNetwork)).toBe(true);
    expect(await snapshot(page)).toEqual(before);
    expect(calls).toEqual([]);
    await page.screenshot({ path: info.outputPath('lab.png') });
    const build = page.locator('button.build-info');
    await build.click();
    await expect(lab).toHaveCount(0);
    for (let i = 0; i < 4; i++) await build.press('Enter');
    await expect(lab).toHaveCount(0);
    await build.press('Enter');
    await expect(lab).toBeVisible();
    await page.reload();
    await expect(page.locator('[aria-controls="settings-trip-panel"]')).toBeVisible();
    expect(await snapshot(page)).toEqual(before);
  });

  if (compact) test('settings lookup supports touch, keyboard, IME, draft preservation, and an honest local state', async ({ page }, info) => {
    await boot(page);
    const ready = page.getByLabel('Compact travel readiness');
    await expect(ready).toContainText('網絡已連線');
    await expect(ready).toContainText('本機模式');
    await expect(ready).not.toContainText('已同步');
    await expect(page.getByLabel('同步修復')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '登出帳號' })).toHaveCount(0);
    const field = page.getByRole('searchbox', { name: '搜尋設定' });
    const results = page.getByRole('search', { name: '搜尋設定' });
    await field.fill('訂');
    await results.getByRole('button', { name: '前往AI 行程更新' }).click();
    const draft = page.getByLabel('行程及預訂原文');
    await draft.fill('未提交的私人草稿');
    await field.fill('未提交的私人草稿');
    await expect(results.getByRole('status')).toContainText('找不到');
    await field.press('Escape');
    await expect(field).toHaveValue('');
    await expect(field).toBeFocused();
    await field.fill('ＦＸ');
    await field.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
    await expect(field).toHaveValue('ＦＸ');
    await field.press('Enter');
    const target = page.locator('[aria-controls="settings-exchange-rates-panel"]');
    await expect(target).toBeFocused();
    await expect(target).toHaveAttribute('aria-expanded', 'true');
    await expect.poll(() => target.evaluate(el => {
      const { top, bottom, x, width, height } = el.getBoundingClientRect();
      return top > 0 && bottom < innerHeight && el.contains(document.elementFromPoint(x + width / 2, top + height / 2));
    })).toBe(true);
    await expect(draft).toHaveValue('未提交的私人草稿');
    await field.fill('帳號');
    await expect(results.getByRole('button', { name: /帳號與密碼/ })).toHaveCount(0);
    await field.fill('匯出');
    await expect(results.getByRole('button', { name: '前往資料管理' })).toBeVisible();
    await expect(results.locator('.find-links button').first()).toHaveAccessibleName('前往資料管理');
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: info.outputPath('find.png') });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    await results.getByRole('button', { name: '清除搜尋' }).click();
    await expect(field).toBeFocused();
    await field.fill('分帳');
    await results.getByRole('button', { name: '前往旅伴與分帳' }).click();
    await expect(page.locator('[aria-controls="settings-people-panel"]')).toBeFocused();
    await expect(draft).toHaveValue('未提交的私人草稿');
    await expect.poll(() => page.evaluate(() => !JSON.stringify(localStorage).includes('未提交的私人草稿'))).toBe(true);
  });
};
