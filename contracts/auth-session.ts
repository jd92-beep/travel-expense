// Only new passwords use the registration policy. Older credentials can still sign in.
export const newPasswordRule = /^(?=.*[A-Za-z])(?=.*\d).{8,}$/;
export const newPasswordHint = '密碼最少 8 個字元，並要包括英文字母同數字。';

// Do not copy SDK messages or callback URLs to the UI. They can include an
// address, provider diagnostics or a one-time code.
export function loginError(error: unknown): string {
  const { code, status, name } = (error ?? {}) as { code?: string; status?: number; name?: string };
  if (status === 429 || code === 'over_request_rate_limit' || code === 'over_email_send_rate_limit') return '操作太頻密，請稍後再試。';
  if (code === 'invalid_credentials') return '電郵或密碼唔正確。可以改用電郵連結登入。';
  if (code === 'email_not_confirmed') return '請先打開確認電郵，完成驗證再登入。';
  if (code === 'email_address_invalid' || code === 'validation_failed') return '請檢查電郵地址，改好再試。';
  if (code === 'reauthentication_needed' || code === 'session_not_found' || code === 'session_expired') return '請重新登入，再更改密碼。';
  if (code === 'same_password') return '請用一個同舊密碼唔同嘅新密碼。';
  if (code === 'weak_password') return '請改用更長、較難猜嘅密碼。';
  if (code === 'otp_expired') return '連結已失效，請重新申請。';
  if (code === 'signup_disabled') return '暫時唔接受新註冊。已有帳號可以用密碼登入。';
  if (code === 'provider_disabled') return '暫時未能使用呢個登入方式，請改用其他方式。';
  if (status === 0 || name === 'AuthRetryableFetchError' || name === 'TypeError') return '暫時連唔到雲端，請檢查網絡再試。';
  return '未能完成操作，請檢查資料或稍後再試。';
}

type SessionResult<T> = { data: { session: T | null }; error?: unknown };
export type SessionListener<T> = (event: string, value: T | null) => void;

// A later login, logout or token refresh takes precedence over both startup
// reads. Releasing the splash screen is not permission to delete a credential.
export function observeSession<T>(
  read: () => Promise<SessionResult<T>>,
  subscribe: (listener: SessionListener<T>) => () => void,
  publish: (value: T | null, error: string) => void,
) {
  let active = true;
  let changed = false;
  let initialSeen = false;
  let restored = false;
  let readError = '';
  const deadline = setTimeout(() => {
    if (active) publish(null, '連線較慢，請檢查網絡。確認到帳號後會自動進入。');
  }, 5_000);
  const notify: SessionListener<T> = (event, value) => {
    if (!active) return;
    if (event === 'INITIAL_SESSION') {
      if (changed || initialSeen || restored) return;
      initialSeen = true;
    } else {
      changed = true;
    }
    clearTimeout(deadline);
    restored = Boolean(value);
    publish(value, value || changed ? '' : readError);
  };
  const unsubscribe = subscribe(notify);
  void Promise.resolve().then(() => active ? read() : { data: { session: null }, error: null }).then(({ data, error }) => {
    if (!active || changed || restored) return;
    clearTimeout(deadline);
    restored = Boolean(data.session);
    readError = error && !restored ? '未能確認登入狀態，請檢查網絡再試。' : '';
    publish(data.session, readError);
  }).catch(() => {
    if (!active || changed || restored) return;
    clearTimeout(deadline);
    readError = '未能確認登入狀態，請檢查網絡再試。';
    publish(null, readError);
  });
  return () => {
    active = false;
    clearTimeout(deadline);
    unsubscribe();
  };
}
