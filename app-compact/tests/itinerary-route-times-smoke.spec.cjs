const {test,expect}=require('@playwright/test');
const origin=process.env.COMPACT_TEST_ORIGIN || 'http://localhost:8903';
const date='2026-12-01';
const id='97000000-0000-4000-8000-000000000001';
test.use({viewport:{width:390,height:844}});

for (const live of [false,true]) {
test(live?'live Itinerary directions and durations':'itinerary shows both estimates after day consent and keeps direct navigation', async ({page})=>{
  test.skip(live && process.env.TRAVEL_MAPS_MCP_LIVE!=='1','Live Demo Key is explicitly opt-in');
  await page.addInitScript(({id,date})=>{
    window.__disable_supabase_configured=true;
    localStorage.setItem('travel-expense:supabase-auth:v1',JSON.stringify({user:{id},access_token:'synthetic-test-token',expires_at:Date.now()/1000+300}));
    localStorage.setItem('travel-expense-react:device-trust:v1',JSON.stringify({ok:true,exp:Date.now()+60000}));
    localStorage.setItem('boss-japan-tracker:state:supabase:'+id,JSON.stringify({
      schemaVersion:4,activeTripId:'route-demo',lastTab:'timeline',tripName:'Route Demo',receipts:[],rateMode:'fixed',tripCurrency:'HKD',
      trips:[{id:'route-demo',active:true,name:'Route Demo',startDate:date,endDate:date,currencies:['HKD'],itinerary:[
        {date,day:1,region:'Hong Kong',city:'Hong Kong',timezone:'Asia/Hong_Kong',spots:[
          {type:'sightseeing',name:'Hong Kong Museum of Art',time:'10:00'},
          {type:'sightseeing',name:'提醒：記得去食嘢',time:'10:30',address:'錯誤匯入嘅地址'},
          {type:'sightseeing',name:'West Kowloon Station',time:'11:30',note:'private fixture: do not transmit'}]}
      ]}]
    }));
  },{id,date});
  let calls=0,upstream=0;
  const worker=live ? (await import('../../workers/credential-broker/src/index.js')).default : null;
  await page.route('**/itinerary-route-times',async route=>{
    calls++;
    expect(route.request().postDataJSON()).toEqual({origin:'Hong Kong Museum of Art',destination:'West Kowloon Station, Hong Kong'});
    if(live){
      const original=globalThis.fetch;
      globalThis.fetch=async(url,options)=>{
        if(url==='https://route-fixture.supabase.co/auth/v1/user') return Response.json({id});
        const args=JSON.parse(options.body).params;
        if(url!=='https://mapstools.googleapis.com/mcp' || ++upstream>2 || args.name!=='compute_routes' ||
           !['DRIVE','TRANSIT'].includes(args.arguments.travel_mode) ||
           args.arguments.origin.address!=='Hong Kong Museum of Art' ||
           args.arguments.destination.address!=='West Kowloon Station, Hong Kong') throw new Error('Unexpected upstream lookup');
        return original(url, options);
      };
      try {
        const res=await worker.fetch(new Request(route.request().url(),{
          method:'POST',headers:route.request().headers(),body:route.request().postData()
        }),{ALLOWED_ORIGINS:origin,SUPABASE_URL:'https://route-fixture.supabase.co',
          SUPABASE_PUBLISHABLE_KEY:'fixture',SUPABASE_ANON_KEY:'fixture',GOOGLE_MAPS_MCP_ROUTES_ENABLED:'1',
          GOOGLE_MAPS_MCP_OWNER_ID:id,GOOGLE_MAPS_MCP_API_KEY:process.env.GOOGLE_MAPS_MCP_API_KEY,
          RATE_LIMITER:{idFromName:id=>id,get:()=>({fetch:async()=>Response.json({})})}});
        await route.fulfill({status:res.status,json:await res.json()});
      } finally {globalThis.fetch=original;}
      return;
    }
    await route.fulfill({json:{ok:true,drive:{seconds:540,sourceUrl:'https://www.google.com/maps/dir/?api=1'},transit:{seconds:1210,sourceUrl:null}}});
  });
  await page.goto(origin+'/travel-expense/compact/#timeline');
  const skip=page.getByRole('button',{name:/跳過，直接入 App/});
  if(await skip.isVisible()){page.once('dialog',d=>d.accept());await skip.click();}
  const day=page.locator('.timeline-day').filter({hasText:'Hong Kong Museum of Art'});
  const leg=day.locator('.itinerary-route-estimate');
  const drive=leg.getByRole('link',{name:/^自駕/});
  const transit=leg.getByRole('link',{name:/^公共交通/});
  await expect(day).toBeVisible();
  await expect(day.getByText('提醒：記得去食嘢',{exact:true}).first()).toBeVisible();
  await expect(leg).toHaveCount(1);
  await expect(drive).toHaveAttribute('href',/travelmode=driving/);
  await expect(transit).toHaveAttribute('href',/travelmode=transit/);
  expect(calls).toBe(0);
  await expect(day.getByText(/只將可見路段/)).toHaveCount(0);
  await expect(day.getByText(/個站點.*個提醒/)).toHaveCount(0);
  page.once('dialog', dialog=>dialog.dismiss());
  await day.getByRole('button',{name:'開啟本日車程估算'}).click();
  expect(calls).toBe(0);
  page.once('dialog', dialog=>{expect(dialog.message()).toContain('Google Maps');return dialog.accept();});
  await day.getByRole('button',{name:'開啟本日車程估算'}).click();
  await leg.scrollIntoViewIfNeeded();
  await expect(drive).toContainText(live?/約 .+(分鐘|小時)/:'9 分鐘');
  await expect(transit).toContainText(live?/約 .+(分鐘|小時)/:'21 分鐘');
  if(live) {expect(upstream).toBe(2); console.log((await drive.innerText()).trim()+'; '+(await transit.innerText()).trim());}
  await expect(leg.locator('.itinerary-route-estimate__meta')).toHaveCount(0);
  await expect(leg.getByText('以現在出發估算',{exact:false})).toHaveCount(0);
  await expect(leg.getByRole('link',{name:'Google Maps 自駕資料來源'})).toBeVisible();
  await expect(drive).toHaveAttribute('href',/travelmode=driving/);
  expect(calls).toBe(1);
  await day.getByRole('button',{name:'關閉本日車程估算'}).click();
  await expect(drive).not.toContainText('分鐘');
  expect(calls).toBe(1);
  if (!live) {
    page.once('dialog', dialog=>dialog.accept());
    await day.getByRole('button',{name:'開啟本日車程估算'}).click();
    await expect(drive).toContainText('9 分鐘');
    expect(calls).toBe(2);
    await day.getByRole('button',{name:'編輯 Day 1 行程'}).click();
    const editor=page.locator('.timeline-day-editor');
    await editor.getByLabel('名稱').last().fill('Edited Station');
    await editor.getByRole('button',{name:'儲存',exact:true}).click();
    await expect(day.getByRole('button',{name:'開啟本日車程估算'})).toBeVisible();
    await expect(leg.getByText('Edited Station')).toBeVisible();
    await expect(drive).not.toContainText('分鐘');
    expect(calls).toBe(2);
  }
});
}
