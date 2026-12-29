const { test, expect } = require('@playwright/test');
const origin = process.env.COMPACT_TEST_ORIGIN || 'http://127.0.0.1:8903';
const key = 'boss-japan-tracker';

async function launch(page, tab = 'history', codes = ['USD', 'JPY', 'HKD']) {
  await page.route(/^https?:\/\/(?!127\.0\.0\.1:)/, route => route.abort());
  await page.addInitScript(({ key, codes }) => {
    window.__disable_supabase_configured = true;
    if (localStorage.getItem(key)) return;
    const now = Date.now();
    const date = new Date(now).toISOString().slice(0, 10);
    const trips = Array.from({ length: 21 }, (_, i) => ({
      id: 'trip-' + i, name: i === 0 ? '紐約藝術散步' : i === 16 ? '京都。深秋' : i === 3 || i === 4 ? '日光之旅' : i === 17 ? '久未造訪的城市'.repeat(7) : '旅程 ' + i,
      startDate: date, endDate: date, active: i === 0, archived: i === 18,
      destinationSummary: i === 17 ? 'Destination'.repeat(14) : i === 16 ? '山城 名勝' : '沿岸散步',
      homeCurrency: 'HKD', currencies: i ? ['JPY'] : codes, timezones: ['Asia/Hong_Kong'],
      itinerary: [{ day: 1, region: i ? '京都' : '紐約', date, currency: i ? 'JPY' : codes[0], spots: [] }],
      budget: i === 0 ? 2500 : 3e4, createdAt: now + i, updatedAt: now + i,
    }));
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: now + 8.64e7 }));
    localStorage.setItem(key, JSON.stringify({
      autoSync: false, activeTripId: trips[0].id, trips, tripName: trips[0].name,
      budget: 2500, tripCurrency: codes[0], displayCurrency: 'HKD', rate: 20,
      rateTable: { HKD: 1, USD: .13, JPY: 20, GBP: .1, EUR: .12, KRW: 180 },
      receipts: [{ id: 'a', tripId: 'trip-0', sourceId: 'menu-a', store: '自然史博物館', date, total: 100, currency: 'HKD', category: 'other' }],
      themePreference: 'global_journal', schemaVersion: 4,
    }));
  }, { key, codes });
  await page.goto(origin + '/travel-expense/compact/#' + tab);
  await expect(page.locator('.journey-topbar')).toBeVisible();
}

test('trip switcher fits above sticky controls and a short keyboard; searches active trips without losing focus or changing on Escape', async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 594 });
  await launch(page);
  const trigger = page.locator('.journey-trip-trigger');
  const menu = page.locator('.journey-trip-menu');
  await trigger.click();
  await expect(menu).toBeVisible();
  async function expectInside(name) {
    const measured = await menu.evaluate(node => {
      const r = node.getBoundingClientRect();
      return {
        visible: r.x >= 0 && r.right <= innerWidth && r.y >= 0 && r.bottom <= innerHeight,
        readable: node.scrollWidth <= node.clientWidth + 1,
        edges: [r.x + 12, r.right - 12].every(x => node.contains(document.elementFromPoint(x, r.y + 20))),
      };
    });
    expect(measured, name).toEqual({ visible: true, readable: true, edges: true });
  }
  await expectInside('320px history header with refresh action');
  const finder = menu.getByRole('searchbox', { name: '搜尋旅程' });
  await expect(menu.getByRole('button', { pressed: true })).toContainText('紐約藝術散步');
  await expect(menu.getByRole('button', { name: /^旅程 18 / })).toHaveCount(0);
  await finder.fill('日光之旅');
  await expect(menu.locator('.trip-choices button')).toHaveCount(2);
  await expect(menu.locator('.trip-choices button').first()).toContainText('同名 1/2');
  await expect(menu.locator('.trip-choices button').last()).toContainText('同名 2/2');
  await finder.fill('京都');
  await expect(menu.locator('button[aria-pressed=false]')).toHaveCount(1);
  await page.setViewportSize({ width: 320, height: 338 });
  await expectInside('keyboard');
  await page.screenshot({ path: info.outputPath('find-trip-320.png') });
  await finder.press('ArrowDown');
  await expect(menu.getByRole('button', { name: /京都。深秋/ })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(page.getByText('自然史博物館').first()).toBeVisible();
  await page.setViewportSize({ width: 740, height: 320 });
  await trigger.press('ArrowDown');
  await expectInside('landscape');
  await expect(finder).toHaveValue('');
  await finder.fill('xyz not present');
  await expect(menu.getByRole('status')).toContainText('搵唔到');
  await finder.fill('山城　名勝');
  await finder.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(menu).toBeHidden();
  await expect(trigger).toContainText('京都。深秋');
  await expect(page.getByText('自然史博物館')).toHaveCount(0);
  await expect.poll(() => page.evaluate(k => JSON.parse(localStorage.getItem(k)).activeTripId, key)).toBe('trip-16');
  await page.reload();
  await expect(trigger).toContainText('京都。深秋');
  await trigger.click();
  await expect(menu.locator('.trip-choices button').first()).toHaveAttribute('aria-pressed', 'true');
  await expect(menu.locator('.trip-choices button').first()).toBeInViewport();
});

test('touch navigation stays aligned and at least 44px wide at 320px; no stranded budget help button', async ({ page }, info) => {
  await launch(page, 'dashboard');
  const pocket = page.locator('.trip-pocket');
  await expect(pocket).toBeVisible();
  for (const width of [320, 344, 390, 430, 820, 1280]) {
    await page.setViewportSize({ width, height: 810 });
    const boxes = await page.locator('.journey-mobile-nav > button').evaluateAll(nodes => nodes.map(node => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return { x, y, width, height, target: node.contains(document.elementFromPoint(x + width / 2, y + height / 2)),
        fullLabel: node.querySelector('span').scrollWidth <= node.querySelector('span').clientWidth + 1 };
    }));
    expect(boxes).toHaveLength(7);
    for (const item of boxes) {
      expect(item.x).toBeGreaterThanOrEqual(0);
      expect(item.x + item.width).toBeLessThanOrEqual(width);
      expect(item.width).toBeGreaterThanOrEqual(44);
      expect(item.height).toBeGreaterThanOrEqual(44);
      expect(item.target && item.fullLabel).toBe(true);
    }
    const gap = await pocket.evaluate(el => {
      const refs = [...el.querySelectorAll('.pocket-tools .pocket-action, .pocket-tools summary')];
      const centers = refs.map(n => n.getBoundingClientRect().y + n.getBoundingClientRect().height / 2);
      return Math.max(...centers) - Math.min(...centers);
    });
    expect(gap).toBeLessThanOrEqual(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.screenshot({ path: info.outputPath('home-' + width + '.png') });
  }
});

test('sync status explains local-only storage and never calls an offline pull a success', async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 648 });
  await launch(page, 'history');
  const icon = page.locator('.journey-sync-slot .sync-status-indicator');
  await expect(icon).toHaveAccessibleName(/本機模式/);
  await expect(page.getByRole('button', { name: '重新同步' })).toBeDisabled();
  await icon.click();
  const panel = page.getByRole('dialog', { name: '同步狀態' });
  await expect(panel).toContainText('未連接同步帳戶');
  await expect(panel).not.toContainText('已同步');
  await page.screenshot({ path: info.outputPath('device-only.png') });
  await page.keyboard.press('Escape');
  await expect(icon).toBeFocused();
  await page.context().setOffline(true);
  await expect(icon).toHaveAccessibleName(/離線/);
  await icon.click();
  await expect(panel).toContainText('請先匯出旅程備份');
  await page.context().setOffline(false);
  await panel.getByRole('button', { name: '資料管理' }).click();
  await expect(page.locator('#settings-data-panel')).toBeVisible();
});

test('six currency display controls and budget actions fit a phone without hiding totals', async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 745 });
  await launch(page, 'dashboard', ['USD','HKD','JPY','EUR','GBP','KRW']);
  const pocket = page.locator('.trip-pocket');
  const currencies = pocket.getByRole('group', { name: '預算顯示貨幣' });
  await expect(currencies.getByRole('button')).toHaveCount(6);
  await currencies.getByRole('button', { name: 'EUR' }).click();
  await expect(currencies.getByRole('button', { name: 'EUR' })).toHaveAttribute('aria-pressed', 'true');
  await pocket.getByText('怎樣計算？').click();
  await expect(pocket).toContainText('不計待確認收據');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.screenshot({ path: info.outputPath('home-six.png') });
  await pocket.getByRole('button', { name: '編輯預算' }).click();
  await expect(pocket.getByRole('form', { name: '編輯旅程預算' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
});

test('re-tapping the selected tab brings back the trip header without adding a history entry', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 690 });
  await launch(page, 'dashboard');
  await expect(page.locator('.trip-pocket')).toBeVisible();
  const len = await page.evaluate(() => {
    window.scrollTo(0, document.documentElement.scrollHeight);
    return history.length;
  });
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(50);
  await page.locator('.journey-mobile-nav [aria-current=page]').click();
  await expect.poll(() => page.evaluate(() => [scrollY, history.length])).toEqual([0, len]);
  await expect(page.locator('.journey-trip-trigger')).toBeInViewport();
});
