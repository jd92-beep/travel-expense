import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { KeyRound, Link2, Mail, ShieldCheck, Sparkles } from 'lucide-react';
import type { useSupabaseAuth } from '../lib/supabase';
import { EntryPage } from './EntryPage';

type SupabaseAuth = ReturnType<typeof useSupabaseAuth>;

type SupabaseGateProps = {
  auth: SupabaseAuth;
  children: ReactNode;
};

// Signup-only password policy: at least 8 chars with a letter and a digit.
// Sign-in stays policy-free so existing accounts with older passwords still work.
const SIGNUP_PASSWORD_RULE = /^(?=.*[A-Za-z])(?=.*\d).{8,}$/;
const RESEND_COOLDOWN_SECONDS = 60;

export function SupabaseGate({ auth, children }: SupabaseGateProps) {
  const [activeTab, setActiveTab] = useState<'signin' | 'signup' | 'magiclink'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [signupDone, setSignupDone] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const cooldownUntil = useRef(0);
  const coolingDown = cooldown > 0;
  const [status, report] = useState({ text: '', failed: false });
  const setStatus = (text: string, failed = false) => report({ text, failed });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!coolingDown) return;
    const update = () => setCooldown(Math.max(0, Math.ceil((cooldownUntil.current - Date.now()) / 1000)));
    const timer = window.setInterval(update, 1000);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [coolingDown]);

  function startCooldown() {
    cooldownUntil.current = Date.now() + RESEND_COOLDOWN_SECONDS * 1000;
    setCooldown(RESEND_COOLDOWN_SECONDS);
  }

  function switchTab(tab: 'signin' | 'signup' | 'magiclink') {
    if (busy || tab === activeTab) return;
    setActiveTab(tab);
    setStatus('');
    setSignupDone(false);
    // Keep the address, never reuse a login password as a proposed new password.
    setPassword('');
    setConfirmPassword('');
  }

  async function submit() {
    if (busy || !email.trim() || (activeTab === 'magiclink' && cooldown > 0)) return;
    setBusy(true);
    setStatus('');
    try {
      if (activeTab === 'magiclink') {
        await auth.sendMagicLink(email);
        setStatus('登入連結已寄出，請到 email 確認。');
        startCooldown();
      } else if (activeTab === 'signin') {
        if (!password) throw new Error('請輸入密碼');
        await auth.signInWithPassword(email, password);
        setStatus('登入成功！');
      } else if (activeTab === 'signup') {
        if (!SIGNUP_PASSWORD_RULE.test(password)) throw new Error('密碼最少 8 個字元，並要包括英文字母同數字');
        if (password !== confirmPassword) throw new Error('兩次輸入嘅密碼唔一致');
        await auth.signUpWithPassword(email, password);
        setStatus('請按電郵內嘅連結完成註冊。');
        setSignupDone(true);
      }
    } catch (error) {
      setStatus(error instanceof Error ? error.message : '認證操作失敗', true);
    } finally {
      setBusy(false);
    }
  }

  async function handleResendConfirmation() {
    if (busy || !signupDone || !email.trim() || cooldown > 0) return;
    setBusy(true);
    setStatus('');
    try {
      await auth.resendSignupConfirmation(email);
      setStatus('已重發確認電郵，請檢查收件箱同垃圾郵件。');
      startCooldown();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : '重發確認 Email 失敗', true);
    } finally {
      setBusy(false);
    }
  }

  async function handleGoogleLogin() {
    setBusy(true);
    setStatus('');
    const nativeAndroid = typeof window !== 'undefined'
      && !!(window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.()
      && /Android/i.test(navigator.userAgent || '');
    try {
      await auth.signInWithGoogle();
      // Native auth completes after the system browser returns through the app link.
      if (nativeAndroid) setStatus('完成 Google 登入後會自動返回 App…');
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Google 登入失敗', true);
    } finally {
      // Always clear busy — if the OAuth redirect is delayed or blocked the button
      // would otherwise stay stuck in the loading state forever.
      setBusy(false);
    }
  }

  if (!auth.configured) return <>{children}</>;

  if (auth.loading) return <EntryPage label="Supabase reconnect" title="連接旅程雲端" hint="正在確認你嘅登入狀態。" />;

  if (auth.session) return <>{children}</>;

  // Set by App when an #accept-invite link arrives while logged out; read on every render so
  // the line appears as soon as auth settles, and disappears once App accepts/clears it.
  const hasPendingInvite = typeof window !== 'undefined' && !!localStorage.getItem('travel-expense:pending-invite-token');

  return (
    <EntryPage label="Travel Expense Supabase login"
      title={activeTab === 'signin' ? '旅程雲端登入' : activeTab === 'signup' ? '建立旅程帳號' : 'Email 連結登入'}
      hint={activeTab === 'signin' ? '電郵登入可查看行程同旅費。用個人 AI 金鑰請選 Google。' : activeTab === 'signup' ? '用電郵開一個旅程帳號。' : '我哋會將登入連結寄到你嘅電郵。'}>
          {hasPendingInvite && (
            <p className="compact-login-hint" role="status" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Mail size={14} aria-hidden="true" />
              <span>登入後會自動加入受邀旅程。</span>
            </p>
          )}

            <button
              onClick={handleGoogleLogin}
              disabled={busy}
              type="button"
              className="compact-login-google"
            >
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                <path fill="#EA4335" d="M12 5.04c1.66 0 3.2.57 4.38 1.69l3.27-3.27C17.67 1.51 14.98 1 12 1 7.35 1 3.37 3.67 1.39 7.56l3.85 2.99c.9-2.7 3.42-4.51 6.76-4.51z" />
                <path fill="#4285F4" d="M23.49 12.27c0-.81-.07-1.59-.2-2.34H12v4.44h6.45c-.28 1.47-1.11 2.71-2.36 3.55l3.66 2.84c2.14-1.97 3.38-4.87 3.38-8.49z" />
                <path fill="#FBBC05" d="M5.24 14.28A7.17 7.17 0 0 1 4.75 12c0-.8.14-1.57.38-2.28L1.28 6.73A11.94 11.94 0 0 0 0 12c0 1.92.45 3.74 1.25 5.37l3.99-3.09z" />
                <path fill="#34A853" d="M12 23c3.24 0 5.97-1.07 7.96-2.92l-3.66-2.84c-1.01.68-2.31 1.08-4.3 1.08-3.34 0-5.86-1.81-6.76-4.51L1.39 16.9C3.37 20.33 7.35 23 12 23z" />
              </svg>
              <span>{busy ? '正在跳轉...' : '使用 Google 帳號登入'}</span>
            </button>
          <div className="compact-login-divider"><span>或用電郵</span></div>
          <div className="compact-login-tabs" role="group" aria-label="Login options">
            <button
              aria-pressed={activeTab === 'signin'}
              className={activeTab === 'signin' ? 'is-active' : ''}
              disabled={busy}
              onClick={() => switchTab('signin')}
              type="button"
            >
              <KeyRound size={15} />
              <span>密碼</span>
            </button>
            <button
              aria-pressed={activeTab === 'signup'}
              className={activeTab === 'signup' ? 'is-active' : ''}
              disabled={busy}
              onClick={() => switchTab('signup')}
              type="button"
            >
              <Sparkles size={15} />
              <span>註冊</span>
            </button>
            <button
              aria-pressed={activeTab === 'magiclink'}
              className={activeTab === 'magiclink' ? 'is-active' : ''}
              disabled={busy}
              onClick={() => switchTab('magiclink')}
              type="button"
            >
              <Link2 size={15} />
              <span>Email</span>
            </button>
          </div>

          <form
            className="compact-login-form"
            onSubmit={(event) => { event.preventDefault(); void submit(); }}
          >
            <label>
              <span>Email</span>
              <input
                value={email}
                readOnly={busy}
                onChange={(event) => {
                  setEmail(event.target.value);
                  setSignupDone(false);
                  setStatus('');
                }}
                type="email"
                inputMode="email"
                autoComplete={activeTab === 'signin' ? 'username' : 'email'}
                placeholder="you@example.com"
              />
            </label>

            {activeTab !== 'magiclink' && (
              <label>
                <span>密碼</span>
                <input
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  readOnly={busy}
                  type="password"
                  autoComplete={activeTab === 'signin' ? 'current-password' : 'new-password'}
                  placeholder={activeTab === 'signup' ? '最少 8 個字元，包括字母同數字' : '請輸入密碼'}
                />
              </label>
            )}

            {activeTab === 'signup' && (
              <label>
                <span>確認密碼</span>
                <input
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  readOnly={busy}
                  type="password"
                  autoComplete="new-password"
                  placeholder="再輸入一次密碼"
                />
              </label>
            )}

            {auth.error && <p className="lock-error compact-login-message" role="alert">{auth.error}</p>}
            {status.text && status.text !== auth.error && (
              <p className={status.failed ? 'lock-error compact-login-message' : 'compact-login-message compact-login-message--ok'} role="status">{status.text}</p>
            )}

            <button
              disabled={
                busy
                || !email.trim()
                || (activeTab === 'magiclink' && cooldown > 0)
                || (activeTab !== 'magiclink' && !password)
                || (activeTab === 'signup' && !confirmPassword)
              }
              type="submit"
              className="compact-login-primary"
            >
              {activeTab === 'signin' && (busy ? '登入中...' : '帳號密碼登入')}
              {activeTab === 'signup' && (busy ? '註冊中...' : '註冊新帳號')}
              {activeTab === 'magiclink' && (busy ? '寄送中...' : '寄出登入連結')}
            </button>

            {activeTab === 'magiclink' && cooldown > 0 && (
              <p className="compact-login-hint" role="status">已寄出，{cooldown} 秒後可以再寄。</p>
            )}

            {activeTab === 'signup' && signupDone && (
              <button
                type="button"
                className="compact-login-resend"
                disabled={busy || cooldown > 0}
                onClick={() => void handleResendConfirmation()}
              >
                {cooldown > 0 ? `重發確認 Email（${cooldown} 秒）` : '重發確認 Email'}
              </button>
            )}

          </form>

          <p className="compact-login-privacy">
            <ShieldCheck size={15} aria-hidden="true" />
            <span>此瀏覽器只保留加密後嘅 AI 金鑰。</span>
          </p>
    </EntryPage>
  );
}
