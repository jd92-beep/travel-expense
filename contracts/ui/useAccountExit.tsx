import { useEffect, useMemo, useRef, useState } from 'react';
import { ExitIssue, type ExitKind } from '../account-exit';
import { withTimeout } from '../ledger-request';
import { exitKey, exitStage } from '../device-clearance';
import './account-exit.css';

type Progress = { owner: string; kind: ExitKind; action: 'clear' | 'logout'; failed: boolean };
type Options = {
  account?: string;
  deleteAccount: (confirmation: string, current: () => boolean) => Promise<void>;
  clear: (sameAccount: boolean) => Promise<void>;
  signOut: () => Promise<void>;
};
export type StartExit = (kind: ExitKind, confirmation: string, pauseWrites: () => void) => Promise<void>;

function interrupted(owner: string): Progress | null {
  const action = exitStage(owner);
  return action ? { owner, kind: 'clear', action, failed: true } : null;
}

// Lives above the account ledger. Once device erasure begins, neither a tab
// change nor a failed logout can mount the ledger, sync, or write it back.
// The marker is a UI interlock only. It can't authorize *any* operation.
export function useAccountExit({ account = '', deleteAccount, clear, signOut }: Options) {
  const active = useRef(account);
  active.current = account;
  const lock = useRef('');
  const [progress, show] = useState<Progress | null>(null);
  const [peer, pause] = useState('');
  const recovered = useMemo(() => interrupted(account), [account]);
  const current = () => !!account && active.current === account;
  const step = progress?.owner === account ? progress : recovered;
  useEffect(() => {
    if (progress && progress.owner !== account) show(null);
  }, [account, progress]);
  useEffect(() => {
    pause('');
    if (!account) return;
    function otherTab(event: StorageEvent) {
      if (event.key !== exitKey(account) || event.storageArea !== localStorage || lock.current === account) return;
      if (event.newValue === 'clear' || event.newValue === 'logout') pause(account);
    }
    window.addEventListener('storage', otherTab);
    return () => window.removeEventListener('storage', otherTab);
  }, [account]);

  async function finish(kind: ExitKind, action: Progress['action']) {
    const report = (failed: boolean) => {
      if (!current()) return;
      show({ owner: account, kind, action, failed });
      try { localStorage.setItem(exitKey(account), action); } catch { /* in-memory guard remains */ }
    };
    try {
      if (action === 'clear') {
        report(false);
        await withTimeout(clear(current()), 18_000);
        action = 'logout';
      }
      if (!current()) return;
      report(false);
      await withTimeout(signOut(), 20_000);
      try { localStorage.removeItem(exitKey(account)); } catch { /* next login can retry logout */ }
      // The SDK event unmounts this surface. Do not restore the ledger here.
    } catch {
      report(true);
    }
  }

  const start: StartExit = async (kind, confirmation, pauseWrites) => {
    if (!current()) throw new ExitIssue('identity');
    if (lock.current === account || step || peer === account || exitStage(account)) throw new ExitIssue('pending');
    lock.current = account;
    try {
      if (kind === 'delete') await deleteAccount(confirmation, current);
      if (current()) pauseWrites();
      await finish(kind, 'clear');
    } finally {
      if (lock.current === account) lock.current = '';
    }
  };
  async function retry(action: Progress['action']) {
    if (!current() || lock.current || !step?.failed) return;
    lock.current = account;
    try { await finish(step.kind, action); }
    finally { if (lock.current === account) lock.current = ''; }
  }
  const failedClear = step?.action === 'clear';
  const screen = account && peer === account ? <main className="exit-progress">
    <section>
      <strong>Travel Expense</strong>
      <h1>另一個分頁正處理登出</h1>
      <p role="status">已暫停呢個帳戶嘅本機寫入。請喺原本分頁完成操作。</p>
      <button type="button" onClick={() => window.location.reload()}>重新檢查登入狀態</button>
    </section>
  </main> : step && <main className="exit-progress">
    <section aria-busy={!step.failed}>
      <strong>Travel Expense</strong>
      {step.kind === 'delete' && <p>雲端已確認刪除帳戶。</p>}
      {!step.failed ? <h1 role="status">{failedClear ? '清除本機副本中…' : '正在登出…'}</h1> : <>
        <h1 role="alert">{failedClear ? '未能確認清除所有本機副本' : '登出未完成'}</h1>
        <p>{failedClear ? '部分資料可能仍然喺呢部裝置。請先重試清除。' : '請檢查網絡再登出。完成前，請勿交畀其他人使用。'}</p>
        <button type="button" onClick={() => void retry(step.action)}>{failedClear ? '重試清除並登出' : '重試登出'}</button>
        {failedClear && <button type="button" onClick={() => {
          if (window.confirm('部分本機資料可能仍然保留。只登出？')) void retry('logout');
        }}>只登出，保留剩餘副本</button>}
      </>}
    </section>
  </main>;
  return { screen, start };
}
