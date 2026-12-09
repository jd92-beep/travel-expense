import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/index.js';

const owner='97000000-0000-4000-8000-000000000001';
const settings={ALLOWED_ORIGINS:'https://fixture.invalid',SUPABASE_URL:'https://route-fixture.supabase.co',
  SUPABASE_PUBLISHABLE_KEY:'fixture',SUPABASE_ANON_KEY:'fixture',GOOGLE_MAPS_MCP_OWNER_ID:owner,
  GOOGLE_MAPS_MCP_API_KEY:'not-a-real-key',GOOGLE_MAPS_MCP_ROUTES_ENABLED:'1'};
const search={origin:'Hong Kong Museum of Art',destination:'West Kowloon Station'};
test('only the owner can resolve a public leg; uses the shortest valid route per mode',async t=>{
  const calls=[]; let reservations=0; let match=owner; let quotaStatus=200;
  const env={...settings,RATE_LIMITER:{idFromName:id=>id,get:()=>({fetch:async()=>{
    reservations++; return new Response('{}',{status:quotaStatus});
  }})}};
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    if (url==='https://route-fixture.supabase.co/auth/v1/user') return Response.json({id:match});
    assert.equal(url,'https://mapstools.googleapis.com/mcp');
    assert.equal(new Headers(options.headers).get('authorization'),null);
    const req=JSON.parse(options.body);
    calls.push(req.params.arguments);
    assert.equal(req.params.name,'compute_routes');
    const attribution={title:'Google Maps',url:'https://www.google.com/maps/dir/?api=1'};
    const routes=req.params.arguments.travel_mode==='DRIVE' ? [{duration:'1100s',attribution},
      {duration:'625.5s',attribution},{duration:'-1s',attribution}] : [];
    return Response.json({jsonrpc:'2.0',id:req.id,result:{structuredContent:{routes}}});
  });
  const request=(body=search,config=env,auth=true)=>worker.fetch(new Request('https://fixture.invalid/itinerary-route-times',{
    method:'POST',headers:{Origin:'https://fixture.invalid','Content-Type':'application/json',...(auth?{'X-Supabase-Auth':'Bearer fixture-user'}:{})},body:JSON.stringify(body)
  }),config);
  assert.equal((await request(search,env,false)).status,401);
  match='97000000-0000-4000-8000-000000000002';
  assert.equal((await request()).status,403);
  match=owner;
  assert.equal((await request(search,{...env,GOOGLE_MAPS_MCP_ROUTES_ENABLED:''})).status,503);
  assert.equal((await request({...search,notes:'private'})).status,400);
  assert.equal((await request({...search,departureTime:'2020-01-01T14:00:00Z'})).status,400);
  assert.equal(calls.length,0);
  assert.equal(reservations,0);
  const response=await request();
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.deepEqual(await response.json(),{ok:true,drive:{seconds:626,sourceUrl:'https://www.google.com/maps/dir/?api=1'},transit:null});
  assert.equal(reservations,2);
  assert.deepEqual(calls.map(x=>x.travel_mode).sort(),['DRIVE','TRANSIT']);
  for(const args of calls) assert.deepEqual(args,{origin:{address:search.origin},destination:{address:search.destination},travel_mode:args.travel_mode,compute_alternative_routes:true});
  quotaStatus=429;
  const quota=await request();
  assert.equal(quota.status,429);
  assert.equal(calls.length,2);
});
