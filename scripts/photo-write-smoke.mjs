import assert from 'node:assert/strict';

// Real PostgREST and Storage clients; no real network, credentials or user rows.
export async function photoWriteScenarios({ syncReceiptPhoto }, session, photo, origin, png) {
  const owner = session.user.id;
  const id = photo.supabaseId;
  const bucket = 'receipt-photos';
  const photoThumb = png.toString('base64');
  const initial = {
    owner_id: owner, receipt_id: id, storage_bucket: bucket, storage_path: photo.supabasePhotoPath,
    id: '30000000-0000-4000-8000-000000000003', updated_at: '2026-11-01T00:00:00.123456+00:00',
  };
  const replace = { ...photo, supabasePhotoPath: undefined, photoThumb,
    _photoChange: { kind: 'replace', expected: initial.storage_path } };
  const remove = { ...replace, photoThumb: '', _photoChange: { kind: 'unlink', expected: initial.storage_path } };
  const previous = globalThis.fetch;
  let active, fault, binding, reads, uploads, links, lastPath;
  const run = row => syncReceiptPhoto(session, row, () => active);
  const reset = (failure = '', current = initial) => {
    active = true;
    fault = failure;
    binding = current;
    reads = uploads = links = 0;
    lastPath = '';
  };
  const raced = { ...initial, storage_path: owner + '/second-device.jpg' };
  const checks = [];
  globalThis.fetch = async (input, init) => {
    try {
      const request = new Request(input, init);
      const url = new URL(request.url);
      assert.equal(url.origin, origin);
      assert.equal(request.headers.get('authorization'), 'Bearer ' + session.access_token);
      if (url.pathname.includes('/storage/')) {
        assert.equal(request.method, 'POST');
        const prefix = '/storage/v1/object/' + bucket + '/';
        assert.ok(url.pathname.startsWith(prefix + owner + '/' + id + '-'));
        assert.equal(request.headers.get('content-type'), 'image/png');
        assert.equal(request.headers.get('x-upsert'), 'false');
        assert.deepEqual(Buffer.from(await request.arrayBuffer()), png);
        lastPath = url.pathname.slice(prefix.length);
        assert.notEqual(lastPath, initial.storage_path);
        uploads++;
        if (fault === 'cancelUpload') active = false;
        return Response.json({ Key: fault === 'wrongAck' ? bucket + '/wrong' : bucket + '/' + lastPath });
      }
      assert.equal(url.pathname, '/rest/v1/receipt_photos');
      assert.ok(url.searchParams.get('select').includes('updated_at'));
      if (request.method === 'GET') {
        assert.equal(url.searchParams.get('receipt_id'), 'eq.' + id);
        assert.equal(url.searchParams.get('limit'), '2');
        reads++;
        if (fault === 'cancelRead') active = false;
        if (fault === 'quota') return Response.json({ message: 'Quota exceeded' }, { status: 429 });
        if (fault === 'missing') return Response.json({ code: '42P01' }, { status: 404 });
        if (fault === 'ambiguous') return Response.json([binding, binding]);
        return Response.json(binding ? [binding] : []);
      }
      links++;
      assert.match(request.headers.get('prefer'), /return=representation/);
      if (binding) {
        assert.ok(['PATCH', 'DELETE'].includes(request.method));
        for (const column of Object.keys(initial)) assert.equal(url.searchParams.get(column), 'eq.' + binding[column]);
      } else {
        assert.equal(request.method, 'POST');
        assert.ok(!url.searchParams.has('on_conflict'));
      }
      if (fault === 'denied') return Response.json({ code: '42501' }, { status: 403 });
      if (fault === 'duplicate') {
        binding = raced;
        return Response.json({ code: '23505' }, { status: 409 });
      }
      if (fault === 'race') {
        binding = raced;
        return Response.json([]);
      }
      if (fault === 'partial') return Response.json({ message: 'gateway unavailable' }, { status: 503 });
      if (request.method === 'DELETE') {
        const old = binding;
        binding = null;
        return Response.json([old]);
      }
      const body = await request.json();
      assert.equal(body.owner_id, owner);
      assert.equal(body.receipt_id, id);
      assert.equal(body.storage_bucket, bucket);
      assert.equal(body.storage_path, lastPath);
      assert.equal(body.file_size, png.length);
      assert.equal(body.mime_type, 'image/png');
      binding = { ...initial, ...body };
      if (fault === 'dropped') throw new TypeError('fetch failed');
      return Response.json([binding]);
    } catch (error) {
      if (error instanceof assert.AssertionError) checks.push(error);
      throw error;
    }
  };
  try {
    for (const [change, current] of [[replace, initial], [{ ...replace, _photoChange: { kind: 'replace', expected: null } }, null]]) {
      reset('', current);
      const first = await run(change);
      assert.equal(first.error, undefined);
      assert.equal(first.receipt.supabasePhotoPath, lastPath);
      assert.equal(first.receipt._photoChange, undefined);
      assert.equal(first.receipt.photoUrl, undefined);
      assert.equal((await run(change)).receipt.supabasePhotoPath, lastPath);
      assert.deepEqual([uploads, links], [1, 1]);
    }
    reset();
    const unlinked = await run(remove);
    assert.equal(unlinked.error, undefined);
    assert.equal(unlinked.receipt.supabasePhotoPath, undefined);
    assert.equal((await run(remove)).error, undefined);
    assert.deepEqual([uploads, links, binding], [0, 1, null]);
    for (const variant of [replace, remove]) {
      for (const invalid of [{ owner_id: id }, { receipt_id: owner }, { storage_bucket: 'other' }, { id: '' },
        { updated_at: '' }, { storage_path: owner + '/../other.jpg' }]) {
        reset('', { ...initial, ...invalid });
        assert.ok((await run(variant)).error);
        assert.deepEqual([uploads, links], [0, 0]);
      }
      for (const failure of ['ambiguous', 'quota', 'missing']) {
        reset(failure);
        assert.equal((await run(variant)).retryable, false);
        assert.deepEqual([reads, uploads, links], [1, 0, 0]);
      }
      reset('', raced);
      const stale = await run(variant);
      assert.equal(stale.receipt._photoChange.conflict.current, raced.storage_path);
      assert.deepEqual([uploads, links], [0, 0]);
      reset('race');
      const conflict = await run(variant);
      assert.equal(conflict.receipt._photoChange.conflict.current, raced.storage_path);
      assert.equal(links, 1);
      assert.equal(binding, raced);
      reset();
      assert.ok((await run({ ...variant, ownerId: id })).error);
      assert.equal(reads, 0);
      reset('denied');
      assert.equal((await run(variant)).retryable, false);
      assert.equal(binding, initial);
    }
    reset('duplicate', null);
    const duplicate = await run({ ...replace, _photoChange: { kind: 'replace', expected: null } });
    assert.equal(duplicate.receipt._photoChange.conflict.current, raced.storage_path);
    assert.deepEqual([uploads, links], [1, 1]);
    reset('wrongAck');
    assert.ok((await run(replace)).error);
    assert.equal(links, 0);
    for (const faultMode of ['cancelRead', 'cancelUpload']) {
      reset(faultMode);
      await assert.rejects(run(replace), { name: 'AbortError' });
      assert.equal(links, 0);
    }
    for (const faultMode of ['partial', 'dropped']) {
      reset(faultMode);
      const incomplete = await run(replace);
      assert.equal(incomplete.retryable, true);
      assert.equal(incomplete.receipt._photoChange.uploaded, lastPath);
      fault = '';
      const retry = await run(JSON.parse(JSON.stringify(incomplete.receipt)));
      assert.equal(retry.error, undefined);
      assert.equal(retry.receipt.supabasePhotoPath, lastPath);
      assert.deepEqual([uploads, links], [1, faultMode === 'partial' ? 2 : 1]);
    }
  } finally {
    globalThis.fetch = previous;
    if (checks.length) throw checks[0];
  }
}
