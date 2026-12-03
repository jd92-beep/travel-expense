const assert = require('node:assert/strict');
const { chromium } = require(process.cwd() + '/node_modules/playwright');
const base = process.env.COMPACT_TEST_ORIGIN;
(async () => {
  const browser = await chromium.launch({headless:true});
  try {
    const page = await browser.newPage();
    const requests = [];
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === base && url.pathname.endsWith('/protocol-harness')) return route.fulfill({contentType:'text/html',body:'<!doctype html><title>Native QA</title>'});
      if (url.origin === base) return route.continue();
      if (url.hostname === 'travel-expense-credential-broker.ftjdfr.workers.dev') {
        const body = route.request().postDataJSON();
        requests.push([url.pathname, body]);
        const sealed = {version:1,iv:'AAAAAAAAAAAAAAAA',ciphertext:'QUJDRA=='};
        const payload = url.pathname === '/ai/google-session' ? {grant:sealed} : url.pathname === '/ai/key/seal' ? {envelope:sealed} : {data:{ok:true}};
        return route.fulfill({json:payload, headers:{'access-control-allow-origin':'*'}});
      }
      return route.abort();
    });
    await page.goto(base + '/travel-expense/compact/protocol-harness');
    const result = await page.evaluate(async () => {
      window.Capacitor = { getPlatform: ()=>'android', isNativePlatform: () => true };
      const { getSupabaseClient } = await import('/travel-expense/compact/src/lib/supabase.ts');
      const client = getSupabaseClient();
      const { data } = await client.auth.signInWithOAuth({provider:'google', options:{redirectTo:'https://travel-expense-compact.vercel.app/android-auth',skipBrowserRedirect:true}});
      const params = new URL(data.url).searchParams;
      const id = '00000000-0000-4000-8000-000000000001';
      const sessionFor = method => {
        const claims = {iss:'https://test-travel-expense.supabase.co/auth/v1',sub:id,session_id:'fixture-a',exp:Date.now()/1000+3600,amr:[{method}]};
        return {access_token:'fixture.'+btoa(JSON.stringify(claims))+'.fixture',provider_token:'synthetic-google-fixture-proof',user:{id,identities:[{provider:'google'}]}};
      };
      let session = sessionFor('oauth');
      client.auth.getSession = async () => ({data:{session}});
      const { savePersonalKey, brokerAiJson } = await import('/travel-expense/compact/src/lib/credentialBroker.ts');
      await savePersonalKey({}, id, 'kimi', 'synthetic-fixture-provider-key');
      const test = await brokerAiJson({}, 'kimi', {task:'test'}, 'test', undefined, 'kimi-code');
      session = sessionFor('password');
      let rejected = false;
      try { await brokerAiJson({}, 'kimi', {task:'test'}, 'test', undefined, 'kimi-code'); } catch { rejected = true; }
      return {method:params.get('code_challenge_method'),challenge:!!params.get('code_challenge'), test, rejected,
        plaintext:JSON.stringify(localStorage).includes('synthetic-fixture-provider-key')};
    });
    assert.deepEqual(result,{method:'s256',challenge:true,test:{ok:true},rejected:true,plaintext:false});
    assert.deepEqual(requests.map(x=>x[0]),['/ai/google-session','/ai/key/seal','/kimi/json']);
    assert.equal(requests[2][1].input.task,'test');
    assert.equal(!!requests[2][1].grant && !!requests[2][1].envelope,true);
    console.log('Android OAuth PKCE challenge, account proof, encrypted local key, travel task and password denial passed with mocked services.');
  } finally { await browser.close(); }
})().catch(e=>{console.error(e.message);process.exitCode=1});
