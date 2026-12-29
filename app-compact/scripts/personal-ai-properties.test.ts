import assert from 'node:assert/strict';
import { aiSessionScope, boundedAi, clearAccountAiData, createPersonalAiClient } from '../../contracts/personal-ai.ts';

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
const retired = new Set<string>();
const client = () => createPersonalAiClient(async()=>session,()=>'https://example.invalid',res=>res.json(),scope=>retired.has(scope));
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

// A delayed session proof must not repopulate a cleared device or send a
// queued document under the next login, even for the same Google account.
for (const mode of ['erase', 'peer-reset', 'relogin', 'trip', 'forget', 'abort']) {
  const identity = sessionFor('delayed-fixture-' + mode);
  session = identity;
  const scope = aiSessionScope(identity)!;
  storage.setItem(scope.prefix + 'google', JSON.stringify(seal));
  let current = true;
  let resume!: () => void;
  let entered!: () => void;
  const arrived = new Promise<void>(resolve => { entered = resolve; });
  const delayed = new Promise<void>(resolve => { resume = resolve; });
  let posted = 0;
  globalThis.fetch = async url => {
    if (String(url).endsWith('/ai/google-session')) {
      entered();
      await delayed;
      return Response.json({ grant: seal });
    }
    posted++;
    return Response.json({ ok: true });
  };
  const controller = new AbortController();
  const pending = client().personalTask({}, '/google/json', 'google', input,
    id => id === identity.user.id && current, { signal: controller.signal });
  await arrived;
  if (mode === 'erase') clearAccountAiData(identity);
  else if (mode === 'peer-reset') retired.add('supabase:' + identity.user.id);
  else if (mode === 'relogin') session = sessionFor(identity.user.id, 'oauth', 'second-login');
  else if (mode === 'forget') client().forgetPersonalKey(identity, 'google');
  else if (mode === 'abort') controller.abort();
  else current = false;
  resume();
  await assert.rejects(pending);
  assert.equal(posted, 0);
  if (mode !== 'trip' && mode !== 'abort') assert.equal(storage.getItem(scope.prefix + 'session'), null);
  clearAccountAiData(identity);
}
console.log('Personal AI delayed grant: erasure, re-login, removed key, abort and trip switch suppressed.');

for (const mode of ['new-login','changed-key','other-tab','clear']) {
  const identity = sessionFor('same-person-' + mode);
  session = identity;
  const prefix = aiSessionScope(identity)!.prefix;
  storage.setItem(prefix + 'openrouter', JSON.stringify(seal));
  const run = {};
  let documents = 0;
  globalThis.fetch = async url => {
    if (String(url).endsWith('/ai/google-session')) return Response.json({ grant: seal });
    documents++;
    return Response.json({ ok: true, data: {} });
  };
  const request = () => client().personalTask({}, '/openrouter/json', 'openrouter', input, undefined, { run });
  await request();
  if (mode === 'new-login') session = sessionFor(identity.user.id, 'oauth', 'next');
  if (mode === 'changed-key') {
    client().forgetPersonalKey(identity, 'openrouter');
    storage.setItem(prefix + 'openrouter', JSON.stringify(seal));
  }
  if (mode === 'other-tab') storage.setItem(prefix + 'openrouter', JSON.stringify({ ...seal, ciphertext: 'replacement' }));
  if (mode === 'clear') clearAccountAiData(identity);
  await assert.rejects(request());
  assert.equal(documents, 1);
  clearAccountAiData(identity);
}

// A delayed seal cannot undo a newer removal.
{
  session = sessionFor('late-seal');
  const identity = session;
  const provider = 'openrouter';
  storage.setItem(aiSessionScope(identity)!.prefix + provider, JSON.stringify(seal));
  globalThis.fetch = async url => {
    if (String(url).endsWith('/ai/google-session')) return Response.json({ grant: seal });
    client().forgetPersonalKey(identity, provider);
    return Response.json({ envelope: seal });
  };
  await assert.rejects(client().savePersonalKey({}, identity.user.id, provider, 'fixture-value'));
  assert.equal(client().hasPersonalKey(identity, provider), false);
  clearAccountAiData(identity);
}

for (const mode of ['timeout','leave','already-aborted']) {
  const parent = new AbortController();
  let starts = 0;
  let aborts = 0;
  if (mode === 'already-aborted') parent.abort();
  const action = boundedAi(signal => new Promise<never>((_, reject) => {
    starts++;
    signal.addEventListener('abort', () => { aborts++; reject(new Error('terminated')); }, { once: true });
  }), 30, 'fixture', parent.signal);
  if (mode === 'leave') parent.abort();
  await assert.rejects(action, mode === 'timeout' ? /timed out/ : /取消/);
  assert.equal(starts, mode === 'already-aborted' ? 0 : 1);
  assert.equal(starts, aborts);
}
console.log('Automatic attempts stay on one login and device key; deadlines and user cancellation abort work.');
