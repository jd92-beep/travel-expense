import { useEffect, useRef, useState, type ReactNode } from 'react';
import { accountFootprint, exitMessage, ExitIssue, matchesEmail, type ExitAction, type ExitKind, type Footprint } from '../account-exit';
import { TripFlow } from './TripFlow';
import './account-exit.css';

type Props = {
  email: string | null; state: Footprint; busy: boolean; onExit: ExitAction;
  hasChecklists?: boolean; deviceIcon?: ReactNode; accountIcon?: ReactNode;
};

export function AccountActions(props: Props) {
  const [mode, choose] = useState<ExitKind | null>(null);
  return <div className="account-actions">
    <h3>裝置同帳戶資料</h3>
    <button type="button" disabled={props.busy} onClick={() => choose('clear')} aria-label="清除此裝置資料並登出 Supabase">
      {props.deviceIcon}<span>清除此裝置資料<small>只移除本機副本，保留雲端資料</small></span>
    </button>
    <button type="button" disabled={props.busy} onClick={() => choose('delete')} aria-label="永久刪除帳戶">
      {props.accountIcon}<span>永久刪除帳戶<small>包括私人旅程，無法復原</small></span>
    </button>
    {mode && <ConfirmExit key={mode + ':' + props.email} {...props} mode={mode} dismiss={() => choose(null)} />}
  </div>;
}

function ConfirmExit({ mode, state, email, busy, onExit, dismiss, hasChecklists }: Props & { mode: ExitKind; dismiss: () => void }) {
  const [input, setInput] = useState('');
  const [submitting, submit] = useState(false);
  const [uncertain, stop] = useState(false);
  const [error, report] = useState('');
  const lock = useRef(false);
  const alert = useRef<HTMLParagraphElement>(null);
  const deleting = mode === 'delete';
  const matched = matchesEmail(email, input);
  const allowed = !busy && !submitting && !uncertain && (!deleting || matched);
  const footprint = accountFootprint(state);

  useEffect(() => {
    if (error) alert.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);

  async function confirm() {
    if (!allowed || lock.current) return;
    lock.current = true;
    submit(true);
    report('');
    try {
      await onExit(mode, input);
    } catch (issue) {
      if (issue instanceof ExitIssue && issue.reason === 'unknown') stop(true);
      report(exitMessage(issue));
      setInput('');
      submit(false);
      lock.current = false;
    }
  }

  return <TripFlow title={deleting ? '永久刪除帳戶' : '清除此裝置資料'} className="account-exit"
    eyebrow={deleting ? '無法復原' : '只限呢部裝置'} locked={submitting}
    onDismiss={() => { if (!lock.current) dismiss(); }}
    actions={<>
      <button type="button" disabled={submitting} onClick={dismiss}>{uncertain ? '關閉' : '取消'}</button>
      <button type="button" className={deleting ? 'exit-delete' : 'tf-primary'} disabled={!allowed} onClick={() => void confirm()}>
        {submitting ? '處理中…' : deleting ? '確認永久刪除帳戶' : '確認清除並登出'}
      </button>
    </>}>
    <div className="exit-context">
      <strong>{email || '目前帳戶'}</strong>
      <span>呢部裝置 · {footprint.trips} 個旅程 · {footprint.expenses} 筆紀錄</span>
    </div>
    {!!footprint.unconfirmed && <p className="exit-warning">
      有 {footprint.unconfirmed} 項未確認同步。清除後可能無法搵返，建議先取消，逐個旅程備份。
    </p>}
    {hasChecklists && <p>行李清單只存喺呢部裝置，亦會一併清除。如要保留，請先到行程匯出清單。</p>}
    {deleting ? <>
      <p>會刪除雲端帳戶、私人資料、冇其他成員嘅旅程同本機副本。</p>
      <p>你擁有嘅旅程如果仲有其他成員，會轉交畀其中一位。共享開支會保留，你嘅私人開支唔會轉交。</p>
      <p>Notion 副本同已匯出檔案唔會自動刪除，請另外處理。</p>
      {email ? <label>輸入帳戶電郵確認刪除
        <input type="email" value={input} autoComplete="off" autoCapitalize="none" inputMode="email" spellCheck="false"
          disabled={submitting || uncertain} onChange={e => { setInput(e.target.value); report(''); }} />
        {input && !matched && <span role="status">電郵同目前帳戶唔一致。</span>}
      </label> : <p role="alert">帳戶冇已確認嘅電郵，未能核對身份。請先重新登入。</p>}
    </> : <>
      <p>會清除呢個帳戶喺本機嘅旅程同開支、移除裝置信任，然後登出。</p>
      <p>雲端同 Notion 資料會保留，下次登入可再同步。其他裝置唔會登出。</p>
    </>}
    {error && <p className="exit-warning" role="alert" ref={alert}>{error}</p>}
  </TripFlow>;
}
