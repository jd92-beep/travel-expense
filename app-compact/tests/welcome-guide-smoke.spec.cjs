const { test, expect } = require('@playwright/test');

const APP_ORIGIN = process.env.COMPACT_TEST_ORIGIN || 'http://localhost:8903';

test.use({ viewport: { width: 390, height: 844 } });

const userId = '33333333-3333-4333-8333-333333333333';
const scopedStorageKey = `boss-japan-tracker:state:supabase:${userId}`;

async function openGuide(page) {
  await page.route('https://test-travel-expense.supabase.co/**', async (route) => {
    await route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'offline onboarding smoke' }),
    });
  });

  await page.addInitScript(({ userId }) => {
    window.__disable_supabase_configured = true;
    localStorage.clear();
    indexedDB.deleteDatabase('travel-expense-react');
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 31_536_000_000 }));
    localStorage.setItem('travel-expense:supabase-auth:v1', JSON.stringify({
      access_token: 'fake-guide-access-token',
      refresh_token: 'fake-guide-refresh-token',
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: {
        id: userId,
        aud: 'authenticated',
        role: 'authenticated',
        email: 'new-guide-user@example.com',
        app_metadata: { provider: 'email', providers: ['email'] },
        user_metadata: {},
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    }));
  }, { userId });

  await page.goto(`${APP_ORIGIN}/travel-expense/compact/`);

  await expect(page.getByText('旅伴與分帳比例')).toBeVisible();
  await expect(page.getByLabel('旅行名稱')).toHaveValue('');
  await page.getByText('旅伴與分帳比例').click();
}

test('New Supabase account guide captures trip members and split ratios', async ({ page }) => {
  await openGuide(page);
  await expect(page.getByRole('button', { name: '增加人數' })).toBeVisible();
  await expect(page.getByLabel('你嘅顯示名稱')).toBeVisible();
  await page.getByText('旅行偏好', {exact: true}).click();
  await expect(page.getByLabel('First-run personalization')).toBeVisible();

  await page.getByRole('button', { name: '增加人數' }).click();
  await page.getByRole('button', { name: '增加人數' }).click();
  await expect(page.getByLabel('旅伴 3 名稱')).toBeVisible();
  await page.getByLabel('你嘅顯示名稱').fill('User 1');
  await page.getByLabel('旅伴 2 名稱').fill('May');
  await page.getByLabel('旅伴 3 名稱').fill('Sam');
  await page.getByLabel('旅行風格').selectOption('food');
  await page.getByLabel('Home city').fill('Hong Kong');
  await page.getByLabel('天氣偏好').selectOption('rain');
  await page.getByLabel('主結算幣種').selectOption('KRW');

  const ratioInputs = page.locator('.welcome-guide-modal input[type="number"]');
  await ratioInputs.nth(0).fill('50');
  await ratioInputs.nth(1).fill('30');
  await expect(ratioInputs.nth(2)).toHaveValue('20');

  await page.getByRole('button', { name: /手動輸入旅行細節/ }).click();
  await page.getByLabel('旅行名稱').fill('Guide Smoke Trip');
  await page.getByLabel('目的地國家/城市').fill('Seoul Korea');
  await page.getByRole('button', { name: /建立並進入 App/ }).click();

  // The app deliberately opens on Scan when no hash is requested. Completing the guide must
  // dismiss onboarding and persist the trip; it must not force the old Dashboard default.
  await expect(page.locator('.welcome-guide-modal')).toHaveCount(0);
  await expect.poll(async () => page.evaluate((key) => {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  }, scopedStorageKey), { timeout: 10000 }).toMatchObject({
    persons: [
      expect.objectContaining({ id: 'p_boss', name: 'User 1' }),
      expect.objectContaining({ id: 'p_trip_2', name: 'May' }),
      expect.objectContaining({ id: 'p_trip_3', name: 'Sam' }),
    ],
    shareRatios: {
      p_boss: 50,
      p_trip_2: 30,
      p_trip_3: 20,
    },
    tripCurrency: 'KRW',
    trips: [expect.objectContaining({
      name: 'Guide Smoke Trip',
      currencies: expect.arrayContaining(['HKD', 'KRW']),
      intelligence: expect.objectContaining({
        primaryCurrency: 'KRW',
        tripStyle: 'food',
        homeCity: 'Hong Kong',
        weatherPreference: 'rain',
        source: 'manual',
      }),
    })],
  });

  const stored = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)), scopedStorageKey);
  expect(stored.trips.map((trip) => trip.id)).not.toContain('trip_2026_04_nagoya');
  expect(stored.trips.map((trip) => trip.id)).not.toContain('trip_default');
  expect(stored.receipts || []).toHaveLength(0);

});

for (const [width, targets] of [[320, [2, 8, 1]], [390, [4, 1, 8]], [1024, [8, 2, 1]]]) {
  test('onboarding keeps the party, invitations and discard guard consistent at width ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await openGuide(page);
    const guide = page.locator('.welcome-guide-modal');
    const plus = guide.getByRole('button', { name: '增加人數' });
    const minus = guide.getByRole('button', { name: '減少人數' });
    const weights = guide.getByRole('spinbutton');
    let size = 1;
    for (const target of targets) {
      while (size !== target) {
        const delta = target > size ? 1 : -1;
        await (delta > 0 ? plus : minus).click();
        size += delta;
        await expect(weights).toHaveCount(size);
        expect(await weights.evaluateAll(fields => fields.reduce((sum, field) => sum + Number(field.value), 0))).toBe(100);
      }
      expect(await minus.isDisabled()).toBe(target === 1);
      expect(await plus.isDisabled()).toBe(target === 8);
    }
    await guide.getByText('分享呢個旅程', {exact: true}).click();
    const email = guide.getByRole('textbox', { name: 'Email', exact: true });
    const checkbox = guide.getByLabel('同時加入分帳名單');
    const add = guide.getByRole('button', { name: '加入邀請' });
    const emailBox = await email.boundingBox(), checkboxBox = await checkbox.boundingBox(), addBox = await add.boundingBox();
    expect(emailBox.width).toBeGreaterThan(150);
    expect(checkboxBox.y + checkboxBox.height).toBeLessThanOrEqual(addBox.y);
    await checkbox.uncheck();
    for (const value of ['Companion@Example.invalid', 'COMPANION@example.invalid']) {
      await email.fill(value);
      await email.press('Enter');
      await expect(guide.getByText('1 個邀請')).toBeVisible();
      await expect(weights).toHaveCount(size);
    }
    for (const outcome of ['dismiss', 'accept']) {
      const dialog = page.waitForEvent('dialog');
      const escape = page.keyboard.press('Escape');
      const confirmation = await dialog;
      expect(confirmation.message()).toContain('離開建立流程');
      await confirmation[outcome]();
      await escape;
      if (outcome === 'dismiss') await expect(guide).toBeVisible();
    }
    await expect(guide).toHaveCount(0);
    const stored = await page.evaluate(key => JSON.parse(localStorage.getItem(key) || '{}'), scopedStorageKey);
    expect(stored.receipts || []).toHaveLength(0);
    expect(stored.trips).toEqual([]);
    expect(stored.budget).toBe(0);
    await expect(page.getByText('名古屋 2026', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: '尚未建立旅程' })).toBeVisible();
  });
}
