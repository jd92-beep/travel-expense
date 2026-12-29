import assert from 'node:assert/strict';

// Each client passes its real adapter. All I/O is replaced before use: these
// scenarios never touch a notebook, ticket or credential outside the process.
export async function mirrorDocumentScenarios(api, state, broker) {
  const previous = globalThis.fetch;
  const db = '3'.repeat(32);
  const leak = 'must-remain-on-device';
  const trip = {
    ...state.trips[0], name: '京都', notionDb: leak, notionPageId: 'previous-db-page',
    sharing: { invitations: [{ email: leak }] }, extra: leak,
    version: 3, itineraryVersion: 2, active: true, budget: 3200,
    itinerary: [{ id: 'd1', dayId: 'day-1', date: '2026-12-30', region: '京都', lodging: { id: 'h1', name: 'Inn', sourceText: leak },
      spots: [{ id: 's1', spotId: 'spot-1', name: 'Cafe', time: '10:00', type: 'food', sourceText: leak,
        mapUrl: 'https://maps.google.com/?token=' + leak }] }],
  };
  const other = { ...trip, id: 'another', name: leak, active: false };
  const input = {
    ...state, notionDb: db, trips: [other, trip], persons: [{ id: 'other', name: leak }],
    peopleByTripId: { [trip.id]: [{ id: 'a', name: 'Ada', extra: leak }] },
    shareRatiosByTripId: { [trip.id]: { a: 1.5, other: 3 } },
    autoSync: true, voiceModel: leak, settingsUpdatedAt: 7777,
    itineraryOverrides: { 'spot-1': { name: 'New', raw: leak, sourceText: leak }, other: { note: leak } },
  };
  const props = Object.fromEntries(Object.entries({ Store: 'title', SourceID: 'rich_text', TripID: 'rich_text',
    Note: 'rich_text', 'Object Type': 'select', 'Updated At': 'date', 'Trip JSON': 'rich_text', 'Trip Name': 'rich_text' })
    .map(([k, type]) => [k, { type }]));
  const reply = data => Response.json({ ok: true, data });
  const rejected = () => Response.json({ ok: false, error: 'temporary synthetic failure' }, { status: 503 });
  const source = '__meta_settings__:' + trip.id;
  const text = field => field.rich_text.map(part => part.text.content).join('');
  const payload = code => JSON.parse(text(code));
  const field = obj => ({ rich_text: [{ text: { content: JSON.stringify(obj) } }] });
  const calls = [];
  let page, code, mode, tripPage, marker;
  const mutations = () => calls.filter(c => c.path === '/pages' || c.method === 'PATCH' || c.method === 'DELETE');
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init);
    assert.equal(req.url, broker + '/notion/request');
    const { path, method, body, databaseId } = await req.json();
    calls.push({ path, method, body });
    assert.equal(databaseId, db);
    assert.notEqual(method, 'DELETE');
    if (path === '/databases/' + db) return reply({ properties: props });
    if (path.endsWith('/query')) {
      if (body.filter.property === 'TripID') return reply({ results: [tripPage], has_more: false });
      const [id, scope] = body.filter.and;
      assert.deepEqual(scope, { property: 'TripID', rich_text: { equals: trip.id } });
      if (id.rich_text.equals === 'trip_' + trip.id) return reply({ results: [], has_more: false });
      assert.deepEqual(id, { property: 'SourceID', rich_text: { equals: source } });
      assert.equal(body.page_size, 2);
      if (mode === 'lookup') return rejected();
      if (mode === 'invalid') return reply({});
      if (mode === 'nextPage') return reply({ results: [page], has_more: true });
      if (mode === 'double') return reply({ results: [page, page], has_more: false });
      if (mode === 'foreign') return reply({ results: [{ ...page, parent: { database_id: '2'.repeat(32) } }], has_more: false });
      if (mode === 'wrongTrip') return reply({ results: [{ ...page, properties: { ...page.properties, TripID: field(other.id) } }], has_more: false });
      if (mode === 'missing') return reply({ results: [{ ...page, id: undefined }], has_more: false });
      if (mode === 'badCreate') return reply({ results: [], has_more: false });
      return reply({ results: page ? [page] : [], has_more: false });
    }
    if (path === '/pages') {
      assert.equal(body.parent.database_id, db);
      const { parent, properties } = body;
      assert.equal(text(properties.TripID), trip.id);
      if (properties['Object Type'].select.name === 'trip') {
        tripPage = { id: 'new-trip', parent, properties };
        return reply(tripPage);
      }
      if (mode === 'badCreate') return reply({});
      assert.equal(text(properties.SourceID), source);
      assert.equal(body.children.length, 1);
      code = body.children[0].code;
      page = { id: 'settings', parent, properties };
      return reply(page);
    }
    if (path === '/pages/settings') {
      if (method === 'PATCH') page.properties = body.properties;
      return reply(page);
    }
    if (path.includes('/blocks/settings/children?')) {
      if (mode === 'brokenRead') return rejected();
      if (mode === 'badCursor') return reply({ results: [], has_more: true, next_cursor: 'repeat' });
      if (!path.includes('start_cursor=')) {
        return reply({ results: [{ id: 'user-example', type: 'code', code: field({ note: 'print(1)' }) }],
          has_more: true, next_cursor: 'next?&' });
      }
      assert.ok(path.endsWith('start_cursor=next%3F%26'));
      const managed = { id: 'managed', type: 'code', code, parent: { page_id: mode === 'moved' ? 'other' : 'settings' } };
      return reply({ results: mode === 'twoBlocks' ? [managed, managed] : [managed], has_more: false });
    }
    assert.equal(path, '/blocks/managed');
    assert.equal(method, 'PATCH');
    if (mode === 'refuse') return rejected();
    code = body.code;
    return reply({ id: 'managed', type: 'code', code });
  };
  try {
    for (const bad of [{ activeTripId: '' }, { notionDb: '', trips: [{ ...trip, notionDb: '' }, other] }, { activeTripId: 'unknown' },
      { trips: [{ ...trip, archived: true }] }]) {
      assert.equal(await api.pullSettingsMeta({ ...input, ...bad }), null);
      await assert.rejects(api.pushSettingsMeta({ ...input, ...bad }), /未能確認/);
    }
    await assert.rejects(api.pushTripPage(input, other), /現有旅程/);
    assert.equal(calls.length, 0);
    const linked = await api.pushTripPage(input, trip);
    assert.equal(linked.notionPageId, 'new-trip');
    assert.equal(linked.notionDb, db);
    assert.equal(linked.sharing.invitations[0].email, leak);
    assert.equal(payload(tripPage.properties['Trip JSON']).itinerary[0].spots[0].spotId, 'spot-1');
    await api.pushSettingsMeta(input);
    assert.ok(!JSON.stringify(calls).includes(leak));
    assert.ok(!JSON.stringify(calls).includes(trip.supabaseId));
    assert.ok(!JSON.stringify(calls).includes('previous-db-page'));
    const doc = payload(code);
    assert.equal(doc.trips.length, 1);
    assert.equal(doc.trips[0].id, trip.id);
    assert.equal(doc.trips[0].itinerary[0].lodging.id, 'h1');
    assert.deepEqual(doc.shareRatios, { a: 1.5 });
    assert.deepEqual(doc.itineraryOverrides, { 'spot-1': { name: 'New' } });
    assert.equal(doc.persons[0].name, 'Ada');
    assert.equal(doc.autoSync, undefined);
    assert.equal(doc.settingsUpdatedAt, 7777);
    marker = JSON.stringify(page);
    for (mode of ['foreign', 'wrongTrip', 'double', 'nextPage', 'invalid', 'missing', 'lookup', 'twoBlocks', 'badCursor', 'brokenRead', 'moved']) {
      calls.length = 0;
      await assert.rejects(api.pushSettingsMeta(input));
      assert.equal(mutations().length, 0, mode);
    }
    mode = 'refuse';
    calls.length = 0;
    await assert.rejects(api.pushSettingsMeta({ ...input, settingsUpdatedAt: 8777 }), /503|temporary/);
    assert.deepEqual(mutations().map(m => m.path), ['/blocks/managed']);
    assert.equal(JSON.stringify(page), marker);
    assert.deepEqual(payload(code), doc);
    mode = 'badCreate';
    await assert.rejects(api.pushSettingsMeta(input), /識別碼/);
    mode = undefined;
    const name = '🍊'.repeat(3000) + '今朝';
    await api.pushSettingsMeta({ ...input, trips: [{ ...trip, name }] });
    assert.equal(payload(code).trips[0].name, name);
    for (const part of code.rich_text) {
      assert.ok(part.text.content.isWellFormed());
      assert.ok(part.text.content.length <= 1800);
    }
    calls.length = 0;
    for (const huge of ['界'.repeat(170_000), 'a'.repeat(180_001)]) {
      await assert.rejects(api.pushSettingsMeta({ ...input, trips: [{ ...trip, name: huge }] }), /limit exceeded/);
    }
    assert.equal(mutations().length, 0);
    assert.equal(payload(code).trips[0].name, name);
    // A notebook editor cannot hydrate account fields, unrelated journeys,
    // model choices, automatic transmission, or novel fields by editing JSON.
    code = field({ ...doc, trips: [trip], autoSync: true, scanModel: leak, notionDb: leak, themePreference: 'europe_rail' });
    const restored = await api.pullSettingsMeta(input);
    assert.equal(restored.trips[0].name, trip.name);
    assert.equal(restored.trips[0].itineraryVersion, 2);
    assert.equal(restored.themePreference, undefined);
    assert.equal(restored.autoSync, undefined);
    assert.ok(!JSON.stringify(restored).includes(leak));
    code = field({ ...doc, trips: [trip, other] });
    assert.equal(await api.pullSettingsMeta(input), null);
    code = field({ ...doc, activeTripId: other.id });
    await assert.rejects(api.pullSettingsMeta(input), /未能確認/);
    tripPage.properties['Trip JSON'] = field(trip);
    const pulled = await api.pullTrips(input);
    assert.equal(pulled[0].itinerary[0].id, 'd1');
    assert.ok(!JSON.stringify(pulled).includes(leak));
  } finally { globalThis.fetch = previous; }
}
