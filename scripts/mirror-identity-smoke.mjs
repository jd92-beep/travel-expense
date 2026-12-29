import assert from 'node:assert/strict';

// Real client, synthetic transport. A page ID in local storage (including a
// previously connected database) is not sufficient to PATCH, hide or upload.
export async function mirrorIdentityScenarios(api, state, broker) {
  const previous = globalThis.fetch;
  const db = '4'.repeat(32);
  const trip = { ...state.trips[0], notionPageId: 'cached-trip', sourceId: 'itinerary' };
  const tripId = trip.id;
  const input = { ...state, notionDb: db, trips: [trip, { ...trip, id: 'other' }] };
  const receipt = { tripId, id: 'id', sourceId: 'Source-1', date: '2026-12-29', total: 123, currency: 'HKD',
    payment: 'cash', category: 'other', store: 'Tea', notionPageId: 'cached', notionFileUploadId: 'cached-file',
    _photoBodyBlockAdded: true, _photoSyncedToNotion: true };
  const properties = Object.fromEntries(Object.entries({
    Store: 'title', SourceID: 'rich_text', '🔑 SourceID': 'rich_text', TripID: 'rich_text', 'Object Type': 'select',
    Date: 'date', Amount: 'number', Category: 'select', Payment: 'select', Photo: 'files',
  }).map(([name, type]) => [name, { type }]));
  const rich = plain_text => ({ rich_text: [{ plain_text }] });
  const page = { id: 'verified', parent: { database_id: db }, properties: {
    SourceID: rich(receipt.sourceId), TripID: rich(tripId), 'Object Type': { select: { name: 'receipt' } },
  } };
  const copy = props => ({ ...page, properties: { ...page.properties, ...props } });
  const reply = data => Response.json({ ok: true, data });
  const complete = (...results) => ({ results, has_more: false });
  let result, alias, legacy, created;
  const calls = [], mutations = [];
  const reset = () => { calls.length = mutations.length = 0; alias = legacy = complete(); };
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init);
    const { path, method, databaseId, body } = await req.json();
    calls.push({ path, method, body });
    if (req.url !== broker + '/notion/request') {
      mutations.push({ path: req.url });
      throw Error('unexpected transport');
    }
    assert.equal(databaseId, db);
    if (path === '/databases/' + db) return reply({ properties });
    if (path === '/databases/' + db + '/query') {
      const [id, owner] = body.filter.and || [body.filter];
      assert.equal(body.page_size, 2);
      if (id.property === '🔑 SourceID') return reply(alias);
      assert.equal(id.property, 'SourceID');
      if (!owner) return reply(legacy);
      assert.equal(owner.rich_text.equals, tripId);
      if (result === 'offline') return Response.json({ ok: false }, { status: 503 });
      return reply(result);
    }
    mutations.push({ path, method, body });
    if (path === '/pages') return reply(created);
    return reply({ id: path.split('/').at(-1) });
  };
  try {
    reset();
    const local = { ...receipt, visibility: 'private' };
    assert.equal(await api.pushReceipt(input, local), local);
    for (const tripId of [undefined, '', 'unknown']) {
      await assert.rejects(api.pushReceipt(input, { ...receipt, tripId }), /所屬旅程/);
      await assert.rejects(api.archiveReceipt(input, { ...receipt, tripId }), /所屬旅程/);
    }
    assert.equal(calls.length, 0);
    result = complete(page);
    const saved = await api.pushReceipt(input, receipt);
    assert.equal(saved.notionPageId, 'verified');
    assert.equal(saved.notionFileUploadId, undefined);
    assert.equal(saved._photoBodyBlockAdded, false);
    assert.equal(receipt.notionFileUploadId, 'cached-file');
    assert.equal(mutations.length, 1);
    assert.equal(mutations[0].method, 'PATCH');
    assert.equal(mutations[0].path, '/pages/verified');
    assert.equal(mutations[0].body.properties.SourceID.rich_text[0].text.content, receipt.sourceId);
    assert.equal(JSON.stringify(mutations).includes('cached-file'), false);
    reset();
    await api.archiveReceipt(input, { ...receipt, notionPageId: undefined });
    assert.deepEqual(mutations, [{ method: 'PATCH', path: '/pages/verified', body: { archived: true } }]);

    for (result of [
      'offline', {}, { results: [] }, { ...complete(), next_cursor: 'next' }, { ...complete(page), has_more: true }, complete(page, page),
      complete({ ...page, parent: {} }), complete({ ...page, parent: { database_id: state.notionDb } }),
      complete({ ...page, id: '../cached' }), complete({ ...page, id: '' }), complete({ ...page, archived: true }),
      complete({ ...page, in_trash: true }), complete(copy({ SourceID: rich('source-1') })),
      complete(copy({ TripID: undefined })), complete(copy({ TripID: rich('other') })),
      complete(copy({ '🔑 SourceID': rich('conflict') })), complete(copy({ 'Object Type': { select: { name: 'trip' } } })),
    ]) {
      reset();
      await assert.rejects(api.pushReceipt(input, { ...receipt, photoThumb: 'data:image/jpeg;base64,AAAA' }));
      await assert.rejects(api.archiveReceipt(input, receipt));
      assert.equal(mutations.length, 0);
    }
    reset();
    result = complete(page);
    alias = complete({ ...page, id: 'another' });
    await assert.rejects(api.archiveReceipt(input, receipt));
    await assert.rejects(api.pushTripPage(input, trip));
    assert.equal(mutations.length, 0);

    reset();
    result = complete();
    await api.archiveReceipt(input, receipt);
    await assert.rejects(api.pushReceipt(input, { ...receipt, sourceId: '__meta_settings__' }));
    assert.equal(mutations.length, 0);
    created = {};
    await assert.rejects(api.pushReceipt(input, receipt), /識別碼/);
    created = { id: 'new' };
    assert.equal((await api.pushReceipt(input, receipt)).notionPageId, 'new');
    assert.deepEqual(mutations.map(call => call.path), ['/pages', '/pages']);
    assert.equal(mutations[1].body.parent.database_id, db);

    reset();
    result = complete();
    legacy = complete({ ...copy({ TripID: undefined }), id: 'cached' });
    await api.archiveReceipt(input, receipt);
    assert.equal(mutations.length, 0, 'never adopt receipt without TripID into a personal ledger');
    await api.archiveReceipt({ ...input, personalNotionConnected: false }, receipt);
    assert.deepEqual(mutations, [{ method: 'PATCH', path: '/pages/cached', body: { archived: true } }]);
    reset();
    legacy = complete({ ...copy({ TripID: rich('other') }), id: 'cached' });
    await assert.rejects(api.archiveReceipt({ ...input, personalNotionConnected: false }, receipt));
    assert.equal(mutations.length, 0);
  } finally { globalThis.fetch = previous; }
}
