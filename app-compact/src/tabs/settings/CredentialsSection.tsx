import { AlertTriangle, CheckCircle2, KeyRound, Server, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { AccordionCard } from '../../components/AccordionCard';
import { testGoogleBackupConnection, testKimiConnection } from '../../lib/ai';
import {
  brokerHealth,
  getConnectionStatus,
  rotateProviderCredential,
  unlockCredentialBroker,
  type CredentialProvider,
  type ConnectionStatus,
  type ProviderStatus,
} from '../../lib/credentialBroker';
import { NotebookConnection, type useNotebookConnection } from '../../../../contracts/ui/NotebookConnection';
import { clearCredentialSession } from '../../lib/storage';
import { type SettingsContext } from './shared';

export function CredentialsSection({ ctx, brokerReady, notebook }: {
  ctx: SettingsContext; brokerReady: boolean; notebook: ReturnType<typeof useNotebookConnection>;
}) {
  const { state, updateState, busy, setStatus, run, cloudSyncAvailable, reviewOpen } = ctx;
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus | null>(null);
  const [rotationProvider, setRotationProvider] = useState<CredentialProvider>('notion');
  const [rotationSecret, setRotationSecret] = useState('');
  const [rotationAdmin, setRotationAdmin] = useState('');
  const [rotationDb, setRotationDb] = useState(state.notionDb || '');
  const [brokerPassword, setBrokerPassword] = useState('');

  function statusFor(provider: CredentialProvider): ProviderStatus {
    return connectionStatus?.providers.find((item) => item.provider === provider) || { provider, status: 'unknown' };
  }

  function statusPill(provider: CredentialProvider) {
    const item = statusFor(provider);
    // Kids/simple mode: hide missing/unknown provider noise — only show healthy or broken states.
    if (item.status === 'unknown' || item.status === 'missing') return null;
    const ok = item.status === 'connected';
    return <span className={`pill ${ok ? 'ok' : 'hot'}`}>{ok ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />} {provider}: {item.status}</span>;
  }

  async function refreshCredentialStatus() {
    await run('Credential status', async () => {
      const [health, statusResult] = await Promise.all([
        brokerHealth(state),
        getConnectionStatus(state),
      ]);
      setConnectionStatus(statusResult);
      return `${health} · ${statusResult.providers.map((item) => `${item.provider}:${item.status}`).join(' · ')}`;
    });
  }

  async function connectCredentialBroker() {
    const password = brokerPassword.trim();
    if (!password) {
      setStatus('請輸入 Credential Broker password');
      return;
    }
    try {
      await run('Connect broker', async () => {
        const session = await unlockCredentialBroker(
          password,
          { credentialBrokerUrl: state.credentialBrokerUrl },
          undefined,
          { persist: !cloudSyncAvailable },
        );
        updateState({
          credentialSession: session.credentialSession,
          credentialSessionExpiresAt: session.credentialSessionExpiresAt,
        });
        if (cloudSyncAvailable) clearCredentialSession();
        return cloudSyncAvailable
          ? '已連線，可使用 AI 同 Notion 備份。'
          : 'Broker session 已連上。';
      });
    } finally {
      setBrokerPassword('');
    }
  }

  async function rotateCredential() {
    try {
      if (!requireBroker('Rotate credential')) return;
      if (!rotationSecret.trim() || !rotationAdmin.trim()) {
        setStatus('請輸入新 credential 同 admin maintenance passphrase');
        return;
      }
      await run(`Rotate ${rotationProvider}`, async () => {
        const statusResult = await rotateProviderCredential(
          state,
          rotationProvider,
          rotationSecret,
          rotationAdmin,
          rotationProvider === 'notion' ? { databaseId: rotationDb.trim() || state.notionDb } : {},
        );
        setConnectionStatus((prev) => ({
          broker: prev?.broker || 'online',
          providers: [
            ...(prev?.providers || []).filter((item) => item.provider !== rotationProvider),
            statusResult,
          ],
        }));
        return `${rotationProvider} 已安全更新：${statusResult.status}`;
      });
    } finally {
      setRotationSecret('');
      setRotationAdmin('');
    }
  }

  function requireBroker(label: string, allowCloudSync = false) {
    if (brokerReady || (allowCloudSync && cloudSyncAvailable)) return true;
    setStatus(`${label} 連線中斷，未傳送金鑰或憑證。`);
    return false;
  }

  return (
    <>
    <AccordionCard
      id="settings-credentials"
      eyebrow="可選"
      title="連線（進階）"
      icon={<KeyRound />}
      defaultOpen={false}
      meta={(
        <span className={`pill ${notebook.connected ? 'ok' : ''}`}>
          Notion {notebook.connected ? '已連接' : cloudSyncAvailable ? '未連接' : '登入後可用'}
        </span>
      )}
    >
      {cloudSyncAvailable ? <NotebookConnection model={notebook} />
        : <p className="muted">登入雲端帳戶後，可選擇連接個人 Notion。離線記帳唔需要連接。</p>}
      {!brokerReady && !cloudSyncAvailable && (
        <div className="form-grid">
          <label>Broker password
            <input
              type="password"
              value={brokerPassword}
              onChange={(e) => setBrokerPassword(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void connectCredentialBroker(); }}
              autoComplete="current-password"
              placeholder="解鎖 AI"
            />
          </label>
          <button className="primary" type="button" disabled={!!busy || !brokerPassword.trim()} onClick={() => void connectCredentialBroker()}>
            連接
          </button>
        </div>
      )}
      {reviewOpen && (
        <div className="credential-status-grid">
          <span className={`pill ${brokerReady || cloudSyncAvailable ? 'ok' : 'hot'}`}>
            <Server size={14} /> Session: {brokerReady ? 'active' : cloudSyncAvailable ? 'active (Supabase)' : 'missing'}
          </span>
          {statusPill('notion')}
          {statusPill('kimi')}
          {statusPill('google')}
          {statusPill('weatherapi')}
        </div>
      )}
      {reviewOpen && (<div className="action-row wrap">
        <button className="secondary" type="button" disabled={!!busy} onClick={refreshCredentialStatus}>
          Test all connections
        </button>
        <button className="secondary" type="button" disabled={!!busy} onClick={() => run('測試 Kimi', async () => testKimiConnection(state))}>
          Test Kimi
        </button>
        <button className="secondary" type="button" disabled={!!busy} onClick={() => run('測試 Google backup', async () => testGoogleBackupConnection(state))}>
          Test Google
        </button>
      </div>)}
      {import.meta.env.DEV && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) && reviewOpen && (<div className="rotation-box">
        <div className="form-grid">
          <label>Provider
            <select value={rotationProvider} onChange={(e) => setRotationProvider(e.target.value as CredentialProvider)}>
              <option value="notion">Notion token</option>
              <option value="weatherapi">WeatherAPI.com key</option>
            </select>
          </label>
          <label>Admin maintenance passphrase
            <input type="password" value={rotationAdmin} onChange={(e) => setRotationAdmin(e.target.value)} autoComplete="off" />
          </label>
        </div>
        <label>New credential
          <input type="password" value={rotationSecret} onChange={(e) => setRotationSecret(e.target.value)} autoComplete="off" placeholder="Only sent once to Credential Broker" />
        </label>
        {rotationProvider === 'notion' && (
          <label>Notion database ID（可選）
            <input value={rotationDb} onChange={(e) => setRotationDb(e.target.value)} />
          </label>
        )}
        <button className="primary" type="button" disabled={!!busy} onClick={rotateCredential}>
          <ShieldCheck size={18} /> Rotate safely
        </button>
      </div>)}
    </AccordionCard>
    </>
  );
}
