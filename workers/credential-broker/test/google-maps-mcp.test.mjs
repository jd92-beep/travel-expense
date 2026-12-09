import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/index.js';

const OWNER = '97000000-0000-4000-8000-000000000001';
const SEARCH = { merchant: 'Googleplex', locality: 'Mountain View, CA' };
const ID = 'ChIJj61dQgK6j4AR4GeTYWZsKWw';
const ORIGIN = 'https://maps-fixture.invalid';
const AUTH = 'https://maps-auth-fixture.supabase.co/auth/v1/user';
const ENDPOINT = 'https://mapstools.googleapis.com/mcp';

test('receipt lookup sends only one consented query using the official MCP tool', async (t) => {
  let user = OWNER, calls = 0, quota = 200, payload;
  const config = {
    ALLOWED_ORIGINS: ORIGIN, SUPABASE_URL: 'https://maps-auth-fixture.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'fixture-public-key', SUPABASE_ANON_KEY: 'fixture-public-key',
    GOOGLE_MAPS_MCP_OWNER_ID: OWNER, GOOGLE_MAPS_MCP_API_KEY: 'fixture-not-a-real-key',
    RATE_LIMITER: { idFromName: id => id, get: () => ({ fetch: async () => Response.json({}, { status: quota }) }) },
  };
  const request = (body = SEARCH, token = true, env = config) => worker.fetch(new Request(ORIGIN + '/receipt-place-match', {
    method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', ...(token ? { 'X-Supabase-Auth': 'Bearer fixture-user' } : {}) },
    body: JSON.stringify(body),
  }), env);
  const valid = { results: [{ entity: { place:'places/' + ID }, confidence: 'HIGH' }] };
  let envelope = { structuredContent: valid, content: [] };
  let format = 'json', providerStatus = 200;
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (url === AUTH) return Response.json({id: user});
    assert.equal(url, ENDPOINT);
    assert.equal(opts.redirect, 'error');
    const headers = new Headers(opts.headers);
    assert.equal(headers.get('x-goog-api-key'), config.GOOGLE_MAPS_MCP_API_KEY);
    assert.equal(headers.get('authorization'), null);
    assert.equal(headers.get('x-supabase-auth'), null);
    payload = JSON.parse(opts.body);
    calls++;
    if (providerStatus !== 200) return Response.json({error:'secret and private diagnostic'}, {status:providerStatus});
    const message = {jsonrpc:'2.0', id:payload.id, result:envelope};
    return format === 'json' ? Response.json(message) : new Response('event: message\r\ndata: ' + JSON.stringify(message) + '\r\n\r\n', {headers:{'Content-Type':'text/event-stream'}});
  });
  assert.equal((await request(SEARCH, false)).status, 401);
  user = '97000000-0000-4000-8000-000000000002';
  assert.equal((await request()).status, 403);
  user = OWNER;
  assert.equal((await request(SEARCH, true, {...config, GOOGLE_MAPS_MCP_API_KEY:''})).status, 503);
  assert.equal((await request({...SEARCH, receipt:'not allowed'})).status, 400);
  assert.equal((await request({ merchant:'Chain alone', locality:'' })).status, 400);
  quota = 429;
  assert.equal((await request()).status, 429);
  assert.equal(calls, 0);
  quota = 200;
  const response = await request();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), {ok:true, placeId:ID});
  assert.equal(payload.method,'tools/call');
  assert.deepEqual(payload.params, {name:'resolve_names', arguments:{queries:[{text:'Googleplex, Mountain View, CA'}]}});
  format = 'sse';
  envelope = {content:[{type:'text', text:JSON.stringify(valid)}]};
  assert.deepEqual(await (await request()).json(), {ok:true, placeId:ID});
  envelope = {structuredContent:{results:[{}], failedRequests:{'0':{code:5}}}};
  assert.deepEqual(await (await request()).json(), {ok:true, placeId:null});
  envelope = {structuredContent:{results:[{entity:{place:'places/' + ID}, confidence:'LOW'}]}};
  assert.deepEqual(await (await request()).json(), {ok:true, placeId:null});
  envelope = {structuredContent:{results:[{entity:{place:'https://wrong.invalid'}, confidence:'HIGH'}]}};
  assert.equal((await request()).status, 502);
  providerStatus = 429;
  const limited = await request();
  assert.equal(limited.status, 429);
  assert.doesNotMatch(await limited.text(), /private diagnostic/);
  assert.equal(calls, 6);
});
