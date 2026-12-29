import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { startDeviceReset, resetKey, resetStatus, watchDeviceScope } from '../device-clearance';
import './account-exit.css';

type Phase = 'idle' | 'clearing' | 'failed' | 'interrupted' | 'changed' | 'cleared';
export type BeginReset = (pause: () => void) => Promise<void>;

type Props = {
  scope: string;
  clear: (current: () => boolean) => Promise<void>;
  children: (begin: BeginReset) => ReactNode;
};

// Mounted above all writers, editors and sync effects and keyed by account.
// Finishing a failed clear requires a user action, even across cold starts.
export function DeviceResetGate({ scope, clear, children }: Props) {
  const [acknowledged, setAcknowledged] = useState(false);
  const working = useRef(false);
  const active = useRef(false);
  const [phase, setPhase] = useState<Phase>(() => {
    watchDeviceScope(scope);
    return resetStatus(scope) ?? 'idle';
  });
  useLayoutEffect(() => {
    active.current = true;
    function check() {
      if (working.current) return;
      const status = resetStatus(scope);
      if (status) setPhase(current =>
        current !== 'cleared' && (current === 'idle' || status === 'changed') ? status : current);
    }
    function storage(event: StorageEvent) {
      if (event.key === null || event.key === resetKey(scope)) check();
    }
    window.addEventListener('storage', storage);
    window.addEventListener('pageshow', check);
    document.addEventListener('visibilitychange', check);
    check();
    return () => {
      active.current = false;
      window.removeEventListener('storage', storage);
      window.removeEventListener('pageshow', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [scope]);

  const run: BeginReset = async pause => {
    if (!active.current || working.current || (phase === 'interrupted' && !acknowledged)) return;
    if (resetStatus(scope) === 'changed') { setPhase('changed'); return; }
    let finish;
    try { finish = startDeviceReset(scope); }
    catch {
      if (phase !== 'idle') { setPhase('failed'); return; }
      throw new Error('Could not pause device writes');
    }
    working.current = true;
    try {
      pause();
      setPhase('clearing');
      await finish(clear);
      if (active.current) setPhase('cleared');
    } catch {
      if (active.current) setPhase(resetStatus(scope) === 'changed' ? 'changed' : 'failed');
    } finally {
      working.current = false;
    }
  };

  if (phase === 'idle') return children(run);
  const pending = phase === 'clearing';
  const failed = phase === 'interrupted' || phase === 'failed';
  const refreshed = phase === 'changed';
  return <main className="exit-progress">
    <section aria-busy={pending}>
      <strong>Travel Expense</strong>
      {pending ? <h1 role="status">正清除本機帳本…</h1>
        : failed ? <>
          <h1 role="alert">未能確認清除所有本機副本</h1>
          <p>部分資料可能仍在這部裝置。請勿交給其他人，先確認其他分頁沒有進行清除，再重試。</p>
          {phase === 'interrupted' && <label className="reset-ack">
            <input type="checkbox" checked={acknowledged} onChange={e => setAcknowledged(e.target.checked)} />
            我明白重試會清除這個帳本在本機的所有行程、未同步紀錄、清單及連線資料
          </label>}
          <button type="button" disabled={phase === 'interrupted' && !acknowledged}
            onClick={() => void run(() => {})}>重試清除本機帳本</button>
        </> : <>
          <h1 role="status">{refreshed ? '另一個分頁已開始重設帳本' : '本機帳本已清除'}</h1>
          <p>{refreshed ? '本頁已暫停寫入。請在原本的分頁完成後再重新開啟。'
            : scope === 'local' ? '雲端資料和已匯出的檔案不變。' : '沒有登出或刪除雲端資料。重新開啟後可能會再次同步。'}</p>
          <button type="button" onClick={() => window.location.reload()}>重新開啟</button>
        </>}
    </section>
  </main>;
}
