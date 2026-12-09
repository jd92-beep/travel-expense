import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { receiptImage, receiptBridgeUrl, reserveReceiptOcr } from '../src/google-receipt-ocr.js';

const hash = (i) => createHash('sha256').update(String(i)).digest('base64url');
function memory() {
  const data = new Map();
  let pending = Promise.resolve();
  return { transaction(fn) {
    const result = pending.then(() => fn({ get: (key) => data.get(key), put: (key, value) => data.set(key, value) }));
    pending = result.catch(() => {});
    return result;
  } };
}

test('parallel reservations deduplicate and hard-stop at 200', async () => {
  const db = memory();
  const same = await Promise.all(Array.from({ length: 12 }, () => reserveReceiptOcr(db, hash(0))));
  assert.equal(same.filter(x => x.status === 200).length, 1);
  assert.equal(same.filter(x => x.status === 409).length, 11);
  const rest = await Promise.all(Array.from({ length: 205 }, (_, i) => reserveReceiptOcr(db, hash(i+1))));
  assert.equal(rest.filter(x => x.status === 200).length, 199);
  assert.equal(rest.filter(x => x.status === 429).length, 6);
  assert.equal(rest.find(x => x.remaining === 0).status, 200);
});

test('only one inline JPEG or PNG and a configured run.app relay URL', () => {
  assert.equal(receiptImage({ image: 'iVBORw0KGgo=' }), 'iVBORw0KGgo=');
  assert.equal(receiptImage({ image: 'iVBORw0KGgo=xxx' }), null);
  assert.equal(receiptImage({ image: 'a'.repeat(3_333_340) }), null);
  assert.equal(receiptImage({ image: ['iVBORw0KGgo='] }), null);
  assert.equal(receiptImage({ image: 'iVBORw0KGgo=', accountId: 'fixture-owner' }), null);
  assert.equal(receiptBridgeUrl('https://fake-receipt.run.app/receipt-ocr'), 'https://fake-receipt.run.app/receipt-ocr');
  assert.equal(receiptBridgeUrl('https://fake-receipt.run.app.invalid/receipt-ocr'), null);
  assert.equal(receiptBridgeUrl('https://example-service-hash.a.run.app/receipt-ocr'), 'https://example-service-hash.a.run.app/receipt-ocr');
  assert.equal(receiptBridgeUrl('https://example-service-1234.asia-east2.run.app/receipt-ocr'), 'https://example-service-1234.asia-east2.run.app/receipt-ocr');
  assert.equal(receiptBridgeUrl('https://user@fake-receipt.a.run.app/receipt-ocr'), null);
});

test('Broker denies logged-out, non-owner and quota failures before bridge fetch', async (t) => {
  const owner = '97000000-0000-4000-8000-000000000001';
  let authId = owner;
  let authStatus = 200;
  let reserve = 429;
  let relayCalls = 0;
  let holds = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === 'https://auth-fixture.supabase.co/auth/v1/user') return Response.json(authStatus === 200 ? { id: authId } : { error: 'Invalid session' }, { status: authStatus });
    assert.equal(url, 'https://fake-receipt.run.app/receipt-ocr');
    assert.equal(options.redirect, 'error');
    relayCalls += 1;
    return Response.json({ text: 'TOTAL HKD 49.50' });
  });
  const env = {
    ALLOWED_ORIGINS: 'https://app-fixture.invalid',
    SUPABASE_URL: 'https://auth-fixture.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'fixture-public-key',
    SUPABASE_ANON_KEY: 'fixture-public-key',
    RECEIPT_OCR_OWNER_ID: owner,
    RECEIPT_OCR_BRIDGE_URL: 'https://fake-receipt.run.app/receipt-ocr',
    RECEIPT_OCR_BRIDGE_SECRET: 'non-secret fixture only; never used on network',
    RATE_LIMITER: { idFromName: (x) => x, get: () => ({ fetch: async () => {
      holds += 1; return Response.json({ remaining: 199 }, { status: reserve });
    } }) },
  };
  const request = (token = true) => new Request('https://broker-fixture.invalid/receipt-ocr', {
    method: 'POST', headers: { Origin: 'https://app-fixture.invalid', ...(token ? { 'X-Supabase-Auth': 'Bearer fixture-token' } : {}) },
    body: JSON.stringify({ image: 'iVBORw0KGgo=' }),
  });
  assert.equal((await worker.fetch(request(false), env)).status, 401);
  authStatus = 401;
  assert.equal((await worker.fetch(request(), env)).status, 401);
  authStatus = 200;
  authId = '97000000-0000-4000-8000-000000000002';
  assert.equal((await worker.fetch(request(), env)).status, 403);
  assert.equal(holds, 0);
  authId = owner;
  assert.equal((await worker.fetch(request(), { ...env, RATE_LIMITER: null })).status, 503);
  assert.equal((await worker.fetch(request(), env)).status, 429);
  reserve = 409;
  assert.equal((await worker.fetch(request(), env)).status, 409);
  assert.equal(relayCalls, 0);
  reserve = 200;
  const good = await worker.fetch(request(), env);
  assert.equal(good.status, 200);
  assert.equal(good.headers.get('cache-control'), 'no-store');
  assert.equal((await good.json()).remaining, 199);
  assert.equal(relayCalls, 1);
});
