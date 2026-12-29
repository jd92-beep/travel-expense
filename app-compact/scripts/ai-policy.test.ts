import assert from 'node:assert/strict';
import { readAiResponse, canTryNextModel, isQuotaOrRateLimitError, UnusableModelOutput } from '../../contracts/ai-failure';
import { modelAttemptsForKind, coerceModelJson } from '../src/lib/ai';
import { AUTOMATIC_ROUTE, imageRoute, textRoute } from '../src/lib/modelPolicy';
import { DEFAULT_AI_MODEL_ID, DEFAULT_STATE, normalizeAiModelSettings } from '../src/lib/constants';

for (const [kind, field] of Object.entries({ scan: 'scanModel', voice: 'voiceModel', email: 'emailModel', trip: 'tripUpdateModel' }) as
  Array<['scan' | 'voice' | 'email' | 'trip', string]>) {
  const attempts = (id?: string) => modelAttemptsForKind({ ...DEFAULT_STATE, [field]: id }, kind).map(a => a.label);
  assert.deepEqual(attempts('auto'), [DEFAULT_AI_MODEL_ID]);
  assert.deepEqual(attempts(undefined), [DEFAULT_AI_MODEL_ID]);
  const route = kind === 'scan' ? imageRoute : textRoute;
  assert.deepEqual(attempts(AUTOMATIC_ROUTE), route);
  for (const explicit of route) assert.deepEqual(attempts(explicit), [explicit]);
  assert.throws(() => attempts('unknown/retired'));
}
assert.deepEqual(normalizeAiModelSettings({ voiceModel: AUTOMATIC_ROUTE }), { voiceModel: AUTOMATIC_ROUTE });
assert.deepEqual(normalizeAiModelSettings({ emailModel: 'kimi/kimi-code' }), { emailModel: 'kimi/kimi-code' });
assert.deepEqual(normalizeAiModelSettings({ emailModel: 'junk' }), { emailModel: 'unsupported' });

for (const partial of ['[{"store":"Cafe","total":42}', '{"store":"Unfinished', '{"store":"A"}{"store":"B"}']) {
  assert.throws(() => coerceModelJson(partial));
}

const redact = (value: unknown) => String(value).replace(/fixture-sensitive/g, '[redacted]');
async function failure(response: Response) {
  try { await readAiResponse(response, redact); }
  catch (e) { return e as Error & { status: number }; }
  throw new Error('Expected failure');
}
for (const content of [
  { error: { details: { code: 429 } } }, { error: { status: 'RESOURCE_EXHAUSTED' } },
  { error: 'Daily-limit' }, { error: 'quota_exceeded' }, { error: '每日配額' },
  { error: 'rate_limit' }, { error: 'Too Many Requests' },
]) {
  assert.equal(isQuotaOrRateLimitError(content), true);
  const error = await failure(Response.json({ ok: false, ...content }, { status: 502 }));
  assert.equal(error.status, 429);
  assert(!canTryNextModel(Object.assign(error, { modelResponse: true })));
  const inner = await failure(Response.json({ ok: true, data: content }));
  assert.equal(inner.status, 429);
}
for (const [status, payload] of [[429,'<html>fixture-sensitive</html>'],[503,'dailyLimitExceeded']] as const) {
  const err = await failure(new Response(payload, { status }));
  assert.equal(err.status, 429);
  assert.ok(!err.message.includes('fixture-sensitive'));
}
const clean = { ok: true, data: { store: '429 Cafe', total: 429, note: 'quota exceeded' } };
assert.deepEqual(await readAiResponse(Response.json(clean), redact), clean);
const marked = (status: number, message: string) => Object.assign(new Error(message), { status, maySwitch: true, modelResponse: true });
for (const status of [400, 401, 402, 403, 408, 422, 429, 504]) assert(!canTryNextModel(marked(status, 'stop')));
for (const status of [500, 502, 503]) {
  assert(canTryNextModel(marked(status, 'model unavailable')));
  for (const message of ['timed out', 'timeout', 'forbidden', 'credentials', 'billing', 'authentication', 'cancelled', 'quota']) {
    assert(!canTryNextModel(marked(status, message)));
  }
}
assert(!canTryNextModel(Object.assign(new Error('session proof failed'), { status: 502 })));
assert(!canTryNextModel(new TypeError('Failed to fetch')));
assert(!canTryNextModel(Object.assign(new Error('old or ambiguous gateway'), { status: 502, modelResponse: true })));
const confirmed = await failure(Response.json({ ok: false, maySwitch: true, error: 'unavailable' }, { status: 503 }));
assert(canTryNextModel(Object.assign(confirmed, { modelResponse: true })));
assert(canTryNextModel(new UnusableModelOutput('empty output')));
console.log('AI routes: opt-in, manual, sparse preferences, redaction, no retry for identity, quotas or ambiguous delivery.');
