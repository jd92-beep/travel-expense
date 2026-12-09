import { once } from 'node:events';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReceiptServer, visionText } from './server.mjs';

test('bridge rejects unauthenticated and invalid bodies; forwards one synthetic image', async (t) => {
  const secret = 'test phrase only; synthetic and never deployed';
  let calls = 0;
  const server = createReceiptServer({ secret, recognize: async () => { calls += 1; return 'TOTAL HKD 49.50'; } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port + '/receipt-ocr';
  const send = (auth, image) => fetch(url, {
    method: 'POST', headers: auth ? { Authorization: 'Bearer ' + secret } : {}, body: JSON.stringify({ image }),
  });
  assert.equal((await send(false, 'iVBORw0KGgo=')).status, 401);
  assert.equal((await send(true, 'broken')).status, 400);
  assert.equal(calls, 0);
  const result = await send(true, 'iVBORw0KGgo=');
  assert.equal(result.status, 200);
  assert.equal((await result.json()).text, 'TOTAL HKD 49.50');
  assert.equal(calls, 1);
});

test('Google request uses runtime identity and asks for exactly one OCR feature', async () => {
  const urls = [];
  const text = await visionText('iVBORw0KGgo=', async (url, options) => {
    urls.push(url);
    if (urls.length === 1) return Response.json({ access_token: 'synthetic' });
    const body = JSON.parse(options.body);
    assert.deepEqual(body.requests, [{ image: { content: 'iVBORw0KGgo=' }, features: [{ type: 'DOCUMENT_TEXT_DETECTION' }] }]);
    return Response.json({ responses: [{ fullTextAnnotation: { text: 'TEST' } }] });
  });
  assert.equal(text, 'TEST');
  assert.equal(urls.length, 2);
});
