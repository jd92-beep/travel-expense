const {test,expect}=require('@playwright/test');
const origin=process.env.COMPACT_TEST_ORIGIN || 'http://127.0.0.1:8903';
const date='2026-12-01', id='97000000-0000-4000-8000-000000000001';
const cases=[
  ['default',320],['pocket_planner',360],['default',390],['japan_ukiyoe',390],['night_ledger',414],
  ['alpine_postcard',768],['harbor_blueprint',1024],['default',1280],
];
const themes=['japan_washi','korea_editorial','taiwan_nightmarket','europe_rail','global_journal','tokyo_neon','tropical_candy','uk_london','nordic_aurora','mexico_fiesta','india_holi','egypt_nile','china_shanshui','brazil_carnival','sketch_notebook','marshmallow_cloud','kids_blocks','kawaii_sticker','cyberpunk_hud','pixel_quest','japan_ukiyoe','korea_dancheong','night_ledger','harbor_blueprint','sunset_terrace','pocket_planner','alpine_postcard'];
const covered=new Set(cases.map(([theme])=>theme));
for (const theme of themes) if (!covered.has(theme)) cases.push([theme,390]);
cases.push(['default',320,'long-unavailable']);
const capture = (theme,width)=>[['default',320],['default',390],['default',1280],['night_ledger',414],['alpine_postcard',768],['japan_ukiyoe',390]].some(([t,w])=>t===theme&&w===width);
for (const [theme,width,variant='normal'] of cases) {
  test(`day layout ${theme} ${width}${variant==='normal'?'':' '+variant}`,async({page},info)=>{
    await page.setViewportSize({width,height:930});
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.addInitScript(({id,date,theme,variant})=>{
      window.__disable_supabase_configured=true;
      const store=localStorage;
      store.setItem('travel-expense:supabase-auth:v1',JSON.stringify({user:{id},access_token:'synthetic-test-token',expires_at:Date.now()/1000+300}));
      store.setItem('travel-expense-react:device-trust:v1',JSON.stringify({ok:true,exp:Date.now()+60000}));
      store.setItem('boss-japan-tracker:state:supabase:'+id,JSON.stringify({
        schemaVersion:4,activeTripId:'route-demo',lastTab:'timeline',tripName:'九龍半日遊',receipts:[],rateMode:'fixed',tripCurrency:'HKD',themePreference:theme,
        trips:[{id:'route-demo',active:true,name:'九龍半日遊',startDate:date,endDate:date,currencies:['HKD'],itinerary:[
          {date,day:1,region:'香港',city:'香港',timezone:'Asia/Hong_Kong',spots:[
            {type:'sightseeing',name:variant==='normal'?'香港藝術館':'香港藝術館中庭展覽及海旁公共入口（由梳士巴利道進入）',time:'10:00',address:'尖沙咀梳士巴利道 10 號'},
            {type:'sightseeing',name:'提醒：記得去食嘢',time:'10:30',address:'應忽略嘅匯入地址'},
            {type:'sightseeing',name:variant==='normal'?'香港西九龍站':'香港西九龍站 Art Park and West Kowloon Cultural District Meeting Point',time:'11:30',address:'西九龍海庭道 3 號'}]}]}]
      }));
    },{id,date,theme,variant});
    let requests=0;
    await page.route('**/itinerary-route-times',async route=>{
      requests++;
      // As with the visible links, use the supplied addresses verbatim (no guessed locality).
      expect(route.request().postDataJSON()).toEqual({origin:'尖沙咀梳士巴利道 10 號',destination:'西九龍海庭道 3 號'});
      await route.fulfill({json:{ok:true,drive:{seconds:420,sourceUrl:null},transit:variant==='normal'?{seconds:540,sourceUrl:null}:null}});
    });
    await page.goto(origin+'/travel-expense/compact/#timeline');
    const skip=page.getByRole('button',{name:/跳過，直接入 App/});
    if(await skip.isVisible()){page.once('dialog',d=>d.accept());await skip.click();}
    const day=page.locator('.timeline-day').filter({hasText:'香港藝術館'});
    const leg=day.locator('.itinerary-route-estimate');
    await expect(leg).toHaveCount(1);
    expect(requests).toBe(0);
    page.once('dialog',d=>d.accept());
    await day.getByRole('button',{name:'開啟本日車程估算'}).click();
    await leg.scrollIntoViewIfNeeded();
    await expect(leg.getByRole('link',{name:/^自駕/})).toContainText('7 分鐘');
    if(variant!=='normal') {
      await expect(leg.getByRole('link',{name:/^公共交通/})).toContainText('未有估算');
      await expect(leg.getByRole('link',{name:/^公共交通/})).toHaveAttribute('href',/travelmode=transit/);
    }
    if (variant==='normal' && capture(theme,width)) {
      await page.setViewportSize({width,height:1900});
      await page.evaluate(()=>window.scrollTo(0,0));
      await day.screenshot({path:info.outputPath(`Itinerary-${theme}-${width}.png`),animations:'disabled',style:'.journey-skip-link,.app-floating-dock-mobile,.journey-topbar,.journey-desktop-nav,.journey-mobile-nav{visibility:hidden!important;}'});
    }
    await page.setViewportSize({width,height:930});
    const view=await day.evaluate(d=>{
      const rect=s=>d.querySelector(s).getBoundingClientRect(), card=rect('.schedule-stop-card'), leg=rect('.itinerary-route-estimate');
      const nodes=[...d.querySelectorAll('.schedule-stop-node')].map(n=>n.getBoundingClientRect());
      const spectrum=rect('.schedule-spectrum');
      const buttons=[...d.querySelectorAll('.itinerary-route-estimate__modes a')].filter(a=>a.classList.contains('itinerary-route-estimate__mode')).map(n=>n.getBoundingClientRect());
      return {inset:leg.left-card.left, edge:leg.right-card.right, railGap:Math.abs(spectrum.bottom-(nodes.at(-1).top+nodes.at(-1).height/2)), separation:leg.left-spectrum.right,
       widths:[...d.querySelectorAll('.itinerary-route-estimate__tile')].map(e=>e.getBoundingClientRect().width),heights:buttons.map(b=>b.height),
       modeTextWrap:[...d.querySelectorAll('.itinerary-route-estimate__mode span')].some(e=>e.getBoundingClientRect().height>21),
       buttonSpill:[...d.querySelectorAll('.itinerary-route-estimate__mode')].some(a=>a.scrollWidth>a.clientWidth+1),
       pageOverflow:document.documentElement.scrollWidth>innerWidth+1,theme:document.documentElement.dataset.appTheme};
    });
    expect(view.pageOverflow).toBe(false);
    expect(view.buttonSpill).toBe(false);
    expect(view.modeTextWrap).toBe(false);
    const durationFits = await leg.locator('.itinerary-route-estimate__mode strong').evaluateAll(nodes =>
      nodes.length > 0 && nodes.every(n => n.getBoundingClientRect().height <= parseFloat(getComputedStyle(n).lineHeight) + 1));
    expect(durationFits, 'a single-digit minute estimate should fit on one line').toBe(true);
    if (theme !== 'default') expect(view.theme).toBe(theme);
    if(theme==='japan_ukiyoe') {
      const inks=await day.evaluate(d=>['.timeline-day-title','.schedule-zone'].map(selector=>getComputedStyle(d.querySelector(selector)).color));
      expect(inks[1]).toBe(inks[0]);
    }
    expect(Math.abs(view.inset)).toBeLessThan(2);
    expect(Math.abs(view.edge)).toBeLessThan(2);
    expect(view.railGap).toBeLessThan(3);
    expect(view.separation).toBeGreaterThan(8);
    expect(view.heights.every(h=>h>=43)).toBe(true);
    expect(Math.abs(view.widths[0]-view.widths[1])).toBeLessThan(2);
    const reminder=day.locator('.timeline-event').filter({hasText:'提醒：記得去食嘢'});
    await expect(reminder).not.toContainText('應忽略嘅匯入地址');
    await expect(reminder.getByRole('link',{name:'地圖'})).toHaveCount(0);
    const compact=await reminder.evaluate(e=>{
      const card=e.querySelector('.schedule-stop-card').getBoundingClientRect();
      const action=e.querySelector('.timeline-route-actions').getBoundingClientRect();
      const title=e.querySelector('.timeline-main').getBoundingClientRect();
      const nextLeg=e.parentElement.nextElementSibling?.querySelector('.itinerary-route-estimate')?.getBoundingClientRect();
      return {height:card.height,editAtRight:action.left>=title.right-1,gap:nextLeg?nextLeg.top-card.bottom:0};
    });
    expect(compact.height).toBeLessThan(90);
    expect(compact.editAtRight).toBe(true);
    expect(compact.gap).toBeLessThan(30);
    await expect(page.getByRole('navigation',{name:'選擇地圖站點'}).getByRole('button',{name:/記得去食嘢/})).toHaveCount(0);
    expect(requests).toBe(1);
  });
}
