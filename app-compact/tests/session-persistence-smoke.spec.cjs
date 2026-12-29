const { test, expect } = require('@playwright/test');
const APP_ORIGIN = process.env.COMPACT_TEST_ORIGIN || 'http://localhost:8903';

test.use({ viewport: { width: 390, height: 844 } });

const SUPA_KEY = 'travel-expense:supabase-auth:v1';

// Regression: opening the app with an EXPIRED access_token must NOT delete the persisted
// Supabase session. The access_token (JWT) expires ~hourly but the refresh_token is long-lived;
// supabase-js mints a fresh access_token from it. The old storedSupabaseSession() removed the
// whole blob (refresh_token included) on expiry, forcing a full re-login every ~1 hour on the
// phone. storedSupabaseSession() runs on every boot regardless of Supabase config, so this is
// deterministic on the local path (no live backend needed).
test('expired access_token session survives cold boot (refresh_token not thrown away)', async ({ page }) => {
  await page.addInitScript((key) => {
    window.__disable_supabase_configured = true;
    localStorage.clear();
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 31_536_000_000 }));
    localStorage.setItem(key, JSON.stringify({
      access_token: 'expired.jwt.token',
      refresh_token: 'long_lived_refresh_token',
      // expired 10 minutes ago (seconds since epoch, as supabase-js stores it)
      expires_at: Math.floor(Date.now() / 1000) - 600,
      token_type: 'bearer',
      user: { id: 'u_phone_123', email: 'phone@example.com' },
    }));
    localStorage.setItem('boss-japan-tracker', JSON.stringify({ budget: 100000, rate: 20.36, tripCurrency: 'JPY', lastTab: 'dashboard' }));
  }, SUPA_KEY);

  await page.goto(`${APP_ORIGIN}/travel-expense/compact/#dashboard`);
  await page.waitForLoadState('networkidle');

  // The persisted session (and crucially its refresh_token) must still be there.
  const stored = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) || 'null'), SUPA_KEY);
  expect(stored).not.toBeNull();
  expect(stored.refresh_token).toBe('long_lived_refresh_token');
  expect(stored.user.id).toBe('u_phone_123');
});

// A structurally invalid blob (no user id) is not a usable hint, but we still must not throw.
test('malformed session blob is ignored without crashing the app', async ({ page }) => {
  await page.addInitScript((key) => {
    window.__disable_supabase_configured = true;
    localStorage.clear();
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 31_536_000_000 }));
    localStorage.setItem(key, JSON.stringify({ access_token: 'x', user: {} }));
    localStorage.setItem('boss-japan-tracker', JSON.stringify({ budget: 100000, rate: 20.36, tripCurrency: 'JPY', lastTab: 'dashboard' }));
  }, SUPA_KEY);

  await page.goto(`${APP_ORIGIN}/travel-expense/compact/#dashboard`);
  // App renders real UI (didn't throw on the malformed blob) rather than a blank/error screen.
  await expect(page.getByRole('banner').first()).toBeVisible();
});

// Regression: if Supabase is paused or unreachable, getSession() can reject or
// remain pending while refreshing the saved token. Cold boot must leave the reconnect screen and
// show the sign-in surface with the network error instead of loading forever.
test('unreachable Supabase releases the reconnect screen after session refresh fails', async ({ page }) => {
  await page.route('https://test-travel-expense.supabase.co/**', (route) => route.abort('failed'));
  await page.addInitScript((key) => {
    localStorage.clear();
    localStorage.setItem(key, JSON.stringify({
      access_token: 'expired.jwt.token',
      refresh_token: 'refresh_token_for_unreachable_project',
      expires_at: Math.floor(Date.now() / 1000) - 600,
      token_type: 'bearer',
      user: { id: 'u_network_failure', email: 'network@example.com' },
    }));
  }, SUPA_KEY);

  await page.goto(`${APP_ORIGIN}/travel-expense/compact/#dashboard`);

  await expect(page.getByLabel('Travel Expense Supabase login')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByLabel('Supabase reconnect')).toBeHidden();
  await expect(page.locator('.lock-error')).toContainText(/網絡/);
});

test('mail tabs stay put and do not copy a sign-in password to registration', async ({page}) => {
  await page.goto(APP_ORIGIN + '/travel-expense/compact/');
  const gate = page.getByLabel('Travel Expense Supabase login');
  const tabs = gate.getByRole('group', { name: 'Login options' });
  for (const width of [320,390,1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(tabs).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const y = (await tabs.boundingBox()).y;
    await gate.getByLabel('Email',{exact:true}).fill('example@example.invalid');
    await gate.getByLabel('密碼',{exact:true}).fill('synthetic-draft');
    for (const mode of ['註冊','電郵連結','密碼']) {
      await tabs.getByRole('button',{name:mode,exact:true}).click();
      await expect(tabs.getByRole('button',{name:mode,exact:true})).toHaveAttribute('aria-pressed','true');
      expect(Math.abs((await tabs.boundingBox()).y - y)).toBeLessThan(2);
      await expect(gate.getByLabel('Email',{exact:true})).toHaveValue('example@example.invalid');
      if (mode !== '電郵連結') await expect(gate.getByLabel('密碼',{exact:true})).toHaveValue('');
    }
  }
});

test('Taiwan theme keeps the configured Supabase login on semantic dark tokens', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem('boss-japan-tracker:theme:v1', 'taiwan_nightmarket');
    // After sign-out only the public theme hint is available to the login page.
  });
  await page.goto(`${APP_ORIGIN}/travel-expense/compact/`);
  await expect(page.getByLabel('Travel Expense Supabase login')).toBeVisible();

  expect(await page.evaluate(() => {
    const color = (selector, property = 'color', pseudo) => getComputedStyle(document.querySelector(selector), pseudo)[property];
    return {
      theme: document.documentElement.dataset.appTheme,
      scheme: document.documentElement.dataset.colorScheme,
      panel: color('.compact-login-panel', 'backgroundColor'),
      brand: color('.compact-login-brand'),
      mark: color('.compact-login-brand-mark'),
      markBackground: color('.compact-login-brand-mark', 'backgroundColor'),
      heading: color('.compact-login-head h1'),
      copy: color('.compact-login-head > p:last-child'),
      label: color('.compact-login-form label'),
      field: color('.compact-login-form input', 'backgroundColor'),
      placeholder: color('.compact-login-form input', 'color', '::placeholder'),
      primary: color('.compact-login-primary'),
      primaryBackground: color('.compact-login-primary', 'backgroundColor'),
      divider: color('.compact-login-divider'),
      privacy: color('.compact-login-privacy'),
    };
  })).toEqual({
    theme: 'taiwan_nightmarket',
    scheme: 'dark',
    panel: 'rgb(32, 43, 63)',
    brand: 'rgb(248, 250, 252)',
    mark: 'rgb(17, 24, 39)',
    markBackground: 'rgb(251, 113, 133)',
    heading: 'rgb(248, 250, 252)',
    copy: 'rgb(184, 195, 211)',
    label: 'rgb(248, 250, 252)',
    field: 'rgb(23, 32, 51)',
    placeholder: 'rgb(184, 195, 211)',
    // 0.45.0 login redesign: idle primary keeps a tinted accent with near-white text (about 9:1).
    primary: 'color(srgb 0.927373 0.941569 0.959294)',
    primaryBackground: 'color(srgb 0.376314 0.227137 0.302902)',
    divider: 'rgb(184, 195, 211)',
    privacy: 'rgb(184, 195, 211)',
  });
});

// Regression: after a long idle, the stored access_token is expired and supabase-js needs a
// moment to refresh it. Boot sync must wait for that refresh instead of pulling with the stale
// JWT, which PostgREST rejects ("JWT expired") and which painted the red sync banner.
for (const [expiredSeconds, refreshDelay] of [[1, 180], [600, 1050], [3 * 86400, 2100]]) {
  test('cold boot after long idle waits for token refresh before syncing (' + expiredSeconds + 's idle)', async ({ page }) => {
    test.skip(process.env.VITE_SUPABASE_URL !== 'https://test-travel-expense.supabase.co', 'Requires the synthetic Supabase origin used by smoke:session.');
    const staleBearers = [], freshTables = [];
    const user = { id: '11111111-1111-4111-8111-111111111111', email: 'idle@example.invalid', aud: 'authenticated' };
    let refreshCalls = 0;
    await page.route('https://test-travel-expense.supabase.co/auth/v1/token**', async route => {
      refreshCalls++;
      await new Promise(resolve => setTimeout(resolve, refreshDelay));
      await route.fulfill({ json: {
        access_token: 'fresh.jwt.token', refresh_token: 'rotated_refresh_token', token_type: 'bearer',
        expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user,
      } });
    });
    await page.route('https://test-travel-expense.supabase.co/rest/v1/**', route => {
      const bearer = route.request().headers().authorization;
      const table = new URL(route.request().url()).pathname.split('/').pop();
      if (bearer === 'Bearer expired.jwt.token') {
        staleBearers.push(table);
        return route.fulfill({ status: 401, json: { code: 'PGRST301', message: 'JWT expired' } });
      }
      if (bearer === 'Bearer fresh.jwt.token') freshTables.push(table);
      return route.fulfill({ json: [] });
    });
    await page.addInitScript(({ key, user, expiredSeconds }) => {
      localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 86400000 }));
      localStorage.setItem(key, JSON.stringify({
        access_token: 'expired.jwt.token', refresh_token: 'long_lived_refresh_token', token_type: 'bearer',
        expires_at: Math.floor(Date.now() / 1000) - expiredSeconds, user,
      }));
    }, { key: SUPA_KEY, user, expiredSeconds });

    await page.goto(`${APP_ORIGIN}/travel-expense/compact/#dashboard`);
    // A positive read proves that an idle/inoperative sync engine cannot pass.
    await expect.poll(() => freshTables.includes('trips'), { timeout: 12000 }).toBe(true);
    expect(refreshCalls).toBe(1);
    expect(staleBearers).toEqual([]);
    const stored = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), SUPA_KEY);
    expect(stored.refresh_token).toBe('rotated_refresh_token');
    await expect(page.locator('.sync-problem-notice')).toHaveCount(0);
  });
}

for (const [mode, elapsed] of [['signup', 27], ['magiclink', 49]]) {
  test(mode + ' mail cooldown follows elapsed time even when the tab is suspended', async ({ page }) => {
    test.skip(process.env.VITE_SUPABASE_URL !== 'https://test-travel-expense.supabase.co', 'Requires the synthetic Supabase origin used by smoke:session.');
    const requests = [];
    const address = 'TRAVELLER@example.invalid';
    await page.route('https://test-travel-expense.supabase.co/auth/v1/**', route => {
      const url = new URL(route.request().url()), body = route.request().postDataJSON() || {};
      const action = url.pathname.split('/').pop();
      requests.push({ action, email: body.email, type: body.type, redirect: url.searchParams.get('redirect_to') });
      return route.fulfill({ json: action === 'signup' ? { id: '11111111-1111-4111-8111-111111111111', email: body.email, identities: [] } : {} });
    });
    await page.clock.install({ time: new Date('2026-11-01T12:00:00Z') });
    await page.goto(APP_ORIGIN + '/travel-expense/compact/');
    const gate = page.getByLabel('Travel Expense Supabase login');
    await gate.getByRole('button', { name: mode === 'signup' ? '註冊' : '電郵連結', exact: true }).click();
    await gate.getByLabel('Email', { exact: true }).fill(address);
    const action = mode === 'signup' ? 'resend' : 'otp';
    let send;
    if (mode === 'signup') {
      const password = gate.getByLabel('密碼', { exact: true });
      const confirmation = gate.getByLabel('確認密碼', { exact: true });
      const signup = gate.getByRole('button', { name: '註冊新帳號' });
      for (const [first, second, message] of [
        ['12345678', '12345678', /最少 8/], ['abc12345', 'different123', /唔一致/],
      ]) {
        await password.fill(first); await confirmation.fill(second); await signup.click();
        await expect(gate.getByRole('status')).toContainText(message);
      }
      expect(requests).toHaveLength(0);
      await confirmation.fill('abc12345');
      await signup.click();
      send = gate.getByRole('button', { name: /重發確認 Email/ });
      await expect(send).toBeEnabled();
      expect(requests.map(r => r.action)).toEqual(['signup']);
    } else {
      send = gate.getByRole('button', { name: '寄出登入連結' });
    }
    await send.click();
    const countdown = mode === 'signup' ? send : gate.getByText(/秒後可以再寄/);
    await expect(countdown).toContainText(/\d+ 秒/);
    await expect(send).toBeDisabled();
    await page.clock.fastForward(elapsed * 1000);
    await expect(send).toBeDisabled();
    expect(requests.filter(r => r.action === action)).toHaveLength(1);
    // fastForward coalesces timers as a suspended phone browser would. A
    // countdown tied to callback count spends only two seconds in both steps.
    await page.clock.fastForward((61 - elapsed) * 1000);
    await expect(send).toBeEnabled({ timeout: 1500 });
    await send.click();
    await expect(send).toBeDisabled();
    expect(requests.filter(r => r.action === action)).toHaveLength(2);
    expect(requests.every(r => r.email === address.toLowerCase())).toBe(true);
    expect(requests.every(r => r.redirect === APP_ORIGIN + '/travel-expense/compact/')).toBe(true);
    if (mode === 'signup') expect(requests.filter(r => r.action === 'resend').every(r => r.type === 'signup')).toBe(true);
  });
}

for (const seconds of [6, 8]) {
  test('a valid session recovers after another tab holds the auth lock for ' + seconds + ' seconds', async ({ context, page }) => {
    test.skip(process.env.VITE_SUPABASE_URL !== 'https://test-travel-expense.supabase.co', 'Requires the synthetic Supabase origin used by smoke:session.');
    const user = { id: '11111111-1111-4111-8111-111111111111', email: 'waiting@example.invalid', aud: 'authenticated' };
    const holder = await context.newPage();
    await holder.route('**/test-auth-lock', route => route.fulfill({ contentType: 'text/html', body: '<title>Local lock fixture</title>' }));
    await holder.goto(APP_ORIGIN + '/test-auth-lock');
    await holder.evaluate(async ({ key, user }) => {
      localStorage.setItem(key, JSON.stringify({ user, access_token: 'valid.jwt.token', refresh_token: 'valid-refresh', token_type: 'bearer', expires_at: Math.floor(Date.now() / 1000) + 3600 }));
      await new Promise(acquired => {
        void navigator.locks.request('lock:' + key, () => new Promise(release => {
          window.releaseTestAuthLock = release;
          acquired();
        }));
      });
    }, { key: SUPA_KEY, user });
    const reads = [], authRequests = [];
    await page.route('https://test-travel-expense.supabase.co/**', route => {
      const request = route.request();
      if (request.url().includes('/auth/v1/')) authRequests.push(request.method());
      if (request.url().includes('/rest/v1/trips?')) reads.push(request.headers().authorization);
      return route.fulfill({ json: [] });
    });
    await page.clock.install();
    await page.goto(APP_ORIGIN + '/travel-expense/compact/#dashboard');
    await expect(page.getByLabel('Supabase reconnect')).toBeVisible();
    await page.clock.fastForward(seconds * 1000);
    await expect(page.getByLabel('Supabase reconnect')).toBeHidden();
    expect(reads).toEqual([]);
    expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).refresh_token, SUPA_KEY)).toBe('valid-refresh');
    await holder.evaluate(() => window.releaseTestAuthLock());
    await expect.poll(() => reads).toContain('Bearer valid.jwt.token');
    await expect(page.getByLabel('Travel Expense Supabase login')).toHaveCount(0);
    expect(authRequests).toEqual([]);
    await holder.close();
  });
}

for (const [location, callback] of [
  ['/travel-expense/compact/?journey=3#settings', '/travel-expense/compact/'],
  ['/teams/taipei/compact/itinerary?day=2', '/teams/taipei/compact/'],
  ['/compact/scan', '/compact/'], ['/travel-expense/history', '/travel-expense/'], ['/sign-in', '/'],
]) {
  test('Google callback returns to the mounted app from ' + location, async ({ page }) => {
    test.skip(process.env.VITE_SUPABASE_URL !== 'https://test-travel-expense.supabase.co', 'Requires the synthetic Supabase origin used by smoke:session.');
    const requests = [];
    await page.route('https://test-travel-expense.supabase.co/auth/v1/authorize**', route => {
      requests.push(new URL(route.request().url()).searchParams);
      return route.fulfill({ contentType: 'text/html', body: '<title>Local OAuth fixture</title>' });
    });
    await page.goto(APP_ORIGIN + '/travel-expense/compact/');
    await expect(page.getByLabel('Travel Expense Supabase login')).toBeVisible();
    await page.evaluate(path => history.replaceState(null, '', path), location);
    await page.getByRole('button', { name: '使用 Google 帳號登入' }).click();
    await expect.poll(() => requests.length).toBe(1);
    expect(requests[0].get('provider')).toBe('google');
    expect(requests[0].get('scopes')).toBeNull(); // No additional Drive/Gmail authorization.
    const redirect = process.env.VITE_COMPACT_PUBLIC_URL || APP_ORIGIN + callback;
    expect(requests[0].get('redirect_to')).toBe(new URL(redirect).toString());
  });
}

require('../../scripts/account-entry-smoke.cjs').accountEntry(test, expect, APP_ORIGIN + '/travel-expense/compact/');

test('Supabase entry keeps login controls readable across every travel theme', async ({ page }, info) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.route('**/*', route => new URL(route.request().url()).origin === APP_ORIGIN ? route.continue() : route.abort());
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(APP_ORIGIN + '/travel-expense/compact/');
  const panel = page.getByLabel('Travel Expense Supabase login');
  await panel.getByLabel('Email', { exact: true }).fill('example@example.invalid');
  await panel.getByLabel('密碼', { exact: true }).fill('fixture');
  const picker = panel.locator('.entry-theme-trigger');
  await picker.click();
  const themes = await panel.locator('.entry-theme-chip .entry-theme-name').allInnerTexts();
  expect(themes.length).toBeGreaterThanOrEqual(27);
  const failures = [];
  for (const [index, theme] of themes.entries()) {
    if (index) await picker.click();
    await panel.locator('.entry-theme-chip').nth(index).click();
    await expect(panel.locator('figcaption')).toHaveText(theme);
    const report = await panel.evaluate(root => {
      // Composite the computed CSS paints, including color-mix and alpha, onto
      // the actual field and card beneath rather than comparing raw palette entries.
      const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      function light() {
        const [r,g,b] = Array.from(ctx.getImageData(0,0,1,1).data).map(c => c / 255)
          .map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4);
        return .2126*r + .7152*g + .0722*b;
      }
      const results = [];
      function measure(selector, pseudo) {
        const el = root.querySelector(selector);
        const layers = [];
        for (let parent = el; parent; parent = parent.parentElement) layers.push(getComputedStyle(parent).backgroundColor);
        const paint = color => { ctx.fillStyle = color; ctx.fillRect(0,0,1,1); };
        paint('white');
        layers.reverse().forEach(paint);
        const paper = light();
        paint(getComputedStyle(el,pseudo).color);
        const ink = light(), contrast = (Math.max(paper,ink)+.05)/(Math.min(paper,ink)+.05);
        if (contrast < 4.5) results.push([selector+(pseudo || ''), contrast.toFixed(2)]);
      }
      ['.compact-login-brand', '.compact-login-head p', '.compact-login-privacy', '.compact-login-divider',
        '.compact-login-google', '.compact-login-tabs .is-active', '.compact-login-tabs button:not(.is-active)',
        '.cloud-recover', '.cloud-login input', '.cloud-login label', '.compact-login-primary'].forEach(s => measure(s));
      measure('.cloud-login input','::placeholder');
      if (document.documentElement.scrollWidth > innerWidth || root.scrollWidth > root.clientWidth + 1) results.push(['overflow']);
      return results;
    });
    if (report.length) failures.push([theme, report]);
    if (index === 1 || index === themes.length - 1) await page.screenshot({ path: info.outputPath('login-'+index+'.png'), fullPage:true });
  }
  expect(failures).toEqual([]);
});
