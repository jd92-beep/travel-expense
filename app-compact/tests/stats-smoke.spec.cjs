const { test, expect } = require('@playwright/test');

const APP_ORIGIN = process.env.COMPACT_TEST_ORIGIN || 'http://localhost:8903';

test.use({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });

test.beforeEach(async ({ page }) => {
  await page.route('**/secrets.local.js', async (route) => route.fulfill({
    status: 200,
    contentType: 'application/javascript',
    body: 'window.DEV_SECRETS = {};',
  }));
  // Block live FX-rate lookups so state.rate stays pinned to the seeded/default value. Without this,
  // App's boot-time live-rate patch (fetchBootCurrencySnapshot) silently overwrites the budget
  // percentage with whatever the CURRENT market JPY/HKD rate is, making the hardcoded percentage
  // assertions below flaky as the real rate drifts over time (observed: recorded 309% became 311%).
  await page.route('**/open.er-api.com/**', (route) => route.abort());
  await page.route('**/visa.com.tw/**', (route) => route.abort());
  await page.route('**/corsproxy.io/**', (route) => route.abort());
});

const persons = [
  { id: 'p_boss', name: 'User 1 Cheung', emoji: 'T', color: '#cc2929' },
  { id: 'p_xinxin', name: 'Xinxin Wong', emoji: 'X', color: '#2d5a8e' },
];

const receipts = [
  { id: 'm9_shared_boss', store: 'M9 Sushi', total: 1000, date: '2026-04-20', category: 'food', payment: 'cash', personId: 'p_boss', splitMode: 'shared', createdAt: 1 },
  { id: 'm9_shared_xin', store: 'M9 Museum', total: 200, date: '2026-04-20', category: 'ticket', payment: 'credit', personId: 'p_xinxin', splitMode: 'shared', createdAt: 2 },
  { id: 'm9_private_cross', store: 'M9 Gift', total: 300, date: '2026-04-21', category: 'shopping', payment: 'paypay', personId: 'p_boss', splitMode: 'private', beneficiaryId: 'p_xinxin', createdAt: 3 },
  { id: 'm9_private_self', store: 'M9 Medicine', total: 150, date: '2026-04-21', category: 'medicine', payment: 'cash', personId: 'p_xinxin', splitMode: 'private', createdAt: 4 },
  { id: 'm9_lodging', store: 'M9 Hotel', total: 5000, date: '2026-04-22', category: 'lodging', payment: 'credit', personId: 'p_boss', splitMode: 'shared', createdAt: 5 },
  { id: 'm9_transport', store: 'M9 Train', total: 700, date: '2026-04-22', category: 'transport', payment: 'suica', personId: 'p_xinxin', splitMode: 'shared', createdAt: 6 },
];

test('Stats settlement, filters, top expenses, and trend are usable', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-05-13T03:00:00Z')); // trip finished
  await page.addInitScript((payload) => {
    window.__disable_supabase_configured = true;
    localStorage.clear();
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 31_536_000_000 }));
    localStorage.setItem('boss-japan-tracker', JSON.stringify(payload));
  }, {
    lastTab: 'stats',
    persons,
    shareRatios: { p_boss: 1, p_xinxin: 1 },
    receipts,
    budget: 2400,
    statsIncludeTransportLodging: false,
    top10IncludeBigItems: true,
    schemaVersion: 3,
  });

  await page.goto(`${APP_ORIGIN}/travel-expense/compact/#stats`);
  await expect(page.getByRole('heading', { name: '預算使用分析', exact: true })).toBeVisible();
  await expect(page.locator('.stats-record-pill')).toContainText('6 筆紀錄');
  await expect(page.locator('.pace-scope')).toContainText('4 筆紀錄');
  await expect(page.locator('.stats-command-title-row')).toContainText('預算使用分析');
  await expect(page.locator('.stats-command-title-row')).not.toContainText(/筆轉帳|已平衡/);
  const commandHeaderMetrics = await page.evaluate(() => {
    const title = document.querySelector('.stats-command-title')?.getBoundingClientRect();
    const pill = document.querySelector('.stats-record-pill')?.getBoundingClientRect();
    const row = document.querySelector('.stats-command-title-row')?.getBoundingClientRect();
    if (!title || !pill || !row) throw new Error('Stats command header elements missing');
    return {
      titleCenter: title.top + title.height / 2,
      titleRight: title.right,
      pillCenter: pill.top + pill.height / 2,
      pillLeft: pill.left,
      rowHeight: row.height,
      scrollWidth: document.documentElement.scrollWidth,
    };
  });
  expect(Math.abs(commandHeaderMetrics.titleCenter - commandHeaderMetrics.pillCenter)).toBeLessThanOrEqual(6);
  expect(commandHeaderMetrics.pillLeft).toBeGreaterThan(commandHeaderMetrics.titleRight);
  expect(commandHeaderMetrics.rowHeight).toBeLessThanOrEqual(44);
  expect(commandHeaderMetrics.scrollWidth).toBeLessThanOrEqual(390);
  const compass = page.locator('.spending-compass');
  await expect(compass).toBeVisible();
  await expect(compass).toContainText('預算使用');
  await expect(compass).toContainText('306%'); // deterministic once the live-rate fetch is blocked above
  await expect(compass).toContainText('已用');
  await expect(compass).toContainText(/(尚餘|超出)/);
  await expect(compass).toContainText('住宿');
  await expect(compass).toContainText('最高');
  await expect(compass.locator('.spending-compass-slice')).toHaveCount(2);
  await expect(compass.locator('.spending-compass-legend')).toContainText('已使用');
  await expect(compass.locator('.spending-compass-legend')).toContainText('尚餘預算');
  const compassMetrics = await compass.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    return {
      width: rect.width,
      scrollWidth: document.documentElement.scrollWidth,
      ringBackground: getComputedStyle(node).getPropertyValue('--compass-ring'),
    };
  });
  expect(compassMetrics.width, JSON.stringify(compassMetrics, null, 2)).toBeLessThanOrEqual(354);
  expect(compassMetrics.scrollWidth, JSON.stringify(compassMetrics, null, 2)).toBeLessThanOrEqual(390);
  expect(compassMetrics.ringBackground).toContain('conic-gradient');
  for (const width of [320, 667, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: width === 667 ? 375 : 844 });
    const geometry = await compass.evaluate(node => {
      const ring = node.querySelector('.spending-compass-ring').getBoundingClientRect();
      const legend = node.querySelector('.spending-compass-legend').getBoundingClientRect();
      const chart = node.querySelector('.preview-budget-main').getBoundingClientRect();
      const metrics = node.querySelector('.preview-budget-side').getBoundingClientRect();
      return {
        roundness: Math.abs(ring.width - ring.height),
        legendGap: legend.top - ring.bottom,
        withinChart: legend.left >= chart.left - 1 && legend.right <= chart.right + 1,
        awayFromMetrics: legend.bottom <= metrics.top + 1 || legend.right <= metrics.left + 1,
      };
    });
    expect(geometry.roundness, `${width}px`).toBeLessThanOrEqual(1);
    expect(geometry.legendGap, `${width}px`).toBeGreaterThanOrEqual(4);
    expect(geometry.withinChart && geometry.awayFromMetrics, `${width}px`).toBe(true);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  const story = page.locator('.stats-story-grid');
  await expect(story).toBeVisible();
  await expect(story.locator('.stats-story-card')).toHaveCount(2);
  await expect(story).toContainText('已用比例');
  await expect(story).toContainText('306%');
  await expect(story).toContainText('旅程已結束');
  await expect(story).toContainText('超出 HK$ 243.12');
  await expect(story).not.toContainText('Fairness by person');
  await expect(story).not.toContainText('Category anomaly');
  const storyMetrics = await story.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    const cards = Array.from(node.querySelectorAll('.stats-story-card')).map((card) => {
      const cardRect = card.getBoundingClientRect();
      return { top: Math.round(cardRect.top), bottom: Math.round(cardRect.bottom), left: Math.round(cardRect.left), width: Math.round(cardRect.width) };
    });
    return {
      width: Math.round(rect.width),
      scrollWidth: document.documentElement.scrollWidth,
      cards,
    };
  });
  expect(storyMetrics.width, JSON.stringify(storyMetrics, null, 2)).toBeLessThanOrEqual(366);
  expect(storyMetrics.scrollWidth, JSON.stringify(storyMetrics, null, 2)).toBeLessThanOrEqual(390);
  expect(storyMetrics.cards[1].top).toBeGreaterThanOrEqual(storyMetrics.cards[0].bottom);
  await expect(page.getByText('圖表統計額')).toHaveCount(0);
  await expect(page.getByText('共同分帳額')).toHaveCount(0);
  await expect(page.getByText('私人/代付')).toHaveCount(0);
  await expect(page.getByText('待轉帳')).toHaveCount(0);
  await expect(page.locator('.stats-metric')).toHaveCount(0);
  const topExpenseOrder = await page.evaluate(() => {
    const budget = document.querySelector('.preview-stats-budget')?.getBoundingClientRect();
    const top10 = document.querySelector('.top-expenses-panel')?.getBoundingClientRect();
    const story = document.querySelector('.stats-story-grid')?.getBoundingClientRect();
    if (!budget || !top10 || !story) throw new Error('Stats ordering elements missing');
    return {
      budgetBottom: Math.round(budget.bottom),
      top10Top: Math.round(top10.top),
      top10Bottom: Math.round(top10.bottom),
      storyTop: Math.round(story.top),
    };
  });
  expect(topExpenseOrder.top10Top, JSON.stringify(topExpenseOrder, null, 2)).toBeGreaterThanOrEqual(topExpenseOrder.budgetBottom - 4);
  expect(topExpenseOrder.storyTop, JSON.stringify(topExpenseOrder, null, 2)).toBeGreaterThanOrEqual(topExpenseOrder.budgetBottom - 4);
  expect(topExpenseOrder.top10Top, JSON.stringify(topExpenseOrder, null, 2)).toBeGreaterThanOrEqual(topExpenseOrder.storyTop - 4);
  await expect(page.getByText('Xinxin').first()).toBeVisible();
  await expect(page.getByText('User 1').first()).toBeVisible();
  const actionPlan = page.getByLabel('Settlement action plan');
  await expect(actionPlan).toBeVisible();
  await expect(actionPlan).toContainText('下一步');
  await expect(actionPlan).toContainText('Xinxin Wong → User 1 Cheung');
  await expect(actionPlan).toContainText('¥2,850');
  await expect(actionPlan).toContainText('待結算');
  await expect(actionPlan).toContainText('≈ HK$ 139.98'); // deterministic once the live-rate fetch is blocked above
  await expect(actionPlan).toContainText('私人代付');
  await expect(actionPlan).toContainText('¥300');
  const actionMetrics = await actionPlan.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    const cards = Array.from(node.querySelectorAll('.settlement-action-card')).map((card) => {
      const cardRect = card.getBoundingClientRect();
      return { top: Math.round(cardRect.top), bottom: Math.round(cardRect.bottom), left: Math.round(cardRect.left), width: Math.round(cardRect.width) };
    });
    return {
      width: Math.round(rect.width),
      scrollWidth: document.documentElement.scrollWidth,
      cards,
    };
  });
  expect(actionMetrics.width, JSON.stringify(actionMetrics, null, 2)).toBeLessThanOrEqual(354);
  expect(actionMetrics.scrollWidth, JSON.stringify(actionMetrics, null, 2)).toBeLessThanOrEqual(390);
  expect(actionMetrics.cards).toHaveLength(3);
  expect(actionMetrics.cards[0].width).toBe(actionMetrics.cards[1].width);
  expect(actionMetrics.cards[1].top).toBeGreaterThanOrEqual(actionMetrics.cards[0].bottom);
  await expect(page.locator('.transfer-modern')).toContainText('¥2,850');
  await expect(page.locator('.transfer-modern')).toContainText('User 1 Cheung');
  await expect(page.locator('.transfer-modern')).toContainText('Xinxin Wong');
  const transferTextOverflow = await page.locator('.stats-transfer-person span:last-child').evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).textOverflow));
  expect(transferTextOverflow).not.toContain('ellipsis');
  await expect(page.getByText('代付：User 1 Cheung 代 Xinxin Wong 付 ¥300 · M9 Gift')).toBeVisible();
  await expect(page.getByRole('heading', { name: '每日開支走勢' })).toBeVisible();
  await expect(page.locator('.trend-panel')).toContainText('超支');
  await expect(page.locator('.budget-pace')).toContainText('預算線');
  await expect(page.locator('.budget-pace-day.over')).toHaveCount(2);

  await expect(page.getByText('M9 Hotel')).toBeVisible();
  await expect(page.getByText('日常支出')).toBeVisible();
  await expect(page.locator('.bar-row').filter({ hasText: '住宿' })).toHaveCount(0);
  await page.getByLabel('包括交通/住宿於統計圖表').check();
  await expect(page.locator('.bar-row').filter({ hasText: '住宿' })).toBeVisible();
  await expect(page.locator('.bar-row').filter({ hasText: '住宿' })).toHaveAttribute('title', /住宿: ¥5,000/);
  await expect(story).toContainText('306%'); // charts cannot lower the budget or hide the deficit
  await expect(compass).toContainText('HK$ 361.00');
  await expect(page.getByText('Suica')).toBeVisible();

  await expect(page.getByRole('group', { name: 'TOP 10 支出篩選' })).toBeVisible();
  await page.getByRole('button', { name: '除了機票和酒店' }).click();
  await expect(page.getByText('M9 Hotel')).toHaveCount(0);
  await expect(page.locator('.rank-row').filter({ hasText: 'M9 Train' })).toBeVisible();
  await expect(page.getByText('M9 Sushi')).toBeVisible();

  await page.locator('.journey-data-details summary').click();
  await expect(page.locator('.bar-row').filter({ hasText: '2026-04-20' })).toBeVisible();
  await expect(page.locator('.bar-row').filter({ hasText: '2026-04-21' })).toBeVisible();
  await expect(page.locator('.bar-row').filter({ hasText: '2026-04-22' })).toBeVisible();
  await expect(page.getByText('統一口徑')).toBeVisible();
  const controlsPosition = await page.evaluate(() => {
    const trend = document.querySelector('.trend-panel')?.getBoundingClientRect();
    const controls = document.querySelector('.stats-controls')?.getBoundingClientRect();
    return { trendBottom: trend?.bottom || 0, controlsTop: controls?.top || 0 };
  });
  expect(controlsPosition.controlsTop).toBeGreaterThan(controlsPosition.trendBottom);
});

require('../../scripts/settlement-smoke.cjs').verifySettlement(test, expect, APP_ORIGIN + '/travel-expense/compact/#stats');
