import { useLayoutEffect, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { aiSessionScope, forgetPersonalKey, hasPersonalKey, redactedError, savePersonalKey, type AiProvider } from '../lib/credentialBroker';
import { AI_MODELS, DEFAULT_GOOGLE_BACKUP_MODEL, modelsFor } from '../lib/constants';
import type { AppState } from '../lib/types';

const labels = [
  ['scanModel', 'Scan model'],
  ['voiceModel', 'Voice model'],
  ['emailModel', 'Email model'],
  ['tripUpdateModel', 'Trip update model'],
] as const;

export function AiSettings({ state, updateState, setStatus, session }: {
  state: AppState; updateState: (patch: Partial<AppState>) => void; setStatus: (message: string) => void; session: Session | null;
}) {
  const account = aiSessionScope(session);
  const google = AI_MODELS.filter(m => m.id.startsWith('google/'));
  const probe = 'google/' + (state.googleBackupModel || DEFAULT_GOOGLE_BACKUP_MODEL);
  return <>
    {account && session ? <DeviceKey key={account.prefix + account.sessionId} state={state} session={session} setStatus={setStatus} />
      : <p className="muted">請以 Google 登入，再加入此裝置嘅個人金鑰。</p>}
    <p className="muted">每項功能只會使用你揀嘅模型。錯誤或超出限額時，唔會轉用其他供應商。其他版本限定嘅選擇會保留，但要重新揀選先可以喺呢度使用。</p>
    <div className="form-grid">
      {labels.map(([field, label]) => {
        const options = modelsFor(field);
        const value = options.some(m => m.id === state[field]) ? state[field] : '';
        return <label key={field}>{label}
          <select value={value} onChange={e => updateState({ [field]: e.target.value })}>
            {!value && <option value="" disabled>此版本不支援，請重新選擇</option>}
            {options.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </label>;
      })}
    </div>
    <label>Google 連線測試模型
      <select value={google.some(m => m.id === probe) ? probe : ''} onChange={e => updateState({ googleBackupModel: e.target.value.slice(7) })}>
        <option value="" disabled>請選擇測試模型</option>
        {google.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
      </select>
    </label>
  </>;
}

function DeviceKey({ state, session, setStatus }: { state: AppState; session: Session; setStatus: (message: string) => void }) {
  const [provider, setProvider] = useState<AiProvider>('kimi');
  const [saving, setSaving] = useState(false);
  const [, refresh] = useState(0);
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const saved = hasPersonalKey(session, provider);
  return <form key={provider} onSubmit={async event => {
    event.preventDefault();
    if (saving) return;
    const field = event.currentTarget.elements.namedItem('personalKey') as HTMLInputElement;
    const secret = field.value.trim();
    field.value = '';
    if (!secret) return;
    setSaving(true);
    try {
      await savePersonalKey(state, session.user.id, provider, secret);
      if (mounted.current) setStatus('已儲存本機加密封套。');
    } catch (error) { if (mounted.current) setStatus(redactedError(error)); }
    finally { if (mounted.current) setSaving(false); }
  }}>
    <label>個人供應商<select name="provider" value={provider} disabled={saving} onChange={e => setProvider(e.target.value as AiProvider)}>
      <option value="kimi">Kimi</option><option value="google">Google</option><option value="mimo">MiMo</option><option value="volcano">Volcano</option>
    </select></label>
    <label>{saved ? '已儲存 · 更換金鑰' : '個人 API key'}<input name="personalKey" required type="password" autoComplete="off" maxLength={2048} disabled={saving} /></label>
    <div className="action-row wrap">
      <button type="submit" className="secondary" disabled={saving}>{saving ? '加密中…' : '加密並儲存在呢部裝置'}</button>
      {saved && <button type="button" className="secondary" disabled={saving} onClick={() => {
        try {
          forgetPersonalKey(session, provider);
          refresh(n => n + 1);
          setStatus('已移除本機金鑰。');
        } catch { setStatus('未能移除本機金鑰，請檢查瀏覽器儲存設定。'); }
      }}>移除本機金鑰</button>}
    </div>
  </form>;
}
