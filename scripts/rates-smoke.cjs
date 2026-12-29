// Identical quote and lock journeys against each real client. No remote request
// (including telemetry, data, or an exchange-rate provider) leaves the fixture.
exports.rateScenarios = (test, expect, base, compact) => {
  const read = page => page.evaluate(() => JSON.parse(localStorage.getItem('boss-japan-tracker')));
  async function boot(page, tab, mode = 'fixed', width = 320) {
    await page.setViewportSize({ width, height: 760 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const api = { hits: 0, currency: 0.125, yen: 25 };
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin === new URL(base).origin) return route.continue();
      if (url.hostname !== 'open.er-api.com') return route.abort();
      api.hits++;
      expect(url.pathname).toBe('/v6/latest/HKD');
      expect(route.request().headers().referer).toBeUndefined();
      if (api.hold) await api.hold;
      return route.fulfill({ json: {
        result: 'success', base_code: 'HKD', rates: { HKD: 1, JPY: api.yen, USD: api.currency, EUR: 0.1 },
        time_last_update_unix: Math.floor(Date.now() / 1000) - 1000,
      } });
    });
    await page.addInitScript(({ mode, tab }) => {
      window.__disable_supabase_configured = true;
      if (sessionStorage.getItem('quotes')) return;
      sessionStorage.setItem('quotes', 'yes');
      const now = Date.now();
      const date = '2026-12-29';
      // Deliberately not the currency guessed from the place name.
      const trip = {
        id: 'manual-usd', active: true, name: '京都 · 旅館', destinationSummary: '京都', budget: 500,
        homeCurrency: 'HKD', currencies: ['HKD', 'USD', 'JPY'], timezones: ['Asia/Tokyo'],
        intelligence: { primaryCurrency: 'USD', source: 'manual', countryCode: 'JP' },
        startDate: date, endDate: date, itinerary: [{ date, day: 1, region: '京都', currency: 'USD', spots: [] }],
      };
      localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: now + 86400000 }));
      localStorage.setItem('boss-japan-tracker:react-currency', JSON.stringify({
        base: 'HKD', rates: { JPY: 900, HKD: 0.5, USD: 200 }, fetchedAt: now,
      }));
      localStorage.setItem('boss-japan-tracker', JSON.stringify({
        lastTab: tab, schemaVersion: 4, autoSync: false, activeTripId: trip.id, trips: [trip],
        tripName: trip.name, tripCurrency: 'USD', rateMode: mode, rate: 20, settingsUpdatedAt: 500,
        rateTable: { USD: { currency: 'USD', perHkd: 0.1, source: 'manual', fetchedAt: 450 } },
        persons: [{ id: 'a', name: '晴' }], receipts: [{
          id: 'past', sourceId: 'snap', tripId: trip.id, date, store: '門票', total: 10, currency: 'USD',
          exchangeRate: 0.2, hkdAmount: 50, category: 'other', personId: 'a', payment: 'cash',
        }],
      }));
    }, { mode, tab });
    await page.goto(base + '#' + tab);
    return api;
  }

  const button = (root, name) => root.getByRole('button', { name, exact: true });

  async function settings(page) {
    const trigger = page.locator('[aria-controls="settings-exchange-rates-panel"]');
    await expect(trigger).toBeVisible();
    if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
    const form = page.locator('#settings-exchange-rates-panel form');
    await expect(form).toBeVisible();
    return form;
  }

  async function calc(page) {
    const trigger = button(page, compact ? '匯率 Exchange Rate' : '匯率');
    if (compact) await expect(trigger).toContainText('USD');
    await trigger.click();
    const root = page.locator(compact ? '.scan-fx-modal' : 'section.rate-card');
    await expect(root).toBeVisible();
    return {
      root, input: root.getByLabel(compact ? '金額' : '換算金額', { exact: true }),
      output: root.locator(compact ? '.scan-fx-result strong' : 'output strong'),
      from: root.locator('select').first(), to: root.locator('select').last(),
    };
  }
  function choice(form, name) {
    return form.getByRole(compact ? 'tab' : 'radio', { name, exact: true });
  }
  function verify(row) {
    expect(row.receipts.find(r => r.id === 'past')).toMatchObject({
      sourceId: 'snap', currency: 'USD', total: 10, hkdAmount: 50, exchangeRate: 0.2,
    });
  }
  async function capture(page, node, info, name) {
    await expect.poll(() => node.evaluate(el => {
      const r = el.getBoundingClientRect();
      return r.x >= -1 && r.right <= innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1;
    })).toBeTruthy();
    await node.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await node.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' });
  }

  test('USD lock survives a conflicting destination, broken cache, malformed drafts, an offline refresh and a restart', async ({ page }, info) => {
    const api = await boot(page, 'settings');
    const form = await settings(page);
    const input = form.getByLabel('固定匯率（1 HKD = USD）', { exact: true });
    await expect(input).toHaveValue('0.1');
    await input.fill('');
    await button(form, '確認採用固定匯率').click();
    await expect(form.getByRole('alert')).toContainText('必須大於 0');
    expect((await read(page)).rateTable.USD.perHkd).toBe(0.1);
    await button(form, '取消修改').click();
    await expect(input).toHaveValue('0.1');
    await input.fill('0.123456789');
    await button(form, '確認採用固定匯率').click();
    await expect.poll(async () => (await read(page)).rateTable.USD.perHkd).toBe(0.123456789);
    await capture(page, form, info, 'lock-320');
    await page.reload();
    await settings(page);
    await expect(input).toHaveValue('0.123456789');
    expect(api.hits).toBe(0);
    expect((await read(page)).rate).toBe(20);
    api.currency = null;
    await choice(form, '即時匯率').click();
    await button(form, '確認採用即時匯率').click();
    await expect(form.getByRole('alert')).toContainText('已保留原設定');
    expect((await read(page)).rateMode).toBe('fixed');
    api.currency = 0.125;
    await button(form, '確認採用即時匯率').click();
    await expect.poll(async () => (await read(page)).rateMode).toBe('live');
    const row = await read(page);
    expect(row.rateTable.USD.perHkd).toBe(0.125);
    expect(row.rate).toBe(25);
    verify(row);
    await expect(form.getByRole('link', { name: 'Rates By Exchange Rate API' })).toHaveAttribute('href', 'https://www.exchangerate-api.com');
  });

  test('fixed pair accepts grouped decimals, refuses malformed amounts and never requests a quote', async ({ page }, info) => {
    const api = await boot(page, 'scan');
    const { input, output, from, root } = await calc(page);
    await expect(from).toHaveValue('USD');
    await input.fill('1,000.01');
    await expect(output).toHaveText('10,000.1 HKD');
    await input.fill('0x11');
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    await expect(output).toHaveText('請修正金額');
    await input.fill('１２.２５');
    await expect(output).toHaveText('122.5 HKD');
    await capture(page, root, info, 'pair-320');
    await button(root, '調轉貨幣').click();
    await input.fill('10.05');
    await expect(output).toHaveText('1.01 USD');
    expect(api.hits).toBe(0);
    verify(await read(page));
  });

  test('JPY leg uses the refreshed pair, not a stale scalar; calculator does not rewrite the ledger', async ({ page }, info) => {
    const api = await boot(page, 'scan', 'live', 390);
    await expect.poll(async () => (await read(page)).rateTable.USD.perHkd).toBe(0.125);
    const { input, output, from, to, root } = await calc(page);
    await from.selectOption('JPY');
    await to.selectOption('USD');
    await input.fill('1000');
    await expect(output).toHaveText('5 USD');
    api.yen = 20;
    api.currency = 0.15;
    await button(root, '更新匯率').click();
    await expect(output).toHaveText('7.5 USD');
    await capture(page, root, info, 'pair-390');
    const result = await read(page);
    expect(result.rate).toBe(25);
    expect(result.rateTable.USD.perHkd).toBe(0.125);
    expect(api.hits).toBe(2);
    verify(result);
  });
};

// Feed the real pull/merge cycle a newer profile while the public request is
// in flight. The authoritative quote must actually price the next receipt.
exports.rateSync = (test, expect, { harness, origin, state, base }) => {
  for (const kind of ['fixed', 'unknown', 'legacy', 'broken']) {
    test('account rate pull: ' + kind, async ({ page }) => {
      const fixed = kind !== 'fixed';
      const oldTable = { JPY: { currency: 'JPY', perHkd: 17, fetchedAt: 1, source: 'manual' } };
      const log = await harness(page, { signedIn: true, ledger: {
        rateMode: fixed ? 'fixed' : 'live', rate: 17, rateTable: oldTable, settingsUpdatedAt: 1, lastTab: 'scan',
      } });
      const remote = {
        activeTripId: kind === 'unknown' ? 'already-removed' : 'overlap',
        settingsUpdatedAt: Date.now() + 200, rate: 21, budget: 28000, tripCurrency: 'JPY',
        ...(kind !== 'legacy' && { rateMode: 'fixed', rateTable: {
          JPY: { currency: kind === 'broken' ? 'USD' : 'JPY', perHkd: 21.25, source: 'manual', fetchedAt: 200 },
        } }),
      };
      await page.route(origin + '/rest/v1/profiles*', async route => {
        if (route.request().method() !== 'GET') return route.fallback();
        return route.fulfill({ json: [{ app_settings: remote }] });
      });
      let calls = 0, finish;
      const hold = new Promise(resolve => { finish = resolve; });
      await page.route('https://open.er-api.com/**', async route => {
        calls++;
        await hold;
        return route.fulfill({ json: { result: 'success', rates: { HKD: 1, JPY: 42 } } });
      });
      await page.goto(base + '#scan');
      try {
        await expect.poll(async () => (await state(page)).settingsUpdatedAt, { timeout: 10000 }).toBe(remote.settingsUpdatedAt);
      } finally {
        finish();
      }
      expect(calls).toBe(fixed ? 0 : 1);
      if (!fixed) await expect.poll(() => page.evaluate(() =>
        JSON.parse(localStorage.getItem('boss-japan-tracker:react-currency') || '{}').rates?.JPY)).toBe(42);
      const result = await state(page);
      const expected = fixed ? 17 : 21.25;
      expect(result.rateMode).toBe('fixed');
      expect(result.rateTable.JPY.perHkd).toBe(expected);
      expect(result.rate).toBe(expected);
      expect(result.budget).toBe(kind === 'unknown' ? 9300 : 28000);
      expect(result.trips.find(t => t.id === 'overlap').budget).toBe(result.budget);
      if (kind === 'fixed') {
        await page.locator('.rb-quick summary').click();
        await page.getByLabel('逐行輸入開支').fill('2026-08-01 行李寄存 2125 JPY');
        await page.getByRole('button', { name: '核對開支' }).click();
        await page.locator('dialog.receipt-batch[open]').getByRole('button', { name: /全部儲存|儲存已選/ }).click();
        await expect.poll(async () => (await state(page)).receipts?.find(r => r.store === '行李寄存')?.hkdAmount).toBe(100);
      }
      expect(log.errors).toEqual([]);
    });
  }
};
