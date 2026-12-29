import { useState } from 'react';
import type { SaveProblem } from './useSnapshotWriter';
import './storage-notice.css';

const messages = {
  unreadable: ['未能讀取本機帳本', '為免覆蓋舊紀錄，已暫停寫入。請檢查裝置空間及儲存權限，再重新讀取。'],
  failed: ['最新改動未能儲存到本機', '請勿關閉或重新整理。騰出裝置空間後再試，或先備份目前旅程。'],
  degraded: ['本機只成功儲存一份副本', '最新改動已儲存。請檢查裝置空間，再重試儲存第二份。'],
  protected: ['只載入可讀取的副本', '另一份本機副本未能讀取，已暫停覆寫。請先備份目前旅程，檢查儲存權限後再開啟。'],
};

export function StorageNotice({ problem, onRetry, onBackup }: {
  problem: SaveProblem | 'unreadable';
  onRetry: () => void;
  onBackup?: () => void;
}) {
  const urgent = problem === 'failed' || problem === 'unreadable';
  const [backupError, showBackupError] = useState(false);
  function backup() {
    try { onBackup?.(); showBackupError(false); }
    catch { showBackupError(true); }
  }
  const [heading, detail] = messages[problem];
  return (
    <section className={'storage-notice' + (urgent ? ' is-urgent' : '')} role={urgent ? 'alert' : 'status'}>
      <div>
        <strong>
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
            stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            {urgent ? <path d="M12 3 1.5 21h21L12 3ZM12 10v4m0 3v.1" />
              : <path d="M3 13h18v7H3zM3 13l3-9h12l3 9M7 16.5h.1m3.9 0h.1" />}
          </svg>
          {heading}
        </strong>
        <p>{detail}</p>
        {backupError && <p role="alert">未能匯出備份。請勿關閉，檢查裝置空間後重試。</p>}
      </div>
      <div className="storage-actions">
        {problem !== 'protected' && <button type="button" onClick={onRetry}>
          {problem === 'unreadable' ? '重新讀取' : '重試儲存'}
        </button>}
        {onBackup && <button type="button" onClick={backup}>備份此旅程</button>}
      </div>
    </section>
  );
}
