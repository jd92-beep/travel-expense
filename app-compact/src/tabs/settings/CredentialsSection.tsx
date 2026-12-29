import { AlertTriangle, CheckCircle2, KeyRound, Server, ShieldCheck } from 'lucide-react';
import { useRef, useState } from 'react';
import { AccordionCard } from '../../components/AccordionCard';
import { testGoogleBackupConnection, testKimiConnection } from '../../lib/ai';
import {
  brokerHealth,
  disconnectPersonalNotionIntegration,
  getConnectionStatus,
  redactedError,
  registerPersonalNotionIntegration,
  rotateProviderCredential,
  unlockCredentialBroker,
  type CredentialProvider,
  type ConnectionStatus,
  type PersonalNotionStatus,
  type ProviderStatus,
} from '../../lib/credentialBroker';
import {
} from '../../lib/notion';
import { extractNotionDatabaseId } from '../../lib/notionAccess';
import { clearCredentialSession } from '../../lib/storage';
import { type SettingsContext } from './shared';

export function CredentialsSection({ ctx, brokerReady, personalNotionStatus, setPersonalNotionStatus, personalNotionDb, setPersonalNotionDb, applyPersonalNotionConnection }: { ctx: SettingsContext; brokerReady: boolean; personalNotionStatus: PersonalNotionStatus | null; setPersonalNotionStatus: (status: PersonalNotionStatus) => void; personalNotionDb: string; setPersonalNotionDb: (value: string) => void; applyPersonalNotionConnection: (databaseId: string, connected: boolean) => void }) {
  const { state, updateState, busy, setStatus, run, cloudSyncAvailable, showStressPanel } = ctx;
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus | null>(null);
  const [rotationProvider, setRotationProvider] = useState<CredentialProvider>('notion');
  const [rotationSecret, setRotationSecret] = useState('');
  const [rotationAdmin, setRotationAdmin] = useState('');
  const [rotationDb, setRotationDb] = useState(state.notionDb || '');
  const [brokerPassword, setBrokerPassword] = useState('');
  const [personalNotionToken, setPersonalNotionToken] = useState('');
  const [confirmDisconnectNotion, setConfirmDisconnectNotion] = useState(false);
  const confirmDisconnectNotionTimerRef = useRef(0);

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


  function friendlyNotionConnectError(error: unknown): string {
    const message = redactedError(error);
    if (/credential test failed/i.test(message)) {
      return 'Notion 拒絕連線，請核對金鑰同資料庫連線權限。';
    }
    if (/token missing/i.test(message)) return '請重新貼上 Notion 整合金鑰。';
    if (/database id missing/i.test(message)) return '請貼上 Notion 資料庫網址或 ID。';
    if (/未連線|network|failed to fetch|timeout/i.test(message)) return '暫時未能連線，請檢查網絡再試。';
    return message;
  }

  async function connectPersonalNotion() {
    if (!cloudSyncAvailable) {
      setStatus('請先登入雲端再連接 Notion。');
      return;
    }
    const secret = personalNotionToken.trim();
    const databaseId = extractNotionDatabaseId(personalNotionDb);
    if (!secret) {
      setStatus('請輸入個人 Notion 整合金鑰。');
      return;
    }
    if (!databaseId) {
      setStatus('資料庫 ID 無效，請貼上完整 Notion 網址。');
      return;
    }
    try {
      await run('連接 Personal Notion', async () => {
        let result: PersonalNotionStatus;
        try {
          result = await registerPersonalNotionIntegration(state, secret, databaseId);
        } catch (error) {
          throw new Error(friendlyNotionConnectError(error));
        }
        setPersonalNotionStatus(result);
        applyPersonalNotionConnection(result.databaseId || databaseId, result.status === 'connected');
        return result.status === 'connected'
          ? '已連接 Notion，新紀錄會自動備份。'
          : `Personal Notion 狀態：${result.status}`;
      });
    } finally {
      setPersonalNotionToken('');
    }
  }

  function armDisconnectNotion() {
    if (!confirmDisconnectNotion) {
      setConfirmDisconnectNotion(true);
      window.clearTimeout(confirmDisconnectNotionTimerRef.current);
      confirmDisconnectNotionTimerRef.current = window.setTimeout(() => setConfirmDisconnectNotion(false), 3000);
      return;
    }
    window.clearTimeout(confirmDisconnectNotionTimerRef.current);
    setConfirmDisconnectNotion(false);
    void disconnectPersonalNotion();
  }

  async function disconnectPersonalNotion() {
    if (!cloudSyncAvailable) {
      setStatus('請先登入 Supabase。');
      return;
    }
    await run('Disconnect Personal Notion', async () => {
      const result = await disconnectPersonalNotionIntegration(state);
      setPersonalNotionStatus(result);
      applyPersonalNotionConnection('', false);
      return '已中斷 Notion 備份，雲端資料不變。';
    });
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
        <span className={`pill ${personalNotionStatus?.status === 'connected' ? 'ok' : ''}`}>
          Notion {personalNotionStatus?.status === 'connected' ? '已連接' : cloudSyncAvailable ? '未連接' : '登入後可用'}
        </span>
      )}
    >
      <p className="muted">連接後，新紀錄會同時備份到你嘅 Notion。</p>
      {cloudSyncAvailable && (
        <div className="rotation-box">
          <div className="section-head">
            <h2>個人 Notion（可選）</h2>
            <span className={`pill ${personalNotionStatus?.status === 'connected' ? 'ok' : ''}`}>
              {personalNotionStatus?.status === 'connected' ? '已連接' : '未連接'}
            </span>
          </div>
          <p className="muted">到 notion.so/my-integrations 建立整合並複製金鑰。在資料庫「⋯ → Connections」加入整合，再貼上資料。金鑰只由 Credential Broker 加密保存。</p>
          <label>Notion database
            <input value={personalNotionDb} onChange={(e) => setPersonalNotionDb(e.target.value)} placeholder="Database 網址或 ID" />
          </label>
          <label>Integration secret
            <input
              type="password"
              value={personalNotionToken}
              onChange={(e) => setPersonalNotionToken(e.target.value)}
              placeholder="貼上 ntn_… secret"
              autoComplete="off"
            />
          </label>
          <div className="action-row wrap">
            <button className="primary" type="button" disabled={!!busy || !personalNotionToken.trim() || !personalNotionDb.trim()} onClick={() => void connectPersonalNotion()}>
              連接
            </button>
            <button className={confirmDisconnectNotion ? 'primary' : 'secondary'} type="button" disabled={!!busy || personalNotionStatus?.status !== 'connected'} onClick={armDisconnectNotion}>
              {confirmDisconnectNotion ? '確認中斷？' : '中斷連接'}
            </button>
          </div>
          <p className="muted">中斷後停止備份，現有 Notion 同雲端資料不變。</p>
        </div>
      )}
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
      {showStressPanel && (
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
      {showStressPanel && (<div className="action-row wrap">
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
      {import.meta.env.DEV && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) && showStressPanel && (<div className="rotation-box">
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
