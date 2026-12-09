const { test, expect } = require('@playwright/test');
const origin=process.env.COMPACT_TEST_ORIGIN||'http://127.0.0.1:8903', root='/travel-expense/compact/';
const authKey='travel-expense:supabase-auth:v1', id=n=>`96000000-0000-4000-8000-00000000000${n}`;
test.use({viewport:{width:390,height:844}});
// UI/persistence fixture only. Repository authorization runs separately on local PostgreSQL.
test('unshared account edits, photos, reload, switch and logout stay isolated', async ({page})=>{
 await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort('blockedbyclient'));
 await page.route('**/src/lib/supabase.ts',r=>r.fulfill({contentType:'application/javascript',body:`
 export * from '${root}src/lib/supabase.ts?actual';
 import React from '${root}tests/fixtures/react.ts';
 export function useSupabaseAuth(){
  const [session,setSession]=React.useState(()=>JSON.parse(localStorage.getItem('${authKey}')||'null'));
  window.fixtureAccount=n=>{const next=n?{user:{id:'96000000-0000-4000-8000-00000000000'+n,email:'synthetic-'+n+'@example.invalid'},access_token:'synthetic-'+n,expires_at:Date.now()/1000+3600}:null;
   if(next)localStorage.setItem('${authKey}',JSON.stringify(next));else localStorage.removeItem('${authKey}');setSession(next);};
  return {configured:true,session,loading:false,error:'',signOut:async()=>window.fixtureAccount(null)};
 }`}));
 await page.addInitScript(({authKey,ids})=>{
  window.__disable_supabase_configured=true;
  if(localStorage.getItem('synthetic-isolation-seeded'))return;
  localStorage.clear();localStorage.setItem('synthetic-isolation-seeded','1');
  localStorage.setItem(authKey,JSON.stringify({user:{id:ids[0],email:'synthetic-1@example.invalid'},access_token:'synthetic-1',expires_at:Date.now()/1000+3600}));
  for(let n=1;n<=2;n++){
   const canvas=document.createElement('canvas');canvas.width=8;canvas.height=8;const ctx=canvas.getContext('2d');ctx.fillStyle=n===1?'red':'blue';ctx.fillRect(0,0,8,8);
   const trip={id:'same-trip',name:'Synthetic trip '+n,startDate:'2026-12-01',endDate:'2026-12-31',timezones:['Asia/Hong_Kong'],currencies:['HKD'],itinerary:[],active:true,version:1};
   localStorage.setItem('boss-japan-tracker:state:supabase:'+ids[n-1],JSON.stringify({autoSync:false,rateMode:'fixed',rate:1,tripCurrency:'HKD',lastTab:'history',activeTripId:trip.id,trips:[trip],receipts:[{id:'same-receipt',tripId:trip.id,tripLinkSource:'explicit',store:'Synthetic receipt '+n,total:49.5,currency:'HKD',date:'2026-12-09',category:'food',payment:'cash',personId:'p_boss',splitMode:'private',visibility:'private',photoThumb:canvas.toDataURL(),createdAt:Date.now(),updatedAt:Date.now()}]}));
  }
 },{authKey,ids:[id(1),id(2)]});
 const row=name=>page.getByRole('button',{name:'開啟紀錄：'+name,exact:true});
 const photo=()=>page.getByRole('img',{name:'Receipt',exact:true});
 await page.goto(origin+root+'#history');await expect(row('Synthetic receipt 1')).toBeVisible();await expect(row('Synthetic receipt 2')).toHaveCount(0);
 await page.getByRole('button',{name:'查看 Synthetic receipt 1 收據相片',exact:true}).click();await expect(photo()).toBeVisible();const photoA=await photo().getAttribute('src');
 await page.evaluate(()=>window.fixtureAccount(2));await expect(photo()).toHaveCount(0);await expect(row('Synthetic receipt 2')).toBeVisible();await expect(row('Synthetic receipt 1')).toHaveCount(0);
 await row('Synthetic receipt 2').click();await page.getByLabel('店名 / 項目').fill('Synthetic B edited');await page.getByRole('button',{name:'儲存',exact:true}).click();await expect(row('Synthetic B edited')).toBeVisible();
 await expect.poll(()=>page.evaluate(id=>JSON.parse(localStorage.getItem('boss-japan-tracker:state:supabase:'+id)).receipts[0].store,id(2))).toBe('Synthetic B edited');
 await page.reload();await expect(row('Synthetic B edited')).toBeVisible();await page.getByRole('button',{name:'查看 Synthetic B edited 收據相片',exact:true}).click();await expect(photo()).toBeVisible();expect(await photo().getAttribute('src')).not.toBe(photoA);
 await page.evaluate(()=>window.fixtureAccount(null));await expect(page.getByLabel('Travel Expense Supabase login')).toBeVisible();await expect(photo()).toHaveCount(0);await expect(page.getByText('Synthetic B edited',{exact:true})).toHaveCount(0);
 await page.reload();await expect(page.getByLabel('Travel Expense Supabase login')).toBeVisible();await page.evaluate(()=>window.fixtureAccount(1));await expect(row('Synthetic receipt 1')).toBeVisible();
 await row('Synthetic receipt 1').click();await expect(page.getByLabel('店名 / 項目')).toHaveValue('Synthetic receipt 1');await page.getByLabel('店名 / 項目').fill('Unsaved account A draft');
 await page.evaluate(()=>window.fixtureAccount(2));await expect(page.getByLabel('店名 / 項目')).toHaveCount(0);await expect(row('Synthetic B edited')).toBeVisible();
});
