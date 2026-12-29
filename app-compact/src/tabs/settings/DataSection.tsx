import { clearTrust } from '../../../../contracts/device-clearance';
import { AlertTriangle, Cloud, Copy, Download, KeyRound, RotateCcw, Server, ShieldCheck, Trash2, Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { AccordionCard } from '../../components/AccordionCard';
import type { Session } from '@supabase/supabase-js';
import { activeTrip, migrateAppState, scopedReceiptsForTrip } from '../../domain/trip/normalize';
import {
  redactedError,
} from '../../lib/credentialBroker';
import { bakeItineraryOverrides, downloadJson, exportCsv } from '../../lib/domain';
import {
  pushBackupSnapshot,
} from '../../lib/notion';
import { notionMirrorGuardMessage } from '../../lib/notionAccess';
import type { SyncEngineState } from '../../lib/types';
import { clearCredentialSession } from '../../lib/storage';
import { exportFilename, portableTripBackup } from '../../lib/tripExport';
import { clearDeviceTrust } from '../../security/deviceTrust';
import { clearTrustedDevice } from '../../security/trustedDevice';
import { type SettingsContext } from './shared';
import { applyBackup, BackupError, readBackupFile, stillTargets, type BackupImportPreview } from './backup';
import { buildTripSharePreview, buildDiagnosticsPreview, formatMoney, type TripSharePreview, type DiagnosticsPreview } from './reports';
import { ExportDownloads } from './ExportDownloads';

export function DataSection({ ctx, session, syncState, storageScope, brokerReady, notionMirrorReady, onReset }: { ctx: SettingsContext; session: Session | null; syncState?: SyncEngineState; storageScope: string; brokerReady: boolean; notionMirrorReady: boolean; onReset: () => void }) {
  const { state, setState, updateState, busy, setBusy, setStatus, copyText, persons, currentTrip, cloudSyncAvailable, userEmail, showStressPanel } = ctx;
  const [showClearLocalPreview, setShowClearLocalPreview] = useState(false);
  const [backupPreview, setBackupPreview] = useState<BackupImportPreview | null>(null);
  const [tripSharePreview, setTripSharePreview] = useState<TripSharePreview | null>(null);
  const [diagnosticsPreview, setDiagnosticsPreview] = useState<DiagnosticsPreview | null>(null);
  const backupInput = useRef<HTMLInputElement | null>(null);
  const backupRequest = useRef(0);
  const previewRegion = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ++backupRequest.current;
    setBackupPreview(null);
    return () => { ++backupRequest.current; };
  }, [storageScope, currentTrip.id]);
  useEffect(() => {
    if (backupPreview) previewRegion.current?.focus();
  }, [backupPreview]);

  const handleClearLocalData = async () => {
    setBusy('清除資料');
    setStatus('');
    try {
      await onReset();
      setShowClearLocalPreview(false);
      setStatus('已清除本機紀錄、連線、裝置信任同快取。');
    } catch (error) {
      setStatus(`清除失敗：${redactedError(error)}`);
    } finally {
      setBusy('');
    }
  };

  function safeBackupState() {
    return portableTripBackup(state, currentTrip);
  }

  async function backupToNotion() {
    const guard = notionMirrorGuardMessage(state, cloudSyncAvailable, userEmail);
    if (guard) {
      setStatus(`備份到 Notion 失敗：${guard}`);
      return;
    }
    setBusy('備份到 Notion');
    setStatus('');
    try {
      const result = await pushBackupSnapshot(state, safeBackupState());
      const omitted = result.photosOmitted
        ? `，略過 ${result.photosOmitted} 張縮圖（相片另行備份）`
        : '';
      setStatus(`已備份到 Notion：${result.receipts} 筆記錄${omitted}。資料連圖片請下載旅程 ZIP。`);
    } catch (error) {
      setStatus(`備份到 Notion 失敗：${redactedError(error)}`);
    } finally {
      setBusy('');
    }
  }

  function previewTripShareExport() {
    const preview = buildTripSharePreview(state, currentTrip, persons);
    setTripSharePreview(preview);
    setStatus(`Trip-share preview ready：${preview.payload.summary.receipts} 筆紀錄，可預覽、複製或下載`);
  }

  function previewDiagnosticsExport() {
    const preview = buildDiagnosticsPreview(state, currentTrip, persons, syncState, cloudSyncAvailable, notionMirrorReady, brokerReady, storageScope);
    setDiagnosticsPreview(preview);
    setStatus(`Diagnostics preview ready：${preview.payload.receipts.currentTrip} current-trip receipts，public-safe copy/download only`);
  }

  async function copyTripSharePreview() {
    if (!tripSharePreview) return;
    await copyText(tripSharePreview.copiedText, '已複製私人旅程摘要');
  }

  function downloadTripSharePreview() {
    if (!tripSharePreview) return;
    downloadJson(tripSharePreview.filename, tripSharePreview.payload);
    setStatus('已下載私人旅程 JSON');
  }

  async function copyDiagnosticsPreview() {
    if (!diagnosticsPreview) return;
    await copyText(diagnosticsPreview.copiedText, '已複製公開版診斷摘要');
  }

  function downloadDiagnosticsPreview() {
    if (!diagnosticsPreview) return;
    downloadJson(diagnosticsPreview.filename, diagnosticsPreview.payload);
    setStatus('已下載公開版診斷 JSON');
  }

  async function importBackup(file?: File) {
    if (!file) return;
    const request = ++backupRequest.current;
    if (backupInput.current) backupInput.current.value = '';
    setBackupPreview(null);
    try {
      const preview = await readBackupFile(file, state, currentTrip, storageScope);
      if (request !== backupRequest.current) return;
      setBackupPreview(preview);
      setStatus('請核對下方預覽，確認後才會加入紀錄。');
    } catch (error) {
      if (request === backupRequest.current) setStatus(error instanceof BackupError ? error.message : '未能讀取備份，請檢查檔案。');
    }
  }

  function applyBackupPreview() {
    if (!backupPreview) return;
    setBackupPreview(null);
    if (!stillTargets(backupPreview, currentTrip, state.autoSync, storageScope)) {
      setStatus('旅程或同步設定已更改，請重新選擇備份。');
      return;
    }
    setState(prev => applyBackup(prev, backupPreview, activeTrip(prev), storageScope, migrateAppState, bakeItineraryOverrides));
    setStatus('已匯入備份：' + backupPreview.receiptCount + ' 筆，原有紀錄已保留。');
  }

  function cancelBackupPreview() {
    setBackupPreview(null);
    setStatus('已取消匯入，本機資料不變');
  }

  function exportBackup() {
    try {
      downloadJson(exportFilename(currentTrip.name) + '-backup.json', safeBackupState());
    } catch (error) {
      setStatus(error instanceof BackupError ? error.message : '未能匯出備份，請重試。');
    }
  }

  return (
    <>
    <AccordionCard id="settings-data" title="資料管理" icon={<ShieldCheck />} defaultOpen={false}>
      <input ref={backupInput} hidden type="file" accept="application/json,.json" onChange={(e) => importBackup(e.target.files?.[0])} />
      <ExportDownloads ctx={ctx} session={session} />
      <p className="muted">CSV 用於試算表，JSON 用於還原。</p>
      <div className="action-row wrap settings-data-actions">
        <button className="secondary" type="button" onClick={() => exportCsv(state)}><Download size={18} /> 匯出 CSV</button>
        <button className="secondary" type="button" onClick={exportBackup}><Download size={18} /> 匯出 Backup</button>
        <button className="secondary" type="button" disabled={!!busy} onClick={backupToNotion}><Upload size={18} /> 備份到 Notion</button>
        <button className="secondary" type="button" onClick={() => backupInput.current?.click()}><Upload size={18} /> 匯入 Backup</button>
      </div>
      {backupPreview && (
        <div ref={previewRegion} tabIndex={-1} className="settings-restore-preview" role="region" aria-label="還原預覽">
          <div className="settings-restore-preview-head">
            <span><Upload size={15} /> 還原預覽</span>
            <strong>{backupPreview.receiptCount} 筆收據</strong>
          </div>
          <div className="settings-restore-preview-grid">
            <span><small>檔案</small><strong>{backupPreview.fileName}</strong></span>
            <span><small>旅程</small><strong>{backupPreview.tripCount || '目前旅程'}</strong></span>
            <span><small>匯入至</small><strong>{backupPreview.targetTripName}</strong></span>
          </div>
          <p className="restore-explanation">
            {backupPreview.tripCount ? '建立獨立旅程副本，匯入後切換到副本。' : '舊版備份只會將收據加到目前旅程。'}
            原有旅程及收據會保留。
            {backupPreview.autoSync && '自動同步已開啟，新紀錄可能上載至雲端。'}
            {backupPreview.shared && <strong>這是共享旅程，同行者將可查看新增的共享收據。</strong>}
          </p>
          <div className="settings-restore-preview-warnings">
            <span><ShieldCheck size={15} /> 不匯入帳戶資料、分享權限、雲端識別碼、舊同步任務或相片。</span>
            {backupPreview.warnings.map(warning => <span key={warning} className="restore-attention"><AlertTriangle size={15} /> {warning}</span>)}
          </div>
          <div className="action-row wrap">
            <button className="primary" type="button" onClick={applyBackupPreview}><Upload size={16} /> {backupPreview.tripCount ? '匯入為新旅程' : '加入目前旅程'}</button>
            <button className="secondary" type="button" onClick={cancelBackupPreview}>取消匯入</button>
          </div>
        </div>
      )}
      <div style={{ marginTop: '0.75rem', paddingTop: '0.75rem', borderTop: '1px dashed rgba(0,0,0,.12)' }}>
        <p className="muted" style={{ margin: '0 0 0.4rem' }}>不可逆操作</p>
        <div className="action-row wrap">
          <button className="danger" type="button" disabled={!!busy} onClick={() => setShowClearLocalPreview(true)}><RotateCcw size={18} /> 清除本地資料</button>
        </div>
      </div>
      {showStressPanel && (<div className="action-row wrap" style={{ marginTop: '0.5rem' }}>
        <button className="secondary" type="button" onClick={previewTripShareExport}><Copy size={18} /> Preview trip share</button>
        <button className="secondary" type="button" onClick={previewDiagnosticsExport}><ShieldCheck size={18} /> Preview diagnostics</button>
        <button className="danger" type="button" onClick={() => { clearCredentialSession(); updateState({ credentialSession: '', credentialSessionExpiresAt: 0 }); }}><KeyRound size={18} /> 清除 broker session</button>
        <button className="danger" type="button" disabled={!!busy} onClick={async () => {
          setBusy('清除裝置信任');
          const cleared = await clearTrust([
            () => clearDeviceTrust(true), () => clearTrustedDevice(true), () => clearCredentialSession(true),
          ]);
          updateState({ credentialSession: '', credentialSessionExpiresAt: 0 });
          setStatus(cleared ? '已移除裝置信任，下次開啟需解鎖。' : '未能確認清除裝置信任。請重試，完成前唔好交畀其他人使用。');
          setBusy('');
        }}><ShieldCheck size={18} /> 清除裝置信任</button>
      </div>)}
      {showStressPanel && tripSharePreview && (
        <div className="settings-trip-share-preview" role="region" aria-label="Private trip-share preview">
          <div className="settings-restore-preview-head">
            <span><ShieldCheck size={15} /> Private trip-share preview</span>
            <strong>{tripSharePreview.payload.summary.receipts} receipt{tripSharePreview.payload.summary.receipts === 1 ? '' : 's'}</strong>
          </div>
          <div className="settings-restore-preview-grid">
            <span>
              <small>Trip</small>
              <strong>{tripSharePreview.payload.trip.name}</strong>
            </span>
            <span>
              <small>Spend</small>
              <strong>{formatMoney(tripSharePreview.payload.summary.spentHkd)}</strong>
            </span>
            <span>
              <small>Days</small>
              <strong>{tripSharePreview.payload.trip.days}</strong>
            </span>
          </div>
          <pre className="settings-trip-share-copy">{tripSharePreview.copiedText}</pre>
          <div className="settings-restore-preview-warnings">
            {tripSharePreview.payload.safety.stripped.map((warning) => (
              <span key={warning}><ShieldCheck size={13} /> {warning}</span>
            ))}
          </div>
          <div className="action-row wrap">
            <button className="primary" type="button" onClick={() => void copyTripSharePreview()}><Copy size={16} /> Copy summary</button>
            <button className="secondary" type="button" onClick={downloadTripSharePreview}><Download size={16} /> Download safe JSON</button>
            <button className="secondary" type="button" onClick={() => { setTripSharePreview(null); setStatus('已關閉旅程預覽'); }}>Close preview</button>
          </div>
        </div>
      )}
      {showStressPanel && diagnosticsPreview && (
        <div className="settings-trip-share-preview" role="region" aria-label="Public diagnostics preview">
          <div className="settings-restore-preview-head">
            <span><ShieldCheck size={15} /> Public diagnostics preview</span>
            <strong>{diagnosticsPreview.payload.receipts.currentTrip} receipt{diagnosticsPreview.payload.receipts.currentTrip === 1 ? '' : 's'}</strong>
          </div>
          <div className="settings-restore-preview-grid">
            <span>
              <small>Surface</small>
              <strong>{diagnosticsPreview.payload.app.surface}</strong>
            </span>
            <span>
              <small>Sync</small>
              <strong>{diagnosticsPreview.payload.sync.queuePending} pending</strong>
            </span>
            <span>
              <small>Quality</small>
              <strong>{diagnosticsPreview.payload.receipts.pendingOcr + diagnosticsPreview.payload.receipts.missingPayer + diagnosticsPreview.payload.receipts.syncErrors} checks</strong>
            </span>
          </div>
          <pre className="settings-trip-share-copy">{diagnosticsPreview.copiedText}</pre>
          <div className="settings-restore-preview-warnings">
            {diagnosticsPreview.payload.safety.stripped.map((warning) => (
              <span key={warning}><ShieldCheck size={13} /> {warning}</span>
            ))}
          </div>
          <div className="action-row wrap">
            <button className="primary" type="button" onClick={() => void copyDiagnosticsPreview()}><Copy size={16} /> Copy diagnostics</button>
            <button className="secondary" type="button" onClick={downloadDiagnosticsPreview}><Download size={16} /> Download diagnostics JSON</button>
            <button className="secondary" type="button" onClick={() => { setDiagnosticsPreview(null); setStatus('已關閉診斷預覽'); }}>Close preview</button>
          </div>
        </div>
      )}
      {showStressPanel && (<details className="settings-maintainer-release-note" aria-label="Maintainer deploy recovery note">
        <summary>
          <span><Server size={15} /> Maintainer deploy recovery</span>
          <strong>Quota-safe</strong>
        </summary>
        <div className="settings-maintainer-release-grid">
          <span>
            <small>Source of truth</small>
            <strong>Compact production</strong>
          </span>
          <span>
            <small>Live proof</small>
            <strong>smoke:deploy-live</strong>
          </span>
          <span>
            <small>Deploy path</small>
            <strong>Vercel + Netlify</strong>
          </span>
        </div>
        <p>For maintainers only: Compact production is deployed to both Vercel and Netlify from GitHub `main`. Treat local release gates as latest code, but do not call it live until both Compact production URLs pass live proof.</p>
        <div className="settings-restore-preview-warnings">
          <span><Cloud size={13} /> Retry Netlify: gh workflow run "Deploy Compact to Netlify" --ref main</span>
          <span><Cloud size={13} /> Vercel: GitHub-connected project travel-expense-compact auto-deploys main</span>
          <span><ShieldCheck size={13} /> Verify: npm run smoke:deploy-live</span>
          <span><AlertTriangle size={13} /> Never paste API keys, tokens, sessions, or account secrets into deploy notes.</span>
        </div>
      </details>)}
      <div className="settings-backup-safety" aria-label="Backup safety scope">
        <span><ShieldCheck size={15} /> 只匯出目前旅程</span>
        <span><Download size={15} /> 圖片獨立存於 ZIP，不附於 JSON</span>
        <span><KeyRound size={15} /> 備份不含金鑰、憑證或登入資料</span>
        <span><AlertTriangle size={15} /> 匯入時移除雲端 ID、同步佇列、舊旅程連結同憑證</span>
      </div>
    </AccordionCard>

    {showClearLocalPreview && (
      <div
        className="modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label="Clear local data preview"
        onClick={() => setShowClearLocalPreview(false)}
        style={{ placeItems: 'center', zIndex: 9999, padding: '20px 20px max(110px, env(safe-area-inset-bottom))' }}
      >
        <div className="modal settings-clear-device-modal" onClick={(event) => event.stopPropagation()}>
          <div className="settings-warning-icon">
            <AlertTriangle size={30} />
          </div>
          <h2>清除本地資料前預覽</h2>
          <p>
            將清除本機紀錄、連線、裝置信任同快取。
          </p>
          <div className="settings-restore-preview-grid">
            <span>
              <small>Current trip</small>
              <strong>{currentTrip.name || state.tripName || 'Current trip'}</strong>
            </span>
            <span>
              <small>Local receipts</small>
              <strong>{scopedReceiptsForTrip(state, currentTrip).length}</strong>
            </span>
            <span>
              <small>Cloud data</small>
              <strong>Not deleted</strong>
            </span>
          </div>
          <p className="muted">
            雲端同 Notion 資料會保留。請先匯出 JSON，以免遺失未同步資料。
          </p>
          <div className="modal-actions">
            <button className="secondary" type="button" disabled={!!busy} onClick={() => setShowClearLocalPreview(false)}>
              Cancel clear
            </button>
            <button className="danger" type="button" disabled={!!busy} onClick={() => void handleClearLocalData()}>
              <Trash2 size={18} /> Confirm local clear
            </button>
          </div>
        </div>
      </div>
    )}
    </>
  );
}
