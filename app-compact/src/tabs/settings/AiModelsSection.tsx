import { FlaskConical, LoaderCircle, Sparkles } from 'lucide-react';
import { useMemo, useState } from 'react';
import { AccordionCard } from '../../components/AccordionCard';
import { AI_MODELS } from '../../lib/constants';
import { savePersonalKey, forgetPersonalKey, hasPersonalKey, redactedError, type AiProvider } from '../../lib/credentialBroker';
import { usePersonalAiSession } from '../../security/usePersonalAiSession';
import type { AppState } from '../../lib/types';
import { AI_TRANSLATION_LANGUAGES } from '../../lib/aiPrompts';
import { type SettingsContext } from './shared';
import { AiModelField, scanModel } from './aiModels';

export function AiModelsSection({ ctx }: { ctx: SettingsContext }) {
  const { state, updateState, setStatus } = ctx;
  const session = usePersonalAiSession();
  const [provider,setProvider] = useState<AiProvider>('openrouter');
  const [saving,setSaving] = useState(false);
  const [,refresh] = useState(0);
  const [modelScanProgress, setModelScanProgress] = useState<{ done: number; total: number } | null>(null);
  const aiScanSummary = useMemo(() => {
    const scan = state.aiModelScan;
    if (!scan) return null;
    const ids = Object.keys(scan.results);
    if (!ids.length) return null;
    const ok = ids.filter((id) => scan.results[id] === 'ok').length;
    return {
      ok,
      total: ids.length,
      hiddenCount: (state.hiddenAiModels || []).length,
      atLabel: new Date(scan.at).toLocaleString('zh-HK', { hour12: false }),
    };
  }, [state.aiModelScan, state.hiddenAiModels]);
  const aiScanPillLabel = !aiScanSummary
    ? '掃描模型'
    : aiScanSummary.ok === aiScanSummary.total
      ? '全部可用'
      : `${aiScanSummary.total - aiScanSummary.ok} 個未能連接`;

  // One request per model; quota stops the scan and leaves untested models unchanged.
  async function runModelScan() {
    if (modelScanProgress) return;
    if (!session) {
      setStatus('模型掃描需要用 Google 登入並保存供應商金鑰。');
      return;
    }
    const visibleIds = AI_MODELS.map((model) => model.id);
    const candidates = visibleIds.filter(id => hasPersonalKey(session, id.split('/')[0] as AiProvider));
    if (!candidates.length) { setStatus('請先儲存個人供應商金鑰。'); return; }
    setModelScanProgress({ done: 0, total: candidates.length });
    const results: Record<string, 'ok' | 'quota' | 'failed'> = {};
    try {
      for (const modelId of candidates) {
        results[modelId] = await scanModel(state, modelId);
        setModelScanProgress((progress) => (progress ? { done: progress.done + 1, total: progress.total } : progress));
        if (results[modelId] === 'quota') break;
        await new Promise(resolve => window.setTimeout(resolve, 3100));
      }
    } finally {
      setModelScanProgress(null);
    }
    const nextHidden = visibleIds.filter(id => results[id] === 'failed' || (!results[id] && state.hiddenAiModels?.includes(id)));
    const quotaIds = candidates.filter((id) => results[id] === 'quota');
    const restored = (state.hiddenAiModels || []).filter((id) => results[id] === 'ok');
    updateState({
      hiddenAiModels: nextHidden,
      aiModelScan: { at: Date.now(), results },
    });
    const checked = Object.keys(results).length;
    const available = Object.values(results).filter(result => result === 'ok').length;
    setStatus(`模型掃描完成:${available}/${checked} 個已測模型可用`
      + (checked < candidates.length ? `;${candidates.length - checked} 個未測試` : '')
      + (quotaIds.length ? `;${quotaIds.length} 個額度用緊(保留喺清單)` : '')
      + (restored.length ? `;恢復咗 ${restored.length} 個` : '')
      + (nextHidden.length ? `;隱藏咗 ${nextHidden.length} 個` : '') + '。');
  }

  return (
    <>
    <AccordionCard
      id="settings-ai-models"
      eyebrow="進階"
      title="AI 模型選擇"
      icon={<Sparkles />}
      defaultOpen={false}
      meta={(
        <span
          role="button"
          tabIndex={0}
          className={`pill ai-scan-pill${modelScanProgress ? ' busy' : ''}`}
          aria-label="掃描所有模型"
          onClick={(event) => { event.stopPropagation(); void runModelScan(); }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              event.stopPropagation();
              void runModelScan();
            }
          }}
        >
          {modelScanProgress
            ? <><LoaderCircle size={12} className="spin" /> 掃描中 {modelScanProgress.done}/{modelScanProgress.total}</>
            : <><FlaskConical size={12} /> {aiScanPillLabel}</>}
        </span>
      )}
    >
      <section aria-label="個人 AI 金鑰" className="personal-ai-settings">
        <h3>個人 AI 金鑰</h3>
        {session ? <form key={session.user.id + provider} onSubmit={async event => {
          event.preventDefault();
          if (saving) return;
          const form = event.currentTarget;
          const field = form.elements.namedItem('personalKey') as HTMLInputElement;
          const secret = field.value.trim();
          if (!secret) return;
          setSaving(true);
          field.value = '';
          try { await savePersonalKey(state,session.user.id,provider,secret); refresh(n=>n+1); setStatus('已將加密封套儲存喺呢部裝置。'); }
          catch (error) { setStatus(redactedError(error)); }
          finally { setSaving(false); }
        }}>
          <p className="muted">{session.user.email} · 用返呢個 Google 帳戶就可以喺本機重用金鑰。</p>
          <label>供應商<select value={provider} disabled={saving} onChange={e=>setProvider(e.target.value as AiProvider)}>
            {['openrouter','opencode','google','kimi','mimo','volcano'].map(p=><option key={p} value={p}>{p}</option>)}
          </select></label>
          <label>{hasPersonalKey(session,provider) ? '已儲存 · 更換金鑰' : 'API key'}<input name="personalKey" type="password" autoComplete="off" maxLength={2048} required disabled={saving} /></label>
          <div className="action-row wrap"><button className="primary" disabled={saving}>{saving ? '加密中…' : '加密並儲存'}</button>
            {hasPersonalKey(session,provider) && <button type="button" className="secondary" disabled={saving} onClick={()=>{forgetPersonalKey(session,provider); refresh(n=>n+1);}}>移除本機金鑰</button>}</div>
        </form> : <p className="muted">請用 Google 帳戶登入，再喺呢度加入你嘅供應商金鑰。</p>}
      </section>
      {aiScanSummary && (
        <p className="muted">
          上次掃描:{aiScanSummary.atLabel} · {aiScanSummary.ok}/{aiScanSummary.total} 個連接到
          {aiScanSummary.hiddenCount ? ` · ${aiScanSummary.hiddenCount} 個暫時隱藏(再掃描會自動測試同恢復)` : ''}
        </p>
      )}
      <label>AI 翻譯語言
        <select value={state.aiTranslationLanguage || 'yue-HK'} onChange={e => updateState({ aiTranslationLanguage: e.target.value as AppState['aiTranslationLanguage'] })}>
          {AI_TRANSLATION_LANGUAGES.map(language => <option key={language.id} value={language.id}>{language.name}</option>)}
        </select>
      </label>
      <div className="ai-model-grid">
        <AiModelField task="scan" label="掃描 receipt 模型" value={state.scanModel} state={state} hiddenModels={state.hiddenAiModels || []} scanResults={state.aiModelScan?.results} onChange={(scanModel) => updateState({ scanModel })} />
        <AiModelField task="voice" label="語音文字記帳模型" value={state.voiceModel} state={state} hiddenModels={state.hiddenAiModels || []} scanResults={state.aiModelScan?.results} onChange={(voiceModel) => updateState({ voiceModel })} />
        <AiModelField task="email" label="Email 模型" value={state.emailModel} state={state} hiddenModels={state.hiddenAiModels || []} scanResults={state.aiModelScan?.results} onChange={(emailModel) => updateState({ emailModel })} />
        <AiModelField task="trip-update" label="行程更新模型" value={state.tripUpdateModel || 'auto'} state={state} hiddenModels={state.hiddenAiModels || []} scanResults={state.aiModelScan?.results} onChange={(tripUpdateModel) => updateState({ tripUpdateModel })} />
      </div>
    </AccordionCard>
    </>
  );
}
