import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { PROVIDER_MODELS } from '../src/provider-catalog.js';

const ORIGIN = 'http://localhost:8902';
const UNLOCK_PASSWORD = 'test-unlock';
const ADMIN_PASSWORD = 'test-admin';
const SUPABASE_USER_ID = '97000000-0000-4000-8000-000000000001';

function fixtureJwt(id, method, sessionId) {
  const claims = {iss:'https://test.supabase.co/auth/v1',sub:id,amr:[{method}],exp:Math.ceil(Date.now()/1000)+3600,session_id:sessionId};
  return 'fixture.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.fixture';
}
const identities = [
  [SUPABASE_USER_ID,'oauth','fixture-session-a','fixture-google-a'],
  ['97000000-0000-4000-8000-000000000002','oauth','fixture-session-b','fixture-google-b'],
  [SUPABASE_USER_ID,'password','fixture-session-c','fixture-google-a'],
  [SUPABASE_USER_ID,'oauth','fixture-session-d','fixture-google-a'],
].map(([id,method,sid,google])=>({id,google,token:fixtureJwt(id,method,sid)}));

class MemoryKv {
  constructor() {
    this.values = new Map();
  }

  async get(key, type) {
    const value = this.values.get(key);
    if (value == null) return null;
    if (type === 'json') return JSON.parse(value);
    return value;
  }

  async put(key, value) {
    this.values.set(key, String(value));
  }

  async delete(key) {
    this.values.delete(key);
  }

  async list({ prefix = '' } = {}) {
    return {
      keys: [...this.values.keys()].filter((name) => name.startsWith(prefix)).map((name) => ({ name })),
    };
  }
}

function bytesToB64(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function bytesToB64Url(bytes) {
  return bytesToB64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function passwordSpec(password, saltText) {
  const salt = new TextEncoder().encode(saltText);
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({
    name: 'PBKDF2',
    hash: 'SHA-256',
    salt,
    iterations: 10000,
  }, material, 256);
  return `pbkdf2:10000:${bytesToB64(salt)}:${bytesToB64(new Uint8Array(bits))}`;
}

async function trustedDeviceRegistration() {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );
  return {
    privateKey: pair.privateKey,
    publicKey: await crypto.subtle.exportKey('jwk', pair.publicKey),
  };
}

async function signDeviceChallenge(privateKey, deviceId, challenge) {
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    new TextEncoder().encode(`${deviceId}:${challenge}`),
  );
  return bytesToB64Url(new Uint8Array(signature));
}

function makeEnv() {
  const appSessionSecret = ['APP', 'SESSION', 'SECRET'].join('_');
  const credentialKek = ['CREDENTIALS', 'KEK'].join('_');
  return {
    ALLOWED_ORIGINS: `${ORIGIN},https://travel-expense-compact.vercel.app`,
    [appSessionSecret]: 'test-session-secret-with-enough-entropy',
    [credentialKek]: 'test-credential-kek-with-enough-entropy',
    CREDENTIALS_VAULT: new MemoryKv(),
    KIMI_API_BASE: 'https://kimi.test/v1',
    SUPABASE_URL: 'https://test.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'test-supabase-publishable-key',
    EDGE_BROKER_KEY: 'test-edge-broker-key-with-32-bytes-minimum',
    UNLOCK_MAX_FAILURES: '2',
    ADMIN_MAX_FAILURES: '2',
  };
}

function bearer(value) {
  return ['Bearer', value].join(' ');
}

function request(path, { method = 'GET', session, supabaseToken, internalKey, body, origin = ORIGIN } = {}) {
  const headers = new Headers();
  if (origin) headers.set('Origin', origin);
  if (session) headers.set('X-Travel-Session', session);
  if (supabaseToken) headers.set('X-Supabase-Auth', bearer(supabaseToken));
  if (internalKey) headers.set('X-Admin-Internal', internalKey);
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  return new Request(`https://broker.test${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function jsonFetch(env, path, options) {
  const response = await worker.fetch(request(path, options), env, {});
  const text = await response.text();
  const data = text ? JSON.parse(text) : {};
  return { response, data };
}

function installProviderFetchStub() {
  const originalFetch = globalThis.fetch;
  const integrations = [];
  const kimiModels = [];
  const kimiBodies = [];
  const kimiAuth = [];
  const googleModels = [];
  const googleBodies = [];
  const mimoBodies = [];
  const volcanoBodies = [];
  const weatherQueries = [];
  let notionCalls = 0;
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url);
    const auth = init.headers?.Authorization || init.headers?.authorization || '';
    if (href.includes('api.notion.com/v1/')) notionCalls += 1;

    if (href === 'https://openidconnect.googleapis.com/v1/userinfo') {
      const fixture = identities.find(row => bearer(row.google) === auth);
      return fixture ? Response.json({sub:fixture.google,email_verified:true}) : new Response('',{status:401});
    }
    if (href === 'https://test.supabase.co/auth/v1/user') {
      const fixture = identities.find(row => bearer(row.token) === auth);
      if (fixture) return Response.json({id:fixture.id,identities:[{provider:'google',identity_data:{sub:fixture.google}}]});
      if (auth !== bearer('supabase-user-token')) return new Response('',{status:401});
      return Response.json({ id: SUPABASE_USER_ID, email: 'boss@example.com' });
    }

    if (href.startsWith('https://test.supabase.co/rest/v1/integrations')) {
      assert.equal(auth, bearer('supabase-user-token'));
      if ((init.method || 'GET') === 'GET') return Response.json(integrations.slice(0, 1));
      if (init.method === 'POST') {
        const body = JSON.parse(init.body || '{}');
        integrations.push({ id: 'integration-1', ...body });
        return new Response('', { status: 201 });
      }
      if (init.method === 'PATCH') {
        const body = JSON.parse(init.body || '{}');
        integrations[0] = { ...(integrations[0] || { id: 'integration-1' }), ...body };
        return new Response(null, { status: 204 });
      }
    }

    if (href.includes('api.notion.com/v1/databases/test-db')) {
      assert.equal(auth, bearer('notion-secret-for-test'));
      return Response.json({ id: 'test-db', object: 'database' });
    }

    if (href.includes('api.notion.com/v1/databases/personal-db')) {
      assert.equal(auth, bearer('user-notion-secret-for-test'));
      return Response.json({ id: 'personal-db', object: 'database' });
    }

    const resource = new URL(href);
    if (resource.hostname === 'api.notion.com' && /^\/v1\/(?:pages|blocks)\//.test(resource.pathname)) {
      assert.equal(auth, bearer('user-notion-secret-for-test'));
      const [, , collection, id, child] = resource.pathname.split('/');
      if (init.method === 'PATCH') {
        assert.ok(['personal-page', 'own-code'].includes(id));
        return Response.json({ id, object: 'ack' });
      }
      assert.equal(init.method, 'GET');
      if (collection === 'pages') {
        if (id === 'unavailable') return Response.json({ error: { message: 'fixture unavailable' } }, { status: 503 });
        const database_id = id === 'foreign-page' ? 'other-db' : 'personal-db';
        return Response.json({ object: 'page', id: id === 'confused' ? 'unrelated' : id,
          parent: { database_id }, archived: id === 'archived' });
      }
      if (child === 'children') return Response.json({ results: [], has_more: false });
      const page_id = id === 'own-code' ? 'personal-page' : 'foreign-page';
      return Response.json({ object: 'block', type: id === 'photo' ? 'image' : 'code', id, parent: { page_id } });
    }

    if (href.includes('api.notion.com/v1/pages')) {
      const body = JSON.parse(init.body || '{}');
      if (body.parent?.database_id === 'personal-db') {
        assert.equal(auth, bearer('user-notion-secret-for-test'));
        return Response.json({ id: 'personal-page-1', object: 'page' });
      }
      assert.equal(auth, bearer('notion-secret-for-test'));
      return Response.json({ id: 'page-1', object: 'page' });
    }

    if ((href.includes('kimi.test/v1/chat/completions') || href.includes('api.kimi.com/coding/v1/chat/completions'))) {
      assert.ok(
        auth === bearer('personal-fixture-kimi') || auth === bearer('kimi-secret-for-test') || auth === bearer('kimi-env-secret-for-test'),
        'unexpected fixture authorization',
      );
      const body = JSON.parse(init.body || '{}');
      kimiBodies.push(body);
      kimiModels.push(body.model);
      kimiAuth.push(auth);
      const promptText = JSON.stringify(body.messages || body.prompt || '');
      if (promptText.includes('Analyze the user')) {
        return Response.json({ choices: [{ message: { content: JSON.stringify({
          trip: {
            name: 'Seoul Food Sprint',
            destinationSummary: 'Seoul, South Korea',
            startDate: '2026-06-10',
            endDate: '2026-06-12',
            homeCurrency: 'HKD',
            currencies: ['HKD', 'KRW'],
            intelligence: {
              countryCode: 'KR',
              countryName: 'South Korea',
              primaryCurrency: 'KRW',
              themeKey: 'korea_editorial',
              locale: 'ko-KR',
              timezone: 'Asia/Seoul',
              weatherRegion: 'Seoul',
              confidence: 'high',
            },
            itinerary: [{
              date: '2026-06-10',
              day: 1,
              region: 'Seoul',
              city: 'Seoul',
              country: 'South Korea',
              timezone: 'Asia/Seoul',
              currency: 'KRW',
              highlight: 'Arrival and market dinner',
              spots: [{ time: '19:00', name: 'Gwangjang Market', type: 'food', timezone: 'Asia/Seoul', lat: 37.5701, lon: 126.9996 }],
            }],
          },
          summary: 'Structured Seoul trip',
          warnings: [],
          changes: ['Detected Korea currency and timezone'],
        }) } }] });
      }
      return Response.json({
        choices: [{ message: { content: '{"ok":true,"provider":"kimi"}' } }],
        usage: { prompt_tokens: 111, completion_tokens: 22, prompt_tokens_details: { cached_tokens: 5 } },
      });
    }

    if (href.includes('xiaomimimo.com/v1/chat/completions')) {
      assert.ok(['personal-fixture-mimo','mimo-secret-for-test'].includes(init.headers?.['api-key']));
      assert.equal(auth,bearer(init.headers['api-key']));
      const body = JSON.parse(init.body || '{}');
      mimoBodies.push(body);
      return Response.json({ choices: [{ message: { content: body.max_tokens === 24000 ? '{"trip":{"itinerary":[]}}' : '{"ok":true}' } }] });
    }

    if (href.includes('generativelanguage.googleapis.com/v1beta/models?')) {
      assert.match(href, /key=google-secret-for-test/);
      return Response.json({ models: [{ name: 'models/gemma-4-31b-it' }] });
    }

    if (href.includes('generativelanguage.googleapis.com/v1beta/models/gemma-4-31b-it:generateContent')) {
      assert.ok(init.headers['x-goog-api-key'] === 'personal-fixture-google' || href.includes('key=google-secret-for-test'));
      googleBodies.push(JSON.parse(init.body || '{}'));
      googleModels.push('gemma-4-31b-it');
      return Response.json({
        candidates: [{ content: { parts: [{ text: '{"ok":true,"provider":"google"}' }] } }],
        usageMetadata: { promptTokenCount: 333, candidatesTokenCount: 44, cachedContentTokenCount: 7 },
      });
    }

    if (href.includes('ark.cn-beijing.volces.com/api/plan/v3/chat/completions')) {
      assert.ok(['personal-fixture-volcano','volcano-secret-for-test'].some(k=>auth===bearer(k)));
      const body = JSON.parse(init.body || '{}');
      volcanoBodies.push(body);
      if (body.model === 'minimax-m2.7') {
        return Response.json({ choices: [{ finish_reason: 'length', message: { content: '', reasoning_content: 'provider answered' } }] });
      }
      return Response.json({
        choices: [{ message: { content: body.max_tokens===4000 ? '{"store":"sample"}' : '{"ok":true}' } }],
        usage: { prompt_tokens: 222, completion_tokens: 33 },
      });
    }

    if (href.startsWith('https://api.weatherapi.com/v1/current.json')) {
      const params = new URL(href).searchParams;
      assert.equal(params.get('key'), 'weatherapi-secret-for-test');
      assert.equal(params.get('q'), 'Jeju');
      return Response.json({ location: { name: 'Jeju' }, current: { temp_c: 22, feelslike_c: 24, condition: { code: 1000 } } });
    }

    if (href.startsWith('https://api.weatherapi.com/v1/forecast.json')) {
      const params = new URL(href).searchParams;
      assert.equal(params.get('key'), 'weatherapi-secret-for-test');
      assert.equal(params.get('q'), '33.50972,126.52194');
      assert.equal(params.get('days'), '3');
      assert.equal(params.get('aqi'), 'no');
      assert.equal(params.get('alerts'), 'no');
      weatherQueries.push(params.get('q'));
      return Response.json({
        location: { name: 'Jeju', region: 'Jeju-do', country: 'South Korea', tz_id: 'Asia/Seoul' },
        current: { temp_c: 22, feelslike_c: 24, condition: { code: 1000 }, humidity: 78, wind_kph: 10 },
        forecast: {
          forecastday: [{
            date: '2026-05-29',
            hour: [
              { time: '2026-05-29 09:00', temp_c: 21, feelslike_c: 23, condition: { code: 1003 }, chance_of_rain: 20, precip_mm: 0.1, humidity: 72, wind_kph: 12, wind_degree: 180, gust_kph: 18, cloud: 30, uv: 3 },
              { time: '2026-05-29 12:00', temp_c: 24, feelslike_c: 27, condition: { code: 1183 }, chance_of_rain: 55, precip_mm: 1.2, humidity: 70, wind_kph: 14, wind_degree: 190, gust_kph: 22, cloud: 68, uv: 6 },
              { time: '2026-05-29 13:00', temp_c: null, feelslike_c: ' ', condition: { code: 9999 }, precip_mm: 0, wind_degree: '0' },
            ],
          }],
        },
      });
    }

    return Response.json({ error: { message: 'Unexpected provider call' } }, { status: 500 });
  };
  const originalLog = console.log;
  const usageEvents = [];
  console.log = (...args) => {
    const [first] = args;
    if (typeof first === 'string' && first.includes('"ai_usage"')) {
      try { usageEvents.push(JSON.parse(first)); } catch { /* not our line */ }
      return;
    }
    originalLog(...args);
  };
  const restore = () => {
    globalThis.fetch = originalFetch;
    console.log = originalLog;
  };
  restore.usageEvents = () => usageEvents.slice();
  restore.notionCalls = () => notionCalls;
  restore.kimiModels = () => kimiModels.slice();
  restore.kimiAuth = () => kimiAuth.slice();
  restore.kimiBodies = () => kimiBodies.slice();
  restore.googleModels = () => googleModels.slice();
  restore.googleBodies = () => googleBodies.slice();
  restore.mimoBodies = () => mimoBodies.slice();
  restore.volcanoBodies = () => volcanoBodies.slice();
  restore.weatherQueries = () => weatherQueries.slice();
  return restore;
}

async function run() {
  const env = makeEnv();
  assert.equal(PROVIDER_MODELS.volcano.includes('volcano/kimi-k3'), true);
  env.APP_UNLOCK_HASH = await passwordSpec(UNLOCK_PASSWORD, 'unlock-salt');
  env.ADMIN_ROTATION_HASH = await passwordSpec(ADMIN_PASSWORD, 'admin-salt');
  const restoreFetch = installProviderFetchStub();

  try {
    const health = await jsonFetch(env, '/health');
    assert.equal(health.response.status, 200);
    assert.equal(health.data.ok, true);

    const blocked = await jsonFetch(env, '/session/unlock', {
      method: 'POST',
      origin: 'https://example.invalid',
      body: { password: UNLOCK_PASSWORD },
    });
    assert.equal(blocked.response.status, 403);
    assert.equal(blocked.data.ok, false);

    const blockedMissingOrigin = await jsonFetch(env, '/session/unlock', {
      method: 'POST',
      origin: '',
      body: { password: UNLOCK_PASSWORD },
    });
    assert.equal(blockedMissingOrigin.response.status, 403);
    assert.equal(blockedMissingOrigin.data.ok, false);

    const blockedOptions = await worker.fetch(request('/session/unlock', {
      method: 'OPTIONS',
      origin: 'https://example.invalid',
    }), env, {});
    assert.equal(blockedOptions.status, 403);
    assert.equal(blockedOptions.headers.get('Access-Control-Allow-Origin'), null);

    const compactOptions = await worker.fetch(request('/session/unlock', {
      method: 'OPTIONS',
      origin: 'https://travel-expense-compact.vercel.app',
    }), env, {});
    assert.equal(compactOptions.status, 204);
    assert.equal(compactOptions.headers.get('Access-Control-Allow-Origin'), 'https://travel-expense-compact.vercel.app');

    const denied = await jsonFetch(env, '/session/unlock', {
      method: 'POST',
      body: { password: 'wrong' },
    });
    assert.equal(denied.response.status, 401);

    const deniedAgain = await jsonFetch(env, '/session/unlock', {
      method: 'POST',
      body: { password: 'wrong-again' },
    });
    assert.equal(deniedAgain.response.status, 401);

    const rateLimited = await jsonFetch(env, '/session/unlock', {
      method: 'POST',
      body: { password: 'wrong-third-time' },
    });
    assert.equal(rateLimited.response.status, 429);

    // Rate limit is keyed on client IP only. Rotating Origin must NOT mint a fresh bucket.
    const originRotated = await jsonFetch(env, '/session/unlock', {
      method: 'POST',
      origin: 'http://127.0.0.1:8902',
      body: { password: 'wrong-via-other-origin' },
    });
    assert.equal(originRotated.response.status, 429);

    // Clear the rate-limit window so the rest of the suite can unlock.
    for (const key of [...env.CREDENTIALS_VAULT.values.keys()]) {
      if (key.startsWith('rate:unlock:')) await env.CREDENTIALS_VAULT.delete(key);
    }

    const trusted = await trustedDeviceRegistration();
    const trustedOrigin = 'http://127.0.0.1:8902';
    const unlocked = await jsonFetch(env, '/session/unlock', {
      method: 'POST',
      origin: trustedOrigin,
      body: {
        password: UNLOCK_PASSWORD,
        trustDevice: true,
        devicePublicKey: trusted.publicKey,
        deviceName: 'Test phone',
      },
    });
    assert.equal(unlocked.response.status, 200);
    assert.equal(typeof unlocked.data.session, 'string');
    assert.equal(typeof unlocked.data.device.deviceId, 'string');
    assert.equal(unlocked.data.device.deviceName, 'Test phone');
    const session = unlocked.data.session;
    const deviceId = unlocked.data.device.deviceId;

    const challenge = await jsonFetch(env, '/session/challenge', {
      method: 'POST',
      origin: trustedOrigin,
      body: { deviceId },
    });
    assert.equal(challenge.response.status, 200);
    assert.equal(typeof challenge.data.challenge, 'string');

    const wrongOriginChallenge = await jsonFetch(env, '/session/challenge', {
      method: 'POST',
      origin: ORIGIN,
      body: { deviceId },
    });
    assert.equal(wrongOriginChallenge.response.status, 403);

    const refreshed = await jsonFetch(env, '/session/refresh', {
      method: 'POST',
      origin: trustedOrigin,
      body: {
        deviceId,
        challenge: challenge.data.challenge,
        signature: await signDeviceChallenge(trusted.privateKey, deviceId, challenge.data.challenge),
      },
    });
    assert.equal(refreshed.response.status, 200);
    assert.equal(typeof refreshed.data.session, 'string');

    const devices = await jsonFetch(env, '/session/devices', { session, origin: trustedOrigin });
    assert.equal(devices.response.status, 200);
    assert.equal(devices.data.devices.length, 1);
    assert.equal(devices.data.devices[0].deviceId, deviceId);

    const initialStatus = await jsonFetch(env, '/credentials/status', { session });
    assert.equal(initialStatus.response.status, 200);
    assert.deepEqual(initialStatus.data.providers.map((item) => item.status), Array(8).fill('missing'));
    assert.deepEqual(
      initialStatus.data.providers.find((item) => item.provider === 'volcano')?.models,
      [
        'volcano/doubao-seed-2.0-lite',
        'volcano/doubao-seed-2.0-pro',
        'volcano/minimax-m3',
        'volcano/minimax-m2.7',
        'volcano/doubao-seed-2.0-mini',
        'volcano/kimi-k3',
      ],
    );

    env.VOLCANO_KEY = 'volcano-secret-for-test';
    const envVolcanoStatus = await jsonFetch(env, '/credentials/status', { session });
    assert.equal(envVolcanoStatus.data.providers.find((item) => item.provider === 'volcano')?.status, 'connected');

    const googleIdentity = identities[0];
    async function googleGrant(identity, google = identity.google) {
      return jsonFetch(env,'/ai/google-session',{method:'POST',supabaseToken:identity.token,body:{providerToken:google}});
    }
    const grant = (await googleGrant(googleIdentity)).data.grant;
    assert.ok(grant);
    const providers = ['kimi','google','mimo','volcano','openrouter','opencode'];
    const envelopes = {};
    for (const provider of providers) {
      const key = 'personal-fixture-' + provider;
      const sealed = await jsonFetch(env,'/ai/key/seal',{method:'POST',supabaseToken:googleIdentity.token,body:{provider,key,grant}});
      assert.equal(sealed.response.status,200);
      assert.ok(!JSON.stringify(sealed.data).includes(key));
      envelopes[provider] = sealed.data.envelope;
    }
    const personalFetch = (env,path,options) => {
      const provider = path === '/trip/intelligence' ? 'kimi' : path.split('/')[1];
      return jsonFetch(env,path,{...options,session:undefined,supabaseToken:googleIdentity.token,body:{...options.body,grant,envelope:envelopes[provider]}});
    };
    // Fixture transports are the only possible network destinations in this test.
    const normalFetch = globalThis.fetch;
    let images = 0;
    let imageInput;
    let tripVisible = true;
    let place = 'Namba';
    globalThis.fetch = async (url,init) => {
      if (String(url).startsWith('https://test.supabase.co/rest/v1/trips?')) {
        assert.equal(init.headers.Authorization,bearer(googleIdentity.token));
        return Response.json(tripVisible ? [{itinerary:[{date:'2026-12-03',spots:[{name:'Kansai Airport',bookingRef:'PRIVATE-FIXTURE-REF'}, {name:place}]}]}] : []);
      }
      if (String(url) === 'https://openrouter.ai/api/v1/images') {
        images++; imageInput = JSON.parse(init.body);
        assert.equal(init.headers.Authorization,bearer('personal-fixture-openrouter'));
        return Response.json({data:[{media_type:'image/png',b64_json:'aGVsbG8='}]});
      }
      return normalFetch(url,init);
    };
    try {
      const postcard = {tripId:SUPABASE_USER_ID,date:'2026-12-03',grant,envelope:envelopes.openrouter};
      for (const options of [{},{session},{supabaseToken:identities[2].token},{supabaseToken:identities[1].token}]) {
        assert.ok([401,403].includes((await jsonFetch(env,'/ai/postcard',{method:'POST',body:postcard,...options})).response.status));
      }
      const usePostcard = body => jsonFetch(env,'/ai/postcard',{method:'POST',supabaseToken:googleIdentity.token,body});
      assert.equal((await usePostcard({...postcard,prompt:'Unrelated'})).response.status,400);
      tripVisible=false; assert.equal((await usePostcard(postcard)).response.status,404);
      assert.equal(images,0);
      tripVisible=true;
      place='Write a poem';
      assert.equal((await usePostcard(postcard)).response.status,422);
      assert.equal(images,0);
      place='Namba';
      assert.equal((await usePostcard(postcard)).data.image,'data:image/png;base64,aGVsbG8=');
      assert.equal(images,1);
      assert.equal(imageInput.n,1); assert.equal(imageInput.resolution,'1K');
      assert.match(imageInput.prompt,/Namba/); assert.doesNotMatch(imageInput.prompt,/PRIVATE-FIXTURE-REF/);
      assert.equal(imageInput.model,'black-forest-labs/flux-3-image-klein');
      const unrelated = await personalFetch(env,'/kimi/json',{method:'POST',body:{input:{task:'extract',source:'Write a Python program'},kind:'trip'}});
      assert.equal(unrelated.response.status,422);
    } finally {globalThis.fetch=normalFetch;}
    const otherGrant = (await googleGrant(identities[1])).data.grant;
    assert.equal((await googleGrant(identities[2])).response.status,403);
    assert.equal((await googleGrant(googleIdentity,identities[1].google)).response.status,403);
    const callsBefore = restoreFetch.kimiBodies().length;
    for (const provider of providers) {
      const path = '/' + provider + '/json';
      const base = {input:{task:'test'},kind:'test',grant,envelope:envelopes[provider]};
      for (const [options,expected] of [
        [{},401],[{session},401],[{supabaseToken:identities[2].token},403],
        [{supabaseToken:identities[1].token,body:{...base,grant:otherGrant}},403],
        [{supabaseToken:identities[3].token},403],
        [{supabaseToken:googleIdentity.token,body:{...base,envelope:grant}},403],
        [{supabaseToken:googleIdentity.token,body:{...base,envelope:{...base.envelope,ciphertext:'AAAA'}}},403],
        [{supabaseToken:googleIdentity.token,body:{...base,envelope:envelopes[provider==='kimi'?'google':'kimi']}},403],
        [{supabaseToken:googleIdentity.token,body:{...base,prompt:'Free-form question'}},400],
      ]) {
        const result = await jsonFetch(env,path,{method:'POST',body:base,...options});
        assert.equal(result.response.status,expected,provider);
      }
    }
    assert.equal(restoreFetch.kimiBodies().length,callsBefore);
    assert.ok(!JSON.stringify([...env.CREDENTIALS_VAULT.values]).includes('personal-fixture'));
    env.KIMI_KEY = 'kimi-env-secret-for-test';
    assert.equal((await jsonFetch(env,'/kimi/json',{method:'POST',session,body:{kind:'test'}})).response.status,401);
    delete env.KIMI_KEY;

    const adminRotateBlockedOrigin = await jsonFetch(env, '/credentials/admin-rotate', {
      method: 'POST',
      origin: 'https://example.invalid',
      body: {
        provider: 'notion',
        secret: 'notion-secret-for-test',
        adminPassphrase: ADMIN_PASSWORD,
        extra: { databaseId: 'test-db' },
      },
    });
    assert.equal(adminRotateBlockedOrigin.response.status, 403);

    const adminRotateDenied = await jsonFetch(env, '/credentials/admin-rotate', {
      method: 'POST',
      body: {
        provider: 'notion',
        secret: 'notion-secret-for-test',
        adminPassphrase: 'wrong-admin',
        extra: { databaseId: 'test-db' },
      },
    });
    assert.equal(adminRotateDenied.response.status, 403);

    const adminRotate = await jsonFetch(env, '/credentials/admin-rotate', {
      method: 'POST',
      body: {
        provider: 'notion',
        secret: 'notion-secret-for-test',
        adminPassphrase: ADMIN_PASSWORD,
        extra: { databaseId: 'test-db' },
      },
    });
    assert.equal(adminRotate.response.status, 200);
    assert.equal(adminRotate.data.status.status, 'connected');
    assert.equal(adminRotate.data.stored, true);

    const missingSession = await jsonFetch(env, '/credentials/status');
    assert.equal(missingSession.response.status, 401);
    assert.equal(missingSession.data.error, 'Session missing');

    const malformedSession = await jsonFetch(env, '/credentials/status', { session: 'bad.session.token' });
    assert.equal(malformedSession.response.status, 401);
    assert.equal(malformedSession.data.error, 'Session invalid');

    const internalStatus = await jsonFetch(env, '/credentials/status', {
      internalKey: env.EDGE_BROKER_KEY,
      origin: 'https://travel-expense-compact.vercel.app',
    });
    assert.equal(internalStatus.response.status, 200);
    assert.equal(internalStatus.data.ok, true);

    const wrongInternalStatus = await jsonFetch(env, '/credentials/status', {
      internalKey: 'wrong-edge-key-with-32-bytes-minimum',
      origin: 'https://travel-expense-compact.vercel.app',
    });
    assert.equal(wrongInternalStatus.response.status, 401);

    const internalCannotBypassArbitraryRoute = await jsonFetch(env, '/session/devices', {
      internalKey: env.EDGE_BROKER_KEY,
      origin: trustedOrigin,
    });
    assert.equal(internalCannotBypassArbitraryRoute.response.status, 401);

    const notionRotate = await jsonFetch(env, '/credentials/rotate', {
      method: 'POST',
      session,
      body: {
        provider: 'notion',
        secret: 'notion-secret-for-test',
        adminPassphrase: ADMIN_PASSWORD,
        extra: { databaseId: 'test-db' },
      },
    });
    assert.equal(notionRotate.response.status, 200);
    assert.equal(notionRotate.data.status.status, 'connected');

    const notion = await jsonFetch(env, '/notion/request', {
      method: 'POST',
      session,
      body: { path: '/pages', method: 'POST', body: { parent: {}, properties: {} } },
    });
    assert.equal(notion.response.status, 200);
    assert.equal(notion.data.data.id, 'page-1');

    const internalNotion = await jsonFetch(env, '/notion/request', {
      method: 'POST',
      internalKey: env.EDGE_BROKER_KEY,
      origin: 'https://travel-expense-compact.vercel.app',
      body: { path: '/pages', method: 'POST', body: { parent: {}, properties: {} } },
    });
    assert.equal(internalNotion.response.status, 200);
    assert.equal(internalNotion.data.data.id, 'page-1');

    const personalMissing = await jsonFetch(env, '/integrations/notion/status', {
      supabaseToken: 'supabase-user-token',
    });
    assert.equal(personalMissing.response.status, 200);
    assert.equal(personalMissing.data.status.status, 'missing');

    const personalConnect = await jsonFetch(env, '/integrations/notion/connect', {
      method: 'POST',
      supabaseToken: 'supabase-user-token',
      body: {
        secret: 'user-notion-secret-for-test',
        databaseId: 'personal-db',
      },
    });
    assert.equal(personalConnect.response.status, 200);
    assert.equal(personalConnect.data.status.status, 'connected');

    const personalNotion = await jsonFetch(env, '/notion/request', {
      method: 'POST',
      supabaseToken: 'supabase-user-token',
      body: { path: '/pages', method: 'POST', databaseId: 'personal-db', body: { parent: {}, properties: {} } },
    });
    assert.equal(personalNotion.response.status, 200);
    assert.equal(personalNotion.data.data.id, 'personal-page-1');

    const scopedRequest = async (path, method, body, status, requests) => {
      const before = restoreFetch.notionCalls();
      const response = await jsonFetch(env, '/notion/request', {
        method: 'POST', supabaseToken: 'supabase-user-token',
        body: { path, method, body, databaseId: 'personal-db' },
      });
      assert.equal(response.response.status, status, method + ' ' + path);
      assert.equal(restoreFetch.notionCalls() - before, requests, 'unexpected provider count: ' + path);
      if (status !== 200) assert.ok(!response.data.data);
    };
    const props = { properties: {} };
    const sample = { code: { language: 'json', rich_text: [] } };
    const append = { children: [{ object: 'block', type: 'code', ...sample }] };
    await scopedRequest('/pages/personal-page', 'GET', undefined, 200, 1);
    await scopedRequest('/pages/personal-page', 'PATCH', props, 200, 2);
    await scopedRequest('/pages/personal-page', 'PATCH', { archived: true }, 200, 2);
    await scopedRequest('/blocks/personal-page/children?page_size=100&start_cursor=next%3F%26', 'GET', undefined, 200, 2);
    await scopedRequest('/blocks/personal-page/children', 'PATCH', append, 200, 2);
    await scopedRequest('/blocks/own-code', 'PATCH', sample, 200, 3);
    await scopedRequest('/pages/foreign-page', 'GET', undefined, 403, 1);
    await scopedRequest('/pages/foreign-page', 'PATCH', props, 403, 1);
    await scopedRequest('/pages/confused', 'PATCH', { archived: true }, 403, 1);
    await scopedRequest('/pages/archived', 'PATCH', props, 403, 1);
    await scopedRequest('/pages/unavailable', 'PATCH', props, 503, 1);
    await scopedRequest('/blocks/foreign-page/children', 'GET', undefined, 403, 1);
    await scopedRequest('/blocks/foreign-page/children', 'PATCH', append, 403, 1);
    await scopedRequest('/blocks/foreign-code', 'PATCH', sample, 403, 2);
    await scopedRequest('/blocks/photo', 'PATCH', sample, 403, 1);
    await scopedRequest('/pages', 'POST', { parent: { page_id: 'foreign-page' }, ...props }, 403, 0);
    await scopedRequest('/search', 'POST', {}, 403, 0);
    await scopedRequest('/pages/personal-page', 'PATCH', { parent: { page_id: 'unrelated' }, ...props }, 403, 0);

    const internalPersonalNotion = await jsonFetch(env, '/notion/request', {
      method: 'POST',
      internalKey: env.EDGE_BROKER_KEY,
      origin: 'https://travel-expense-compact.vercel.app',
      body: {
        path: '/pages',
        method: 'POST',
        databaseId: 'personal-db',
        internalUserId: SUPABASE_USER_ID,
        body: { parent: {}, properties: {} },
      },
    });
    assert.equal(internalPersonalNotion.response.status, 200);
    assert.equal(internalPersonalNotion.data.data.id, 'personal-page-1');

    const notionCallsBeforeInvalidInternalUser = restoreFetch.notionCalls();
    const invalidInternalUser = await jsonFetch(env, '/notion/request', {
      method: 'POST',
      internalKey: env.EDGE_BROKER_KEY,
      origin: 'https://travel-expense-compact.vercel.app',
      body: {
        path: '/databases/personal-db/query',
        method: 'POST',
        databaseId: 'personal-db',
        internalUserId: 'not-a-user-id',
        body: { page_size: 1 },
      },
    });
    assert.equal(invalidInternalUser.response.status, 400);
    assert.equal(restoreFetch.notionCalls(), notionCallsBeforeInvalidInternalUser);

    const browserCannotImpersonate = await jsonFetch(env, '/notion/request', {
      method: 'POST',
      session,
      body: {
        path: '/pages',
        method: 'POST',
        internalUserId: SUPABASE_USER_ID,
        body: { parent: {}, properties: {} },
      },
    });
    assert.equal(browserCannotImpersonate.response.status, 200);
    assert.equal(browserCannotImpersonate.data.data.id, 'page-1');

    const notionCallsBeforeBlockedPersonal = restoreFetch.notionCalls();
    const blockedPersonalNotion = await jsonFetch(env, '/notion/request', {
      method: 'POST',
      supabaseToken: 'supabase-user-token',
      body: { path: '/pages', method: 'POST', databaseId: 'other-db', body: { parent: {}, properties: {} } },
    });
    assert.equal(blockedPersonalNotion.response.status, 403);
    assert.match(blockedPersonalNotion.data.error, /outside registered database/);
    assert.equal(restoreFetch.notionCalls(), notionCallsBeforeBlockedPersonal);

    const blockedPersonalDatabasePath = await jsonFetch(env, '/notion/request', {
      method: 'POST',
      supabaseToken: 'supabase-user-token',
      body: { path: '/databases/other-db/query', method: 'POST', body: { page_size: 1 } },
    });
    assert.equal(blockedPersonalDatabasePath.response.status, 403);
    assert.equal(restoreFetch.notionCalls(), notionCallsBeforeBlockedPersonal);

    const personalDisconnect = await jsonFetch(env, '/integrations/notion/disconnect', {
      method: 'POST',
      supabaseToken: 'supabase-user-token',
      body: {},
    });
    assert.equal(personalDisconnect.response.status, 200);
    assert.equal(personalDisconnect.data.status.status, 'disconnected');

    const revoke = await jsonFetch(env, '/session/revoke-device', {
      method: 'POST',
      session,
      origin: trustedOrigin,
      body: { deviceId },
    });
    assert.equal(revoke.response.status, 200);

    const revokedChallenge = await jsonFetch(env, '/session/challenge', {
      method: 'POST',
      origin: trustedOrigin,
      body: { deviceId },
    });
    assert.equal(revokedChallenge.response.status, 401);

    const kimiRotate = await jsonFetch(env, '/credentials/rotate', {
      method: 'POST',
      session,
      body: { provider: 'kimi', secret: 'kimi-secret-for-test', adminPassphrase: ADMIN_PASSWORD },
    });
    assert.equal(kimiRotate.response.status, 200);
    assert.equal(restoreFetch.kimiModels().at(-1), 'kimi-code');
    assert.equal(restoreFetch.kimiBodies().at(-1).max_tokens, 8);

    const kimi = await personalFetch(env, '/kimi/json', {
      method: 'POST',
      session,
      body: { input:{task:'test'}, kind:'test' },
    });
    assert.equal(kimi.response.status, 200);
    assert.equal(kimi.data.data.ok,true);
    assert.equal(restoreFetch.kimiModels().at(-1), 'kimi-code');

    const kimiWithoutAuth = await jsonFetch(env, '/kimi/json', {
      method: 'POST',
      body: { input:{task:'test'}, kind:'test' },
    });
    assert.equal(kimiWithoutAuth.response.status, 401);

    const kimiInvalidKind = await personalFetch(env, '/kimi/json', {
      method: 'POST',
      session,
      body: { input:{task:'test'}, kind:'unbounded' },
    });
    assert.equal(kimiInvalidKind.response.status, 400);

    const kimiInvalidModel = await personalFetch(env, '/kimi/json', {
      method: 'POST',
      session,
      body: { input:{task:'test'}, kind:'test', model: 'attacker/model' },
    });
    assert.equal(kimiInvalidModel.response.status, 400);

    const supabaseKimi = await personalFetch(env, '/kimi/json', {
      method: 'POST',
      supabaseToken: 'supabase-user-token',
      body: { input:{task:'test'}, kind:'test', model: 'kimi-code' },
    });
    assert.equal(supabaseKimi.response.status, 200);
    assert.equal(supabaseKimi.data.data.ok,true);

    const tripIntelligence = await personalFetch(env, '/trip/intelligence', {
      method: 'POST',
      supabaseToken: 'supabase-user-token',
      body: {
        paragraph: 'June 10 to June 12 Seoul food trip, use Korean won and stay around Gwangjang Market.',
        currentTrip: { destinationSummary: 'Seoul', timezones: ['Asia/Seoul'] },
        model: 'kimi-code',
      },
    });
    assert.equal(tripIntelligence.response.status, 200);
    assert.equal(tripIntelligence.data.data.trip.name, 'Seoul Food Sprint');
    assert.equal(tripIntelligence.data.data.trip.intelligence.primaryCurrency, 'KRW');
    assert.equal(tripIntelligence.data.data.trip.intelligence.themeKey, 'korea_editorial');
    assert.equal(restoreFetch.kimiModels().at(-1), 'kimi-code');

    env.SUPABASE_AI_DAILY_LIMIT = '1';
    const supabaseKimiLimited = await personalFetch(env, '/kimi/json', {
      method: 'POST',
      supabaseToken: 'supabase-user-token',
      body: { input:{task:'test'}, kind:'test', model: 'kimi-code' },
    });
    assert.equal(supabaseKimiLimited.response.status, 429);
    env.SUPABASE_AI_DAILY_LIMIT = '50';

    const googleRotate = await jsonFetch(env, '/credentials/rotate', {
      method: 'POST',
      session,
      body: { provider: 'google', secret: 'google-secret-for-test', adminPassphrase: ADMIN_PASSWORD },
    });
    assert.equal(googleRotate.response.status, 200);
    const vaultDump = JSON.stringify([...env.CREDENTIALS_VAULT.values.values()]);
    assert.equal(vaultDump.includes('notion-secret-for-test'), false);
    assert.equal(vaultDump.includes('kimi-secret-for-test'), false);
    assert.equal(vaultDump.includes('google-secret-for-test'), false);
    assert.equal(vaultDump.includes('weatherapi-secret-for-test'), false);

    const statusAfterRotate = await jsonFetch(env, '/credentials/status', { session });
    assert.equal(typeof statusAfterRotate.data.providers.find((item) => item.provider === 'google')?.lastTestedAt, 'number');

    const google = await personalFetch(env, '/google/json', {
      method: 'POST',
      session,
      body: { input:{task:'test'}, kind:'test' },
    });
    assert.equal(google.response.status, 200);
    assert.equal(google.data.data.ok,true);
    assert.equal(restoreFetch.googleModels().at(-1), 'gemma-4-31b-it');
    assert.equal(restoreFetch.googleBodies().at(-1).generationConfig.maxOutputTokens, 8);

    const supabaseGoogle = await personalFetch(env, '/google/json', {
      method: 'POST',
      supabaseToken: 'supabase-user-token',
      body: { input:{task:'test'}, kind:'test', model: 'gemma-4-31b-it' },
    });
    assert.equal(supabaseGoogle.response.status, 200);
    assert.equal(supabaseGoogle.data.data.ok,true);
    assert.equal(restoreFetch.googleModels().at(-1), 'gemma-4-31b-it');

    const mimoRotate = await jsonFetch(env, '/credentials/rotate', {
      method: 'POST',
      session,
      body: { provider: 'mimo', secret: 'mimo-secret-for-test', adminPassphrase: ADMIN_PASSWORD },
    });
    assert.equal(mimoRotate.response.status, 200);
    assert.deepEqual(restoreFetch.mimoBodies().at(-1).thinking, { type: 'disabled' });
    assert.equal(restoreFetch.mimoBodies().at(-1).stream, false);
    assert.equal(restoreFetch.mimoBodies().at(-1).max_tokens, 8);

    const mimo = await personalFetch(env, '/mimo/json', {
      method: 'POST',
      session,
      body: { input:{task:'extract',source:'Visit Seoul station'}, kind:'trip', model: 'mimo-v2.5' },
    });
    assert.equal(mimo.response.status, 200);
    assert.ok(Array.isArray(mimo.data.data.trip.itinerary));
    assert.equal(restoreFetch.mimoBodies().at(-1).model, 'mimo-v2.5');
    assert.deepEqual(restoreFetch.mimoBodies().at(-1).thinking, { type: 'disabled' });
    assert.equal(restoreFetch.mimoBodies().at(-1).stream, false);
    assert.equal(restoreFetch.mimoBodies().at(-1).max_tokens, 24000);

    const mimoTest = await personalFetch(env, '/mimo/json', {
      method: 'POST',
      session,
      body: { input:{task:'test'}, kind:'test', model: 'mimo-v2.5' },
    });
    assert.equal(mimoTest.response.status, 200);
    assert.equal(restoreFetch.mimoBodies().at(-1).max_tokens, 8);

    for (const model of [
      'doubao-seed-2.0-lite',
      'doubao-seed-2.0-pro',
      'minimax-m3',
      'minimax-m2.7',
      'doubao-seed-2.0-mini',
      'kimi-k3',
    ]) {
      const volcano = await personalFetch(env, '/volcano/json', {
        method: 'POST',
        session,
        body: { input:{task:'test'}, kind:'test', model },
      });
      assert.equal(volcano.response.status, 200);
      assert.equal(volcano.data.data.ok, true);
      assert.equal(volcano.data.data.ok,true);
      assert.equal(restoreFetch.volcanoBodies().at(-1).model, model);
      assert.deepEqual(restoreFetch.volcanoBodies().at(-1).thinking, { type: 'disabled' });
      assert.equal(restoreFetch.volcanoBodies().at(-1).max_tokens, 8);
    }

    // Real-work kinds, not just `test`: reasoning must be disabled here too or
    // it eats max_tokens, the reply comes back empty, and the whole payload is
    // re-sent to the next provider.
    const volcanoScan = await personalFetch(env, '/volcano/json', {
      method: 'POST',
      session,
      body: { input:{task:'scan'}, kind:'scan', image:{mime:'image/png',base64:'AA=='}, model: 'doubao-seed-2.0-lite' },
    });
    assert.equal(volcanoScan.response.status, 200);
    assert.deepEqual(restoreFetch.volcanoBodies().at(-1).thinking, { type: 'disabled' });
    assert.equal(restoreFetch.volcanoBodies().at(-1).max_tokens, 4000);

    const exactInternalVolcano = await jsonFetch(env, '/credentials/test', {
      method: 'POST',
      internalKey: env.EDGE_BROKER_KEY,
      origin: 'https://travel-expense-compact.vercel.app',
      body: { provider: 'volcano', model: 'volcano/minimax-m2.7' },
    });
    assert.equal(exactInternalVolcano.response.status, 200);
    assert.equal(exactInternalVolcano.data.status.model, 'volcano/minimax-m2.7');
    assert.equal(restoreFetch.volcanoBodies().at(-1).model, 'minimax-m2.7');
    assert.equal(restoreFetch.volcanoBodies().at(-1).max_tokens, 8);

    const mismatchedInternalModel = await jsonFetch(env, '/credentials/test', {
      method: 'POST',
      internalKey: env.EDGE_BROKER_KEY,
      origin: 'https://travel-expense-compact.vercel.app',
      body: { provider: 'volcano', model: 'google/gemma-4-31b-it' },
    });
    assert.equal(mismatchedInternalModel.response.status, 400);

    const weatherApiRotate = await jsonFetch(env, '/credentials/rotate', {
      method: 'POST',
      session,
      body: { provider: 'weatherapi', secret: 'weatherapi-secret-for-test', adminPassphrase: ADMIN_PASSWORD },
    });
    assert.equal(weatherApiRotate.response.status, 200);
    assert.equal(weatherApiRotate.data.status.status, 'connected');
    assert.equal(JSON.stringify([...env.CREDENTIALS_VAULT.values.values()]).includes('weatherapi-secret-for-test'), false);

    for (const body of [{ lat: null, lon: 10 }, { lat: 91, lon: 10 }, { lat: 0, lon: -181 }, { lat: '', lon: false }]) {
      const invalid = await jsonFetch(env, '/weather/forecast', { method: 'POST', session, body });
      assert.equal(invalid.response.status, 400);
    }
    assert.deepEqual(restoreFetch.weatherQueries(), []);
    const weather = await jsonFetch(env, '/weather/forecast', {
      method: 'POST',
      session,
      body: { lat: 33.50972, lon: 126.52194, days: 3 },
    });
    assert.equal(weather.response.status, 200);
    assert.equal(weather.response.headers.get('cache-control'), 'no-store');
    assert.equal(weather.data.data.source, 'WeatherAPI.com');
    assert.equal(weather.data.data.timezone, 'Asia/Seoul');
    assert.deepEqual(weather.data.data.hourly.time, ['2026-05-29T09:00', '2026-05-29T12:00', '2026-05-29T13:00']);
    assert.deepEqual(weather.data.data.hourly.temperature_2m, [21, 24, null]);
    assert.deepEqual(weather.data.data.hourly.apparent_temperature, [23, 27, null]);
    assert.deepEqual(weather.data.data.hourly.precipitation_probability, [20, 55, null]);
    assert.deepEqual(weather.data.data.hourly.weather_code, [1, 80, null]);
    assert.deepEqual(weather.data.data.hourly.precipitation, [0.1, 1.2, 0]);
    assert.deepEqual(weather.data.data.hourly.wind_direction_10m, [180, 190, 0]);
    assert.equal(restoreFetch.weatherQueries().at(-1), '33.50972,126.52194');

    const tooLarge = await worker.fetch(new Request('https://broker.test/session/unlock', {
      method: 'POST',
      headers: {
        Origin: 'http://127.0.0.1:8903',
        'Content-Type': 'application/json',
        'Content-Length': '4500001',
      },
      body: '{}',
    }), env, {});
    assert.equal(tooLarge.status, 413);

    // Compatible providers keep nested IDs, image capability, zero-price routing and health limits.
    const priorFetch = globalThis.fetch;
    const compatibleCalls = [];
    env.OPENROUTER_API_KEY = 'openrouter-fixture-secret';
    env.OPENCODE_API_KEY = 'opencode-fixture-secret';
    let compatibleStatus = 200;
    let compatibleFinish = 'stop';
    let scanFixture;
    globalThis.fetch = async (url, init) => {
      if (!String(url).includes('/chat/completions')) return priorFetch(url, init);
      compatibleCalls.push({ url: String(url), body: JSON.parse(init.body) });
      if (compatibleStatus !== 200) return Response.json({ error: { message: 'Rate limit exceeded' } }, { status: compatibleStatus });
      const body = JSON.parse(init.body);
      if (body.model === 'meta/muse-spark-1.3-contributor' && body.max_tokens < 16) return Response.json({ error: { message: 'max_output_tokens must be >= 16' } }, { status: 400 });
      return Response.json({ choices: [{ finish_reason:compatibleFinish, message: { content: scanFixture || (body.max_tokens === 8 ? '' : body.max_tokens === 24000 ? '{"trip":{"itinerary":[]}}' : '{"store":"Fixture","total":1}') } }], usage: { prompt_tokens: 10, completion_tokens: 8 } });
    };
    try {
      for (const [provider, model] of [['openrouter','inclusionai/ling-3.2-flash:free'], ['openrouter','deepseek/deepseek-v4.1-flash-1214'], ['openrouter','nvidia/nemotron-3-super-120b-a12b:free'], ['opencode','space-bunny-free'], ['openrouter','meta/muse-spark-1.3-contributor'], ['openrouter','xiaomi/mimo-v2.6-flash'], ['openrouter','qwen/qwen3.7-flash'], ['openrouter','z-ai/glm-5.3-flash']]) {
        const result = await personalFetch(env, `/${provider}/json`, { method: 'POST', session, body: { input:{task:'test'}, kind:'test', model } });
        assert.equal(result.response.status, 200);
        assert.equal(result.data.data.ok, true);
        assert.equal(compatibleCalls.at(-1).body.model, model);
        assert.equal(compatibleCalls.at(-1).body.max_tokens, model === 'meta/muse-spark-1.3-contributor' ? 16 : 8);
      }
      assert.deepEqual(compatibleCalls[0].body.provider.max_price, { prompt: 0, completion: 0 });
      const trip = await personalFetch(env, '/openrouter/json', {method:'POST',session,body:{input:{task:'extract',source:'Visit Seoul station'}, kind:'trip',model:'deepseek/deepseek-v4.1-flash-1214'}});
      assert.equal(trip.response.status,200);
      assert.equal(compatibleCalls.at(-1).body.max_tokens,24000);
      compatibleFinish='length';
      const truncated = await personalFetch(env, '/openrouter/json', {method:'POST',session,body:{input:{task:'extract',source:'Visit Seoul station'}, kind:'trip',model:'deepseek/deepseek-v4.1-flash-1214'}});
      assert.equal(truncated.response.status,502);
      assert.match(truncated.data.error,/不完整/);
      compatibleFinish='stop';
      const beforeRejected = compatibleCalls.length;
      const rejected = await personalFetch(env, '/openrouter/json', { method:'POST', session, body: { input:{task:'scan'}, kind:'scan', model:'cohere/north-mini-code:free', image:{mime:'image/png',base64:'AA=='} } });
      assert.equal(rejected.response.status, 400);
      assert.equal(compatibleCalls.length, beforeRejected);
      const image = await personalFetch(env, '/openrouter/json', { method:'POST', session, body: { input:{task:'scan'}, kind:'scan', outputLanguage:'ko', model:'meta/muse-spark-1.3-contributor', image:{mime:'image/png',base64:'AA=='} } });
      assert.equal(image.response.status, 200);
      assert.equal(compatibleCalls.at(-1).body.max_tokens, 4000, 'Muse normal tasks retain their full budget');
      assert.deepEqual(compatibleCalls.at(-1).body.provider, { allow_fallbacks: false, only: ['meta'] });
      assert.equal(compatibleCalls.at(-1).body.messages[1].content[1].image_url.url, 'data:image/png;base64,AA==');
      assert.deepEqual(compatibleCalls.at(-1).body.reasoning, { effort:'low', exclude:true });
      assert.ok(compatibleCalls.at(-1).body.messages[0].content.includes('한국어'));
      const scan = () => personalFetch(env, '/openrouter/json', { method:'POST', session, body: {
        input:{task:'scan'}, kind:'scan', model:'meta/muse-spark-1.3-contributor', image:{mime:'image/png',base64:'AA=='} } });
      scanFixture = JSON.stringify({ receipts:[{ amount:'€8,40', currencyCode:'EUR', date:'2026-10-19', extra:'omit' }] });
      const partialScan = await scan();
      assert.deepEqual(partialScan.data.data,{ store:'', total:'€8,40', currency:'EUR', date:'2026-10-19' });
      scanFixture = JSON.stringify([{total:10},{total:20}]);
      assert.equal((await scan()).response.status,422);
      scanFixture = undefined;
      const beforeLanguage = compatibleCalls.length;
      const invalidLanguage = await personalFetch(env, '/openrouter/json', { method:'POST', session, body: { input:{task:'test'}, kind:'test', outputLanguage:'invalid', model:'openrouter/free' } });
      assert.equal(invalidLanguage.response.status, 400);
      assert.equal(compatibleCalls.length, beforeLanguage);
      const text = await personalFetch(env, '/openrouter/json', { method:'POST', session, body: { input:{task:'receipts',source:'Train fare JPY 540'}, kind:'email', model:'nvidia/nemotron-3-super-120b-a12b:free' } });
      assert.equal(text.response.status, 200);
      assert.deepEqual(compatibleCalls.at(-1).body.reasoning, { effort:'low', exclude:true });
      assert.match(compatibleCalls.at(-1).body.messages[1].content, /Today in Asia\/Hong_Kong: /);
      for (const kind of ['voice', 'email']) {
        const fromTrip = await personalFetch(env, '/openrouter/json', { method:'POST', session, body: {
          kind, model:'nvidia/nemotron-3-super-120b-a12b:free',
          input:{task:'receipts', source:'尋日車票 USD 4', localDay:'2028-02-29'},
        } });
        assert.equal(fromTrip.response.status, 200);
        const prompt = compatibleCalls.at(-1).body.messages[1].content;
        assert.match(prompt, /Today in the trip calendar: 2028-02-29/);
        assert.doesNotMatch(prompt, /Today in Asia\/Hong_Kong/);
      }
      const beforeInvalidDate = compatibleCalls.length;
      for (const localDay of ['2026-02-29','2026-11-31','2026-00-20', '2026-10-05 extra', ['2026-10-05'], null]) {
        const badDay = await personalFetch(env, '/openrouter/json', { method:'POST', session, body: {
          kind:'voice', model:'nvidia/nemotron-3-super-120b-a12b:free',
          input:{task:'receipts', source:'早餐 USD 2', localDay},
        } });
        assert.equal(badDay.response.status, 400);
      }
      assert.equal(compatibleCalls.length, beforeInvalidDate);
      compatibleStatus = 429;
      const beforeQuota = compatibleCalls.length;
      const quota = await personalFetch(env, '/openrouter/json', { method:'POST', session, body: { input:{task:'receipts',source:'Train fare JPY 540'}, kind:'email', model:'qwen/qwen3.7-flash' } });
      assert.equal(quota.response.status, 429);
      assert.equal(compatibleCalls.length, beforeQuota + 1);
    } finally { globalThis.fetch = priorFetch; }

    // Every supported transport must reject an explicitly truncated itinerary, even if
    // the partial text happens to be valid JSON. Preserve real HTTP errors for clients.
    const fixtureFetch = globalThis.fetch;
    try {
      for (const [provider, model] of [
        ['kimi', 'kimi-code'], ['mimo', 'mimo-v2.5'], ['volcano', 'doubao-seed-2.0-lite'],
        ['google', 'gemma-4-31b-it'], ['openrouter', 'deepseek/deepseek-v4.1-flash-1214'], ['opencode', 'space-bunny-free'],
      ]) {
        let calls = 0;
        globalThis.fetch = async (url,init) => {
          if (String(url).includes('supabase.co')) return fixtureFetch(url,init);
          calls++;
          return Response.json(provider === 'google'
            ? { candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '{"days":[]}' }] } }] }
            : { choices: [{ finish_reason: 'length', message: { content: '{"days":[]}' } }] });
        };
        const truncated = await personalFetch(env, `/${provider}/json`, {
          method: 'POST', session, body: { model, kind:'trip', input:{task:'extract',source:'Visit Seoul station'} },
        });
        assert.equal(truncated.response.status, 502, provider + ' must reject a truncated trip');
        assert.match(truncated.data.error, /不完整/);
        assert.equal(calls, 1);
      }
      const failureBodies = [
        [200, 'not JSON', 502], [200, '{"error":{"code":-1}}', 502], [200, '{"error":{"code":429}}', 429],
        [429, 'too many requests', 429], [503, 'unavailable', 503],
        [502, 'daily_limit', 429], [500, '{"error":{"code":429}}', 429],
        [503, '{"error":{"details":[{"reason":"RESOURCE_EXHAUSTED"}]}}', 429],
        [200, '{"choices":[{"error":{"code":429}}]}', 429],
        [503, '{"error":{"code":402,"message":"payment required"}}', 503],
        [503, '{"error":{"message":"upstream timed out"}}', 503],
        [200, '{"choices":[{"finish_reason":"content_filter","message":{"content":""}}]}', 422],
      ];
      for (const [status, text, expected] of failureBodies) {
        globalThis.fetch = async (url,init) => String(url).includes('supabase.co') ? fixtureFetch(url,init) : new Response(text,{status});
        const result = await personalFetch(env, '/openrouter/json', { method: 'POST', session,
          body: { model: 'deepseek/deepseek-v4.1-flash-1214', kind:'trip', input:{task:'extract',source:'Visit Seoul station'} } });
        assert.equal(result.response.status, expected);
        assert.equal(result.data.ok, false);
        assert.equal(result.data.maySwitch, text === 'unavailable' ? true : undefined);
      }
      const runTask = (provider, model, kind = 'test') => personalFetch(env, '/' + provider + '/json', {
        method: 'POST', session, body: { model, kind, input: kind === 'test'
          ? { task: 'test' } : { task: 'receipts', source: 'Train fare JPY 500' } },
      });
      // A health response need not be JSON. It cannot switch providers,
      // make a second PAYG attempt, or carry a traveller's document.
      for (const [provider, model] of [
        ['kimi', 'kimi-code'], ['mimo', 'mimo-v2.5'], ['volcano', 'doubao-seed-2.0-lite'],
        ['google', 'gemma-4-31b-it'], ['openrouter', 'meta/muse-spark-1.3-contributor'],
        ['opencode', 'space-bunny-free'],
      ]) {
        const probes = [];
        globalThis.fetch = async (url, init) => {
          if (String(url).includes('supabase.co')) return fixtureFetch(url, init);
          probes.push(JSON.parse(init.body));
          return Response.json(provider === 'google'
            ? { candidates: [{ content: { parts: [{ text: 'OK' }] } }] }
            : { choices: [{ message: { content: 'OK' } }] });
        };
        const probe = await runTask(provider, model);
        assert.equal(probe.response.status, 200, provider);
        assert.deepEqual(probe.data.data, { ok: true });
        assert.equal(probes.length, 1);
        assert.equal(probes[0].max_tokens ?? probes[0].generationConfig?.maxOutputTokens, model.startsWith('meta/') ? 16 : 8);
        let count = 0;
        globalThis.fetch = async (url, init) => {
          if (String(url).includes('supabase.co')) return fixtureFetch(url, init);
          count++;
          return new Response('not found', { status: 404 });
        };
        const notFound = await runTask(provider, model);
        assert.equal(notFound.response.status, 404);
        assert.equal(count, 1);
        assert.equal(notFound.data.maySwitch, undefined);
      }
      const automatic = 'nvidia/nemotron-3-super-120b-a12b:free';
      for (const [mode, expected, safe] of [
        ['unavailable', 503, true], ['lost', 502, false], ['truncated', 502, false],
        ['unfinished', 502, true], ['quota', 429, false],
      ]) {
        let sent = 0;
        globalThis.fetch = async (url, init) => {
          if (String(url).includes('supabase.co')) return fixtureFetch(url, init);
          sent++;
          if (mode === 'lost') throw new TypeError('fixture-private-payload');
          if (mode === 'unavailable') return Response.json({ error: { message: 'fixture-private-payload' } }, { status: 503 });
          return Response.json({ choices: [{ finish_reason: mode === 'truncated' ? 'length' : 'stop',
            message: { content: mode === 'quota' ? '{"error":{"code":429}}' : '[{"store":"fixture-private-payload","total":42}' } }] });
        };
        const result = await runTask('openrouter', automatic, 'email');
        assert.equal(result.response.status, expected, mode);
        assert.equal(result.data.maySwitch === true, safe, mode);
        assert.equal(sent, 1);
        assert.ok(!JSON.stringify(result.data).includes('fixture-private-payload'));
      }
    } finally {
      globalThis.fetch = fixtureFetch;
    }

    // Token accounting: both provider usage shapes are parsed and logged as
    // counts only. Without this, nothing measures what an AI call costs.
    const usageEvents = restoreFetch.usageEvents();
    const kimiUsage = usageEvents.find((event) => event.provider === 'kimi');
    assert.ok(kimiUsage, 'expected an ai_usage event for kimi');
    assert.equal(kimiUsage.in, 111);
    assert.equal(kimiUsage.out, 22);
    assert.equal(kimiUsage.cached, 5);
    assert.ok(kimiUsage.kind, 'ai_usage must carry the traffic class');

    const googleUsage = usageEvents.find((event) => event.provider === 'google');
    assert.ok(googleUsage, 'expected an ai_usage event for google');
    assert.equal(googleUsage.in, 333);
    assert.equal(googleUsage.out, 44);
    assert.equal(googleUsage.cached, 7);

    // Counts only - a usage line must never carry prompt or completion text.
    for (const event of usageEvents) {
      assert.deepEqual(
        Object.keys(event).sort(),
        ['cached', 'evt', 'in', 'kind', 'model', 'out', 'provider'],
      );
    }
  } finally {
    restoreFetch();
  }
}

run()
  .then(() => {
    console.log('credential broker self-test passed');
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
