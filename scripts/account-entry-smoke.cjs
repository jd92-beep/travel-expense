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

  async function harness(page, { signedIn, empty, outcome, legacy, ledger } = {}) {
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
        if (visible && history.holdVisible) {
          history.held = true;
          await history.holdVisible;
        }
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
        ...seed.ledger,
      }));
    }, { auth: authKey, session: session(), signedIn, old: oldKey, legacy, empty, first, key, d, ledger });
    return history;
  }

  test.describe('Supabase account entry', () => {
    test.skip(process.env.VITE_SUPABASE_URL !== origin, 'Synthetic Supabase fixture only.');
    require('./local-reset-smoke.cjs').resetAccountCopy(test, expect, { harness, uid, owner, key, base, authKey, email });
    require('./rates-smoke.cjs').rateSync(test, expect, { harness, origin, state, base });
    require('./history-review-smoke.cjs').reviewConflicts(test, expect, { harness, uid, first, origin, state, base });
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

    async function openAccount(page) {
      await page.goto(base + '#settings');
      const panel = page.getByRole('button', { name: /雲端帳號與密碼設定/ });
      await expect(panel).toBeVisible();
      if (await panel.getAttribute('aria-expanded') !== 'true') await panel.click();
      await expect(button(page, '永久刪除帳戶')).toBeVisible();
    }

    test('account exit checks identity and server confirmation before changing any copy', async ({ page }, info) => {
      const log = await harness(page, { signedIn: true });
      const diagnostics = [], mirrors = [], deletes = [];
      let changed = true, outcome = 409;
      page.on('console', msg => { if (msg.text().includes(marker)) diagnostics.push(msg.type()); });
      page.on('request', req => {
        if (/notion/i.test(req.url()) && /PATCH|DELETE|PUT/.test(req.method())) mirrors.push(req.method());
      });
      await page.route(origin + '/auth/v1/user', async route => {
        return route.fulfill({ json: { ...session().user, id: changed ? second : uid } });
      });
      await page.route(origin + '/rest/v1/rpc/delete_own_user_account', async route => {
        deletes.push(route.request().method());
        return route.fulfill({ status: outcome, json: { code: '23503', message: marker } });
      });
      await page.setViewportSize({ width: 390, height: 820 });
      await openAccount(page);
      await button(page, '永久刪除帳戶').click();
      const dialog = page.getByRole('dialog', { name: '永久刪除帳戶' });
      const confirm = button(dialog, '確認永久刪除帳戶');
      const field = dialog.getByRole('textbox');
      await expect(dialog).toContainText('Notion 副本同已匯出檔案唔會自動刪除');
      await expect(dialog).toContainText('私人開支唔會轉交');
      await expect(confirm).toBeDisabled();
      await field.fill('wrong@example.invalid');
      await expect(confirm).toBeDisabled();
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await button(page, '永久刪除帳戶').click();
      await expect(field).toHaveValue('');
      await dialog.screenshot({ path: info.outputPath('delete-account.png') });
      await page.setViewportSize({ width: 320, height: 475 });
      await field.fill(email.toUpperCase());
      await expect(confirm).toBeEnabled();
      expect(await dialog.evaluate(n => n.scrollWidth <= n.clientWidth + 1)).toBe(true);
      expect((await confirm.boundingBox()).height).toBeGreaterThanOrEqual(44);
      await confirm.click();
      await expect(dialog.getByRole('alert')).toContainText('核對');
      await expect(field).toHaveValue('');
      expect(deletes).toEqual([]);
      changed = false;
      await field.fill(email);
      await confirm.click();
      await expect(dialog.getByRole('alert')).toContainText('本機帳本已保留');
      await expect(confirm).toBeDisabled();
      expect(deletes).toEqual(['POST']);
      outcome = 503;
      await field.fill(email);
      await confirm.click();
      await expect(dialog.getByRole('alert')).toContainText('未能確認雲端結果');
      await expect(confirm).toBeDisabled();
      await expect(field).toBeDisabled();
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      expect(deletes).toEqual(['POST', 'POST']);
      expect(mirrors).toEqual([]);
      expect(log.auth.filter(([path]) => path === 'logout')).toEqual([]);
      expect((await state(page)).trips.map(t => t.id)).toEqual(['overlap']);
      expect(JSON.stringify(await state(page))).not.toContain(marker);
      expect(await page.locator('body').innerText()).not.toContain(marker);
      expect(diagnostics).toEqual([]);
      expect(log.errors).toEqual([]);
    });

    test('account exit pauses another open ledger without letting a marker authorize deletion', async ({ page }) => {
      const log = await harness(page, { signedIn: true });
      const next = await page.context().newPage();
      const other = await harness(next, { signedIn: true });
      const prefix = 'travel-expense:finish-device-exit:v1:';
      try {
        await openAccount(page);
        await openAccount(next);
        await page.evaluate(k => localStorage.setItem(k, 'clear'), prefix + second);
        await expect(button(next, '永久刪除帳戶')).toBeVisible();
        await page.evaluate(k => localStorage.setItem(k, 'clear'), prefix + uid);
        await expect(next.getByRole('heading', { name: '另一個分頁正處理登出' })).toBeVisible();
        await expect(next.locator('nav')).toHaveCount(0);
        expect((await state(next)).trips.map(t => t.id)).toEqual(['overlap']);
        await page.evaluate(k => localStorage.removeItem(k), key);
        await next.evaluate(() => {
          window.location.hash = '#history';
          window.dispatchEvent(new Event('pagehide'));
        });
        await expect(next.locator('nav')).toHaveCount(0);
        expect(await page.evaluate(k => localStorage.getItem(k), key)).toBeNull();
        for (const activity of [log, other]) {
          expect(activity.writes).not.toContain('delete_own_user_account');
          expect(activity.auth.filter(([path]) => path === 'logout')).toEqual([]);
          expect(activity.errors).toEqual([]);
        }
      } finally { await next.close(); }
    });

    test('account exit retries only the interrupted stage, never deleting twice or wiping another account', async ({ page }, info) => {
      const log = await harness(page, { signedIn: true });
      const events = [];
      let resume;
      const delayed = new Promise(resolve => { resume = resolve; });
      await page.route(origin + '/rest/v1/rpc/delete_own_user_account', async route => {
        events.push('delete');
        await delayed;
        await route.fulfill({ status: 204 });
      });
      await page.route(origin + '/auth/v1/logout*', async route => {
        events.push('logout:' + new URL(route.request().url()).searchParams.get('scope'));
        if (events.length === 2) return route.fulfill({ status: 400, json: { message: marker } });
        return route.fulfill({ status: 204 });
      });
      const otherKey = key.replace(uid, owner);
      const listKey = id => 'travel-ledger:checklist:v1:' + encodeURIComponent('supabase:' + id) + ':orphan-trip';
      const sidecars = { list: listKey(uid), peer: listKey(owner), beat: 'travel-expense:heartbeat:' + uid + ':android:v4' };
      await page.addInitScript(({ key, otherKey }) => {
        localStorage.setItem(otherKey, 'do-not-erase');
        const remove = Storage.prototype.removeItem;
        Storage.prototype.removeItem = function (name) {
          if (name === key && window.refuseClear) return;
          return remove.call(this, name);
        };
      }, { key, otherKey });
      await openAccount(page);
      expect(await page.evaluate(s => {
        for (const k of Object.values(s)) localStorage.setItem(k, 'private-sidecar');
        return Object.values(s).every(k => localStorage.getItem(k) === 'private-sidecar');
      }, sidecars)).toBe(true);
      await button(page, '永久刪除帳戶').click();
      const dialog = page.getByRole('dialog', { name: '永久刪除帳戶' });
      await dialog.getByRole('textbox').fill(email);
      const confirm = button(dialog, '確認永久刪除帳戶');
      await page.evaluate(() => { window.refuseClear = true; });
      try {
        await confirm.evaluate(el => { el.click(); el.click(); });
        await expect.poll(() => events.length).toBe(1);
        await page.keyboard.press('Escape');
        await expect(dialog).toBeVisible();
        await expect(button(dialog, '處理中…')).toBeDisabled();
        await expect(button(dialog, '關閉')).toBeDisabled();
        expect((await state(page)).trips.map(t => t.id)).toEqual(['overlap']);
      } finally { resume(); }
      await expect(page.getByRole('alert')).toContainText('未能確認清除');
      await expect(page.getByText('雲端已確認刪除帳戶。')).toBeVisible();
      expect(events).toEqual(['delete']);
      await page.evaluate(() => { window.refuseClear = false; });
      await button(page, '重試清除並登出').click();
      await expect(page.getByRole('alert')).toContainText('登出未完成');
      await expect(page.locator('nav')).toHaveCount(0);
      expect(events).toEqual(['delete', 'logout:local']);
      expect(await page.evaluate(k => localStorage.getItem(k), key)).toBeNull();
      await page.reload();
      await expect(page.getByRole('alert')).toContainText('登出未完成');
      await page.screenshot({ path: info.outputPath('exit-retry.png') });
      await page.evaluate(() => { window.location.hash = '#history'; window.dispatchEvent(new Event('pagehide')); });
      await expect(page.locator('nav')).toHaveCount(0);
      expect(await page.evaluate(k => localStorage.getItem(k), key)).toBeNull();
      await button(page, '重試登出').click();
      await expect(page.getByText('旅程雲端登入')).toBeVisible();
      await page.reload();
      await expect(page.getByText('旅程雲端登入')).toBeVisible();
      expect(await page.evaluate(k => localStorage.getItem(k), otherKey)).toBe('do-not-erase');
      expect(await page.evaluate(k => localStorage.getItem(k), key)).toBeNull();
      expect(await page.evaluate(s => [s.list, s.beat, s.peer].map(k => localStorage.getItem(k)), sidecars))
        .toEqual([null, null, 'private-sidecar']);
      expect(events).toEqual(['delete', 'logout:local', 'logout:local']);
      expect(log.errors).toEqual([]);
    });

    test('sharing links, people and member changes are scoped, deliberate and never persisted as capabilities', async ({ page }, info) => {
      const log = await harness(page, { signedIn: true });
      const calls = [], partyWrites = [];
      const guest = 'bo@example.invalid';
      const replacement = 'bc'.repeat(32);
      let invitation, memberRole = 'viewer', reject = false;
      await page.addInitScript(() => {
        localStorage.setItem('travel-expense-react:accordion:settings-trip-sharing', 'open');
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text; } } });
      });
      await page.route(origin + '/rest/v1/**', async route => {
        const req = route.request();
        const table = new URL(req.url()).pathname.split('/').pop();
        if (table === 'trip_members') return route.fulfill({ json: memberRole
          ? [{ trip_id: first, user_id: owner, role: memberRole, status: 'active' }] : [] });
        if (table === 'trip_member_display_names') return route.fulfill({ json: [{ user_id: owner, display_name: 'Yuki' }] });
        if (table === 'trip_invites') return route.fulfill({ json: invitation ? [invitation] : [] });
        if (table === 'trip_accounting_people') {
          if (req.method() === 'POST') {
            partyWrites.push({ rows: req.postDataJSON(), prefer: req.headers().prefer });
            return route.fulfill({ status: 204 });
          }
          return route.fulfill({ json: partyWrites.flatMap(w => w.rows) });
        }
        if (!['create_trip_invite','revoke_trip_invite','update_trip_member_role','remove_trip_member'].includes(table)) return route.fallback();
        const body = req.postDataJSON();
        calls.push([table, body]);
        if (reject) return route.fulfill({ status: 403, json: { code: '42501', message: marker } });
        if (table === 'create_trip_invite') {
          const rotated = !!invitation;
          invitation = { id: second, trip_id: first, email_normalized: guest, role: body.p_role, status: 'pending',
            created_at: '2026-12-29T00:00:00Z', expires_at: rotated ? '2099-01-02T00:00:00Z' : '2099-01-01T00:00:00Z' };
          return route.fulfill({ json: [{ ...invitation, invite_id: second, token: rotated ? replacement : value }] });
        }
        if (table === 'revoke_trip_invite') invitation = undefined;
        if (table === 'update_trip_member_role') memberRole = body.p_role;
        if (table === 'remove_trip_member') memberRole = '';
        return route.fulfill({ status: 204 });
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(base + '#settings');
      const panel = page.getByRole('region', { name: '管理旅程共享' });
      await expect(panel).toContainText('Yuki');
      const field = panel.getByLabel('旅伴電郵');
      const create = button(panel, '建立邀請連結');
      await field.fill(email.toUpperCase());
      await create.click();
      await expect(panel.getByRole('alert')).toContainText('唔可以邀請自己');
      expect(calls).toEqual([]);
      await field.fill('Bo@Example.invalid');
      await panel.getByLabel(/顯示名稱/).fill('Bo');
      const party = panel.getByLabel('同時加入分帳名單');
      await expect(party).not.toBeChecked();
      await party.check();
      await create.click();
      const copy = button(panel, '複製連結 ' + guest);
      await expect(copy).toBeVisible();
      expect(calls).toEqual([['create_trip_invite', { p_trip_id: first, p_email: guest, p_role: 'viewer', p_expires_days: 14 }]]);
      await expect.poll(async () => (await state(page)).persons.map(p => p.name)).toEqual(['Ann', 'Bo']);
      const saved = await state(page);
      expect(saved.syncQueue.filter(q => q.payload?.party).map(q => q.payload.tripId)).toEqual(['overlap']);
      expect(JSON.stringify(saved)).not.toContain(value);
      expect(await page.evaluate(() => window.copied)).toBeUndefined();
      expect(await panel.innerText()).not.toContain(value);
      for (const width of [320, 390, 1100]) {
        await page.setViewportSize({ width, height: 844 });
        await expect.poll(() => panel.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
        expect(await panel.evaluate(node => [...node.querySelectorAll('button,select,label.sl-check')].every(el => {
          const r = el.getBoundingClientRect(); return r.height >= 43.9 && r.width >= 43.9;
        }))).toBe(true);
        if (width !== 1100) await panel.screenshot({ path: info.outputPath('sharing-' + width + '.png') });
      }
      // Crossing the mobile/desktop breakpoint must not replace the tab tree.
      await field.fill('not-sent@example.invalid');
      await page.setViewportSize({ width: 390, height: 844 });
      await copy.click();
      await expect(field).toHaveValue('not-sent@example.invalid');
      expect(await page.evaluate(() => window.copied.endsWith(location.pathname + '#accept-invite?token=' + '6f'.repeat(32)))).toBe(true);
      await field.fill(guest);
      await create.click();
      await expect(panel.getByRole('alert')).toContainText('已有邀請');
      await field.clear();
      const replace = button(panel, '重建連結 ' + guest);
      page.once('dialog', d => d.dismiss());
      await replace.click();
      expect(calls.length).toBe(1);
      page.once('dialog', d => d.accept());
      await replace.click();
      await expect(panel.getByRole('status')).toContainText('已建立連結');
      await copy.click();
      expect(await page.evaluate(() => window.copied.endsWith('bc'.repeat(32)))).toBe(true);
      await expect(panel.getByRole('status')).toContainText('已複製');
      expect(JSON.stringify(await state(page))).not.toContain(replacement);
      await page.reload();
      await expect(replace).toBeVisible();
      await expect(copy).toHaveCount(0);
      expect(partyWrites).toHaveLength(0);
      await button(panel, '同步全部待辦變更').click();
      await expect.poll(async () => ((await state(page)).syncQueue || []).filter(q => q.payload?.party)).toEqual([]);
      expect(partyWrites.map(w => w.rows.map(p => [p.trip_id, p.name, p.share_ratio]))).toEqual([
        [[first, 'Ann', 3]], [[first, 'Bo', 3]],
      ]);
      expect(partyWrites[0].prefer).toContain('resolution=ignore-duplicates');
      expect(partyWrites[1].prefer).toContain('resolution=merge-duplicates');
      page.once('dialog', d => d.accept());
      await button(panel, '撤回邀請 ' + guest).click();
      await expect(replace).toHaveCount(0);
      expect(calls.at(-1)).toEqual(['revoke_trip_invite', { p_invite_id: second }]);
      const role = panel.getByLabel('Yuki 的權限');
      page.once('dialog', d => d.dismiss());
      await role.selectOption('editor');
      await expect(role).toHaveValue('viewer');
      page.once('dialog', d => d.accept());
      await role.selectOption('editor');
      await expect(role).toHaveValue('editor');
      expect(calls.at(-1)).toEqual(['update_trip_member_role', { p_trip_id: first, p_user_id: owner, p_role: 'editor' }]);
      reject = true;
      page.once('dialog', d => d.accept());
      await button(panel, '移除成員 Yuki').click();
      await expect(panel.getByRole('alert')).toContainText('權限');
      await expect(role).toBeVisible();
      reject = false;
      page.once('dialog', d => d.accept());
      await button(panel, '移除成員 Yuki').click();
      await expect(role).toHaveCount(0);
      await expect(panel.getByRole('combobox')).toHaveCount(1);
      expect(calls.at(-1)).toEqual(['remove_trip_member', { p_trip_id: first, p_user_id: owner }]);
      expect(calls.length).toBe(6);
      expect(await page.locator('body').innerText()).not.toContain(marker);
      expect(log.errors).toEqual([]);
    });

    test('sharing viewers leave only after explicit confirmation and a successful RPC for that ledger', async ({ page }) => {
      const log = await harness(page, { signedIn: true });
      let denied = true;
      const leaves = [];
      await page.addInitScript(() => localStorage.setItem('travel-expense-react:accordion:settings-trip-sharing', 'open'));
      await page.route(origin + '/rest/v1/rpc/leave_trip', async route => {
        leaves.push(route.request().postDataJSON());
        if (denied) return route.fulfill({ status: 403, json: { code: '42501', message: marker } });
        log.ready = false;
        return route.fulfill({ status: 204 });
      });
      await page.goto(base + link);
      await button(page, '確認加入').click();
      // Freeze the trip list selected before the leave RPC, but return it
      // only after the client has removed the departed member's copy.
      await expect(button(page, '開啟旅程')).toBeVisible();
      let resolveList;
      log.holdVisible = new Promise(resolve => { resolveList = resolve; });
      await button(page, '開啟旅程').click();
      await expect.poll(async () => (await state(page)).activeTripId).toBe('supabase_' + second);
      await page.evaluate(() => { window.location.hash = '#settings'; });
      const panel = page.getByRole('region', { name: '管理旅程共享' });
      await expect(panel).toContainText('新加坡同行');
      await expect(panel).toContainText('只讀');
      await expect(panel.getByLabel('旅伴電郵')).toHaveCount(0);
      await expect(panel.getByRole('combobox')).toHaveCount(0);
      const leave = button(panel, '退出旅程');
      page.once('dialog', d => d.dismiss());
      await leave.click();
      expect(leaves).toHaveLength(0);
      page.once('dialog', d => d.accept());
      await leave.click();
      await expect(panel.getByRole('alert')).toContainText('權限');
      expect((await state(page)).trips).toHaveLength(2);
      await expect.poll(() => log.held).toBe(true);
      denied = false;
      page.once('dialog', d => d.accept());
      await leave.click();
      await expect(panel).toContainText('Prior journey');
      await expect(leave).toHaveCount(0);
      await expect.poll(async () => (await state(page)).activeTripId).toBe('overlap');
      await page.evaluate(({ key, second }) => {
        const write = Storage.prototype.setItem;
        window.restoredDepartedTrip = false;
        Storage.prototype.setItem = function (name, raw) {
          if (name === key && JSON.parse(raw).trips?.some(t => t.supabaseId === second)) {
            window.restoredDepartedTrip = true;
          }
          return write.call(this, name, raw);
        };
      }, { key, second });
      resolveList();
      await expect.poll(async () => (await state(page)).globalSyncStatus).not.toBe('pulling');
      expect(await page.evaluate(() => window.restoredDepartedTrip)).toBe(false);
      const result = await state(page);
      expect(result.trips.map(t => t.id)).toEqual(['overlap']);
      expect(result.persons.map(p => p.name)).toEqual(['Ann']);
      expect(result.budget).toBe(9300);
      expect(result.tripAccessRevision).toBeGreaterThan(0);
      await page.reload();
      await expect(panel).toContainText('Prior journey');
      await expect.poll(async () => (await state(page)).trips.map(t => t.id)).toEqual(['overlap']);
      expect(leaves).toEqual([{ p_trip_id: second }, { p_trip_id: second }]);
      expect(log.writes).not.toContain('trips');
      expect(log.errors).toEqual([]);
    });

    for (const rejected of [false, true]) {
      test('guide persists before a slow write and scopes ' + (rejected ? 'denied invitations' : 'party + invitations') + ' to one new trip', async ({ page }) => {
        const log = await harness(page, { empty: true, signedIn: true });
        const inserts = [], invites = [], party = [];
        let unblock, committed;
        const delayed = new Promise(resolve => { unblock = resolve; });
        await page.route(origin + '/rest/v1/**', async route => {
          const req = route.request();
          const table = new URL(req.url()).pathname.split('/').pop();
          if (req.method() === 'GET' && committed) {
            if (table === 'trips') return route.fulfill({ json: [committed] });
            if (table === 'trip_accounting_people') return route.fulfill({ json: party.flat() });
            if (table === 'trip_invites' && !rejected && invites.length) {
              return route.fulfill({ json: [{ id: second, trip_id: committed.id, role: 'viewer', status: 'pending',
                email_normalized: 'bo@example.invalid', created_at: committed.created_at, expires_at: '2099-01-01T00:00:00Z' }] });
            }
          }
          if (req.method() !== 'POST') return route.fallback();
          if (table === 'trips') {
            inserts.push(req.postDataJSON());
            await delayed;
            committed = inserts.at(-1);
            return route.fulfill({ status: 201, body: '' });
          }
          if (table === 'trip_accounting_people') {
            party.push(req.postDataJSON());
            return route.fulfill({ status: 201, body: '' });
          }
          if (table === 'create_trip_invite') {
            invites.push(req.postDataJSON());
            if (rejected) return route.fulfill({ status: 403, json: { code: '42501', message: marker } });
            return route.fulfill({ json: [{ invite_id: second, role: 'viewer', email_normalized: 'bo@example.invalid',
              expires_at: '2099-01-01T00:00:00Z', token: value }] });
          }
          return route.fallback();
        });
        await page.addInitScript(k => {
          const q = { id: 'other', type: 'settings', entityId: 'settings', op: 'upsert', status: 'queued',
            attempts: 0, createdAt: 3600, updatedAt: 3600, payload: { updatedAt: 3600 } };
          localStorage.setItem(k, JSON.stringify({ autoSync: false, trips: [], receipts: [], syncQueue: [q] }));
        }, key);
        await page.setViewportSize({ width: 390, height: 794 });
        await page.goto(base);
        const guide = page.locator('dialog.welcome-guide-modal');
        await expect(guide).toBeVisible();
        await guide.getByLabel('旅行名稱').fill('首爾週末遊');
        await guide.getByLabel('目的地國家/城市').fill('首爾');
        await expect(guide.getByLabel('主結算幣種')).toHaveValue('KRW');
        await guide.getByLabel('主結算幣種').selectOption('HKD');
        await guide.getByLabel('旅程總預算').fill('31.999');
        await button(guide, '建立並進入 App').click();
        await expect(guide.getByRole('alert').first()).toContainText('有效');
        expect(inserts).toHaveLength(0);
        await guide.getByLabel('旅程總預算').fill('31.50');
        await guide.getByText('分享呢個旅程', { exact: true }).click();
        await guide.getByLabel('Email', { exact: true }).fill('Bo@EXAMPLE.INVALID');
        await guide.getByLabel('顯示名稱（選填）').fill('Bo');
        await guide.getByLabel('邀請角色').selectOption('viewer');
        await guide.getByLabel('同時加入分帳名單').check();
        await button(guide, '建立並進入 App').click();
        await expect(guide.getByRole('alert')).toContainText('未加入');
        await button(guide, '加入邀請').click();
        await expect(guide.getByText('加入邀請對象後 · 2 人分帳')).toBeVisible();
        try {
          await button(guide, '建立並進入 App').click();
          await expect(guide).toHaveCount(0);
          await expect.poll(() => inserts.length).toBe(1);
          await expect.poll(async () => (await state(page)).trips?.[0]?.name).toBe('首爾週末遊');
          // Cross the app's 800ms boot-pull boundary while the write is still pending.
          await page.waitForTimeout(950);
          const snapshot = await state(page);
          expect(snapshot.autoSync).toBe(false);
          expect(snapshot.syncQueue.map(q => q.id)).toContain('other');
          expect(snapshot.trips[0].supabaseId).toBeFalsy();
          expect(snapshot.trips[0].sharing.invites[0].id).toMatch(/^local_[\da-f-]+$/);
          expect(snapshot.persons.map(p => p.name)).toEqual(['我', 'Bo']);
          expect(snapshot.persons[1].id).not.toContain('example');
          expect(snapshot.syncQueue.some(q => q.entityId === snapshot.activeTripId && q.payload.guideParty)).toBe(true);
          expect([...party, ...invites]).toEqual([]);
        } finally { unblock(); }
        await expect.poll(async () => (await state(page)).syncQueue?.map(q => q.id)).toEqual(['other']);
        const after = await state(page);
        expect(inserts).toHaveLength(1);
        expect(inserts[0]).toMatchObject({ name: '首爾週末遊', trip_currency: 'HKD', budget_amount: 31.5, owner_id: uid });
        expect(party).toEqual([[
          expect.objectContaining({ name: '我', trip_id: inserts[0].id, share_ratio: 1 }),
          expect.objectContaining({ name: 'Bo', trip_id: inserts[0].id, share_ratio: 1 }),
        ]]);
        expect(invites).toEqual([{ p_trip_id: inserts[0].id, p_email: 'bo@example.invalid', p_role: 'viewer', p_expires_days: 14 }]);
        expect(after.trips[0].supabaseId).toBe(inserts[0].id);
        expect(after.trips[0].sharing.invites[0].id).toEqual(rejected ? expect.stringMatching(/^local_/) : second);
        expect(JSON.stringify(after)).not.toContain(value);
        expect(JSON.stringify(after)).not.toContain(marker);
        await expect(page.getByText(rejected ? /個邀請未能確認/ : /邀請連結已建立/)).toBeVisible();
        expect(log.errors).toEqual([]);
      });
    }
  });
};
