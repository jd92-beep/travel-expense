const { test, expect } = require('@playwright/test');
const origin = process.env.COMPACT_TEST_ORIGIN || 'http://localhost:8903';
const authKey = 'travel-expense:supabase-auth:v1';
const merchant = 'Googleplex';
const location = 'Mountain View, CA';
const expectedId = 'ChIJj61dQgK6j4AR4GeTYWZsKWw';
test.use({viewport:{width:390,height:844}});

test.beforeEach(async ({page}) => {
  await page.addInitScript(key => {
    window.__disable_supabase_configured = true;
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ok:true,exp:Date.now()+60000}));
    localStorage.setItem(key,JSON.stringify({user:{id:'97000000-0000-4000-8000-000000000001'},access_token:'synthetic-test-token',expires_at:Math.floor(Date.now()/1000)+300}));
  }, authKey);
});

async function open(page){
  await page.goto(origin+'/travel-expense/compact/');
  const skip = page.getByRole('button',{name:/跳過，直接入 App/});
  await expect(skip).toBeVisible();
  page.once('dialog',d=>d.accept());
  await skip.click();
  await page.getByLabel('主要分頁').getByRole('button',{name:'記帳',exact:true}).click();
  await page.getByRole('button',{name:'手動',exact:true}).click();
  const editor=page.getByRole('dialog',{name:'手動記一筆'});
  await editor.getByLabel('店名 / 項目').fill(merchant);
  const toggle=editor.getByRole('button',{name:'用 Google Maps 核對店舖'});
  await expect(toggle).toBeVisible();
  await toggle.click();
  await editor.getByLabel('城市或店舖公開地址').fill(location);
  return editor;
}

test('confirmation sends only public fields and leaves the receipt unsaved',async({page})=>{
  let hits=0;
  await page.route('**/receipt-place-match',async route=>{
    hits++;
    expect(route.request().headers()['x-supabase-auth']).toBe('Bearer synthetic-test-token');
    expect(route.request().postDataJSON()).toEqual({merchant,locality:location});
    await route.fulfill({json:{ok:true,placeId:expectedId}});
  });
  const editor=await open(page);
  expect(hits).toBe(0);
  await editor.getByLabel('金額', { exact: true }).fill('49.50');
  await editor.getByLabel('城市或店舖公開地址').press('Enter');
  expect(hits).toBe(0);
  await editor.getByRole('button',{name:'送去 Google Maps 核對'}).click();
  const verified=editor.getByRole('link',{name:'喺 Google Maps 查看建議地點'});
  await expect(verified).toBeVisible();
  const uri=new URL(await verified.getAttribute('href'));
  expect(uri.origin).toBe('https://www.google.com');
  expect(uri.searchParams.get('query_place_id')).toBe(expectedId);
  expect(uri.searchParams.get('query')).toBe(merchant+', '+location);
  await expect(editor.getByText('資料來源：')).toBeVisible();
  expect(hits).toBe(1);
  await editor.getByRole('button',{name:'關閉記帳視窗'}).click();
  await expect(page.locator('.receipt-row').filter({hasText:merchant})).toHaveCount(0);
});

test('fallback remains available and a switched account never sees the old result',async({page})=>{
  let hits=0;
  await page.route('**/receipt-place-match',async route=>{
    hits++;
    if(hits===1) return route.fulfill({json:{ok:true,placeId:null}});
    await page.evaluate(key=>{
      const old=JSON.parse(localStorage.getItem(key));
      old.user.id='97000000-0000-4000-8000-000000000002';
      old.access_token='other-fixture-token';
      localStorage.setItem(key,JSON.stringify(old));
    },authKey);
    return route.fulfill({json:{ok:true,placeId:expectedId}});
  });
  const editor=await open(page);
  const send=editor.getByRole('button',{name:'送去 Google Maps 核對'});
  await send.click();
  await expect(editor.getByText('未搵到可靠配對。')).toBeVisible();
  const fallback=editor.getByRole('link',{name:'喺 Google Maps 手動搜尋'});
  await expect(fallback).toBeVisible();
  expect(new URL(await fallback.getAttribute('href')).searchParams.get('query_place_id')).toBe(null);
  await send.click();
  await expect(editor.getByText('請重新登入後再核對。')).toBeVisible();
  await expect(editor.getByRole('link',{name:'喺 Google Maps 查看建議地點'})).toHaveCount(0);
  expect(hits).toBe(2);
});

for (const live of [false,true]) {
test(live ? 'live Maps MCP demo through the local Broker with one fixed public place'
  : 'fixture Google Maps MCP through the real local Broker and receipt UI', async ({page},testInfo) => {
  test.skip(live && process.env.TRAVEL_MAPS_MCP_LIVE !== '1', 'Explicitly opt into the live Demo Key test');
  const key=live ? process.env.GOOGLE_MAPS_MCP_API_KEY : 'synthetic-maps-key';
  if (!key) throw new Error('Maps Demo Key missing from the private test environment');
  const {default:worker}=await import('../../workers/credential-broker/src/index.js');
  const owner='97000000-0000-4000-8000-000000000001';
  const fixtureAuth='https://maps-auth-fixture.supabase.co';
  let calls=0;
  await page.route('**/receipt-place-match',async route=>{
    const input=route.request().postDataJSON();
    expect(input).toEqual({merchant,locality:location});
    const realFetch=globalThis.fetch;
    globalThis.fetch=async (url,options)=>{
      if (url===fixtureAuth+'/auth/v1/user') {
        const headers=new Headers(options.headers);
        return headers.get('authorization')==='Bearer synthetic-test-token'
          ? Response.json({id:owner}) : new Response(null,{status:401});
      }
      if (url!=='https://mapstools.googleapis.com/mcp' || calls!==0) throw new Error('Unexpected external request');
      const data=JSON.parse(options.body);
      if (data.method!=='tools/call' || data.params?.name!=='resolve_names' ||
          JSON.stringify(data.params?.arguments)!==JSON.stringify({queries:[{text:merchant+', '+location}]})) {
        throw new Error('Unexpected Maps MCP payload');
      }
      ++calls;
      if (live) return realFetch(url,options);
      expect(new Headers(options.headers).get('x-goog-api-key')).toBe(key);
      return Response.json({jsonrpc:'2.0',id:data.id,result:{structuredContent:{
        results:[{entity:{place:'places/'+expectedId},confidence:'HIGH'}]
      }}});
    };
    try {
      const result=await worker.fetch(new Request('https://broker-fixture.invalid/receipt-place-match',{
        method:'POST',headers:{
          Origin:origin,'Content-Type':'application/json',
          'X-Supabase-Auth':route.request().headers()['x-supabase-auth'] || '',
        },body:JSON.stringify(input),
      }),{
        ALLOWED_ORIGINS:origin,
        SUPABASE_URL:fixtureAuth,SUPABASE_PUBLISHABLE_KEY:'fixture-public-key',SUPABASE_ANON_KEY:'fixture-public-key',
        GOOGLE_MAPS_MCP_OWNER_ID:owner,GOOGLE_MAPS_MCP_API_KEY:key,
        RATE_LIMITER:{idFromName:id=>id,get:()=>({fetch:async()=>Response.json({allowed:true})})},
      });
      await route.fulfill({status:result.status,headers:Object.fromEntries(result.headers),body:await result.text()});
    } finally { globalThis.fetch=realFetch; }
  });
  const editor=await open(page);
  expect(calls).toBe(0);
  await editor.getByRole('button',{name:'送去 Google Maps 核對'}).click();
  const match=editor.getByRole('link',{name:'喺 Google Maps 查看建議地點'});
  await expect(match).toBeVisible({timeout:15_000});
  expect(new URL(await match.getAttribute('href')).searchParams.get('query_place_id')).toMatch(/^[A-Za-z0-9_-]{3,512}$/);
  expect(calls).toBe(1);
  const panel=editor.locator('.receipt-place-match');
  const rect=await panel.boundingBox();
  expect(rect.x).toBeGreaterThanOrEqual(0);
  expect(rect.x+rect.width).toBeLessThanOrEqual(390);
  if (!live) await panel.screenshot({path:testInfo.outputPath('receipt-map-match-mobile.png'),animations:'disabled'});
});
}
