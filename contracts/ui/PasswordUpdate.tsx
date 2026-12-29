import { useId, useRef, useState, type ComponentProps } from 'react';
import { loginError, newPasswordHint, newPasswordRule } from '../auth-session';
import { PasswordField } from './CloudLogin';

export function PasswordUpdate({ update, busy, setBusy, icons }: {
  update: (password: string) => Promise<void>; busy: boolean; setBusy: (message: string) => void;
  icons: ComponentProps<typeof PasswordField>['icons'];
}) {
  const [password, change] = useState('');
  const [confirmation, repeat] = useState('');
  const [result, report] = useState('');
  const [failed, fail] = useState(false);
  const submitting = useRef(false);
  const message = useId();
  const weak = password.length > 0 && !newPasswordRule.test(password);
  const mismatch = confirmation.length > 0 && password !== confirmation;
  const valid = !busy && !!password && !!confirmation && !weak && !mismatch;

  async function submit() {
    if (!valid || submitting.current) return;
    submitting.current = true;
    setBusy('設定密碼');
    report('');
    try {
      await update(password);
      change('');
      repeat('');
      fail(false);
      report('密碼已更新，下次可以用新密碼登入。');
    } catch (error) {
      fail(true);
      report(loginError(error));
    } finally {
      setBusy('');
      submitting.current = false;
    }
  }

  return <form className="cloud-login compact-login-form password-change" aria-label="更改登入密碼"
    onSubmit={event => { event.preventDefault(); void submit(); }}>
    <PasswordField label="新密碼" value={password} signup busy={busy} invalid={weak} icons={icons}
      change={next => { change(next); report(''); }} messageId={message} />
    <PasswordField label="確認新密碼" value={confirmation} signup confirm busy={busy} invalid={mismatch} icons={icons}
      change={next => { repeat(next); report(''); }} messageId={message} />
    <p id={message} role={result && failed ? 'alert' : 'status'}>
      {result || (mismatch && !weak ? '兩次輸入嘅密碼唔一致。' : newPasswordHint)}
    </p>
    <button type="submit" className="primary" disabled={!valid}>儲存密碼</button>
  </form>;
}
