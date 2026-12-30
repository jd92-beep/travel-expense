import { isTransientSyncErrorMessage, isVersionConflictError } from './ledger-recovery';
import type { AppState, SyncEngineState, SyncQueueItem } from './ledger-types';

export type SyncDestination = 'Supabase' | 'Notion' | 'device';
export type SyncMode = 'local' | 'idle' | 'queued' | 'pushing' | 'pulling' | 'synced' | 'error' | 'offline';

// Connectivity is not confirmation of a write. A previously successful
// timestamp is not evidence for a new queue or a disconnected destination.
export function syncMode(state: SyncEngineState | undefined, destination: SyncDestination, online: boolean): SyncMode {
  if (!online) return 'offline';
  if (destination !== 'device' && (state?.status === 'pushing' || state?.status === 'pulling')) return state.status;
  if (state?.status === 'error' || state?.failedCount) return 'error';
  if (destination === 'device') return 'local';
  if (state?.status === 'offline') return 'offline';
  if (state?.pendingCount || state?.status === 'queued') return 'queued';
  return state?.status === 'synced' && state.lastSyncedAt > 0 && Number.isFinite(new Date(state.lastSyncedAt).getTime())
    ? 'synced' : 'idle';
}

// Logged provider text, URLs and identities never belong in notices, hints,
// accessible names or a support report. Preserve the actionable distinction.
export function syncIssue(value?: string) {
  if (!value) return 'unknown';
  if (isVersionConflictError(value)) return 'conflict';
  if (/invalid redirect value|fetch_redirect_error|Notion mirror: broker/i.test(value)) return 'broker';
  if (/^Notion mirror:/.test(value)) return 'mirror';
  if (/PGRST204|schema cache/i.test(value)) return 'schema';
  if (/JWT expired|未登入|請先登入|invalid jwt/i.test(value)) return 'session';
  if (/receipt_photos|相片|photo upload/i.test(value)) return 'photo';
  if (/負數退款/.test(value)) return 'refund';
  if (/存取權|permission denied|row-level security|\bRLS\b|42501/i.test(value)) return 'access';
  if (/offline|離線/i.test(value) || isTransientSyncErrorMessage(value)) return 'network';
  return 'unknown';
}

export function syncIssueText(value?: string) {
  return {
    broker: '雲端代理設定異常，請待服務修復後再同步。',
    mirror: 'Notion 副本未同步，請檢查 Notion 連接及資料庫權限。',
    schema: '雲端欄位不相容，請更新應用程式再試。',
    session: '登入已失效，請重新登入再同步。',
    photo: '收據相片未同步，請在紀錄核對相片。',
    refund: '雲端暫不支援負數退款，已保留本機金額，未有上載。',
    access: '部分記帳未能同步，請檢查旅程權限。',
    conflict: '版本有衝突（40001），請到紀錄頁核對。',
    network: '網絡暫時中斷，請恢復連線後再檢查同步狀態。',
    unknown: '有資料同步失敗，請檢查連線或設定。',
  }[syncIssue(value)];
}

// Counts by known categories only. In particular, no email, raw error,
// abbreviated entity id, storage key, receipt content or upload payload.
export function queueReport(queue: readonly SyncQueueItem[], destination: SyncDestination) {
  const jobs = { receipt: 0, trip: 0, settings: 0, 'delete-receipt': 0, other: 0 };
  const issues = { broker: 0, mirror: 0, schema: 0, session: 0, photo: 0, refund: 0, access: 0, conflict: 0, network: 0, unknown: 0 };
  let pending = 0, failed = 0;
  for (const item of queue) {
    if (item.status === 'synced') continue;
    const key = Object.prototype.hasOwnProperty.call(jobs, item.type) ? item.type : 'other';
    jobs[key]++;
    if (item.status === 'error' || item.status === 'failed') {
      failed++;
      issues[syncIssue(item.error)]++;
    } else pending++;
  }
  return { destination, pending, failed, jobs, issues };
}

// A mirror denial is not evidence that Supabase trip membership was revoked.
// Keep retry semantics without forwarding provider messages or database IDs.
export async function mirrorStep<T>(cloud: boolean, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!cloud) throw error;
    const cause = error as { message?: string; code?: string } | null;
    const message = String(cause?.code) + ' ' + String(cause?.message ?? error);
    const reason = isVersionConflictError(message) ? '40001'
      : syncIssue(message) === 'broker' ? 'broker'
      : isTransientSyncErrorMessage(error) ? 'network error' : 'unavailable';
    throw new Error('Notion mirror: ' + reason);
  }
}

// Stored with the account's local journal. Repeated polling and attempts are
// not new incidents, but an edited job, changed cause or different trip is.
export function syncNoticeKey(state: AppState, destination: SyncDestination) {
  const failed = (state.syncQueue || []).filter(job => job.status === 'failed' || job.status === 'error');
  if (!failed.length && state.globalSyncStatus !== 'error') return '';
  const jobs = failed.map(job => JSON.stringify([job.type, job.id, job.updatedAt, syncIssue(job.error)])).sort();
  return JSON.stringify([destination, state.activeTripId, syncIssue(state.syncError || failed[0]?.error), jobs]);
}
