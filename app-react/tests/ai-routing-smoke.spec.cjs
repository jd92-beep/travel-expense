const { test, expect } = require('@playwright/test');

test.use({ viewport: { width: 390, height: 844 } });

// Emulate the current Google-bound device envelope; no key, real provider
// session or unmocked AI traffic is used by either test mode.
async function installPersonalFixture(page, session) {
  const id = session?.user.id || '97000000-0000-4000-8000-000000000001';
  const issuer = 'https://test-travel-expense.supabase.co/auth/v1';
  const sid = 'fixture-session-a';
  const claims = { iss: issuer, sub: id, session_id: sid, exp: Date.now() / 1000 + 3600, amr: [{ method: 'oauth' }] };
  const access = 'fixture.' + Buffer.from(JSON.stringify(claims)).toString('base64') + '.fixture';
  if (session) {
    session.access_token = access;
    session.user.identities = [{ provider: 'google' }];
  }
  await page.route('**/src/lib/supabase.ts', route => route.fulfill({ contentType: 'application/javascript', body: `
    export * from '/travel-expense/react/src/lib/supabase.ts?actual';
    const prefix = ${JSON.stringify('travel-expense:personal-ai:v1:' + encodeURIComponent(issuer) + ':' + id + ':')};
    const envelope = {version:1,iv:'AAAAAAAAAAAAAAAA',ciphertext:'QUJDRA=='};
    localStorage.setItem(prefix+'session', JSON.stringify({id:'fixture-session-a',grant:envelope}));
    for(const provider of ['google','kimi','mimo']) localStorage.setItem(prefix+provider,JSON.stringify(envelope));
    ${session ? '' : `export function getSupabaseClient(){
      return {auth:{getSession:async()=>({data:{session:{
        access_token:${JSON.stringify(access)},user:{id:${JSON.stringify(id)},identities:[{provider:'google'}]}
      }}})}};
    }`}
  ` }));
  await page.route('**/mimo/json', route => route.fulfill({status: 500,json: { ok:false, error:'Unexpected fallback' }}));
}


test('AI routing migrates stale scan settings and honors valid selected models', async ({ page }) => {
  test.skip(process.env.SUPABASE_AI_SMOKE === '1', 'Run this broker-session smoke without Supabase env.');
  const calls = [];
  await installPersonalFixture(page);

  await page.route('**/secrets.local.js', async (route) => route.fulfill({
    status: 200,
    contentType: 'application/javascript',
    body: 'window.DEV_SECRETS = {};',
  }));

  await page.route('**/google/json', async (route) => {
    const body = route.request().postDataJSON();
    calls.push({ provider: 'google', kind: body.kind, model: body.model });
    const store = body.kind === 'scan' ? 'Gemma Scan Mart' : 'Gemma Voice Cafe';
    const data = body.kind === 'trip'
      ? { trip: {name: 'Gemini Seoul Trip', destinationSummary: 'Seoul', startDate: '2026-07-10', endDate: '2026-07-12',
          homeCurrency: 'HKD', currencies: ['HKD','KRW'], itinerary: [{date: '2026-07-10', day: 1, region: 'Seoul',
          spots: [{time: '18:00', name: 'Hongdae', type: 'sightseeing'}]}]}, warnings: [], changes: [] }
      : body.kind === 'scan'
      ? {
          store,
          total: 1234,
          date: '2026-05-08',
          time: '09:30',
          category: 'food',
          payment: 'suica',
        }
      : [{
          store,
          total: 1234,
          date: '2026-05-08',
          time: '09:30',
          category: 'food',
          payment: 'suica',
        }];
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        data,
      }),
    });
  });

  await page.route('**/kimi/json', async route => {
    calls.push({provider: 'kimi', kind: route.request().postDataJSON().kind});
    await route.fulfill({status: 500, json: {ok: false, error: 'Unexpected fallback'}});
  });

  await page.addInitScript(() => {
    window.__disable_supabase_configured = true;
    localStorage.clear();
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 31_536_000_000 }));
    localStorage.setItem('boss-japan-tracker:credential-session:v1', JSON.stringify({
      credentialSession: 'ai-routing-session',
      credentialSessionExpiresAt: Date.now() + 60_000,
    }));
    localStorage.setItem('boss-japan-tracker', JSON.stringify({
      lastTab: 'scan',
      receipts: [],
      scanModel: 'kimi/kimi-code',
      voiceModel: 'kimi/kimi-code',
      emailModel: 'google/gemini-3.1-flash',
      tripUpdateModel: 'google/gemini-3.1-flash',
    }));
  });

  await page.goto('http://localhost:8902/travel-expense/react/');
  const nav = page.getByLabel('主要分頁');
  await nav.getByRole('button', { name: '記帳', exact: true }).click();
  await expect(page.getByText('掃描收據')).toBeVisible();

  await page.locator('#scan-gallery-input').setInputFiles({
    name: 'receipt.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=',
      'base64',
    ),
  });
  await expect(page.getByText('編輯紀錄')).toBeVisible();
  await expect(page.getByLabel('店名 / 項目')).toHaveValue('Gemma Scan Mart');
  await page.getByRole('button', { name: '取消' }).click();

  await page.getByRole('button', { name: '語音' }).click();
  await page.getByPlaceholder('例：喺全家買飯糰同飲品 580 yen，用 Suica').fill('2026-05-08 喺 Voice Cafe 1234 yen，用 Suica，09:30');
  await page.getByRole('button', { name: '解析' }).click();
  await expect(page.getByText('編輯紀錄')).toBeVisible();
  await expect(page.getByLabel('店名 / 項目')).toHaveValue('Gemma Voice Cafe');
  await page.getByRole('button', { name: '取消' }).click();

  await page.getByRole('button', { name: 'Email' }).click();
  await page.getByPlaceholder('貼 booking confirmation / email 文字').fill('2026-05-08 at Email Lunch 888 yen booking REF55555');
  await page.getByRole('button', { name: '解析文字' }).click();
  await expect(page.getByRole('heading', { name: 'Batch Confirm' })).toBeVisible();
  await page.getByRole('button', { name: /全部儲存/ }).click();
  await expect(page.getByText('已儲存 1 筆 email 待確認紀錄。')).toBeVisible();

  await nav.getByRole('button', { name: '設定', exact: true }).click();
  await expect(page.getByText('設定控制中心')).toBeVisible();
  const tripUpdate = page.getByRole('button', { name: /AI 行程更新/ });
  if ((await tripUpdate.getAttribute('aria-expanded')) !== 'true') await tripUpdate.click();
  await page.getByPlaceholder(/下次/).fill('下次 2026-07-10 至 2026-07-12 去首爾，第一晚住弘大。');
  await page.getByRole('button', { name: /用已選模型分析/ }).click();
  await expect(page.getByRole('heading', { name: 'Gemini Seoul Trip' })).toBeVisible();

  expect(calls).toHaveLength(4);
  expect(calls).toEqual(expect.arrayContaining([
    expect.objectContaining({ provider: 'google', kind: 'scan', model: 'gemma-4-31b-it' }),
    expect.objectContaining({ provider: 'google', kind: 'voice', model: 'gemma-4-31b-it' }),
    expect.objectContaining({ provider: 'google', kind: 'email', model: 'gemini-3.1-flash' }),
    expect.objectContaining({ provider: 'google', kind: 'trip', model: 'gemini-3.1-flash' }),

  ]));
  expect(calls.some((call) => call.kind === 'scan' && call.provider === 'kimi')).toBe(false);
  expect(calls.some((call) => call.kind === 'voice' && call.provider === 'kimi')).toBe(false);
  expect(calls.some((call) => call.kind === 'email' && call.provider === 'kimi')).toBe(false);
});

test('AI routing stops provider fallback when broker quota is exceeded', async ({ page }) => {
  test.skip(process.env.SUPABASE_AI_SMOKE === '1', 'Run this broker-session smoke without Supabase env.');
  const calls = [];
  await installPersonalFixture(page);

  await page.route('**/secrets.local.js', async (route) => route.fulfill({
    status: 200,
    contentType: 'application/javascript',
    body: 'window.DEV_SECRETS = {};',
  }));

  await page.route('**/google/json', async (route) => {
    const body = route.request().postDataJSON();
    calls.push({ provider: 'google', kind: body.kind, model: body.model });
    await route.fulfill({
      status: 429,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: false,
        error: 'Supabase AI daily quota exceeded',
      }),
    });
  });

  await page.route('**/kimi/json', async (route) => {
    const body = route.request().postDataJSON();
    calls.push({ provider: 'kimi', kind: body.kind, model: body.model });
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        data: {
          store: 'Unexpected Kimi Fallback',
          total: 999,
          date: '2026-05-08',
          category: 'food',
          payment: 'cash',
        },
      }),
    });
  });

  await page.addInitScript(() => {
    window.__disable_supabase_configured = true;
    localStorage.clear();
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 31_536_000_000 }));
    localStorage.setItem('boss-japan-tracker:credential-session:v1', JSON.stringify({
      credentialSession: 'quota-smoke-session',
      credentialSessionExpiresAt: Date.now() + 60_000,
    }));
    localStorage.setItem('boss-japan-tracker', JSON.stringify({
      lastTab: 'scan',
      receipts: [],
      scanModel: 'kimi/kimi-code',
    }));
  });

  await page.goto('http://localhost:8902/travel-expense/react/#scan');
  await expect(page.getByText('掃描收據')).toBeVisible();

  await page.locator('#scan-gallery-input').setInputFiles({
    name: 'quota-receipt.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=',
      'base64',
    ),
  });
  await expect(page.getByText('編輯紀錄')).toBeVisible();
  await expect(page.getByLabel('店名 / 項目')).toHaveValue('');
  await expect(page.getByLabel('備註')).toHaveValue('');
  await expect(page.getByRole('dialog').getByRole('status').filter({ hasText: /daily quota exceeded/i })).toBeVisible();

  expect(calls).toEqual([
    expect.objectContaining({ provider: 'google', kind: 'scan', model: 'gemma-4-31b-it' }),
  ]);
});

test('Supabase users can call required AI primaries without a broker password session', async ({ page }) => {
  test.skip(process.env.SUPABASE_AI_SMOKE !== '1', 'Set SUPABASE_AI_SMOKE=1 and start Vite with fake Supabase env.');
  const userId = '99999999-9999-4999-8999-999999999999';
  const session = {
    access_token: 'test-ai-access-token',
    refresh_token: 'test-ai-refresh-token',
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    expires_in: 3600,
    token_type: 'bearer',
    user: {
      id: userId,
      aud: 'authenticated',
      role: 'authenticated',
      email: 'ai-public@example.com',
      app_metadata: { provider: 'email', providers: ['email'] },
      user_metadata: { email: 'ai-public@example.com' },
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
  };
  const calls = [];
  await installPersonalFixture(page, session);

  await page.route('https://test-travel-expense.supabase.co/auth/v1/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ user: session.user }) });
  });

  await page.route('https://test-travel-expense.supabase.co/rest/v1/**', async (route) => {
    const table = new URL(route.request().url()).pathname.split('/').pop();
    const method = route.request().method();
    if (table === 'profiles' && method === 'POST') {
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify([{ id: userId }]) });
      return;
    }
    if (table === 'profiles' && method === 'GET') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ app_settings: {} }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });

  await page.route('**/google/json', async (route) => {
    const body = route.request().postDataJSON();
    calls.push({
      provider: 'google',
      kind: body.kind,
      model: body.model,
      supabaseAuth: route.request().headers()['x-supabase-auth'] || '',
      brokerSession: route.request().headers()['x-travel-session'] || '',
    });
    const data = body.kind === 'voice'
      ? [{
          store: 'Supabase Gemma Voice',
          total: 4321,
          date: '2026-05-08',
          category: 'food',
          payment: 'suica',
        }]
      : {
          store: 'Supabase Gemma Scan',
          total: 1234,
          date: '2026-05-08',
          category: 'food',
          payment: 'suica',
        };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        data,
      }),
    });
  });

  await page.route('**/kimi/json', async (route) => {
    const body = route.request().postDataJSON();
    calls.push({
      provider: 'kimi',
      kind: body.kind,
      model: body.model,
      supabaseAuth: route.request().headers()['x-supabase-auth'] || '',
      brokerSession: route.request().headers()['x-travel-session'] || '',
    });
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        data: body.kind === 'trip'
          ? {
              trip: {
                name: 'Supabase Kimi Seoul',
                destinationSummary: 'Seoul public trip',
                startDate: '2026-07-10',
                endDate: '2026-07-12',
                homeCurrency: 'HKD',
                currencies: ['HKD', 'KRW'],
                itinerary: [{
                  date: '2026-07-10',
                  day: 1,
                  region: 'Seoul',
                  city: 'Seoul',
                  country: 'South Korea',
                  timezone: 'Asia/Seoul',
                  currency: 'KRW',
                  highlight: 'Arrival',
                  spots: [{ time: '18:00', name: 'Hongdae', type: 'sightseeing' }],
                }],
              },
              summary: 'Kimi parsed public Supabase trip update',
              warnings: [],
              changes: ['Detected new Seoul public trip.'],
            }
          : [{
              store: 'Supabase Kimi Email',
              total: 888,
              date: '2026-05-08',
              category: 'food',
              payment: 'credit',
            }],
      }),
    });
  });

  await page.addInitScript(({ userId, session }) => {
    localStorage.clear();
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 31_536_000_000 }));
    localStorage.setItem('travel-expense:supabase-auth:v1', JSON.stringify(session));
    localStorage.setItem(`boss-japan-tracker:state:supabase:${userId}`, JSON.stringify({
      lastTab: 'scan',
      receipts: [],
      syncQueue: [],
      activeTripId: 'ai_fixture_trip', autoSync: false,
      trips: [{ id: 'ai_fixture_trip', name: 'Fixture', destinationSummary:'Test', startDate:'2026-05-08', endDate:'2026-05-09',
        homeCurrency:'HKD',currencies:['HKD','JPY'], timezones:['Asia/Tokyo'],version:1,active:true,itinerary:[],createdAt:1,updatedAt:1 }],
      scanModel: 'kimi/kimi-code',
      voiceModel: 'kimi/kimi-code',
      emailModel: 'kimi/kimi-code',
      tripUpdateModel: 'kimi/kimi-code',
    }));
  }, { userId, session });

  await page.goto('http://localhost:8902/travel-expense/react/#scan');
  const nav = page.getByLabel('主要分頁');
  await expect(page.getByText('掃描收據')).toBeVisible();

  await page.locator('#scan-gallery-input').setInputFiles({
    name: 'receipt.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=',
      'base64',
    ),
  });
  await expect(page.getByText('編輯紀錄')).toBeVisible();
  await expect(page.getByLabel('店名 / 項目')).toHaveValue('Supabase Gemma Scan');
  await page.getByRole('button', { name: '取消' }).click();

  await page.getByRole('button', { name: '語音' }).click();
  await page.getByPlaceholder('例：喺全家買飯糰同飲品 580 yen，用 Suica').fill('2026-05-08 喺 Supabase Voice 4321 yen，用 Suica');
  await page.getByRole('button', { name: '解析' }).click();
  await expect(page.getByText('編輯紀錄')).toBeVisible();
  await expect(page.getByLabel('店名 / 項目')).toHaveValue('Supabase Gemma Voice');
  await page.getByRole('button', { name: '取消' }).click();

  await page.getByRole('button', { name: 'Email' }).click();
  await page.getByPlaceholder('貼 booking confirmation / email 文字').fill('2026-05-08 at Supabase Email 888 yen');
  await page.getByRole('button', { name: '解析文字' }).click();
  await expect(page.getByRole('heading', { name: 'Batch Confirm' })).toBeVisible();
  await page.getByRole('button', { name: /全部儲存/ }).click();
  await expect(page.getByText('已儲存 1 筆 email 待確認紀錄。')).toBeVisible();

  await nav.getByRole('button', { name: '設定', exact: true }).click();
  await expect(page.getByText('設定控制中心')).toBeVisible();
  const tripUpdate = page.getByRole('button', { name: /AI 行程更新/ });
  if ((await tripUpdate.getAttribute('aria-expanded')) !== 'true') await tripUpdate.click();
  await page.getByPlaceholder(/下次/).fill('下次 2026-07-10 至 2026-07-12 去首爾。');
  await page.getByRole('button', { name: /用已選模型分析/ }).click();
  await expect(page.getByRole('heading', { name: 'Supabase Kimi Seoul' })).toBeVisible();

  expect(calls).toHaveLength(4);
  expect(calls).toEqual(expect.arrayContaining([
    expect.objectContaining({
      provider: 'google',
      kind: 'scan',
      model: 'gemma-4-31b-it',
      supabaseAuth: 'Bearer ' + session.access_token,
      brokerSession: '',
    }),
    expect.objectContaining({
      provider: 'google',
      kind: 'voice',
      model: 'gemma-4-31b-it',
      supabaseAuth: 'Bearer ' + session.access_token,
      brokerSession: '',
    }),
    expect.objectContaining({
      provider: 'kimi',
      kind: 'email',
      model: 'kimi-code',
      supabaseAuth: 'Bearer ' + session.access_token,
      brokerSession: '',
    }),
    expect.objectContaining({
      provider: 'kimi',
      kind: 'trip',
      model: 'kimi-code',
      supabaseAuth: 'Bearer ' + session.access_token,
      brokerSession: '',
    }),
  ]));
  expect(calls.some((call) => call.kind === 'scan' && call.provider === 'kimi')).toBe(false);
  expect(calls.some((call) => call.kind === 'voice' && call.provider === 'kimi')).toBe(false);
  expect(calls.some((call) => call.kind === 'email' && call.provider === 'google')).toBe(false);
  expect(calls.some((call) => call.kind === 'trip' && call.provider === 'google')).toBe(false);
});

test('Trip 429 stops on the selected provider and preserves the original paragraph', async ({ page }) => {
  test.skip(process.env.SUPABASE_AI_SMOKE === '1', 'Unscoped test with a mocked Google identity.');
  await installPersonalFixture(page);
  const calls = [];
  await page.route('**/*/json', async route => {
    const body = route.request().postDataJSON();
    calls.push([body.kind, body.model, body.input?.task]);
    await route.fulfill({ status: 429, json: { ok: false, error: 'Daily quota exceeded' } });
  });
  await page.addInitScript(() => {
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok:true, exp: Date.now()+600000 }));
    localStorage.setItem('boss-japan-tracker', JSON.stringify({ autoSync:false, tripUpdateModel:'google/gemini-3.1-flash' }));
  });
  await page.goto('http://localhost:8902/travel-expense/react/#settings');
  const panel = page.getByRole('button', { name: /AI 行程更新/ });
  if ((await panel.getAttribute('aria-expanded')) !== 'true') await panel.click();
  const source = '2026-07-10 09:00 Seoul palace · 15:00 Visit museum';
  await page.getByPlaceholder(/下次/).fill(source);
  await page.getByRole('button', { name: /用已選模型分析/ }).click();
  await expect(page.getByText(/Daily quota exceeded/).first()).toBeVisible();
  await expect(page.getByPlaceholder(/下次/)).toHaveValue(source);
  expect(calls).toEqual([['trip', 'gemini-3.1-flash', 'extract']]);
});

test('React saves only reviewed itinerary data and rejects a stale result after changing models', async ({page})=>{
  test.skip(process.env.SUPABASE_AI_SMOKE === '1','Uses a local snapshot and a synthetic Google session.');
  await installPersonalFixture(page);
  await page.setViewportSize({width:350,height:790});
  const inputs=[];
  await page.route('**/google/json', async route=>{
    const data=route.request().postDataJSON();
    inputs.push(data.input);
    return route.fulfill({json:{ok:true,data:{trip:{
      id:'unrelated',name:'Seoul edit',destinationSummary:'Seoul',startDate:'2026-07-10',endDate:'2026-07-10',
      sourceId:'foreign',supabaseId:'foreign',notionPageId:'foreign',notionDb:'foreign',version:2000,archived:true,
      budget:1000000,homeCurrency:'CAD',currencies:['CAD'],sharing:{role:'viewer'},itinerary:[
        {date:'2026-07-10',day:1,spots:[{name:'Museum',time:'10:30',spotId:'unrelated',type:'other'}]},
      ],
    }}}});
  });
  await page.addInitScript(()=>{
    window.__disable_supabase_configured=true;
    localStorage.setItem('travel-expense-react:device-trust:v1',JSON.stringify({ok:true,exp:Date.now()+3600000}));
    const trip={id:'trip-local',sourceId:'source-own',supabaseId:'previous-cloud-id',notionPageId:'previous-page-id',
      name:'Seoul',destinationSummary:'Seoul',startDate:'2026-07-10',endDate:'2026-07-11',
      active:true,createdAt:1,updatedAt:4,version:3,itineraryVersion:6,homeCurrency:'HKD',currencies:['HKD','KRW'],
      timezones:['Asia/Seoul'],budget:87000,itinerary:[
        {date:'2026-07-10',day:1,region:'Seoul',spots:[{name:'Palace',time:'08:00',bookingRef:'dont-share-ref',address:'dont-share-address',type:'other'}]},
        {date:'2026-07-11',day:2,region:'Seoul',spots:[{name:'Market',time:'10:00',note:'dont-share-note',type:'other'}]},
      ]};
    localStorage.setItem('boss-japan-tracker',JSON.stringify({
      lastTab:'settings',autoSync:false,activeTripId:trip.id,tripName:trip.name,tripCurrency:'KRW',trips:[trip],
      budget:trip.budget,tripDateRange:{start:trip.startDate,end:trip.endDate},customItinerary:trip.itinerary,
      emailModel:'automatic-v1',tripUpdateModel:'google/gemini-3.1-flash',receipts:[],
    }));
  });
  await page.goto('http://localhost:8902/travel-expense/react/#settings');
  const open=async name=>{
    const button=page.getByRole('button',{name});
    if(await button.getAttribute('aria-expanded')!=='true') await button.click();
  };
  await open(/AI 模型選擇/);
  const email=page.getByLabel('Email model');
  await expect(email).toHaveValue('');
  await expect(email.locator('option:checked')).toContainText('不支援');
  await expect(page.getByLabel('Scan model').locator('option[value="kimi/kimi-code"]')).toHaveCount(0);
  await open(/AI 行程更新/);
  const paragraph=page.getByLabel('行程及預訂原文');
  const text='2026-07-10 Seoul\n10:30 Museum';
  await paragraph.fill(text);
  const analyze=page.getByRole('button',{name:/用已選模型分析/});
  await analyze.click();
  const apply=page.getByRole('button',{name:'確認並套用行程'});
  await expect(apply).toBeEnabled();
  await page.getByText(/檢查每日行程/).click();
  await expect(page.locator('.trip-preview')).toContainText('Palace');
  await expect(page.locator('.trip-preview')).toContainText('Museum');
  await expect(page.locator('.trip-preview')).toContainText('Market');
  expect(JSON.stringify(inputs)).not.toMatch(/dont-share|previous-cloud-id|trip-local|previous-page-id|87000/);
  await page.getByLabel('Trip update model').selectOption('google/gemini-2.5-flash');
  await expect(apply).toBeDisabled();
  await expect(paragraph).toHaveValue(text);
  await page.getByLabel('Trip update model').selectOption('google/gemini-3.1-flash');
  await expect(apply).toBeDisabled();
  await analyze.click();
  await expect(apply).toBeEnabled();
  await apply.click();
  const current=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('boss-japan-tracker')));
  await expect.poll(async()=>(await current()).tripName).toBe('Seoul edit');
  const saved=await current();
  expect(saved.trips).toHaveLength(1);
  expect(saved.trips[0]).toMatchObject({id:'trip-local',homeCurrency:'HKD',budget:87000,
    supabaseId:'previous-cloud-id',sourceId:'source-own',version:4,itineraryVersion:7});
  expect(saved.trips[0].sharing).toBeUndefined();
  expect(saved.trips[0].itinerary).toHaveLength(2);
  expect(saved.trips[0].itinerary[1].spots[0].name).toBe('Market');
  expect(saved.syncQueue.filter(item=>item.type==='trip' && item.entityId==='trip-local')).toHaveLength(1);
  expect(inputs).toHaveLength(2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
