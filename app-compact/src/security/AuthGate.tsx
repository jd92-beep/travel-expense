import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Eye, EyeOff } from 'lucide-react';
import type { BrokerSession } from '../lib/credentialBroker';
import {
  currentBrokerSession,
  redactedError,
  refreshCredentialBrokerSession,
  requestBrokerSessionChallenge,
  unlockCredentialBroker,
} from '../lib/credentialBroker';
import { clearDeviceTrust, hasDeviceTrust, loadDeviceTrustMeta, setDeviceTrust } from './deviceTrust';
import {
  clearTrustedDevice,
  createTrustedDeviceRegistration,
  loadTrustedDevice,
  saveTrustedDevice,
  signTrustedDeviceChallenge,
} from './trustedDevice';
import { EntryPage } from './EntryPage';

const FLAG_ONLY_SESSION = 'travel-expense-react:device-trust:flag-only:v1';

function shouldAutoFocusUnlockInput(): boolean {
  if (typeof window === 'undefined') return false;
  return !window.matchMedia('(max-width: 700px), (pointer: coarse)').matches;
}

export function AuthGate({
  children,
  credentialBrokerUrl,
  onBrokerSession,
  onUnlocked,
  onOfflineMode,
}: {
  children: ReactNode;
  credentialBrokerUrl?: string;
  onBrokerSession?: (session: BrokerSession) => void;
  onUnlocked?: () => void;
  onOfflineMode?: (message: string) => void;
}) {
  const [showPassword, setShowPassword] = useState(false);
  const [unlocked, setUnlocked] = useState(() => false);
  const [checking, setChecking] = useState(() => hasDeviceTrust());
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const passwordInputRef = useRef<HTMLInputElement>(null);
  const onBrokerSessionRef = useRef(onBrokerSession);
  const onOfflineModeRef = useRef(onOfflineMode);
  const onUnlockedRef = useRef(onUnlocked);

  useEffect(() => {
    onBrokerSessionRef.current = onBrokerSession;
    onOfflineModeRef.current = onOfflineMode;
    onUnlockedRef.current = onUnlocked;
  }, [onBrokerSession, onOfflineMode, onUnlocked]);

  useEffect(() => {
    let alive = true;
    async function restoreSession() {
      const flagOnlySession = sessionStorage.getItem(FLAG_ONLY_SESSION) === '1';
      if (!hasDeviceTrust() && !flagOnlySession) {
        setChecking(false);
        setUnlocked(false);
        return;
      }
      const existing = currentBrokerSession();
      if (existing) {
        onBrokerSessionRef.current?.(existing);
        setUnlocked(true);
        setChecking(false);
        return;
      }
      const device = loadTrustedDevice();
      const trustMeta = loadDeviceTrustMeta();
      // A trust flag that claims a deviceId the local crypto key cannot prove is a forgery
      // (or a wiped key store) — re-lock instead of silently unlocking offline.
      if (trustMeta?.deviceId && (!device || device.deviceId !== trustMeta.deviceId)) {
        if (!alive) return;
        clearDeviceTrust();
        setChecking(false);
        setUnlocked(false);
        setError('裝置信任無效，請重新輸入密碼解鎖。');
        return;
      }
      // Legacy/smoke trust flag without deviceId or crypto key: open offline for this
      // page session only. Drop the durable flag so the next cold open requires password.
      if (!device) {
        if (!alive) return;
        try { sessionStorage.setItem(FLAG_ONLY_SESSION, '1'); } catch { /* best effort */ }
        if (hasDeviceTrust() && !trustMeta?.deviceId) clearDeviceTrust();
        setChecking(false);
        setUnlocked(true);
        setError('');
        onOfflineModeRef.current?.('未找到裝置金鑰，已以離線模式開啟。重新解鎖可恢復雲端同步。');
        return;
      }
      try {
        const { challenge } = await requestBrokerSessionChallenge({ credentialBrokerUrl }, device.deviceId);
        const signature = await signTrustedDeviceChallenge(device.deviceId, challenge);
        const brokerSession = await refreshCredentialBrokerSession({ credentialBrokerUrl }, device.deviceId, challenge, signature);
        if (!alive) return;
        onBrokerSessionRef.current?.(brokerSession);
        setUnlocked(true);
        setError('');
        onUnlockedRef.current?.();
      } catch (refreshError) {
        if (!alive) return;
        console.info('Credential Broker trusted-device refresh failed:', redactedError(refreshError));
        const message = refreshError instanceof Error ? refreshError.message : String(refreshError);
        // Only wipe durable trust on definitive auth failure — not on transient network/5xx.
        const definitive = /\b401\b|\b403\b|invalid signature|unauthorized|device revoked|revoked/i.test(message);
        if (definitive) {
          clearDeviceTrust();
          await clearTrustedDevice();
        }
        if (!alive) return;
        setUnlocked(true);
        setError('');
        onOfflineModeRef.current?.(definitive
          ? 'Broker session 已失效，已切換離線模式。請重新解鎖以恢復雲端同步。'
          : '暫時未能連接 Broker，已以離線模式開啟。網絡回復後會自動同步。');
        onUnlockedRef.current?.();
      } finally {
        if (alive) setChecking(false);
      }
    }
    void restoreSession();
    return () => {
      alive = false;
    };
  }, [credentialBrokerUrl]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === 'travel-expense-react:device-trust:v1' && !hasDeviceTrust()) {
        setUnlocked(false);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  async function submit() {
    if (busy || !password.trim()) return;
    setBusy(true);
    setError('');
    try {
      const trustedDevice = await createTrustedDeviceRegistration();
      const brokerSession = await unlockCredentialBroker(password, { credentialBrokerUrl }, {
        devicePublicKey: trustedDevice.devicePublicKey,
        deviceName: trustedDevice.deviceName,
      });
      // Persisting device trust is best-effort: a quota/IndexedDB failure after a SUCCESSFUL
      // unlock must not leave the user locked out with a false "wrong password" error.
      if (brokerSession.device) {
        try {
          await saveTrustedDevice(brokerSession.device, trustedDevice.privateKey);
          setDeviceTrust(brokerSession.device.deviceId);
        } catch (trustSaveError) {
          console.warn('Trusted device persist failed (continuing unlocked):', redactedError(trustSaveError));
          clearDeviceTrust();
        }
      }
      try { sessionStorage.removeItem(FLAG_ONLY_SESSION); } catch { /* best effort */ }
      onBrokerSession?.(brokerSession);
      setUnlocked(true);
      setPassword('');
      setShowPassword(false);
      onUnlocked?.();
    } catch (submitError) {
      const message = redactedError(submitError);
      setError(message.includes('401') || /invalid|unlock failed/i.test(message)
        ? '密碼唔正確，請再試一次。'
        : `解鎖失敗：${message}`);
      window.requestAnimationFrame(() => passwordInputRef.current?.focus());
    } finally {
      setBusy(false);
    }
  }

  if (checking) return <EntryPage label="Travel Expense reconnect" title="正在解鎖旅程" hint="確認緊呢部裝置，請稍候。" />;
  if (unlocked) return <>{children}</>;
  return <EntryPage label="Travel Expense unlock" title="解鎖旅程" hint="用裝置密碼開啟本機行程同旅費。雲端 AI 需要用 Google 登入支援雲端帳戶嘅版本。">
    <form className="compact-login-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <label htmlFor="unlock-password">密碼</label>
      <div className="entry-password">
        <input id="unlock-password" ref={passwordInputRef} value={password}
          onChange={event => { setPassword(event.target.value); if (error) setError(''); }}
          type={showPassword ? 'text' : 'password'} inputMode="text" autoComplete="current-password"
          autoFocus={shouldAutoFocusUnlockInput()} aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'auth-gate-error' : undefined} />
        <button type="button" aria-label={showPassword ? '隱藏輸入內容' : '顯示輸入內容'} onClick={() => setShowPassword(value => !value)}>
          {showPassword ? <EyeOff size={19} /> : <Eye size={19} />}
        </button>
      </div>
      {error && <p className="lock-error" id="auth-gate-error" role="alert">{error}</p>}
      <button className="compact-login-primary" type="submit" disabled={busy || !password.trim()}>
        {busy ? '解鎖中…' : '解鎖'}<ArrowRight size={17} aria-hidden="true" />
      </button>
    </form>
  </EntryPage>;
}
