// Exercise the same transitions through both real settings panels. No provider,
// Supabase or Notion requests permitted, even for the linked-trip fixtures.
exports.tripLifecycle = (test, expect, url, setAccordion) => {
  const saved = page => page.evaluate(() => JSON.parse(localStorage.getItem('boss-japan-tracker')));
  async function open(page, role) {
    await page.setViewportSize({ width: 344, height: 720 });
    const outside = [];
    await page.route('**/*', route => {
      const req = route.request();
      if (new URL(req.url()).origin === new URL(url).origin) return route.continue();
      if (req.method() !== 'GET') outside.push(req.method());
      return route.abort();
    });
    await page.addInitScript(role => {
      window.__disable_supabase_configured = true;
      if (sessionStorage.getItem('disposition-fixture')) return;
      sessionStorage.setItem('disposition-fixture', '1');
      const make = (id, name, currency) => ({
        id, name, startDate: '2026-12-06', endDate: '2026-12-07', version: 4, itineraryVersion: 2,
        destinationSummary: name, homeCurrency: 'HKD', currencies: ['HKD', currency],
        active: id === 'local', budget: 900, createdAt: 1, updatedAt: 2, timezones: ['Asia/Hong_Kong'],
        itinerary: [{ day: 1, date: '2026-12-06', region: 'Test', spots: [{ id: 'stop-' + id, name: 'Museum', type: 'other' }] }],
      });
      const primary = make('local', '首爾週末', 'KRW');
      const second = make('local-plus', '東京假期', 'JPY');
      const people = [{ id: 'mo', emoji: 'M', name: 'Mo', color: '#237484' }];
      if (role) {
        primary.supabaseId = '20000000-0000-4000-8000-000000000011';
        primary.sharing = { role, members: [], invites: [], backends: [] };
      }
      const entry = (id, tripId) => ({
        id, sourceId: 'same-source', tripId, store: 'Cafe', category: 'food', payment: 'cash',
        date: '2026-12-06', currency: 'HKD', total: 18, createdAt: 1, updatedAt: 4, syncStatus: 'local',
      });
      const state = {
        schemaVersion: 3, autoSync: false, lastTab: 'settings', activeTripId: primary.id, tripName: primary.name,
        tripDateRange: { start: primary.startDate, end: primary.endDate }, budget: 900, tripCurrency: 'KRW',
        trips: [primary, second], receipts: [entry('r-local', primary.id), entry('r-kept', second.id)],
        persons: people, shareRatios: { mo: 1 },
        peopleByTripId: { local: people, 'local-plus': [{ ...people[0], id: 'kai', name: 'Kai' }] },
        shareRatiosByTripId: { local: { mo: 1 }, 'local-plus': { kai: 2 } },
        syncQueue: [{ type: 'trip', entityId: primary.id, id: 'trip-job', createdAt: 2, updatedAt: 2,
          op: 'create', status: 'queued', attempts: 0, payload: { tripId: primary.id } }],
      };
      localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 86_400_000 }));
      localStorage.setItem('boss-japan-tracker', JSON.stringify(state));
      for (const suffix of ['local:local', 'local:local-plus', 'other:local']) {
        localStorage.setItem('travel-ledger:checklist:v1:' + suffix, JSON.stringify({ items: [{ label: 'SIM' }] }));
      }
    }, role);
    await page.goto(url);
    await setAccordion(page, '旅程管理器');
    const panel = page.locator('#settings-trip-panel');
    const edit = panel.locator('[aria-controls="settings-trip-edit-panel"]');
    if (await edit.getAttribute('aria-expanded') !== 'true') await edit.click();
    await expect(panel.getByLabel('旅程名', { exact: true })).toHaveValue('首爾週末');
    return { panel, outside, choice: panel.getByRole('combobox', { name: '選擇旅程', exact: true }),
      status: panel.getByLabel('旅程狀態'), save: panel.getByRole('button', { name: '儲存旅程修改' }) };
  }

  test('Trip lifecycle: local disposal requires the exact name and preserves adjacent snapshots after reload', async ({ page }) => {
    const { panel, choice, outside } = await open(page);
    const remove = panel.getByRole('button', { name: '刪除本機旅程', exact: true });
    await remove.click();
    const dialog = page.getByRole('dialog', { name: '刪除本機旅程' });
    await expect(dialog).toContainText('1 筆紀錄 · 1 項本機清單');
    const confirm = dialog.getByRole('button', { name: '確認刪除本機旅程' });
    await expect(confirm).toBeDisabled();
    await dialog.getByRole('textbox').fill('東京假期');
    await expect(confirm).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
    await expect(choice).toHaveValue('local');
    await remove.click();
    await dialog.getByRole('textbox').fill('首爾週末');
    await confirm.click();
    await expect(choice).toHaveValue('local-plus');
    await expect.poll(async () => (await saved(page)).deletedTripIds).toEqual(['local']);
    await expect(remove).toHaveCount(0);
    await page.reload();
    await setAccordion(page, '旅程管理器');
    await expect(choice).toHaveValue('local-plus');
    const next = await saved(page);
    expect(next.trips.map(t => t.id)).toEqual(['local-plus']);
    expect(next.receipts.map(r => r.id)).toEqual(['r-kept']);
    expect(next.persons[0].id).toBe('kai');
    expect(next.syncQueue).toEqual([]);
    expect(await page.evaluate(() => ['local:local', 'local:local-plus', 'other:local'].map(s =>
      !!localStorage.getItem('travel-ledger:checklist:v1:' + s)))).toEqual([false, true, true]);
    expect(outside).toEqual([]);
  });

  test('Trip lifecycle: archive and restore a shared ledger without ever deleting its receipts', async ({ page }) => {
    const { panel, choice, outside, status, save } = await open(page, 'owner');
    await expect(panel.getByRole('button', { name: '刪除本機旅程' })).toHaveCount(0);
    await status.selectOption('archived');
    await save.click();
    const dialog = page.getByRole('dialog', { name: '封存已連結旅程' });
    await expect(dialog).toContainText('其他成員');
    await dialog.getByRole('button', { name: '取消' }).click();
    await expect(choice).toHaveValue('local');
    await save.click();
    await dialog.getByRole('button', { name: '確認封存並儲存' }).click();
    await expect(choice).toHaveValue('local-plus');
    await expect.poll(async () => (await saved(page)).activeTripId).toBe('local-plus');
    const archived = await saved(page);
    expect(archived.trips[0].archived).toBe(true);
    expect(archived.persons[0].id).toBe('kai');
    expect(archived.peopleByTripId.local[0].id).toBe('mo');
    expect(archived.syncQueue.map(q => q.type)).toEqual(['trip']);
    expect(archived.syncQueue[0].payload.archiveFrom).toBe(false);
    await choice.selectOption('local');
    await expect(panel.locator('.tm-current')).toContainText('東京假期');
    await expect(status).toHaveValue('archived');
    await status.selectOption('active');
    await save.click();
    await page.getByRole('button', { name: '確認還原並儲存' }).click();
    await panel.getByRole('button', { name: '切換至此旅程' }).click();
    await expect.poll(async () => (await saved(page)).activeTripId).toBe('local');
    const restored = await saved(page);
    expect(restored.trips[0].archived).toBe(false);
    expect(restored.trips[0].version).toBe(6);
    expect(restored.trips[0].itineraryVersion).toBe(2);
    expect(restored.persons[0].id).toBe('mo');
    expect(restored.receipts).toHaveLength(2);
    expect(restored.syncQueue.map(q => q.type)).toEqual(['trip']);
    expect(outside).toEqual([]);
  });

  test('Trip lifecycle: editors cannot archive or erase and dates cannot drop booked days', async ({ page }) => {
    const { panel, status, save, choice, outside } = await open(page, 'editor');
    await expect(status).toBeDisabled();
    await expect(panel.getByRole('button', { name: '刪除本機旅程' })).toHaveCount(0);
    await panel.getByLabel('開始日期').fill('2026-12-07');
    await expect(panel).toContainText('2026-12-06 有行程資料');
    await expect(save).toBeDisabled();
    await expect(choice).toBeDisabled();
    await panel.getByRole('button', { name: '放棄修改' }).click();
    await expect(choice).toBeEnabled();
    await expect(panel.getByLabel('開始日期')).toHaveValue('2026-12-06');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(outside).toEqual([]);
  });
};
