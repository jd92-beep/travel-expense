// Exercises both real clients through their own Vite modules with intercepted
// requests. Never add real connection data to this fixture.
module.exports.ownerScenario = function (test, expect, base) {
  test.beforeEach(async ({ page }) => {
    await page.route('**/integrations/notion/status', route => route.fulfill({ status: 503, json: { ok: false } }));
  });
  test('Supabase Notion transport never reuses another account or a saved broker login', async ({ page }) => {
    const calls = [];
    await page.route(base + 'mirror-fixture', route => route.fulfill({ contentType: 'text/html', body: '<title>Mirror</title>' }));
    await page.route('**/integrations/notion/status', route => {
      const headers = route.request().headers();
      calls.push([headers['x-supabase-auth'], headers['x-travel-session'] || '']);
      return route.fulfill({ json: { ok: true, status: { provider: 'notion', status: 'missing' } } });
    });
    await page.goto(base + 'mirror-fixture');
    const result = await page.evaluate(async base => {
      const { bindMirrorOwner, getPersonalNotionIntegration } = await import(base + 'tests/mirror-auth.fixture.ts');
      const cache = 'travel-expense:supabase-auth:v1';
      function login(user, key) {
        localStorage.setItem(cache, JSON.stringify({ user: { id: user }, access_token: key }));
      }
      let current = true;
      const ledger = { credentialSession: 'synthetic-fallback', credentialSessionExpiresAt: Date.now() + 60_000 };
      const bound = bindMirrorOwner(ledger, 'A', () => current);
      async function read() {
        try { return (await getPersonalNotionIntegration({ ...bound })).status; }
        catch (error) { return error.message.includes('登入狀態') ? 'refused' : 'unexpected error'; }
      }
      login('B', 'demo-B');
      const wrong = await read();
      login('A', 'demo-A');
      const live = await read();
      login('A', 'demo-A2');
      const refreshed = await read();
      const originalFetch = window.fetch;
      window.fetch = async (...args) => {
        const response = await originalFetch(...args);
        login('B', 'demo-B');
        return response;
      };
      const late = await read();
      window.fetch = originalFetch;
      current = false;
      login('A', 'demo-A');
      const returned = await read();
      return { wrong, live, refreshed, late, returned, isolated: JSON.stringify(ledger) === JSON.stringify(bound) };
    }, base);
    expect(result).toEqual({ wrong: 'refused', live: 'missing', refreshed: 'missing', late: 'refused', returned: 'refused', isolated: true });
    expect(calls).toEqual([['Bearer demo-A', ''], ['Bearer demo-A2', ''], ['Bearer demo-A2', '']]);
  });
};

module.exports.probe = async function (page, expect) {
  let answer;
  const probes = [];
  const disconnects = [];
  const pending = new Promise(resolve => { answer = resolve; });
  await page.route('**/integrations/notion/status', async route => {
    probes.push(route.request().headers()['x-supabase-auth']);
    if (probes.length === 1) await pending;
    await route.fulfill({ json: { ok: true, status: { provider: 'notion', status: 'missing' } } });
  });
  await page.route('**/integrations/notion/disconnect', async route => {
    const headers = route.request().headers();
    disconnects.push({ cloud: headers['x-supabase-auth'], broker: !!headers['x-travel-session'] });
    await route.fulfill({ json: { ok: true, status: { provider: 'notion', status: 'disconnected' } } });
  });
  return {
    async setup(db, compact, info) {
      const panel = page.locator('.notebook-connection');
      const field = panel.getByLabel(compact ? 'Notion database' : 'Personal Notion database ID', { exact: true });
      await expect(field).toHaveValue('');
      await expect.poll(() => probes).toEqual(['Bearer test-access-token']);
      await field.fill('https://www.notion.so/workspace?v=' + db);
      await expect(field).toHaveAttribute('aria-invalid', 'true');
      const submit = panel.getByRole('button', { name: compact ? '連接' : 'Connect Personal Notion', exact: true });
      await expect(submit).toBeDisabled();
      await field.fill('https://www.notion.so/travel-' + db + '?v=' + 'a'.repeat(32));
      await expect(field).toHaveAttribute('aria-invalid', 'false');
      await panel.evaluate(el => el.scrollIntoView({ behavior: 'instant', block: 'center' }));
      await panel.screenshot({ path: info.outputPath('notebook-setup.png') });
    },
    async finish(db, userId, info) {
      const panel = page.locator('.notebook-connection');
      const statusResponse = page.waitForResponse(response => response.url().endsWith('/integrations/notion/status'));
      answer();
      await statusResponse;
      await expect(panel).toContainText('···· ' + db.slice(-4));
      await expect(panel.locator('input')).toHaveCount(0);
      await expect(panel).not.toContainText(db);
      await expect.poll(() => page.evaluate(() => !JSON.stringify(localStorage).includes('ntn_test_personal_secret'))).toBe(true);
      await panel.getByRole('button', { name: '更換連線' }).click();
      await expect(panel.locator('input[type=password]')).toHaveValue('');
      await panel.getByRole('button', { name: '取消' }).click();
      await page.setViewportSize({ width: 320, height: 600 });
      const unlink = panel.getByRole('button', { name: '中斷連接' });
      const dialog = page.getByRole('dialog', { name: '中斷 Notion 連接？' });
      await unlink.click();
      await expect(dialog).toBeVisible();
      await expect(dialog).not.toContainText(db);
      await expect(dialog).toContainText('唔會刪除');
      await page.screenshot({ path: info.outputPath('notebook-unlink.png') });
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(unlink).toBeFocused();
      expect(disconnects).toHaveLength(0);
      await unlink.click();
      await dialog.getByRole('button', { name: '確認中斷' }).click();
      await expect(panel.getByRole('status')).toContainText('已中斷連接');
      expect(disconnects).toEqual([{ cloud: 'Bearer test-access-token', broker: false }]);
      await expect.poll(() => page.evaluate(userId => {
        const state = JSON.parse(localStorage.getItem('boss-japan-tracker:state:supabase:' + userId) || '{}');
        return state.personalNotionConnected === false && !state.notionDb;
      }, userId)).toBe(true);
    },
  };
};
