// Run only with the SDK pointed at the synthetic host. No mail, membership,
// profile or other request in this suite is allowed to leave loopback.
exports.accountEntry = function accountEntry(test, expect, base) {
  const origin = 'https://test-travel-expense.supabase.co';
  const authKey = 'travel-expense:supabase-auth:v1';
  const handoff = 'travel-expense:pending-invite:v2';
  const oldKey = 'travel-expense:pending-invite-token';
  const value = '6f'.repeat(32);
  const link = '#accept-invite?token=' + value;
  const uid = '11111111-1111-4111-8111-111111111111';
  const email = 'traveller@example.invalid';
  const first = '22222222-2222-4222-8222-222222222222';
  const second = '33333333-3333-4333-8333-333333333333';
  const owner = '44444444-4444-4444-8444-444444444444';
  const key = 'boss-japan-tracker:state:supabase:' + uid;
  const session = () => ({
    user: { id: uid, email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} },
    access_token: 'fixture-entry-only', refresh_token: 'fixture-session-only', expires_in: 3600,
    token_type: 'bearer', expires_at: Math.floor(Date.now() / 1000) + 3600,
  });
  const marker = 'synthetic-callback-never-display';
  const button = (parent, name) => parent.getByRole('button', { name, exact: true });
  const state = page => page.evaluate(k => JSON.parse(localStorage.getItem(k) || '{}'), key);

  async function harness(page, { signedIn, empty, outcome, legacy } = {}) {
    const history = { accept: [], auth: [], writes: [], errors: [], ready: true, outcome };
    let joined = false;
    const d = '2026-08-01';
    const trip = (id, owner_id, name, budget, currency) => ({
      id, owner_id, name, start_date: d, end_date: d, active: true, archived: false, version: 1, itinerary_version: 1,
      budget_amount: budget, home_currency: 'HKD', trip_currency: currency, timezones: ['Asia/Tokyo'], itinerary: [],
      legacy_source_id: 'overlap', app_metadata: { localTripId: 'overlap' },
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    });
    page.on('pageerror', err => history.errors.push(err.message));
    await page.route('**/*', async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin === new URL(base).origin) return route.continue();
      if (url.origin !== origin) return route.abort();
      const table = url.pathname.split('/').pop();
      if (url.pathname.startsWith('/auth/v1/')) {
        history.auth.push([table, req.method()]);
        if (table === 'otp') {
          const body = req.postDataJSON();
          history.mail = { address: body.email, create: body.create_user, redirect: url.searchParams.get('redirect_to') };
          return route.fulfill({ json: {} });
        }
        if (table === 'user' && req.method() === 'PUT' && history.outcome === 'weak') {
          return route.fulfill({ status: 422, json: { code: 'weak_password', error_code: 'weak_password', message: marker } });
        }
        if (table === 'token' && history.outcome === 'invalid') {
          await new Promise(resolve => setTimeout(resolve, 500));
          return route.fulfill({ status: 400, json: { code: 'invalid_credentials', error_code: 'invalid_credentials', message: marker } });
        }
        return route.fulfill({ json: table === 'token' ? session() : session().user });
      }
      if (table === 'accept_trip_invite') {
        history.accept.push(req.postDataJSON().p_token === value && req.method() === 'POST');
        if (history.outcome === 'denied') return route.fulfill({ status: 403, json: { code: '42501', message: marker } });
        if (history.outcome === 'offline') return route.fulfill({ status: 503, json: { message: marker } });
        if (history.outcome === 'expired') return route.fulfill({ json: [{ status: 'expired', trip_id: second }] });
        joined = true;
        return route.fulfill({ json: [{ status: 'accepted', role: 'viewer', trip_id: second }] });
      }
      if (req.method() !== 'GET') {
        history.writes.push(table);
        return route.fulfill({ json: [] });
      }
      const visible = history.ready && joined;
      let data = [];
      if (table === 'profiles') data = [{ id: uid, app_settings: {} }];
      if (table === 'trips') {
        if (!empty) data.push(trip(first, uid, 'Prior journey', 9300, 'JPY'));
        if (visible) data.push(trip(second, owner, '新加坡同行', 172.89, 'SGD'));
      }
      if (visible && table === 'trip_members') data = [{ trip_id: second, user_id: uid, role: 'viewer', status: 'active' }];
      if (visible && table === 'trip_accounting_people') data = [
        { trip_id: second, person_id: 'traveller-b', name: 'Bo', share_ratio: 2, archived: false },
      ];
      return route.fulfill({ json: data });
    });
    await page.addInitScript(seed => {
      if (sessionStorage.getItem('seeded')) return;
      sessionStorage.setItem('seeded', '1');
      if (seed.signedIn) localStorage.setItem(seed.auth, JSON.stringify(seed.session));
      if (seed.legacy) localStorage.setItem(seed.old, seed.legacy);
      if (seed.empty) return;
      const trip = {
        id: 'overlap', supabaseId: seed.first, name: 'Prior journey', startDate: seed.d, endDate: seed.d,
        homeCurrency: 'HKD', currencies: ['HKD', 'JPY'], budget: 9300, version: 1, active: true,
        timezones: ['Asia/Tokyo'], itinerary: [], createdAt: 1, updatedAt: 1,
      };
      localStorage.setItem(seed.key, JSON.stringify({
        activeTripId: trip.id, trips: [trip], persons: [{ id: 'prior-guest', name: 'Ann', emoji: 'A', color: '#123456' }],
        shareRatios: { 'prior-guest': 3 }, receipts: [], rateMode: 'fixed', autoSync: false, lastTab: 'dashboard',
      }));
    }, { auth: authKey, session: session(), signedIn, old: oldKey, legacy, empty, first, key, d });
    return history;
  }

  test.describe('Supabase account entry', () => {
    test.skip(process.env.VITE_SUPABASE_URL !== origin, 'Synthetic Supabase fixture only.');
    test('keyboard, password visibility and sign-in errors never disclose provider diagnostics', async ({ page }, info) => {
      const log = await harness(page, { outcome: 'invalid' });
      await page.goto(base);
      const gate = page.getByLabel('Travel Expense Supabase login');
      for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: width === 320 ? 600 : 860 });
        await expect(gate).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        for (const action of ['使用 Google 帳號登入', '顯示密碼', '忘記密碼？', '帳號密碼登入', '電郵連結']) {
          const target = await button(gate, action).boundingBox();
          expect(Math.min(target.height, target.width), action).toBeGreaterThanOrEqual(44);
        }
        if (width === 390) await page.screenshot({ path: info.outputPath('entry.png'), fullPage: true });
      }
      await page.setViewportSize({ width: 390, height: 530 });
      await gate.getByLabel('Email', { exact: true }).fill(email);
      const field = gate.getByLabel('密碼', { exact: true });
      await field.fill('test');
      await button(gate, '顯示密碼').click();
      await expect(field).toHaveAttribute('type', 'text');
      await page.evaluate(() => window.dispatchEvent(new Event('blur')));
      await expect(field).toHaveAttribute('type', 'password');
      await field.press('Enter');
      await expect(button(gate, '使用 Google 帳號登入')).toBeDisabled();
      await expect(button(gate, '登入中…')).toBeDisabled();
      await expect(gate.getByRole('alert')).toContainText('電郵或密碼唔正確');
      await expect(gate).not.toContainText(marker);
      expect(log.auth).toEqual([['token', 'POST']]);
      expect(log.writes).toEqual([]);
      expect(log.errors).toEqual([]);
    });

    for (const recovery of [true, false]) {
      test(recovery ? 'forgotten password offers a sign-in link without registration' : 'new passwordless account is explicit', async ({ page }, info) => {
        const log = await harness(page);
        await page.goto(base);
        const gate = page.getByLabel('Travel Expense Supabase login');
        await gate.getByLabel('Email', { exact: true }).fill('Traveller@example.invalid');
        await gate.getByLabel('密碼', { exact: true }).fill('fixture');
        await button(gate, recovery ? '忘記密碼？' : '電郵連結').click();
        await expect(gate).toContainText(recovery ? '不會註冊新帳號' : '首次使用會建立帳號');
        await expect(gate.locator('input[type=password]')).toHaveCount(0);
        const send = button(gate, '寄出登入連結');
        await send.click();
        await expect(gate.getByRole('timer')).toContainText('秒後');
        await expect(send).toBeDisabled();
        expect(log.mail).toEqual({ address: email, create: !recovery, redirect: base });
        if (recovery) await page.screenshot({ path: info.outputPath('recovery.png'), fullPage: true });
        await button(gate, '密碼').click();
        await expect(gate.getByLabel('密碼', { exact: true })).toHaveValue('');
        expect(log.errors).toEqual([]);
      });
    }

    test('blocked invite storage keeps consent in memory without changing auth fragments', async ({ page }) => {
      const log = await harness(page);
      await page.addInitScript(() => {
        for (const name of ['getItem','setItem','removeItem']) {
          const original = Storage.prototype[name];
          Storage.prototype[name] = function (key, ...args) {
            if (String(key).includes('pending-invite')) throw new Error('storage unavailable');
            return original.call(this, key, ...args);
          };
        }
      });
      await page.goto(base + '#settings');
      const gate = page.getByLabel('Travel Expense Supabase login');
      await expect(gate).toBeVisible();
      expect(page.url()).toBe(base + '#settings');
      await page.evaluate(hash => { location.hash = hash; }, link);
      await expect(gate.getByText('用受邀電郵登入', { exact: false })).toBeVisible();
      expect(page.url()).toBe(base);
      await button(gate, '略過邀請').click();
      await expect(button(gate, '略過邀請')).toHaveCount(0);
      expect(log.accept).toEqual([]);
      expect(log.errors).toEqual([]);
    });

    test('password change checks confirmation, masks provider errors and clears successful input', async ({ page }, info) => {
      const log = await harness(page, { signedIn: true, outcome: 'weak' });
      await page.goto(base + '#settings');
      await page.getByRole('button', { name: /雲端帳號與密碼設定/ }).click();
      const form = page.getByRole('form', { name: '更改登入密碼' });
      const input = form.getByLabel('新密碼', { exact: true });
      const confirmation = form.getByLabel('確認新密碼', { exact: true });
      const save = button(form, '儲存密碼');
      const changes = () => log.auth.filter(([target, method]) => target === 'user' && method === 'PUT').length;
      await input.fill('12345678');
      await confirmation.fill('12345678');
      await expect(save).toBeDisabled();
      await input.fill('mock.new.008');
      await expect(form.getByRole('status')).toContainText('唔一致');
      await expect(save).toBeDisabled();
      expect(changes()).toBe(0);
      await confirmation.fill('mock.new.008');
      await save.click();
      await expect(form.getByRole('alert')).toContainText('難猜');
      await expect(form).not.toContainText(marker);
      expect(changes()).toBe(1);
      log.outcome = 'ok';
      await input.fill('mock.new.009');
      await confirmation.fill('mock.new.009');
      await save.click();
      await expect(form).toContainText('密碼已更新');
      await expect(input).toHaveValue('');
      await expect(confirmation).toHaveValue('');
      expect(changes()).toBe(2);
      expect(await page.evaluate(() => JSON.stringify(localStorage) + JSON.stringify(sessionStorage))).not.toContain('mock.new.');
      await form.screenshot({ path: info.outputPath('password.png') });
      expect(log.errors).toEqual([]);
    });

    test('login hand-off needs consent and resolves a shared trip with an overlapping local id', async ({ page }, info) => {
      const log = await harness(page);
      await page.goto(base + link);
      await expect(page.getByText('用受邀電郵登入', { exact: false })).toBeVisible();
      expect(page.url()).toBe(base);
      expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(value);
      await page.reload();
      await page.getByLabel('Email', { exact: true }).fill(email);
      await page.getByLabel('密碼', { exact: true }).fill('fixture');
      await button(page, '帳號密碼登入').click();
      const modal = page.getByRole('dialog', { name: '旅程邀請' });
      await expect(modal).toContainText(email);
      await expect(modal).not.toContainText(value);
      expect(log.accept).toEqual([]);
      await page.screenshot({ path: info.outputPath('invite.png') });
      log.ready = false;
      await button(modal, '確認加入').click();
      const joined = page.getByRole('dialog', { name: '已加入旅程' });
      await expect(button(joined, '重新同步')).toBeVisible();
      expect(await page.evaluate(k => sessionStorage.getItem(k), handoff)).toBeNull();
      expect((await state(page)).activeTripId).toBe('overlap');
      log.ready = true;
      await button(joined, '重新同步').click();
      await expect(joined).toContainText('新加坡同行');
      await button(joined, '開啟旅程').click();
      await expect(joined).toHaveCount(0);
      await expect.poll(async () => (await state(page)).activeTripId).toBe('supabase_' + second);
      const result = await state(page);
      expect(result.trips.map(t => t.id).sort()).toEqual(['overlap', 'supabase_' + second]);
      expect(result.trips.find(t => t.active)?.sharing?.role).toBe('viewer');
      expect(result.tripCurrency).toBe('SGD');
      expect(result.budget).toBe(172.89);
      expect(result.persons.map(p => p.name)).toEqual(['Bo']);
      expect(JSON.stringify(result)).not.toContain(value);
      expect(log.accept).toEqual([true]);
      expect(log.errors).toEqual([]);
    });

    test('an open app can dismiss or retry manually and rejects a spent link without exposing it', async ({ page }) => {
      const log = await harness(page, { signedIn: true, legacy: value, outcome: 'offline' });
      await page.goto(base + '#dashboard');
      const modal = page.getByRole('dialog', { name: '旅程邀請' });
      await expect(modal).toBeVisible();
      expect(await page.evaluate(k => localStorage.getItem(k), oldKey)).toBeNull();
      await page.keyboard.press('Escape');
      await expect(modal).toHaveCount(0);
      expect(log.accept).toEqual([]);
      expect(await page.evaluate(k => sessionStorage.getItem(k), handoff)).toBeNull();
      await page.evaluate(hash => { location.hash = hash; }, link);
      await expect(modal).toBeVisible();
      expect(page.url()).toBe(base);
      await button(modal, '確認加入').click();
      await expect(modal.getByRole('alert')).toContainText('檢查網絡');
      expect(log.accept).toEqual([true]);
      log.outcome = 'denied';
      await button(modal, '確認加入').click();
      await expect(modal.getByRole('alert')).toContainText('受邀電郵');
      await expect(modal).not.toContainText(marker);
      log.outcome = 'expired';
      await button(modal, '確認加入').click();
      await expect(modal).toContainText('已過期');
      await expect(button(modal, '確認加入')).toHaveCount(0);
      expect(await page.evaluate(k => sessionStorage.getItem(k), handoff)).toBeNull();
      await page.reload();
      await expect(page.getByRole('banner').first()).toBeVisible();
      await expect(modal).toHaveCount(0);
      expect(log.accept).toEqual([true, true, true]);
      expect(JSON.stringify(await state(page))).not.toContain(marker);
      expect(log.errors).toEqual([]);
    });

    test('new account may defer setup without creating a sample trip', async ({ page }) => {
      const log = await harness(page, { signedIn: true, empty: true });
      await page.goto(base + link);
      await button(page, '暫不加入').click();
      const skip = page.getByRole('button', { name: /跳過|稍後再|稍後設定|稍後先/ }).first();
      page.once('dialog', async confirmation => {
        if (confirmation.message().includes('離開建立流程')) await confirmation.accept();
        else await confirmation.dismiss();
      });
      await skip.click({ timeout: 6000 });
      await expect(skip).toHaveCount(0);
      expect(log.accept).toEqual([]);
      expect(log.writes).not.toContain('trips');
      expect((await state(page)).trips || []).toHaveLength(0);
    });
  });
};
