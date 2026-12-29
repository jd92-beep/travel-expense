import { useLayoutEffect, useRef, useState } from 'react';
import { CloudUpload, EyeOff, FileDown, NotebookPen } from 'lucide-react';
import { TripFlow } from '../../../../contracts/ui/TripFlow';
import { personalMirrorTrip } from '../../../../contracts/ledger-mirror';
import { isAwaiting, isRepayment } from '../../../../contracts/settlement';
import { scopedReceiptsForTrip } from '../../domain/trip/normalize';
import { DEFAULT_NOTION_DB } from '../../lib/constants';
import { getActiveNotionDb, pushBackupSnapshot } from '../../lib/notion';
import { canUseNotionMirror } from '../../lib/notionAccess';
import { portableTripBackup } from '../../lib/tripExport';
import type { SettingsContext } from './shared';

export function mirrorDestination({ state, currentTrip, userEmail, cloudSyncAvailable }: SettingsContext, scope: string) {
  return JSON.stringify([scope, userEmail, cloudSyncAvailable, currentTrip.id, currentTrip.supabaseId,
    currentTrip.archived, currentTrip.sharing?.role, state.activeTripId, state.personalNotionConnected,
    getActiveNotionDb(state), canUseNotionMirror(state, cloudSyncAvailable, userEmail)]);
}

function prepare({ state, currentTrip, userEmail, cloudSyncAvailable }: SettingsContext) {
  const db = getActiveNotionDb(state);
  if (!canUseNotionMirror(state, cloudSyncAvailable, userEmail) || !db) return { kind: 'connect' } as const;
  const scope = personalMirrorTrip(state, db, DEFAULT_NOTION_DB);
  if (scope === '' || currentTrip.archived || currentTrip.id !== state.activeTripId) return { kind: 'blocked' } as const;
  try {
    const rows = scopedReceiptsForTrip(state, currentTrip).filter(r => !r.deletedAt);
    const visible = rows.filter(r => r.visibility !== 'private');
    const receipts = visible.filter(r => !isAwaiting(r));
    const portable = portableTripBackup({ ...state, receipts }, currentTrip);
    const repayments = receipts.filter(isRepayment).length;
    return { kind: 'ready', portable, personal: !!scope, suffix: db.slice(-4), repayments,
      expenses: receipts.length - repayments, hidden: rows.length - visible.length, pending: visible.length - receipts.length } as const;
  } catch {
    return { kind: 'blocked' } as const;
  }
}

type Props = {
  ctx: SettingsContext; onDismiss: () => void; openConnections: () => void; download: () => void;
};

export function NotionBackupPreview({ ctx, onDismiss, openConnections, download }: Props) {
  // Freeze the exact document being reviewed. Never collect a new set of rows
  // silently between opening this sheet and pressing the confirmation button.
  const [preview] = useState(() => prepare(ctx));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const errorText = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (!error) return;
    errorText.current?.focus({ preventScroll: true });
    errorText.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [error]);
  const live = useRef(false);
  const locked = useRef(false);
  useLayoutEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);

  async function send() {
    if (locked.current || preview.kind !== 'ready' || ctx.busy) return;
    if (!ctx.isTripCurrent() || !canUseNotionMirror(ctx.state, ctx.cloudSyncAvailable, ctx.userEmail)) {
      setError('旅程或連線已改變，請關閉後重新預覽。');
      return;
    }
    if (navigator.onLine === false) {
      setError('目前離線，未有傳送。你可以先下載本機備份。');
      return;
    }
    locked.current = true;
    setSending(true);
    setError('');
    try {
      const result = await pushBackupSnapshot(ctx.state, preview.portable);
      if (!live.current || !ctx.isTripCurrent()) return;
      onDismiss();
      ctx.setStatus('已備份到 Notion：' + result.receipts + ' 筆紀錄，不含相片。');
    } catch (err) {
      if (!live.current) return;
      const message = err instanceof Error ? err.message : '';
      setError(/過大|太大|limit exceeded/.test(message)
        ? '備份太大，未有寫入。請下載本機備份。'
        : /未能確認|不符|未能識別/.test(message)
          ? '未能確認目的地。請檢查旅程同 Notion 資料庫，再重新預覽。'
          : '未能確認備份成功。請檢查連線及 Notion 寫入權限，再試一次。');
    } finally {
      locked.current = false;
      if (live.current) setSending(false);
    }
  }

  const connect = preview.kind === 'connect';
  const ready = preview.kind === 'ready';
  return <TripFlow title={connect ? '連接 Notion' : '備份到 Notion'} eyebrow="資料管理" icon={<CloudUpload size={22} />}
    locked={sending} onDismiss={onDismiss} closeLabel="關閉備份預覽"
    actions={<>
      <button type="button" disabled={sending} onClick={onDismiss}>取消</button>
      {ready ? <button type="button" className="tf-primary" disabled={sending || !!ctx.busy} onClick={send}>
        {sending ? '備份中…' : '確認備份'}
      </button> : connect ? <button type="button" className="tf-primary" onClick={() => {
        onDismiss(); requestAnimationFrame(openConnections);
      }}>前往連線設定</button> : <button type="button" className="tf-primary" onClick={onDismiss}>返回旅程</button>}
    </>}>
    {error && <p role="alert" ref={errorText} tabIndex={-1}>{error}</p>}
    {ready ? <>
      <div className="tf-summary">
        <span>只備份呢個旅程</span>
        <strong>{preview.portable.tripName}</strong>
        <span>{preview.expenses} 筆開支 · {preview.repayments} 筆還款 · {preview.portable.persons?.length || 0} 位旅伴</span>
      </div>
      <h3 className="tf-row"><NotebookPen size={18} aria-hidden />{preview.personal ? '個人資料庫' : '已連接嘅資料庫'} · …{preview.suffix}</h3>
      <p>會更新{preview.personal ? '呢個旅程' : '呢個資料庫'}上次嘅備份。有權閱讀該頁嘅人都可以睇到行程、預訂編號、旅伴同帳目備註。</p>
      <div className="tf-summary">
        <strong className="tf-row"><EyeOff size={17} aria-hidden />唔會上載</strong>
        <span>{preview.hidden} 筆私人紀錄 · {preview.pending} 筆待確認紀錄 · 所有相片</span>
      </div>
    </> : connect ? <>
      <h3>未連接資料庫</h3>
      <p>登入後，可以喺「連線（進階）」連接你嘅個人 Notion。連接完成後，返嚟預覽再確認備份。</p>
      <div className="tf-summary"><strong>只想留低本機副本？</strong><span>毋須登入，亦唔會將資料傳到 Notion。</span></div>
    </> : <p role="alert">未能確認現有旅程或備份資料，未有傳送。請先核對旅程同紀錄。</p>}
    <button className="tf-text" type="button" disabled={sending} onClick={() => { onDismiss(); download(); }}>
      <FileDown size={17} aria-hidden />下載本機 JSON（包括私人紀錄）
    </button>
  </TripFlow>;
}
