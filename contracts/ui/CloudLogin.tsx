import { useEffect, useId, useRef, useState } from 'react';
import type { ComponentType, ReactNode } from 'react';
import { loginError, newPasswordHint, newPasswordRule } from '../auth-session';
import './cloud-login.css';

type Mode = 'signin' | 'signup' | 'magiclink' | 'recovery';
type Action = Mode | 'google' | 'resend';
type Icon = ComponentType<{ size: number; 'aria-hidden': boolean }>;
type Icons = Record<'Eye' | 'EyeOff' | 'KeyRound' | 'Link2' | 'Sparkles' | 'ShieldCheck', Icon>;
type Auth = {
  error: string;
  clearAuthError: () => void;
  signInWithGoogle: () => Promise<void>;
  signInWithPassword: (email: string, password: string) => Promise<void>;
  signUpWithPassword: (email: string, password: string) => Promise<void>;
  resendSignupConfirmation: (email: string) => Promise<void>;
  sendMagicLink: (email: string, create: boolean) => Promise<void>;
};

export type LoginPageProps = { label: string; title: string; hint: string; children?: ReactNode };

const headings: Record<Mode, [string, string]> = {
  signin: ['旅程雲端登入', '用 Google 或電郵登入，同步行程同旅費。'],
  signup: ['建立旅程帳號', '用電郵註冊，之後可以邀請旅伴一齊記帳。'],
  magiclink: ['電郵連結登入', '唔使密碼。首次使用會建立帳號。'],
  recovery: ['忘記密碼？', '用原有電郵登入，之後可以喺設定更改密碼。'],
};

function GoogleMark() {
  return <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path fill="#EA4335" d="M12 5.04c1.66 0 3.2.57 4.38 1.69l3.27-3.27C17.67 1.51 14.98 1 12 1 7.35 1 3.37 3.67 1.39 7.56l3.85 2.99c.9-2.7 3.42-4.51 6.76-4.51z" />
      <path fill="#4285F4" d="M23.49 12.27c0-.81-.07-1.59-.2-2.34H12v4.44h6.45c-.28 1.47-1.11 2.71-2.36 3.55l3.66 2.84c2.14-1.97 3.38-4.87 3.38-8.49z" />
      <path fill="#FBBC05" d="M5.24 14.28A7.17 7.17 0 0 1 4.75 12c0-.8.14-1.57.38-2.28L1.28 6.73A11.94 11.94 0 0 0 0 12c0 1.92.45 3.74 1.25 5.37l3.99-3.09z" />
      <path fill="#34A853" d="M12 23c3.24 0 5.97-1.07 7.96-2.92l-3.66-2.84c-1.01.68-2.31 1.08-4.3 1.08-3.34 0-5.86-1.81-6.76-4.51L1.39 16.9C3.37 20.33 7.35 23 12 23z" />
    </svg>;
}

export function PasswordField({ icons, label, value, signup, confirm, busy, invalid, messageId, change, recover }: {
  icons: Pick<Icons, 'Eye' | 'EyeOff'>; label: string; value: string; signup: boolean; confirm?: boolean;
  busy: boolean; invalid: boolean; messageId: string;
  change: (value: string) => void; recover?: () => void;
}) {
  const [shown, show] = useState(false);
  const id = useId();
  const Visibility = shown ? icons.EyeOff : icons.Eye;
  useEffect(() => { if (busy) show(false); }, [busy]);
  useEffect(() => {
    const hide = () => show(false);
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('blur', hide);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('blur', hide);
    };
  }, []);
  return <div className="cloud-password">
    <div className="cloud-password-head">
      <label htmlFor={id}>{label}</label>
      {recover && <button type="button" className="cloud-recover" disabled={busy} onClick={recover}>忘記密碼？</button>}
    </div>
    <div className="entry-password">
      <input id={id} name={confirm ? 'confirmation' : 'password'} required readOnly={busy}
        type={shown && !busy ? 'text' : 'password'} value={value} spellCheck={false} autoCapitalize="none" autoCorrect="off"
        autoComplete={signup ? 'new-password' : 'current-password'} enterKeyHint={signup && !confirm ? 'next' : 'go'}
        placeholder={confirm ? '再輸入一次密碼' : signup ? '最少 8 個字元，包括字母同數字' : '請輸入密碼'}
        aria-invalid={invalid} aria-describedby={invalid ? messageId : undefined}
        onChange={e => change(e.target.value)} />
      <button type="button" disabled={busy} aria-label={(shown ? '隱藏' : '顯示') + label} aria-controls={id}
        onMouseDown={event => event.preventDefault()} onClick={() => show(!shown)}>
        <Visibility size={19} aria-hidden={true} />
      </button>
    </div>
  </div>;
}

function useMailCooldown() {
  const until = useRef(0);
  const [seconds, setSeconds] = useState(0);
  const active = seconds > 0;
  useEffect(() => {
    if (!active) return;
    const tick = () => setSeconds(Math.max(0, Math.ceil((until.current - Date.now()) / 1000)));
    const timer = window.setInterval(tick, 1000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [active]);
  return { seconds, start: () => { until.current = Date.now() + 60_000; setSeconds(60); } };
}

// Mounted only while signed out, so credentials do not survive account changes.
export function CloudLogin({ auth, icons, Page, invitation }: {
  auth: Auth; icons: Icons; Page: ComponentType<LoginPageProps>; invitation?: ReactNode;
}) {
  const [mode, setMode] = useState<Mode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [signupDone, setSignupDone] = useState(false);
  const [action, setAction] = useState<Action>();
  const [status, report] = useState<{ text: string; error?: boolean; field?: 'password' | 'confirmation' }>();
  const locked = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const id = useId();
  const cooldown = useMailCooldown();
  const busy = Boolean(action);
  const signup = mode === 'signup';
  const link = mode === 'magiclink' || mode === 'recovery';
  const android = (window as Window & { Capacitor?: { getPlatform?: () => string } }).Capacitor?.getPlatform?.() === 'android';
  const [title, hint] = headings[mode];
  const delivery = android ? '請用呢部手機開啟最新連結，返回 App。' : '請檢查收件箱同垃圾郵件，開啟最新連結。';

  function clearStatus() {
    auth.clearAuthError();
    report(undefined);
  }

  function switchMode(next: Mode) {
    if (locked.current || mode === next) return;
    clearStatus();
    setMode(next);
    setSignupDone(false);
    setPassword('');
    setConfirmation('');
    if (next === 'recovery') window.requestAnimationFrame(() => form.current?.querySelector<HTMLInputElement>('[name=email]')?.focus());
  }

  function invalid(field: 'password' | 'confirmation', text: string) {
    report({ text, error: true, field });
    form.current?.querySelector<HTMLInputElement>('[name=' + field + ']')?.focus();
  }

  async function submit(next: Action) {
    const mail = next === 'magiclink' || next === 'recovery' || next === 'resend';
    if (locked.current || (next !== 'google' && !email.trim()) || (mail && cooldown.seconds)) return;
    if (next === 'signup' && signupDone) return;
    clearStatus();
    // Do not apply registration rules to previously registered passwords.
    if (next === 'signup') {
      if (!newPasswordRule.test(password)) return invalid('password', newPasswordHint);
      if (password !== confirmation) return invalid('confirmation', '兩次輸入嘅密碼唔一致。');
    }
    locked.current = true;
    setAction(next);
    try {
      if (next === 'google') {
        await auth.signInWithGoogle();
        if (android) report({ text: '完成 Google 登入後會自動返回 App。' });
      } else if (next === 'signin') {
        await auth.signInWithPassword(email, password);
      } else if (next === 'signup') {
        await auth.signUpWithPassword(email, password);
        setPassword('');
        setConfirmation('');
        setSignupDone(true);
        report({ text: '請按電郵內嘅連結完成註冊。' + delivery });
      } else if (next === 'resend') {
        await auth.resendSignupConfirmation(email);
        report({ text: '已重發確認電郵。' + delivery });
      } else {
        await auth.sendMagicLink(email, next === 'magiclink');
        report({ text: (next === 'recovery' ? '如果電郵已登記，你會收到登入連結。' : '登入連結已寄出。') + delivery });
      }
      if (mail) cooldown.start();
    } catch (error) {
      if (mail && (error as { status?: number })?.status === 429) cooldown.start();
      if (next === 'recovery' && (error as { code?: string })?.code === 'signup_disabled') {
        // Unknown accounts must not be registered or identified by recovery.
        cooldown.start();
        report({ text: '如果電郵已登記，你會收到登入連結。' + delivery });
      } else report({ text: loginError(error), error: true });
    } finally {
      locked.current = false;
      setAction(undefined);
    }
  }

  const tabs = [
    ['signin', '密碼', icons.KeyRound], ['signup', '註冊', icons.Sparkles], ['magiclink', '電郵連結', icons.Link2],
  ] as const;
  const waiting = cooldown.seconds > 0;
  const message = auth.error || status?.text;
  const problem = auth.error || status?.error;
  return <Page label="Travel Expense Supabase login" title={title} hint={hint}>
    {invitation}
    <button type="button" className="compact-login-google" onClick={() => void submit('google')} disabled={busy}>
      <GoogleMark /><span>{action === 'google' ? '正在前往 Google…' : '使用 Google 帳號登入'}</span>
    </button>
    <div className="compact-login-divider"><span>或用電郵</span></div>
    <div className="compact-login-tabs" role="group" aria-label="Login options">
      {tabs.map(([key, name, Mark]) => {
        const selected = mode === key || (link && key === 'magiclink');
        return <button key={key} aria-pressed={selected} className={selected ? 'is-active' : ''} disabled={busy}
          onClick={() => { if (!selected) switchMode(key); }} type="button"><Mark size={15} aria-hidden={true} /><span>{name}</span></button>;
      })}
    </div>
    <form ref={form} className="compact-login-form cloud-login" aria-busy={busy}
      onSubmit={event => { event.preventDefault(); void submit(signupDone ? 'resend' : mode); }}>
      <label>
        <span>Email</span>
        <input name="email" value={email} readOnly={busy} required type="email" inputMode="email" autoCapitalize="none"
          spellCheck={false} autoCorrect="off" enterKeyHint={link ? 'send' : 'next'} autoComplete={link ? 'email' : 'username'}
          placeholder="you@example.com" onChange={e => { setEmail(e.target.value); setSignupDone(false); clearStatus(); }} />
      </label>
      {!link && !signupDone && <PasswordField key={mode} icons={icons} label="密碼" value={password} signup={signup} busy={busy}
        messageId={id} invalid={status?.field === 'password'} change={value => { setPassword(value); clearStatus(); }}
        recover={signup ? undefined : () => switchMode('recovery')} />}
      {signup && !signupDone && <PasswordField icons={icons} label="確認密碼" value={confirmation} signup confirm busy={busy}
        messageId={id} invalid={status?.field === 'confirmation'} change={value => { setConfirmation(value); clearStatus(); }} />}
      {mode === 'recovery' && <p className="cloud-note">只限已有帳號，不會註冊新帳號或更改密碼。</p>}
      {message && <p id={id} className={'compact-login-message ' + (problem ? 'lock-error' : 'compact-login-message--ok')}
        role={problem && !status?.field ? 'alert' : 'status'}>{message}</p>}
      {signupDone ? <button type="submit" className="compact-login-primary compact-login-resend" disabled={busy || waiting}>
        {action === 'resend' ? '寄送中…' : waiting ? '重發確認 Email（' + cooldown.seconds + ' 秒）' : '重發確認 Email'}
      </button> : <button type="submit" className="compact-login-primary"
        disabled={busy || !email.trim() || (link ? waiting : !password) || (signup && !confirmation)}>
        {mode === 'signin' && (action === mode ? '登入中…' : '帳號密碼登入')}
        {signup && (action === mode ? '註冊中…' : '註冊新帳號')}
        {link && (action === mode ? '寄送中…' : '寄出登入連結')}
      </button>}
      {link && waiting && <p className="cloud-note" role="timer">{cooldown.seconds} 秒後可以再寄。</p>}
    </form>
    <p className="compact-login-privacy">
      <icons.ShieldCheck size={16} aria-hidden={true} />
      <span>共用裝置？用完請到設定清除本機資料並登出。</span>
    </p>
  </Page>;
}
