// Real client components and Supabase adapters, loopback and intercepted requests only.
exports.reviewConflicts = (test, expect, { harness, uid, first, origin, state, base }) => {
  test('version conflict requires a fresh scoped comparison, then applies one explicit choice', async ({ page }, info) => {
    const tab = 'history';
    const tripId = 'overlap';
    const a = '55555555-5555-4555-8555-555555555555';
    const b = '66666666-6666-4666-8666-666666666666';
    const now = Date.now();
    const receipts = [a, b].map((supabaseId, i) => ({
      id: 'draft-' + i, tripId, ownerId: uid, createdByLabel: 'You', sourceId: 'stable-' + i, supabaseId,
      version: 2, store: ['本機午餐', '本機的士'][i], total: 111 + i, currency: 'JPY', date: '2026-08-01',
      time: '12:35', personId: 'prior-guest', payment: 'credit', category: 'food', note: '本機備註',
      createdAt: now - 2_000, updatedAt: now, syncStatus: 'error', splitMode: 'shared',
    }));
    const syncQueue = receipts.map(r => ({
      id: 'job-' + r.id, entityId: r.id, type: 'receipt', op: 'update', status: 'error',
      error: '40001 version conflict', attempts: 3, createdAt: now - 1_000, updatedAt: now,
      payload: { sourceId: r.sourceId, tripId, supabaseId: r.supabaseId, updatedAt: now, obsoleteFlag: true },
    }));
    const remote = receipts.map((r, i) => ({
      id: r.supabaseId, trip_id: first, owner_id: uid, source_id: r.sourceId, record_date: '2026-08-01',
      store: '另一部裝置-' + i, payment_method: 'cash', category: 'transport', amount: 310 + i, currency: 'JPY',
      version: 9, sync_revision: 28, record_kind: 'expense', note: null, person_id: r.personId, visibility: 'trip',
      created_at: new Date(now - 2_000).toISOString(), updated_at: new Date(now - 1_000).toISOString(),
    }));
    const log = await harness(page, { signedIn: true, ledger: { lastTab: tab, receipts, syncQueue } });
    const reads = [];
    let invalid = true;
    await page.route(origin + '/rest/v1/receipts*', async route => {
      const request = route.request();
      const q = new URL(request.url()).searchParams;
      if (request.method() !== 'GET' || !q.has('id')) return route.fallback();
      const index = q.get('id') === 'eq.' + a ? 0 : 1;
      reads.push([q.get('id'), q.get('owner_id'), q.get('trip_id'), q.get('deleted_at')]);
      const row = invalid ? { ...remote[index], trip_id: b, store: 'do-not-display' } : remote[index];
      return route.fulfill({ json: [row], headers: { 'content-range': '0-0/1' } });
    });
    await page.setViewportSize({ width: 320, height: 744 });
    await page.goto(base + '#history');
    await expect.poll(async () => (await state(page)).trips?.find(t => t.id === tripId)?.updatedAt || 0).toBeGreaterThan(1);
    const resolver = page.getByLabel('Offline conflict resolver');
    await expect(resolver).toContainText('2 筆');
    const lunch = resolver.locator('article').filter({ hasText: '本機午餐' });
    const compare = lunch.getByRole('button', { name: '比較版本' });
    await compare.click();
    await expect(lunch.getByRole('alert')).toContainText('未能核對');
    await expect(page.locator('body')).not.toContainText('do-not-display');
    expect((await state(page)).syncQueue[0].attempts).toBe(3);
    invalid = false;
    await compare.click();
    await expect(lunch.getByRole('table')).toContainText('另一部裝置-0');
    await expect(lunch.getByRole('table')).toContainText('本機備註');
    expect((await state(page)).receipts[0].store).toBe('本機午餐');
    await lunch.getByRole('button', { name: '保留本機版本' }).click();
    await lunch.getByRole('button', { name: '取消', exact: true }).click();
    await expect(lunch.getByRole('table')).toBeVisible();
    expect((await state(page)).syncQueue[0].status).toBe('error');
    await lunch.getByRole('button', { name: '保留本機版本' }).click();
    await lunch.getByRole('button', { name: '確認保留本機' }).evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await page.screenshot({ path: info.outputPath('comparison-320.png') });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await lunch.getByRole('button', { name: '確認保留本機' }).click({ timeout: 5000 });
    await expect(resolver).toContainText('1 筆');
    await expect.poll(async () => (await state(page)).syncQueue.find(q => q.entityId === 'draft-0'))
      .toMatchObject({ status: 'queued', attempts: 0, payload: { version: 9, sourceId: 'stable-0', tripId, supabaseId: a } });
    const local = await state(page);
    expect(local.receipts.find(r => r.id === 'draft-0')).toMatchObject({ store: '本機午餐', total: 111, version: 9, syncStatus: 'queued' });
    expect(local.syncQueue[0].payload.obsoleteFlag).toBeUndefined();
    expect(local.syncQueue[1].status).toBe('error');
    await resolver.getByRole('button', { name: '比較版本' }).click();
    await resolver.getByRole('button', { name: '保留雲端版本' }).click();
    await resolver.getByRole('button', { name: '確認套用雲端' }).click();
    await expect(resolver).toHaveCount(0);
    await expect.poll(async () => (await state(page)).receipts.find(r => r.id === 'draft-1'))
      .toMatchObject({ store: '另一部裝置-1', total: 311, payment: 'cash', category: 'transport', sourceId: 'stable-1',
        supabaseId: b, version: 9, syncRevision: 28, syncStatus: 'synced' });
    const after = await state(page);
    expect(after.receipts[1].note).toBeFalsy();
    expect(after.syncQueue.map(q => q.entityId)).toEqual(['draft-0']);
    expect(reads).toEqual([a, a, b].map(id => ['eq.' + id, 'eq.' + uid, 'eq.' + first, 'is.null']));
    expect(log.writes).not.toContain('upsert_shared_trip_receipt');
    await page.reload();
    await expect(page.getByLabel('Offline conflict resolver')).toHaveCount(0);
    await expect(page.locator('.receipt-row').filter({ hasText: '另一部裝置-1' })).toBeVisible();
    expect(log.errors).toEqual([]);
  });
};

exports.historyDesk = (test, expect, base) => {
  test('history filters the full ledger, preserves signed totals and keeps unseen rows searchable', async ({ page }, info) => {
    const key = 'boss-japan-tracker';
    const tripId = 'ny';
    const template = {
      tripId, currency: 'USD', total: 1, hkdAmount: 7.8, exchangeRate: 1 / 7.8, payment: 'cash',
      date: '2026-08-01', personId: 'ann', category: 'food', splitMode: 'shared',
    };
    const receipts = Array.from({ length: 125 }, (_, i) => ({
      ...template, id: 'lunch' + i, sourceId: 'unit' + i, store: '午餐-' + i, createdAt: i + 1,
      ...(i === 0 && { note: 'CAFÉ', store: '燕麥餅', payment: 'credit', personId: 'bob' }),
    }));
    receipts.push(
      { ...template, id: 'credit', store: '退票', createdAt: 130, date: '2026-08-02', total: -5, hkdAmount: -39 },
      { ...template, id: 'repayment', store: '還款', recordKind: 'settlement', beneficiaryId: 'bob', createdAt: 128 },
      { ...template, id: 'pending', store: '⏳ 待核對郵件', createdAt: 126, payment: 'credit' },
      { ...template, id: 'other-trip', tripId: 'hk', store: '唔應該出現', total: 999999 },
    );
    const trips = [tripId, 'hk'].map(id => ({
      id, name: id, startDate: '2026-08-01', endDate: '2026-08-03', active: id === tripId, currencies: ['HKD', 'USD'],
      homeCurrency: 'HKD', intelligence: { primaryCurrency: 'USD', source: 'manual' }, itinerary: [], version: 1, createdAt: 1,
    }));
    await page.route('**/*', route => new URL(route.request().url()).origin === new URL(base).origin ? route.continue() : route.abort());
    await page.addInitScript(seed => {
      window.__disable_supabase_configured = true;
      if (sessionStorage.getItem('already-seeded')) return;
      sessionStorage.setItem('already-seeded', 'yes');
      localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 86400000 }));
      localStorage.setItem(seed.key, JSON.stringify({
        receipts: seed.receipts, trips: seed.trips, activeTripId: 'ny', tripCurrency: 'USD', schemaVersion: 4,
        rateMode: 'fixed', rateTable: { USD: { currency: 'USD', perHkd: 1 / 7.8, source: 'manual' } },
        persons: [{ id: 'ann', name: 'Ann' }, { id: 'bob', name: 'Bo' }], autoSync: false, lastTab: 'history',
      }));
    }, { key, receipts, trips });
    await page.setViewportSize({ width: 320, height: 740 });
    await page.goto(base + '#history');
    const rows = page.locator('.receipt-row');
    await expect(rows).toHaveCount(60);
    await expect(rows.first()).toContainText('退票');
    const summary = page.locator('.history-results-bar');
    await expect(summary).toContainText('128 筆紀錄');
    await expect(summary).toContainText('126 筆開支');
    await expect(summary).toContainText('HKD $936.00');
    await expect(page.getByText('唔應該出現')).toHaveCount(0);
    await expect(page.getByText('燕麥餅')).toHaveCount(0);
    const search = page.getByRole('searchbox', { name: '搜尋紀錄' });
    await search.fill('ｂｏ ＣａＦé 7.80');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('燕麥餅');
    await expect(summary).toContainText('HKD $7.80');
    await search.fill('');
    await page.getByRole('button', { name: '詳細篩選及排序' }).click();
    const filters = page.locator('#ledger-history-filters');
    await filters.getByLabel('付款人').selectOption('bob');
    await expect(rows).toHaveCount(1);
    await filters.getByLabel('付款人').selectOption('');
    await filters.getByLabel('付款方式').selectOption('credit');
    await expect(rows).toHaveCount(2);
    await expect(summary).toContainText('1 筆開支');
    await filters.getByLabel('付款方式').selectOption('');
    await filters.getByLabel('排序').selectOption('amount');
    await expect(rows.first()).toContainText('還款');
    await filters.getByLabel('紀錄類型').selectOption('refunds');
    await expect(rows).toHaveCount(1);
    await expect(summary).toContainText('HKD $-39.00');
    await filters.getByLabel('開始日期').fill('2026-08-02');
    await filters.getByLabel('結束日期').fill('2026-08-01');
    await expect(filters.getByRole('alert')).toBeVisible();
    await filters.getByLabel('結束日期').fill('2026-08-02');
    await expect(rows.first()).toContainText('退票');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await page.screenshot({ path: info.outputPath('ledger-detail-320.png') });
    await page.getByRole('button', { name: '清除搜尋及篩選' }).click();
    await expect(filters).toBeHidden();
    await expect(rows).toHaveCount(60);
    await page.getByRole('button', { name: /再顯示 60 筆/ }).click();
    await expect(rows).toHaveCount(120);
    await page.getByRole('button', { name: /再顯示 8 筆/ }).click();
    await expect(rows).toHaveCount(128);
    await expect(rows.last()).toContainText('燕麥餅');
    await expect(page.locator('.history-more')).toHaveCount(0);
    await expect(summary).toContainText('HKD $936.00');
    await search.fill('待核對郵件');
    await page.getByRole('button', { name: '查看並確認' }).click();
    const dialog = page.getByRole('dialog', { name: '核對郵件收據' });
    await expect(dialog.getByLabel('店名 / 項目')).toHaveValue('待核對郵件');
    // With a mobile keyboard the editor can extend into the top bar.
    // Check hit testing, not visibility alone: the trip selector must be behind the dialog.
    await page.setViewportSize({ width: 320, height: 462 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(() => dialog.evaluate(overlay =>
      [26, 148, 286].every(x => overlay.contains(document.elementFromPoint(x, 29))),
    )).toBe(true);
    await page.screenshot({ path: info.outputPath('pending-320.png') });
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    const stored = await page.evaluate(k => JSON.parse(localStorage.getItem(k)), key);
    expect(stored.receipts).toHaveLength(129);
    expect(stored.receipts.find(r => r.id === 'pending').store).toBe('⏳ 待核對郵件');
  });
};
