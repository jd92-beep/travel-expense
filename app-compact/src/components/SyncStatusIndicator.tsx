import { AlertCircle, CheckCircle2, Cloud, CloudOff, CloudUpload, Loader2, Smartphone } from 'lucide-react';
import { useState } from 'react';
import { TripFlow } from '../../../contracts/ui/TripFlow';
import type { SyncEngineState } from '../lib/types';
import type { SaveProblem } from '../lib/useSnapshotWriter';

const config = {
  local: { label: '本機模式', tone: 'neutral', icon: Smartphone },
  idle: { label: '雲端待命', tone: 'neutral', icon: Cloud },
  queued: { label: '等待上傳', tone: 'warning', icon: CloudUpload },
  pushing: { label: '上傳中', tone: 'info', icon: Loader2 },
  pulling: { label: '下載中', tone: 'info', icon: Loader2 },
  synced: { label: '已同步', tone: 'ok', icon: CheckCircle2 },
  error: { label: '同步失敗', tone: 'danger', icon: AlertCircle },
  offline: { label: '離線', tone: 'warning', icon: CloudOff },
} as const;

interface Props {
  state: SyncEngineState;
  destination: 'Supabase' | 'Notion' | 'device';
  online: boolean;
  automatic: boolean;
  problem?: SaveProblem | null;
  onRetry?: () => void;
  onManage?: () => void;
}

// A persisted success can outlive connectivity, new edits, or the session itself.
// Never let that old green check stand in for the current upload queue.
function presentation({ state, online, destination }: Props): keyof typeof config {
  if (!online) return 'offline';
  if (destination !== 'device' && (state.status === 'pushing' || state.status === 'pulling')) return state.status;
  if (state.status === 'error' || state.failedCount > 0) return 'error';
  if (destination === 'device') return 'local';
  if (state.pendingCount) return 'queued';
  if (state.status === 'offline') return 'offline';
  return state.status === 'synced' && state.lastSyncedAt > 0 ? 'synced' : 'idle';
}

function lastSync(value: number) {
  const time = new Date(value);
  return value > 0 && Number.isFinite(time.getTime())
    ? time.toLocaleString('zh-HK', { dateStyle: 'short', timeStyle: 'short' }) : '未有紀錄';
}

export function SyncStatusIndicator(props: Props) {
  const { state, destination, automatic, problem, onRetry, onManage } = props;
  const [open, setOpen] = useState(false);
  const status = presentation(props);
  const item = config[status];
  const Icon = item.icon;
  const retry = status === 'error' ? onRetry : undefined;
  const local = destination === 'device';
  const title = [
    item.label,
    state.pendingCount ? state.pendingCount + ' 筆待上傳' : '',
    state.failedCount ? state.failedCount + ' 筆失敗' : '',
    retry ? '按此重新同步' : '查看同步狀態',
  ].filter(Boolean).join(' · ');
  const count = state.failedCount || (local ? 0 : state.pendingCount);
  return (
    <>
      <button type="button" className={'sync-status-indicator ' + item.tone}
        title={title} aria-label={title} aria-haspopup={retry ? undefined : 'dialog'}
        onClick={retry || (event => { event.currentTarget.focus({ preventScroll: true }); setOpen(true); })}>
        <Icon size={20} aria-hidden="true" className={status === 'pushing' || status === 'pulling' ? 'spin' : ''} />
        <span>{item.label}</span>
        {count > 0 && <b aria-hidden="true">{count > 99 ? '99+' : count}{state.failedCount > 0 ? '!' : ''}</b>}
      </button>
      {open && <TripFlow title="同步狀態" eyebrow={item.label} icon={<Icon size={22} />}
        onDismiss={() => setOpen(false)}
        actions={<>
          {onManage && <button type="button" onClick={() => { setOpen(false); onManage(); }}>資料管理</button>}
          <button type="button" className="tf-primary" onClick={() => setOpen(false)}>知道了</button>
        </>}>
        <div className="tf-summary">
          <strong>{local ? '未連接同步帳戶' : destination + (automatic ? ' · 自動同步' : ' · 手動上傳')}</strong>
          <p>待上傳 {state.pendingCount} 筆 · 失敗 {state.failedCount} 筆</p>
          {!local && <p>上次同步：{lastSync(state.lastSyncedAt)}</p>}
        </div>
        {problem && <p role="alert">{problem === 'failed'
          ? '未能儲存最新修改。請保持此頁開啟，重試或先匯出備份。'
          : '本機儲存受限，請先匯出備份。'}</p>}
        {local ? <p>資料未有雲端保障。清除資料或移除 App 前，請先匯出旅程備份。</p>
          : status === 'offline' ? <p>暫時無法連線。重新連線後請再檢查待上傳項目。</p>
          : !automatic ? <p>自動上傳已關閉。開啟 App 時仍會讀取雲端資料，不代表本機修改已上傳。</p>
          : <p>數字包括所有旅程及設定的同步工作，並非單一旅程的收據數量。</p>}
        {state.failedCount > 0 && <p>請檢查同步提示。版本有衝突時，請先到紀錄頁核對兩個版本。</p>}
      </TripFlow>}
    </>
  );
}
