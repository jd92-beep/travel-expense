import { FlaskConical, LoaderCircle, Sparkles } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { AccordionCard } from '../../components/AccordionCard';
import { AI_MODELS } from '../../lib/constants';
import { aiSessionScope, savePersonalKey, forgetPersonalKey, hasPersonalKey, redactedError, testAiModel, type AiProvider } from '../../lib/credentialBroker';
import { usePersonalAiSession } from '../../security/usePersonalAiSession';
import type { AppState } from '../../lib/types';
import { AI_TRANSLATION_LANGUAGES } from '../../lib/aiPrompts';
import { type SettingsContext } from './shared';
import { AiModelField, classifyModelScanError } from './aiModels';

const providers = Array.from(new Set(AI_MODELS.map(model => model.providerId as AiProvider)));
const categories = [
  ['scan', 'scanModel', '掃描 receipt 模型'],
  ['voice', 'voiceModel', '語音文字記帳模型'],
  ['email', 'emailModel', 'Email 模型'],
  ['trip-update', 'tripUpdateModel', '行程更新模型'],
] as const;

export function AiModelsSection({ ctx }: { ctx: SettingsContext }) {
  const session = usePersonalAiSession();
  const scope = aiSessionScope(session);
  // Destroy pending work, passwords and old health results on a login change.
  return <ModelSettings key={scope ? scope.prefix + scope.sessionId : 'offline'} ctx={ctx} session={session} />;
}

function ModelSettings({ ctx, session }: { ctx: SettingsContext; session: ReturnType<typeof usePersonalAiSession> }) {
  const { state, updateState, setStatus } = ctx;
  const [provider, setProvider] = useState<AiProvider>('openrouter');
  const [saving, setSaving] = useState(false);
  const [revision, refresh] = useState(0);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [notice, setNotice] = useState('');
  const scan = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; scan.current?.abort(); };
  }, []);
  const candidateProviders = session ? providers.filter(id => hasPersonalKey(session, id)) : [];
  const candidates = AI_MODELS.filter(model => candidateProviders.includes(model.providerId as AiProvider));
  const hidden = Array.isArray(state.hiddenAiModels) ? state.hiddenAiModels : [];
  const summary = state.aiModelScan;
  const checked = AI_MODELS.filter(({ id }) => ['ok', 'failed', 'quota'].includes(summary?.results?.[id] || ''));
  const ok = checked.filter(({ id }) => summary?.results?.[id] === 'ok').length;
  const busy = saving || !!progress;
  function keyChanged(message: string) {
    if (!mounted.current) return;
    refresh(n => n + 1);
    setNotice('');
    updateState({ aiModelScan: undefined });
    setStatus(message);
  }

  async function runModelScan() {
    if (!session || saving || scan.current || !candidates.length) return;
    const controller = new AbortController();
    scan.current = controller;
    const { signal } = controller;
    const current = (id: string) => !signal.aborted && session.user.id === id;
    const run = {};
    const results: Record<string, 'ok' | 'quota' | 'failed'> = {};
    const unsupported = new Set<string>();
    const total = candidates.length;
    setProgress({ done: 0, total });
    setNotice('');
    let reason = '';
    try {
      for (const { id } of candidates) {
        if (signal.aborted) break;
        try {
          await testAiModel(state, id, current, run, signal);
          results[id] = 'ok';
        } catch (error) {
          if (signal.aborted) break;
          const failure = classifyModelScanError(error);
          results[id] = failure === 'quota' ? 'quota' : 'failed';
          if (failure === 'quota') { reason = '已達限額，即時停止。'; break; }
          if (failure === 'unsupported') unsupported.add(id);
          else {
            // No more paid probes after a timeout, login change or lost connection.
            reason = '測試已暫停：' + redactedError(error);
            break;
          }
        }
        const done = Object.keys(results).length;
        setProgress({ done, total });
        if (done < total) await pauseBetweenTests(signal);
      }
      if (!mounted.current) return;
      if (signal.aborted) { setNotice('已停止測試，保留上次結果。'); return; }
      const nextHidden = [...new Set([...hidden.filter(id => !results[id]), ...unsupported])];
      updateState({ hiddenAiModels: nextHidden, aiModelScan: { at: Date.now(), results } });
      const count = Object.keys(results).length;
      setNotice((reason || '測試完成。') + (count < total ? ' 尚有 ' + (total - count) + ' 款未測。' : ''));
    } finally {
      if (mounted.current) setProgress(null);
      scan.current = null;
    }
  }

  return (
    <AccordionCard id="settings-ai-models" eyebrow="進階" title="AI 模型選擇" icon={<Sparkles />} defaultOpen={false}
      meta={progress ? <span className="pill"><LoaderCircle size={12} className="spin" /> {progress.done}/{progress.total}</span> : null}>
      <section aria-label="個人 AI 金鑰" className="personal-ai-settings">
        <h3>個人 AI 金鑰</h3>
        {session ? <form key={provider} onSubmit={async event => {
          event.preventDefault();
          if (busy) return;
          const field = event.currentTarget.elements.namedItem('personalKey') as HTMLInputElement;
          const secret = field.value.trim();
          if (!secret) return;
          setSaving(true);
          field.value = '';
          try {
            await savePersonalKey(state, session.user.id, provider, secret);
            keyChanged('已將加密封套儲存喺呢部裝置。');
          } catch (error) { if (mounted.current) setStatus(redactedError(error)); }
          finally { if (mounted.current) setSaving(false); }
        }}>
          <p className="muted">{session.user.email} · 同一 Google 帳戶可在本機重用金鑰。</p>
          <label>供應商<select value={provider} disabled={busy} onChange={e => setProvider(e.target.value as AiProvider)}>
            {providers.map(p => <option key={p} value={p}>{AI_MODELS.find(m => m.providerId === p)?.providerName}</option>)}
          </select></label>
          <label>{hasPersonalKey(session, provider) ? '已儲存 · 更換金鑰' : 'API key'}<input name="personalKey" type="password" autoComplete="off" maxLength={2048} required disabled={busy} /></label>
          <div className="action-row wrap"><button className="primary" disabled={busy}>{saving ? '加密中…' : '加密並儲存'}</button>
            {hasPersonalKey(session, provider) && <button type="button" className="secondary" disabled={busy} onClick={() => {
              try {
                forgetPersonalKey(session, provider);
                keyChanged('已移除呢部裝置上嘅金鑰。');
              } catch { setStatus('未能移除本機金鑰，請檢查瀏覽器儲存設定。'); }
            }}>移除本機金鑰</button>}</div>
        </form> : <p className="muted">請用 Google 登入，再加入供應商金鑰。</p>}
      </section>
      <label>AI 翻譯語言
        <select value={state.aiTranslationLanguage || 'yue-HK'} onChange={e => updateState({ aiTranslationLanguage: e.target.value as AppState['aiTranslationLanguage'] })}>
          {AI_TRANSLATION_LANGUAGES.map(language => <option key={language.id} value={language.id}>{language.name}</option>)}
        </select>
      </label>
      <p className="muted">預設或指定模型只試一次。只有揀「自動轉模型」先會轉用其他模型。揀選唔會發出請求，按測試可能收費。</p>
      <div className="ai-model-grid">
        {categories.map(([task, field, label]) => <AiModelField key={field + revision} task={task} label={label}
          value={state[field] || 'auto'} state={state} hiddenModels={hidden} scanResults={summary?.results} disabled={busy}
          onChange={model => updateState({ [field]: model })} />)}
      </div>
      <section className="ai-health" aria-label="批量測試">
        <h3>模型連線測試</h3>
        <p className="muted">逐款發出一次短測試，唔會傳送單據或行程。每款最多 8 個輸出 token，Muse Spark 需要 16 個。可能收費，達限額即停。</p>
        {progress ? <button type="button" className="secondary" onClick={() => scan.current?.abort()}>停止測試 · {progress.done}/{progress.total}</button>
          : <button type="button" className="secondary" onClick={() => void runModelScan()} disabled={busy || !candidates.length}>
            <FlaskConical size={16} />{candidates.length ? '測試全部 ' + candidates.length + ' 款（可收費）' : '請先加入金鑰'}</button>}
        <div role="status">
          {notice && <p>{notice}</p>}
          {summary && !!checked.length && <p className="muted">上次測試：{ok}/{checked.length} 款可用
            {Number.isFinite(summary.at) && ' · ' + new Date(summary.at).toLocaleString('zh-HK', { hour12: false })}</p>}
          {!!hidden.length && <p className="muted">{hidden.length} 款已隱藏，重新測試可恢復。</p>}
        </div>
      </section>
    </AccordionCard>
  );
}

function pauseBetweenTests(signal: AbortSignal) {
  return new Promise<void>(resolve => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = window.setTimeout(done, 3100);
    signal.addEventListener('abort', done, { once: true });
  });
}
