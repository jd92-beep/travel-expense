// One end-to-end restore contract, executed against both standalone clients.
exports.restoreScenario = function restoreScenario(test, expect, url, setAccordion) {
  test('Portable restore rejects partial files and adds a signed, isolated trip copy on mobile', async ({ page }, info) => {
    const trip = {
      id: 'shared-id', name: 'Local original', destinationSummary: 'Paris', startDate: '2026-07-01', endDate: '2026-07-02',
      homeCurrency: 'HKD', currencies: ['HKD', 'EUR'], active: true, budget: 800, version: 1,
      timezones: ['Europe/Paris'], itinerary: [], createdAt: 1, updatedAt: 1,
    };
    const person = { id: 'payer', name: 'Original person', emoji: '🎒', color: '#991100' };
    const row = {
      id: 'same-id', store: 'Original receipt', total: 12.37, date: '2026-07-01', category: 'food', currency: 'EUR',
      payment: 'cash', tripId: trip.id, personId: person.id, exchangeRate: 0.12, createdAt: 1, updatedAt: 1,
    };
    await page.addInitScript(seed => {
      window.__disable_supabase_configured = true;
      if (localStorage.getItem('boss-japan-tracker')) return;
      localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 86_400_000 }));
      localStorage.setItem('boss-japan-tracker', JSON.stringify(seed));
    }, {
      lastTab: 'settings', autoSync: false, tripName: trip.name, activeTripId: trip.id, budget: 800,
      receipts: [row], trips: [trip], persons: [person], shareRatios: { payer: 1 }, tripCurrency: 'EUR',
      tripDateRange: { start: trip.startDate, end: trip.endDate },
    });
    await page.goto(url);
    await setAccordion(page, '資料管理');
    const input = page.locator('#settings-data-panel input[type=file]');
    const upload = value => input.setInputFiles({ name: '日本・大阪 退款記錄與完整旅程.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)) });
    const read = () => page.evaluate(() => JSON.parse(localStorage.getItem('boss-japan-tracker')));
    const preview = page.getByLabel('還原預覽');
    await upload({ receipts: [row, { ...row, total: 'broken', id: 'invalid' }] });
    await expect(page.getByText(/備份金額格式無效/).first()).toBeVisible();
    await expect(preview).toBeHidden();
    expect((await read()).receipts).toHaveLength(1);
    await upload({
      activeTripId: trip.id, autoSync: true, personalNotionConnected: true,
      trips: [{ ...trip, name: 'Restored trip', sharing: { isShared: true, invites: [{ token: 'synthetic-not-portable' }] },
        budget: 0, itinerary: [{ date: row.date, region: '港島', spots: [{ name: 'Central', time: '09:00', privateData: 'synthetic-not-portable' }] }] }],
      persons: [{ ...person, name: 'Restored person', extra: 'synthetic-not-portable' }],
      receipts: [{ ...row, store: 'Refund', total: -3.21, hkdAmount: -26.75, ownerId: 'synthetic-not-portable',
        tripVersion: 92, deletedAt: 1, version: 92, createdByEmail: 'synthetic-not-portable' }],
    });
    await expect(preview).toBeVisible();
    await expect(preview).toContainText('建立獨立旅程副本');
    await expect(preview).toContainText('Restored trip');
    await expect(preview).toBeFocused();
    expect(await preview.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await expect(preview).toContainText('退款會保留負數');
    await preview.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await preview.screenshot({ animations: 'disabled', path: info.outputPath('restore-preview-mobile.png') });
    await preview.getByRole('button', { name: /匯入為新旅程|加入目前旅程/ }).click();
    await expect.poll(async () => (await read()).activeTripId).toMatch(/^trip_restore_/);
    await page.reload();
    await expect(page.locator('[aria-controls="settings-data-panel"]')).toBeAttached();
    const after = await read();
    expect(after.autoSync).toBe(false);
    expect(after.trips).toHaveLength(2);
    expect(after.budget).toBe(0);
    expect(after.persons.map(p => p.name)).toEqual(['Restored person']);
    expect(after.peopleByTripId[trip.id][0].name).toBe('Original person');
    expect(after.trips.find(t => t.id === trip.id).itinerary).toHaveLength(0);
    expect(after.receipts).toHaveLength(2);
    expect(after.receipts.find(r => r.id === row.id)).toMatchObject({ total: 12.37, tripId: trip.id });
    expect(after.receipts.find(r => r.store === 'Refund')).toMatchObject({
      total: -3.21, originalAmount: -3.21, hkdAmount: -26.75, tripId: after.activeTripId,
    });
    expect(JSON.stringify(after)).not.toContain('synthetic-not-portable');
  });
};
