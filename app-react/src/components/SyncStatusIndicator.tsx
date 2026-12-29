import { AlertCircle, CheckCircle2, CloudOff, Loader2, RefreshCw, Smartphone } from 'lucide-react';
import { syncIssueText, syncMode, type SyncDestination } from '../../../contracts/sync-display';
import type { SyncEngineState } from '../lib/types';

const config = {
  local: { label: '本機模式', tone: 'neutral', icon: Smartphone },
  idle: { label: 'Sync idle', tone: 'neutral', icon: RefreshCw },
  queued: { label: 'Sync queued', tone: 'warning', icon: RefreshCw },
  pushing: { label: 'Pushing', tone: 'info', icon: Loader2 },
  pulling: { label: 'Pulling', tone: 'info', icon: Loader2 },
  synced: { label: 'Synced', tone: 'ok', icon: CheckCircle2 },
  error: { label: 'Sync error', tone: 'danger', icon: AlertCircle },
  offline: { label: 'Offline', tone: 'warning', icon: CloudOff },
} as const;

function relativeTime(value: number) {
  if (!(value > 0) || !Number.isFinite(value)) return '未同步';
  const seconds = Math.max(1, Math.round((Date.now() - value) / 1000));
  if (seconds < 60) return `${seconds}s 前`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m 前`;
  return `${Math.round(minutes / 60)}h 前`;
}

export function SyncStatusIndicator({ state, destination, online, onRetry }: {
  state: SyncEngineState; destination: SyncDestination; online: boolean; onRetry?: () => void;
}) {
  const mode = syncMode(state, destination, online);
  const item = config[mode];
  const Icon = item.icon;
  const title = [
    item.label,
    destination !== 'device' ? relativeTime(state.lastSyncedAt) : '',
    state.pendingCount ? state.pendingCount + ' pending' : '',
    state.failedCount ? state.failedCount + ' failed' : '',
    mode === 'error' ? syncIssueText(state.error) : '',
  ].filter(Boolean).join(' · ');
  const content = (
    <>
      <Icon size={14} className={mode === 'pushing' || mode === 'pulling' ? 'spin' : ''} />
      <span>{item.label}</span>
      {(state.failedCount || state.pendingCount) > 0 && <b>{state.failedCount || state.pendingCount}</b>}
    </>
  );
  if (mode === 'error' && destination !== 'device' && onRetry) {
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
