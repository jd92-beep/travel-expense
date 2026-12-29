// Only the browser test intercepts this module. The app receives a resolved Google session.
async function installPersonalAi(page, providers = ['openrouter'], scopedApp = true, client = 'compact') {
  if (!['react', 'compact'].includes(client)) throw new Error('Unexpected client.');
  await page.addInitScript((providers) => {
    const id = '97000000-0000-4000-8000-000000000001';
    const issuer = 'https://fixture.supabase.co/auth/v1';
    const sid = 'fixture-session-a';
    const claims = {iss:issuer,sub:id,session_id:sid,exp:Date.now()/1000+3600,amr:[{method:'oauth'}]};
    const envelope = {version:1,iv:'AAAAAAAAAAAAAAAA',ciphertext:'QUJDRA=='};
    const prefix = 'travel-expense:personal-ai:v1:'+encodeURIComponent(issuer)+':'+id+':';
    window.aiFixtureSession = {access_token:'fixture.'+btoa(JSON.stringify(claims))+'.fixture',expires_at:claims.exp,
      user:{id,email:'traveller@example.invalid',identities:[{provider:'google'}]}};
    window.installAiFixtureStorage = () => {
    localStorage.setItem(prefix+'session',JSON.stringify({id:sid,grant:envelope}));
    for (const p of providers) localStorage.setItem(prefix+p,JSON.stringify(envelope));
    };
  },providers);
  await page.route('**/src/lib/supabase.ts', route => route.fulfill({contentType:'application/javascript',body:`
    export * from '/travel-expense/${client}/src/lib/supabase.ts?actual';
    window.installAiFixtureStorage();
    ${scopedApp ? 'export const useSupabaseAuth = () => ({configured:true,loading:false,session:window.aiFixtureSession});' : ''}
    export function getSupabaseClient(){
      return {auth:{getSession:async()=>({data:{session:window.aiFixtureSession}}),
        onAuthStateChange:cb=>{cb('INITIAL_SESSION',window.aiFixtureSession);return {data:{subscription:{unsubscribe(){}}}};}}};
    }
    export const pullSupabaseData = async () => ({trips:[],receipts:[],tombstones:[],settings:{}});
  `}));
}
module.exports = { installPersonalAi };
