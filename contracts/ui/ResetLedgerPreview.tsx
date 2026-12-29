import { useState } from 'react';
import { accountFootprint, type Footprint } from '../account-exit';
import { TripFlow } from './TripFlow';
import './account-exit.css';

type Props = {
  state: Footprint & { activeTripId?: string };
  tripName: string;
  scope: string;
  email?: string | null;
  busy: boolean;
  confirm: () => Promise<void>;
  onDismiss: () => void;
};

function focusIssue(node: HTMLParagraphElement | null) {
  node?.focus();
}

// Backup exports are deliberately scoped to one trip. This action is not.
export function ResetLedgerPreview({ state, tripName, scope, email, busy, confirm, onDismiss }: Props) {
  const { trips, expenses, unconfirmed } = accountFootprint(state);
  const [approval, setApproval] = useState('');
  const [issue, setIssue] = useState('');
  const [submitting, setSubmitting] = useState(false);
  // Invalidate consent even if a pull swaps one trip for another with the same totals.
  const key = JSON.stringify([scope, state.activeTripId, state.trips?.map(t => t.id),
    state.receipts.map(r => r.id), unconfirmed]);
  const needsReview = trips > 1 || unconfirmed > 0;
  const canErase = !busy && !submitting && (!needsReview || approval === key);

  async function start() {
    if (!canErase) return;
    setIssue('');
    setSubmitting(true);
    try {
      await confirm();
    } catch {
      setIssue('未能暫停本機寫入。尚未清除資料，請檢查儲存空間再試。');
      setSubmitting(false);
    }
  }

  return <TripFlow className="account-exit ledger-reset" title="清除本機帳本？" eyebrow="資料管理"
    onDismiss={onDismiss} locked={submitting} actions={<>
      {needsReview && <label className="reset-ack">
        <input type="checkbox" checked={approval === key} disabled={submitting} onChange={event => setApproval(event.target.checked ? key : '')} />
        <span>我明白會清除全部行程的本機副本</span>
      </label>}
      <button type="button" disabled={submitting} onClick={onDismiss}>取消</button>
      <button type="button" className="exit-delete" disabled={!canErase} onClick={() => void start()}>
        {submitting ? '清除中…' : '確認清除本機帳本'}
      </button>
    </>}>
    <div className="exit-context">
      <strong>{scope === 'local' ? '本機帳本' : (email || '目前帳戶')}</strong>
      <span>目前行程：{tripName || '未選擇'}</span>
      <strong>全部 {trips} 個行程 · {expenses} 筆紀錄</strong>
    </div>
    <p className="exit-warning">所有行程的本機紀錄、同步佇列和行李清單都會清除。
      {unconfirmed > 0 && <strong> 有 {unconfirmed} 項未確認同步，可能永久遺失。</strong>}</p>
    {scope !== 'local' && <p><strong>不會登出。</strong>重新開啟後可能再次同步。共用裝置請改選「清除此裝置資料」並登出。</p>}
    <p>亦會移除裝置信任、連線設定{scope !== 'local' && '、本機 AI 金鑰'}和匯率快取。雲端、Notion、其他帳戶的帳本及匯出檔案不會刪除。</p>
    <p>備份請先取消，逐個行程匯出 JSON。相片及行李清單須另行匯出。</p>
    {issue && <p role="alert" tabIndex={-1} ref={focusIssue}>{issue}</p>}
  </TripFlow>;
}
