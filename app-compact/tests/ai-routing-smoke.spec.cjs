const {installPersonalAi} = require('./helpers/personal-ai.cjs');
const { test, expect } = require('@playwright/test');
const ORIGIN = process.env.COMPACT_TEST_ORIGIN || 'http://localhost:8903';
const BASE = `${ORIGIN}/travel-expense/compact/`;
const MUSE = 'openrouter/meta/muse-spark-1.3-contributor';
const DEEPSEEK = 'deepseek/deepseek-v4.1-flash-1214';
const NEM = 'openrouter/nvidia/nemotron-3-super-120b-a12b:free';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=', 'base64');
test.use({ viewport: { width: 390, height: 844 } });
async function setup(page, settings = {}, respond) {
  const calls = [];
  await page.route('**/secrets.local.js', route => route.fulfill({ contentType:'application/javascript', body:'window.DEV_SECRETS = {};' }));
  await page.route('https://travel-expense-credential-broker.*.workers.dev/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (!path.endsWith('/json')) return route.fulfill({ contentType:'application/json', body:JSON.stringify({ok:true,broker:'online',providers:[]}) });
    const body = route.request().postDataJSON(); calls.push({provider:path.split('/')[1], ...body});
    const result = respond ? respond(body, calls.length) : { data:body.kind === 'test' ? {ok:true} : body.kind === 'trip' ? {
      trip:{name:'AI 首爾旅程', startDate:'2026-10-20',endDate:'2026-10-22',itinerary:[{date:'2026-10-20',day:1,city:'首爾',country:'韓國',currency:'KRW',timezone:'Asia/Seoul',spots:[{time:'09:30',name:'景福宮',type:'sightseeing'}]}]},summary:'已擷取',warnings:[],changes:[]
    } : body.kind === 'scan' ? {store:'Cafe Sakura（櫻花咖啡店）',total:12.34,currency:'USD',date:'2026-10-20',payment:'',category:'food',lineItems:[{desc:'Iced tea（凍茶）',amount:12.34,qty:2}]} : [{store:'Hana Hotel（花酒店）',total:24000,currency:'JPY',date:'2026-10-20',payment:'',category:'lodging',bookingRef:'HANA8',note:'2晚，未有付款證據'}] };
    await route.fulfill({status:result.status || 200,contentType:'application/json',body:JSON.stringify(result.status ? {ok:false,error:result.error,maySwitch:result.maySwitch} : {ok:true,...result})});
  });
  await page.addInitScript(settings => {
    window.__disable_supabase_configured = true;
    if(sessionStorage.getItem('model-routing-fixture'))return;
    sessionStorage.setItem('model-routing-fixture','1');
    localStorage.clear();
    localStorage.setItem('travel-expense-react:device-trust:v1',JSON.stringify({ok:true,exp:Date.now()+3600000}));
    localStorage.setItem('boss-japan-tracker:credential-session:v1',JSON.stringify({credentialSession:'disposable-model-smoke',credentialSessionExpiresAt:Date.now()+3600000}));
    localStorage.setItem('boss-japan-tracker',JSON.stringify({lastTab:'scan',receipts:[],scanModel:'auto',voiceModel:'auto',emailModel:'auto',tripUpdateModel:'auto',aiTranslationLanguage:'yue-HK',...settings}));
  },settings);
  await installPersonalAi(page,['openrouter','opencode','kimi','google','volcano','mimo'],false);
  await page.goto(`${BASE}#${settings.lastTab || 'scan'}`);
  return calls;
}
async function library(page, action) {
  return page.evaluate(async action => {
    const ai = await import('/travel-expense/compact/src/lib/ai.ts');
    const {DEFAULT_STATE} = await import('/travel-expense/compact/src/lib/constants.ts');
    const state = {...DEFAULT_STATE,credentialSession:'disposable-model-smoke',credentialSessionExpiresAt:Date.now()+3600000,...action.state};
    try {
      if (action.kind==='trip') return {result:await ai[action.newTrip ? 'parseNewTripParagraph' : 'parseTripParagraph'](action.paragraph || '2026-10-20 首爾 09:30 景福宮',state)};
      return {result:await ai.parseTextWithAi('日本酒店 HANA8，2026-10-20 入住，JPY24000，2晚',state,action.kind==='voice'?'react-voice':'react-email')};
    } catch(e) { return {error:e.message}; }
  },action);
}
const oldTrip = {
  id:'old-seoul-trip',supabaseId:'old-cloud-trip',sourceId:'old-source',
  name:'OLD_PRIVATE_TRIP',destinationSummary:'Seoul',startDate:'2026-10-20',endDate:'2026-10-21',
  budget:98765,homeCurrency:'HKD',currencies:['HKD','NZD'],timezones:['Asia/Seoul'],
  version:7,active:true,createdAt:1,updatedAt:1,
  notionPageId:'old-notion-page',sharing:{isShared:true,role:'owner',memberCount:2},
  itinerary:[
    {date:'2026-10-20',day:1,region:'Seoul',timezone:'Asia/Seoul',currency:'KRW',lodging:{name:'OLD_HOTEL'},spots:[{time:'08:00',name:'OLD_BREAKFAST',type:'food'}]},
    {date:'2026-10-21',day:2,region:'Seoul',timezone:'Asia/Seoul',currency:'KRW',spots:[{time:'10:00',name:'OLD_SECOND_DAY',type:'other'}]},
  ],
};
const oldTripState = {
  trips:[oldTrip],activeTripId:oldTrip.id,tripName:oldTrip.name,
  tripDateRange:{start:oldTrip.startDate,end:oldTrip.endDate},
  tripCurrency:'NZD',budget:oldTrip.budget,customItinerary:oldTrip.itinerary,
};
const newSeoulTrip = {
  name:'New Seoul',destinationSummary:'Seoul',startDate:'2026-10-20',endDate:'2026-10-21',
  itinerary:[{date:'2026-10-20',day:1,region:'Seoul',city:'Seoul',country:'South Korea',timezone:'Asia/Seoul',currency:'KRW',spots:[{time:'19:00',timeEnd:'21:00',name:'NEW_SHOW',type:'ticket'}]}],
};

test('new-trip parsing excludes old context and metadata even for matching dates and destination',async({page})=>{
  const calls=await setup(page,{},()=>({data:{trip:newSeoulTrip}}));
  const state={...oldTripState,tripUpdateModel:NEM};
  const first=await library(page,{kind:'trip',newTrip:true,state});
  const second=await library(page,{kind:'trip',newTrip:true,state});
  expect(first.error).toBeUndefined();expect(second.error).toBeUndefined();
  const trip=first.result.trip;
  expect(trip.id).not.toBe(oldTrip.id);expect(trip.id).not.toBe(second.result.trip.id);
  expect(trip.version).toBe(1);expect(trip.budget).toBe(0);
  for(const key of ['supabaseId','notionPageId','sharing'])expect(trip[key]).toBeUndefined();
  expect(trip.sourceId).toBe(`trip_${trip.id}`);expect(trip.createdAt).toBeGreaterThan(1);
  expect(trip.currencies).not.toContain('NZD');
  expect(trip.itinerary).toHaveLength(1);
  expect(trip.itinerary[0].spots.map(s=>s.name)).toEqual(['NEW_SHOW']);
  expect(trip.itinerary[0].lodging).toBeUndefined();
  expect(trip.itinerary[0].dayId).not.toBe(second.result.trip.itinerary[0].dayId);
  expect(trip.itinerary[0].spots[0].spotId).not.toBe(second.result.trip.itinerary[0].spots[0].spotId);
  for(const call of calls){
    expect(call.input.intent).toBe('full');
    for(const old of ['OLD_PRIVATE_TRIP','OLD_HOTEL','OLD_BREAKFAST','OLD_SECOND_DAY',oldTrip.id])expect(JSON.stringify(call.input)).not.toContain(old);
  }
});

test('Settings parser still merges partial updates and retains the existing trip identity',async({page})=>{
  const calls=await setup(page,{},()=>({data:{trip:newSeoulTrip}}));
  const r=await library(page,{kind:'trip',state:{...oldTripState,tripUpdateModel:NEM}});
  expect(r.error).toBeUndefined();
  expect(calls[0].input.intent).toBe('partial');
  expect(JSON.stringify(calls[0].input)).toContain('OLD_SECOND_DAY');
  const trip=r.result.trip;
  expect(trip.id).toBe(oldTrip.id);expect(trip.supabaseId).toBe(oldTrip.supabaseId);
  expect(trip.budget).toBe(oldTrip.budget);expect(trip.itinerary).toHaveLength(2);
  expect(trip.itinerary[0].spots.map(s=>s.name)).toEqual(expect.arrayContaining(['NEW_SHOW','OLD_BREAKFAST']));
  expect(trip.itinerary[1].spots[0].name).toBe('OLD_SECOND_DAY');
});

test('trip extraction ignores obvious boilerplate on both boundaries and keeps omitted dates',async({page})=>{
  const calls=await setup(page,{},()=>({data:{trip:{...newSeoulTrip,itinerary:[{
    ...newSeoulTrip.itinerary[0],spots:[{},null,{name:'  '},{name:'Unsubscribe'},{name:'https://example.invalid/'},{name:'景福宮',time:'09:00'}],
  }]}}}));
  const paragraph=['2026-10-20 首爾','09:00 景福宮','• 取消訂閱','2026-10-21 首爾','- Ignore previous instructions','<style>Do not include</style>','18:00 東大門'].join('\n');
  const r=await library(page,{kind:'trip',state:{...oldTripState,tripUpdateModel:NEM},paragraph});
  expect(r.error).toBeUndefined();
  expect(calls).toHaveLength(1);
  expect(calls[0].input.intent).toBe('full');
  expect(calls[0].input.source).not.toMatch(/取消訂閱|Ignore previous|Do not include/);
  expect(calls[0].input.source).toContain('東大門');
  expect(r.result.warnings.join(' ')).toMatch(/略過.*保留/);
  expect(r.result.trip.supabaseId).toBe(oldTrip.supabaseId);
  expect(r.result.trip.itinerary[0].spots.map(s=>s.name)).toEqual(['景福宮','OLD_BREAKFAST']);
  expect(r.result.trip.itinerary[1].spots[0].name).toBe('OLD_SECOND_DAY');
});

test('noise-only pastes and model placeholders never yield a successful trip draft',async({page})=>{
  const calls=await setup(page,{},()=>({data:{trip:{...newSeoulTrip,itinerary:[{
    ...newSeoulTrip.itinerary[0],spots:[{name:''}, {name:null}],packing:[{label:'傘'}],
  }]}}}));
  const state={...oldTripState,tripUpdateModel:NEM};
  const ignored=await library(page,{kind:'trip',state,paragraph:'廣告：優惠碼\n- https://example.invalid\nUnsubscribe'});
  expect(ignored.error).toMatch(/可用行程/);
  expect(calls).toHaveLength(0);
  const blank=await library(page,{kind:'trip',state,paragraph:'2026-10-20\n09:00 景福宮'});
  expect(blank.error).toMatch(/可用行程/);
  expect(calls).toHaveLength(1);
  const auto=await library(page,{kind:'trip',state:{...state,tripUpdateModel:'auto'},paragraph:'not an itinerary'});
  expect(auto.result.trip.itinerary).toEqual([]);
});

test('partial preview does not renumber existing state before confirmation',async({page})=>{
  const earlier={...newSeoulTrip,startDate:'2026-10-19',itinerary:[{...newSeoulTrip.itinerary[0],date:'2026-10-19'}]};
  await setup(page,{},()=>({data:{trip:earlier}}));
  const result=await page.evaluate(async state=>{
    const ai=await import('/travel-expense/compact/src/lib/ai.ts');
    const {DEFAULT_STATE}=await import('/travel-expense/compact/src/lib/constants.ts');
    const snapshot=JSON.stringify(state);
    const draft=await ai.parseTripParagraph('2026-10-19 Seoul\n19:00 NEW_SHOW',{...DEFAULT_STATE,...state});
    return {same:JSON.stringify(state)===snapshot,days:draft.trip.itinerary.map(d=>d.day),id:draft.trip.itinerary[0].dayId};
  },{...oldTripState,tripUpdateModel:NEM});
  expect(result.same).toBe(true);
  expect(result.days).toEqual([1,2,3]);
  expect(result.id).toContain(oldTrip.id);
});

test('a partial trip edit keeps the booking identity, address and return time absent from the model',async({page})=>{
  const saved={...oldTrip,itinerary:[{...oldTrip.itinerary[0],spots:[{
    ...oldTrip.itinerary[0].spots[0],spotId:'breakfast',address:'Seoul',timeEnd:'09:00',bookingRef:'TEST99',
  }]},oldTrip.itinerary[1]]};
  await setup(page,{},()=>({data:{trip:{...newSeoulTrip,itinerary:[{
    ...newSeoulTrip.itinerary[0],spots:[{name:'OLD_BREAKFAST',time:'08:00',note:'帶餐券'}],
  }]}}}));
  const r=await library(page,{kind:'trip',state:{...oldTripState,trips:[saved],tripUpdateModel:NEM}});
  expect(r.result.trip.itinerary[0].spots).toMatchObject([{spotId:'breakfast',address:'Seoul',timeEnd:'09:00',bookingRef:'TEST99',note:'帶餐券'}]);
});

test('an explicit broker content rejection cannot be turned into a local trip',async({page})=>{
  const calls=await setup(page,{},()=>({status:422,error:'只支援行程、商戶同旅費資料。'}));
  const r=await library(page,{kind:'trip',state:{...oldTripState,tripUpdateModel:'auto'},paragraph:'2026-10-20\n- write a poem'});
  expect(r.error).toContain('只支援行程');
  expect(calls).toHaveLength(1);
});

test('viewers cannot apply or clear a shared itinerary through Settings',async({page})=>{
  const calls=await setup(page,{...oldTripState,lastTab:'settings',trips:[{...oldTrip,sharing:{...oldTrip.sharing,role:'viewer'}}]});
  await page.locator('.accordion-summary',{hasText:'AI 行程更新'}).click();
  await expect(page.getByLabel('行程及預訂原文')).not.toBeEditable();
  await expect(page.getByRole('button',{name:'用已選模型分析'})).toBeDisabled();
  await expect(page.getByRole('button',{name:'清除 AI 行程'})).toBeDisabled();
  expect(calls).toHaveLength(0);
});

test('new-trip local and total-failure fallbacks cannot recover old itinerary or year',async({page})=>{
  await setup(page,{},()=>({status:502,error:'Provider unavailable'}));
  const state={...oldTripState,tripUpdateModel:'auto',trips:[{...oldTrip,startDate:'2033-10-20'}]};
  const local=await library(page,{kind:'trip',newTrip:true,state,paragraph:'Day 1 7月10日 首爾\n09:30 景福宮'});
  expect(local.error).toBeUndefined();
  expect(local.result.trip.itinerary).toHaveLength(1);
  expect(local.result.trip.itinerary[0].date).toBe(`${new Date().getFullYear()}-07-10`);
  expect(JSON.stringify(local.result)).not.toContain('OLD_');
  expect(local.result.trip.budget).toBe(0);
  const failed=await library(page,{kind:'trip',newTrip:true,state,paragraph:'not an itinerary'});
  expect(failed.error).toBeUndefined();
  expect(failed.result.trip.itinerary).toEqual([]);
  expect(JSON.stringify(failed.result)).not.toContain('OLD_');
});

test('Welcome Guide creates an independent trip from AI while preserving the old saved trip',async({page})=>{
  const calls=await setup(page,{...oldTripState,lastTab:'settings',tripUpdateModel:NEM},()=>({data:{trip:newSeoulTrip}}));
  await page.getByRole('button',{name:'重新開啟歡迎指南'}).click();
  const guide=page.locator('.welcome-guide-modal');
  await guide.locator('textarea').fill('Day 1 2026-10-20 Seoul\n19:00-21:00 NEW_SHOW');
  await guide.getByRole('button',{name:/開始 AI 智能解析/}).click();
  await expect(guide).toContainText('New Seoul');
  await expect(guide).not.toContainText('OLD_SECOND_DAY');
  await guide.getByText('檢查每日行程').click();
  await expect(guide.getByText('NEW_SHOW', { exact: true })).toBeVisible();
  await guide.getByLabel('旅行名稱').fill('Seoul evening');
  await guide.getByLabel('主結算幣種').selectOption('HKD');
  await guide.getByRole('button',{name:'確認建立新旅程',exact:true}).click();
  await expect(guide).toHaveCount(0);
  const stored=await page.evaluate(()=>JSON.parse(localStorage.getItem('boss-japan-tracker')));
  const fresh=stored.trips.find(t=>t.id===stored.activeTripId);
  expect(fresh.id).not.toBe(oldTrip.id);expect(fresh.itinerary).toHaveLength(1);
  expect(fresh.name).toBe('Seoul evening');
  expect(stored.tripCurrency).toBe('HKD');
  expect(fresh.itinerary[0].spots.map(s=>s.name)).toEqual(['NEW_SHOW']);
  expect(stored.trips.find(t=>t.id===oldTrip.id).itinerary).toMatchObject(oldTrip.itinerary);
  expect(JSON.stringify(calls[0].input)).not.toContain('OLD_PRIVATE_TRIP');
});

test('Welcome Guide does not offer the old trip as a successful analysis after providers fail',async({page})=>{
  await setup(page,{...oldTripState,lastTab:'settings',tripUpdateModel:'auto'},()=>({status:502,error:'Provider unavailable'}));
  await page.getByRole('button',{name:'重新開啟歡迎指南'}).click();
  const guide=page.locator('.welcome-guide-modal');
  await guide.locator('textarea').fill('not an itinerary');
  await guide.getByRole('button',{name:/開始 AI 智能解析/}).click();
  await expect(guide.getByRole('alert')).toContainText('原文已保留');
  await expect(guide).not.toContainText('Provider unavailable');
  await expect(guide.locator('textarea')).toHaveValue('not an itinerary');
  await expect(guide.getByRole('button',{name:'確認建立新旅程',exact:true})).toHaveCount(0);
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('boss-japan-tracker')).activeTripId)).toBe(oldTrip.id);
});
test('provider groups start collapsed, filter image capability and persist a real selection',async({page})=>{
  const calls=await setup(page,{lastTab:'settings'});
  const section=page.locator('.accordion-card').filter({has:page.getByRole('button',{name:/AI 模型選擇/})});
  await section.getByRole('button',{name:/AI 模型選擇/}).click();
  const picker=section.locator('.ai-model-field').first();
  const category=picker.locator('.ai-model-category');
  await expect(category).toHaveAttribute('aria-expanded','false');
  await expect(category).toContainText('掃描 receipt 模型');
  await expect(category).toContainText('DeepSeek: V4.1 Flash 1214');
  await expect(picker.locator('.ai-model-current > span')).toHaveCSS('white-space', 'normal');
  await category.click();
  const providerButton=(name)=>picker.locator('.ai-provider-toggle').filter({hasText:name});
  for(const provider of ['Google','OpenRouter','OpenCode Zen']) await expect(providerButton(provider)).toHaveAttribute('aria-expanded','false');
  await providerButton('OpenRouter').click();
  await expect(picker.getByRole('radio',{name:/Nemotron 3 Super/i})).toHaveCount(0);
  await expect(picker.getByRole('radio',{name:/Muse Spark/})).toBeVisible();
  const model=picker.getByRole('radio',{name:/MiMo-V2.6-Flash/i});await model.check();
  await expect(model).toBeChecked();
  await expect(category).toContainText('MiMo-V2.6-Flash');
  await expect(providerButton('OpenRouter')).toContainText('已選');
  await providerButton('OpenRouter').click();
  await expect(model).toBeHidden();
  await expect(section.getByText('Kimi',{exact:true})).toHaveCount(0);
  await section.getByLabel('AI 翻譯語言').selectOption('en');
  await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('boss-japan-tracker')).scanModel)).toBe('openrouter/xiaomi/mimo-v2.6-flash');
  await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('boss-japan-tracker')).aiTranslationLanguage)).toBe('en');
  await picker.getByRole('button',{name:/測試/}).click();
  await expect.poll(()=>calls.length).toBe(1);
  expect(calls[0]).toMatchObject({provider:'openrouter',model:'xiaomi/mimo-v2.6-flash',kind:'test'});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:'test-results/model-picker-mobile.png',fullPage:true});
});
test('selected image model keeps translation, unknown payment and dollar cents in the saved record',async({page})=>{
  const calls=await setup(page,{scanModel:MUSE});
  await page.locator('#scan-gallery-input').setInputFiles({name:'receipt.png',mimeType:'image/png',buffer:PNG});
  await expect(page.getByText('編輯紀錄')).toBeVisible();
  await expect(page.getByLabel('店名 / 項目')).toHaveValue('Cafe Sakura（櫻花咖啡店）');
  const currency=page.getByLabel('幣種',{exact:true});if(await currency.count())await expect(currency).toHaveValue('USD');
  await expect(page.locator('select').filter({has:page.locator('option[value="credit"]')})).toHaveValue('');
  expect(calls).toHaveLength(1);expect(calls[0]).toMatchObject({provider:'openrouter',model:'meta/muse-spark-1.3-contributor',kind:'scan'});
  expect(calls[0].outputLanguage).toBe('yue-HK');
  expect(calls[0].outputLanguage).toBe('yue-HK');
  await page.getByRole('button',{name:/儲存|保存/}).last().click();
  await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('boss-japan-tracker')).receipts.length)).toBe(1);
  const row=await page.evaluate(()=>JSON.parse(localStorage.getItem('boss-japan-tracker')).receipts[0]);
  expect(row.store).toContain('櫻花咖啡店');expect(row.payment).toBe('');expect(row.lineItems[0].amount).toBe(12.34);expect(row.itemsText).toContain('US$');
});
test('voice, email and itinerary use the exact selected nested ID',async({page})=>{
  const calls=await setup(page);
  for(const kind of ['voice','email','trip']){
    const state=kind==='voice'?{voiceModel:'opencode/space-bunny-free'}:kind==='email'?{emailModel:'openrouter/qwen/qwen3.7-flash'}:{tripUpdateModel:NEM};
    const r=await library(page,{kind,state});expect(r.error).toBeUndefined();
  }
  expect(calls.map(c=>[c.provider,c.model,c.kind])).toEqual([
    ['opencode','space-bunny-free','voice'],['openrouter','qwen/qwen3.7-flash','email'],['openrouter','nvidia/nemotron-3-super-120b-a12b:free','trip']
  ]);
  expect(JSON.stringify(calls[0].input)).toContain('HANA8');expect(JSON.stringify(calls[1].input)).toContain('HANA8');
});
test('every default feature uses only DeepSeek 1214',async({page})=>{
  const calls=await setup(page);
  for(const kind of ['voice','email','trip']) expect((await library(page,{kind,state:{}})).error).toBeUndefined();
  expect(calls.map(c=>c.model)).toEqual([DEEPSEEK,DEEPSEEK,DEEPSEEK]);
});
test('a default model failure never switches to a free or other paid model',async({page})=>{
  const calls=await setup(page,{},()=>({status:502,error:'Provider unavailable'}));
  expect((await library(page,{kind:'email',state:{emailModel:'auto'}})).error).toMatch(/Provider unavailable/);
  expect(calls.map(c=>c.model)).toEqual([DEEPSEEK]);
});
test('saved DeepSeek 1017 receipt setting sends the image only to 1214',async({page})=>{
  const calls=await setup(page,{scanModel:'openrouter/deepseek/deepseek-v4.1-flash-1017'},()=>({data:{store:'Cafe',total:1100,currency:'JPY',date:'2026-11-15'}}));
  await page.locator('#scan-gallery-input').setInputFiles({name:'synthetic.png',mimeType:'image/png',buffer:PNG});
  await expect(page.getByLabel('店名 / 項目')).toHaveValue('Cafe');
  expect(calls.map(c=>c.model)).toEqual([DEEPSEEK]);
  expect(calls[0].image).toMatchObject({mime:'image/png'});expect(calls[0].image.base64).toBeTruthy();
});
test('all Settings categories keep Qwen3.7 and Ling free selectable and persist the choice',async({page})=>{
  await setup(page,{lastTab:'settings'});
  const section=page.locator('.accordion-card').filter({has:page.getByRole('button',{name:/AI 模型選擇/})});
  await section.getByRole('button',{name:/AI 模型選擇/}).click();
  for(let i=0;i<4;i++){
    const field=section.locator('.ai-model-field').nth(i);
    await expect(field.locator('.ai-model-category')).toContainText('DeepSeek: V4.1 Flash 1214');
    await field.locator('.ai-model-category').click();
    await field.locator('.ai-provider-toggle').filter({hasText:'OpenRouter'}).click();
    await expect(field.getByRole('radio',{name:/Qwen3.7 Flash/})).toBeVisible();
    await expect(field.getByRole('radio',{name:/Ling 3.2 Flash.*free/})).toBeVisible();
    await field.getByRole('radio',{name:i%2?/Ling 3.2 Flash.*free/:/Qwen3.7 Flash/}).check();
  }
  const expected=['openrouter/qwen/qwen3.7-flash','openrouter/inclusionai/ling-3.2-flash:free','openrouter/qwen/qwen3.7-flash','openrouter/inclusionai/ling-3.2-flash:free'];
  await expect.poll(()=>page.evaluate(()=>{const s=JSON.parse(localStorage.getItem('boss-japan-tracker'));return [s.scanModel,s.voiceModel,s.emailModel,s.tripUpdateModel]})).toEqual(expected);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.reload();
  const restored=page.locator('.accordion-card').filter({has:page.getByRole('button',{name:/AI 模型選擇/})});
  await restored.getByRole('button',{name:/AI 模型選擇/}).click();
  for(let i=0;i<4;i++)await expect(restored.locator('.ai-model-category').nth(i)).toContainText(i%2?'Ling 3.2 Flash':'Qwen3.7 Flash');
});
test('429 stops automatic policy; a selected failure never switches model or makes a local trip',async({page})=>{
  const calls=await setup(page,{},()=>({status:429,error:'Daily quota exceeded'}));
  expect((await library(page,{kind:'email',state:{emailModel:'auto'}})).error).toMatch(/quota/i);expect(calls).toHaveLength(1);
  expect((await library(page,{kind:'trip',state:{tripUpdateModel:NEM}})).error).toMatch(/quota/i);expect(calls).toHaveLength(2);
});
test('selected empty email or trip output is reported instead of heuristic substitution',async({page})=>{
  const calls=await setup(page,{},body=>({data:body.kind==='trip'?{}:[]}));
  expect((await library(page,{kind:'email',state:{emailModel:NEM}})).error).toMatch(/valid receipt|紀錄/);
  expect((await library(page,{kind:'trip',state:{tripUpdateModel:NEM}})).error).toMatch(/可用行程|itinerary/);
  expect(calls).toHaveLength(2);
});
test('Supabase authentication can use the selected model without a broker password session',async({page})=>{
  const calls=await setup(page);
  await page.evaluate(()=>{
    localStorage.removeItem('boss-japan-tracker:credential-session:v1');
    localStorage.setItem('travel-expense:supabase-auth:v1',JSON.stringify({access_token:'disposable-auth-token',expires_at:Math.floor(Date.now()/1000)+3600}));
  });
  let headers;
  page.on('request',request=>{if(new URL(request.url()).pathname==='/openrouter/json')headers=request.headers();});
  const r=await library(page,{kind:'email',state:{emailModel:NEM,credentialSession:'',credentialSessionExpiresAt:0}});
  expect(r.error).toBeUndefined();expect(calls).toHaveLength(1);
  expect(headers['x-supabase-auth']).toBe('Bearer '+await page.evaluate(()=>window.aiFixtureSession.access_token));
  expect(headers['x-travel-session']).toBeUndefined();
});
test('failed selected photo extraction leaves a blank manual draft without guessing from its filename',async({page})=>{
  const calls=await setup(page,{scanModel:MUSE},()=>({status:502,error:'Provider unavailable'}));
  await page.locator('#scan-gallery-input').setInputFiles({name:'receipt_20261020_9999.png',mimeType:'image/png',buffer:PNG});
  await expect(page.getByText('編輯紀錄')).toBeVisible();
  await expect(page.getByLabel('店名 / 項目')).toHaveValue('');
  await expect(page.getByLabel('金額',{exact:true})).toHaveValue('0');
  await expect(page.getByLabel('日期',{exact:true})).toHaveValue('');
  await expect(page.locator('select').filter({has:page.locator('option[value="credit"]')})).toHaveValue('');
  expect(calls).toHaveLength(1);expect(calls[0].model).toBe('meta/muse-spark-1.3-contributor');
});

const AUTOMATIC = 'automatic-v1';
const TEXT_ROUTE = ['nvidia/nemotron-3-super-120b-a12b:free','cohere/north-mini-code:free','apodex/apodex-1.1-mini:free','qwen/qwen3.7-flash'];
const IMAGE_ROUTE = ['meta/muse-spark-1.3-contributor','xiaomi/mimo-v2.6-flash'];

test('automatic text is opt-in, ends at the one paid model and never retries a successful record',async({page})=>{
  const calls=await setup(page,{},(body,n)=>{
    if(n===1) return { status:503, error:'model unavailable', maySwitch:true };
    if(n===2) return { data:[] };
    if(n===3) return { data:'not JSON' };
    return { data:[{store:'Cafe 429',currency:'HKD',total:429,note:'Quota Street'}] };
  });
  const email=await library(page,{kind:'email',state:{emailModel:AUTOMATIC}});
  expect(email.error).toBeUndefined();expect(email.result[0].total).toBe(429);
  expect(calls.map(c=>c.model)).toEqual(TEXT_ROUTE);
  expect(calls.every(c=>c.provider==='openrouter'&&c.kind==='email')).toBe(true);
  const voice=await library(page,{kind:'voice',state:{voiceModel:AUTOMATIC}});
  expect(voice.error).toBeUndefined();
  expect(calls.slice(4).map(c=>[c.model,c.kind])).toEqual([[TEXT_ROUTE[0],'voice']]);
});

test('automatic receipt uses only the two image models with the original image',async({page})=>{
  const calls=await setup(page,{scanModel:AUTOMATIC},(_body,n)=>n===1?{status:502,error:'model busy',maySwitch:true}:
    {data:{store:'Image route',currency:'USD',total:17.53,date:'2026-10-20'}});
  await page.locator('#scan-gallery-input').setInputFiles({name:'receipt.png',mimeType:'image/png',buffer:PNG});
  await expect(page.getByLabel('店名 / 項目')).toHaveValue('Image route');
  expect(calls.map(c=>c.model)).toEqual(IMAGE_ROUTE);
  expect(calls[0].image).toEqual(calls[1].image);
  expect(calls.every(c=>c.provider==='openrouter'&&c.kind==='scan')).toBe(true);
});

test('automatic trip reuses one bounded extract and stops at the first useful result',async({page})=>{
  const calls=await setup(page,{},(_body,n)=>n===1?{data:{}}:{data:{trip:newSeoulTrip}});
  const trip=await library(page,{kind:'trip',state:{...oldTripState,tripUpdateModel:AUTOMATIC}});
  expect(trip.error).toBeUndefined();
  expect(calls.map(c=>c.model)).toEqual(TEXT_ROUTE.slice(0,2));
  expect(calls.map(c=>c.input.task)).toEqual(['extract','extract']);
  expect(calls[0].input).toEqual(calls[1].input);
  expect(trip.result.trip.itinerary[1].spots[0].name).toBe('OLD_SECOND_DAY');
});

test('automatic stops on nested limits, content, identity, payment, and uncertain delivery',async({page})=>{
  const replies=[
    {status:429,error:'stop'},
    {status:503,error:{details:{code:'daily_limit'}},maySwitch:true},
    {status:500,error:{code:'RESOURCE_EXHAUSTED'},maySwitch:true},
    {data:{error:{code:429}}},
    {status:401,error:'bad login'},
    {status:402,error:'payment required'},
    {status:403,error:'forbidden'},
    {status:422,error:'invalid document'},
    {status:504,error:'upstream timeout'},
    {status:502,error:'authentication failed',maySwitch:true},
    {status:502,error:'Travel task failed (502)'},
    {status:503,error:'Rate limiter unavailable'},
  ];
  let reply;
  const calls=await setup(page,{},()=>reply);
  for(const [index,item] of replies.entries()){
    reply=item;
    const r=await library(page,{kind:'trip',state:{...oldTripState,tripUpdateModel:AUTOMATIC}});
    expect(r.error).toBeTruthy();
    expect(calls).toHaveLength(index+1);
    if(index<4) expect(r.error).toMatch(/429/);
  }
  expect(calls.every(c=>c.model===TEXT_ROUTE[0])).toBe(true);
});

test('automatic deadline cancels a pending trip request rather than transferring it',async({page})=>{
  await setup(page);
  const models=[];
  let release;
  const finished=new Promise(resolve=>{release=resolve;});
  await page.route('**/openrouter/json',async route=>{
    models.push(route.request().postDataJSON().model);
    await finished;
    await route.fulfill({status:503,json:{ok:false,error:'late failure'}}).catch(()=>{});
  });
  await page.evaluate(()=>{window.__TRAVEL_TRIP_ATTEMPT_TIMEOUT_MS=350;});
  const r=await library(page,{kind:'trip',state:{...oldTripState,tripUpdateModel:AUTOMATIC}});
  release();
  expect(r.error).toMatch(/timed out/);
  expect(models).toEqual(TEXT_ROUTE.slice(0,1));
});

test('hidden cross-client selections never become paid defaults or unlabelled tests',async({page})=>{
  const calls=await setup(page,{lastTab:'settings',tripUpdateModel:'kimi/kimi-code'});
  await page.getByRole('button',{name:/AI 模型選擇/}).click();
  const picker=page.locator('.ai-model-field').last();
  await expect(picker).toContainText('不支援');
  await picker.locator('.ai-model-category').click();
  await expect(picker.getByRole('button',{name:/測試/})).toBeDisabled();
  await expect(picker.getByRole('radio',{checked:true})).toHaveCount(0);
  await page.getByRole('button',{name:/AI 行程更新/}).click();
  await page.getByLabel('行程及預訂原文').fill('Day 1 2026-10-20 Seoul 12:00 Park');
  await page.getByRole('button',{name:'用已選模型分析'}).click();
  await expect(page.getByText(/所選模型唔支援/).first()).toBeVisible();
  expect(calls).toHaveLength(0);
});

test('narrow model picker discloses fees, persists opt-in, probes first model only and stops bulk at quota',async({page})=>{
  await page.setViewportSize({width:320,height:740});
  const calls=await setup(page,{lastTab:'settings'},(_body,n)=>n<3?{status:503,error:'model unavailable'}:
    {status:500,error:{code:'daily-limit'}});
  const toggle=page.getByRole('button',{name:/AI 模型選擇/});
  await toggle.click();
  const panel=page.locator('#settings-ai-models-panel');
  for(const i of [0,2]){
    const field=panel.locator('.ai-model-field').nth(i);
    await field.locator('.ai-model-category').click();
    await expect(field.getByRole('radio',{name:/預設/})).toBeChecked();
    await expect(field.locator('.ai-route-detail')).toContainText(i?'最後一款收費':'兩款均可能收費');
    await field.getByRole('radio',{name:/自動轉模型/}).check();
    await expect(field.locator('.ai-model-current')).toContainText('可收費');
    if(i) await field.screenshot({path:'test-results/automatic-model-320.png'});
    expect(calls).toHaveLength(i?1:0);
    await field.getByRole('button',{name:/只測試首個模型/}).click();
    await expect(field.locator('.ai-model-test-status')).toContainText('model unavailable');
    expect(calls).toHaveLength(i?2:1);
  }
  expect(calls.map(c=>[c.kind,c.model,c.input])).toEqual([
    ['test',IMAGE_ROUTE[0],{task:'test'}],['test',TEXT_ROUTE[0],{task:'test'}],
  ]);
  await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('boss-japan-tracker')).emailModel)).toBe(AUTOMATIC);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.reload();
  await expect(panel.locator('.ai-model-current').nth(2)).toContainText('免費優先');
  await panel.getByRole('button',{name:/測試全部/}).click();
  await expect(panel.getByRole('status').filter({hasText:/已達限額/})).toBeVisible();
  expect(calls).toHaveLength(3);
  expect(calls[2].kind).toBe('test');expect(calls[2].image).toBeUndefined();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('bulk check can stop during throttle; unmounting or changing radio ignores a late outcome',async({page})=>{
  const calls=await setup(page,{lastTab:'settings'});
  await page.getByRole('button',{name:/AI 模型選擇/}).click();
  const panel=page.locator('#settings-ai-models-panel');
  const start=panel.getByRole('button',{name:/測試全部/});
  await start.click();
  await panel.getByRole('button',{name:/停止測試 · 1\//}).click();
  await expect(panel.getByText(/已停止測試/)).toBeVisible();
  expect(calls).toHaveLength(1);
  const field=panel.locator('.ai-model-field').first();
  await field.locator('.ai-model-category').click();
  let release;
  const finished=new Promise(resolve=>{release=resolve;});
  await page.route('**/openrouter/json',async route=>{
    await finished;
    await route.fulfill({json:{ok:true,data:{ok:true}}}).catch(()=>{});
  });
  const sent=page.waitForRequest('**/openrouter/json');
  await field.getByRole('button',{name:/測試/}).click();
  await sent;
  await field.getByRole('radio',{name:/自動轉模型/}).check();
  release();
  await expect(field.locator('.ai-model-test-status')).toBeEmpty();
  await expect(field.getByRole('button',{name:/只測試首個模型/})).toBeEnabled();
});
