import assert from 'node:assert/strict';
import { aiSessionScope, clearAccountAiData, createPersonalAiClient } from '../../contracts/personal-ai.ts';

const storage = Object.create(null);
Object.defineProperties(storage,{
  getItem:{value:(k:string) => Object.hasOwn(storage,k) ? storage[k] : null},
  setItem:{value:(k:string,v:string) => { storage[k] = v; }},
  removeItem:{value:(k:string) => { delete storage[k]; }},
});
Object.defineProperty(globalThis,'localStorage',{value:storage,configurable:true});
function sessionFor(user:string, method='oauth', id='login-a', issuer='https://example.invalid/auth/v1') {
  const claims = {iss:issuer,sub:user,amr:[{method}],session_id:id,exp:Date.now()/1000+3600};
  return {user:{id:user,identities:[{provider:'google'}]},provider_token:'fixture-google-proof',
    access_token:'fixture.'+Buffer.from(JSON.stringify(claims)).toString('base64url')+'.fixture'};
}
type Session = ReturnType<typeof sessionFor>;
let session:Session|null = null;
let seals = 0, uses = 0;
const seal = {version:1,iv:'x'.repeat(16),ciphertext:'fixture-ciphertext'};
const input = {input:{task:'test'},kind:'test'};
globalThis.fetch = async (url,options) => {
  assert.equal(options?.redirect,'error');
  assert.equal(options?.cache,'no-store');
  const body = JSON.parse(String(options?.body));
  if (String(url).endsWith('/ai/google-session')) return Response.json({grant:seal});
  if (String(url).endsWith('/ai/key/seal')) {
    assert.equal(body.key,'local-fixture-secret'); seals++;
    return Response.json({envelope:seal});
  }
  assert.deepEqual(body.envelope,seal); assert.deepEqual(body.grant,seal);
  assert.ok(!JSON.stringify(body).includes('local-fixture-secret')); uses++;
  return Response.json({data:{ok:true}});
};
const client = () => createPersonalAiClient(async()=>session,()=>'https://example.invalid',res=>res.json());
const providers = ['google','openrouter','opencode','volcano','kimi','mimo'] as const;
for (const [n,provider] of providers.entries()) {
  const owner = 'fixture-user-'+n;
  session = sessionFor(owner);
  await client().savePersonalKey({},owner,provider,'local-fixture-secret');
  assert.ok(!JSON.stringify(storage).includes('local-fixture-secret'));
  session.provider_token = '';
  await client().personalTask({},'/'+provider+'/json',provider,input);
  for (const invalid of [null,sessionFor(owner,'password'),sessionFor('other-user')]) {
    session=invalid;
    await assert.rejects(client().personalTask({},'/'+provider+'/json',provider,input));
  }
  session = sessionFor(owner,'oauth','next-login');
  await client().personalTask({},'/'+provider+'/json',provider,input);
  const another = sessionFor('other-user');
  const otherKey = aiSessionScope(another)!.prefix+provider;
  storage.setItem(otherKey,JSON.stringify(seal));
  const otherProject = sessionFor(owner,'oauth','login-a','https://another.invalid/auth/v1');
  storage.setItem(aiSessionScope(otherProject)!.prefix+provider,JSON.stringify(seal));
  clearAccountAiData({ ...session, user: another.user });
  assert.ok(storage.getItem(otherKey));
  assert.ok(client().hasPersonalKey(session,provider));
  clearAccountAiData(sessionFor(owner,'password'));
  assert.equal(client().hasPersonalKey(session,provider),false);
  assert.ok(storage.getItem(otherKey));
  assert.ok(client().hasPersonalKey(otherProject,provider));
}
assert.equal(seals,6); assert.equal(uses,12);
console.log('Personal AI device properties passed for six providers: ciphertext-only persistence, refresh, re-login, account isolation and scoped erasure.');
