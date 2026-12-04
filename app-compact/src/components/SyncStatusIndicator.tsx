import { AlertCircle, CheckCircle2, Cloud, CloudOff, CloudUpload, Loader2 } from 'lucide-react';
import type { SyncEngineState } from '../lib/types';

const config = {
  idle: { label: '雲端待命', tone: 'neutral', icon: Cloud },
  queued: { label: '等待上傳', tone: 'warning', icon: CloudUpload },
  pushing: { label: '上傳中', tone: 'info', icon: Loader2 },
  pulling: { label: '下載中', tone: 'info', icon: Loader2 },
  synced: { label: '已同步', tone: 'ok', icon: CheckCircle2 },
  error: { label: '同步失敗', tone: 'danger', icon: AlertCircle },
  offline: { label: '離線', tone: 'warning', icon: CloudOff },
} as const;

function relativeTime(value: number) {
  if (!value) return '未同步';
  const seconds = Math.max(1, Math.round((Date.now() - value) / 1000));
  if (seconds < 60) return `${seconds} 秒前`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} 分鐘前`;
  return `${Math.round(minutes / 60)} 小時前`;
}

export function SyncStatusIndicator({ state, onRetry }: { state: SyncEngineState; onRetry?: () => void }) {
  const hasFailures = state.status === 'error' || state.failedCount > 0;
  const effectiveStatus = hasFailures && state.status !== 'pushing' && state.status !== 'pulling' && state.status !== 'offline'
    ? 'error'
    : state.status;
  const item = config[effectiveStatus] || config.idle;
  const Icon = item.icon;
  const title = `${item.label} · ${relativeTime(state.lastSyncedAt)}${state.pendingCount ? ` · ${state.pendingCount} 筆待上傳` : ''}${state.failedCount ? ` · ${state.failedCount} 筆失敗` : ''}${state.error ? ' · 需重試' : ''}`;
  const content = (
    <>
      <Icon size={14} className={state.status === 'pushing' || state.status === 'pulling' ? 'spin' : ''} />
      <span>{item.label}</span>
      {state.failedCount > 0 ? <b>{state.failedCount}!</b> : state.pendingCount > 0 && <b>{state.pendingCount}</b>}
    </>
  );
  if (hasFailures && onRetry && effectiveStatus === 'error') {
    return (
      <button
        type="button"
        className={`sync-status-indicator ${item.tone}`}
        title={`${title} · 按此重新同步`}
        aria-label={`${title} · 按此重新同步`}
        onClick={onRetry}
      >
        {content}
      </button>
    );
  }
  return (
    <span className={`sync-status-indicator ${item.tone}`} title={title} aria-label={title}>
      {content}
    </span>
  );
}
