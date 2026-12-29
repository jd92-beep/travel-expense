import type { SettingsUpdate } from '../lib/useAppState';
import { applyReview } from '../../../contracts/trip-review';
import { useTripReview } from '../../../contracts/ui/useTripReview';
import type { ExitAction } from '../../../contracts/account-exit';
import { Cloud, LogOut, Plane, RotateCcw, ShieldCheck, Sparkles } from 'lucide-react';
import type { Dispatch, SetStateAction } from 'react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { activeTrip, migrateAppState } from '../domain/trip/normalize';
import { APP_VERSION, isBoss } from '../lib/constants';
import {
  getPersonalNotionIntegration,
  hasCredentialBrokerSession,
  redactedError,
  type PersonalNotionStatus,
} from '../lib/credentialBroker';
import { getPersons } from '../lib/domain';
import { enqueueChange } from '../lib/changeJournal';
import { canUseNotionMirror, notionMirrorGuardMessage } from '../lib/notionAccess';
import type { AppState, SyncEngineState, TripDraft } from '../lib/types';
import type { useSupabaseAuth } from '../lib/supabase';
import { GlassCard, Toast } from '../components/ui';
import { useModalOpenClass } from '../lib/useModalOpenClass';
import type { SettingsContext } from './settings/shared';
import { syncQueueSummary } from './settings/reports';
import { PeopleSection } from './settings/PeopleSection';
import { AiModelsSection } from './settings/AiModelsSection';
import { TripToolsSection } from './settings/TripToolsSection';
import type { PlannerView } from '../components/journey/JourneyPlanner';
import { TripManagerSection } from './settings/TripManagerSection';
import { ExchangeRateSection } from './settings/ExchangeRateSection';
import { TripSharingSection } from './settings/TripSharingSection';
import { TripUpdateSection } from './settings/TripUpdateSection';
import { TripReviewModal } from './settings/TripReviewModal';
import { CredentialsSection } from './settings/CredentialsSection';
import { DataSection } from './settings/DataSection';
import { AccountSection } from './settings/AccountSection';
import { ThemeSection } from './settings/ThemeSection';
import { ItineraryJsonSection } from './settings/ItineraryJsonSection';
import { FindSetting } from './settings/FindSetting';
import './settings/find-setting.css';
import { DiagnosticsPanels } from './settings/DiagnosticsPanels';
import { BuildInfo, ReviewLab } from '../../../contracts/ui/BuildInfo';
import { useReviewTools } from '../../../contracts/ui/useReviewTools';

export function Settings({
  supabaseAuth,
  initialSection, onSectionOpened,
  state,
  setState,
  updateState,
  onReset,
  syncState,
  onPull,
  onPush,
  onRetryFailed,
  cloudSyncAvailable = false,
  storageScope = 'local',
  supabaseAccountId = '',
  supabaseSessionExpiresAt = 0,
  changeTab,
  updatePassword,
  userEmail = null,
  onSignOut,
  onExit,
  onReopenGuide,
  onOpenPlannerView,
}: {
  supabaseAuth: Pick<ReturnType<typeof useSupabaseAuth>, 'session'>;
  state: AppState;
  setState: Dispatch<SetStateAction<AppState>>;
  updateState: (change: SettingsUpdate) => void;
  onReset: () => Promise<void>;
  syncState?: SyncEngineState;
  initialSection?: string; onSectionOpened?: () => void;
  onPull?: () => Promise<void>;
  onPush?: () => Promise<void>;
  onRetryFailed: () => void;
  cloudSyncAvailable?: boolean;
  storageScope?: string;
  supabaseAccountId?: string;
  supabaseSessionExpiresAt?: number;
  changeTab?: (tabId: 'history') => void;
  updatePassword?: (password: string) => Promise<void>;
  userEmail?: string | null;
  onSignOut?: () => Promise<void> | void;
  onExit?: ExitAction;
  onReopenGuide?: () => void;
  onOpenPlannerView?: (view: PlannerView) => void;
}) {
  // Memoized on the slices they actually read so the sections' doctor/audit/settlement memos
  // hold across unrelated re-renders (typing in a form no longer recomputes everything).
  const persons = useMemo(() => getPersons(state), [state.persons]);
  const currentTrip = useMemo(
    () => activeTrip(state),
    [state.trips, state.activeTripId, state.tripName, state.tripDateRange, state.customItinerary, state.tripCurrency, state.budget],
  );
  const trips = state.trips?.length ? state.trips : [currentTrip];
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState('');
  const { base, target, isTripCurrent, tripDraft, setTripDraft, staleReview, blockedReason } =
    useTripReview<TripDraft>(state, currentTrip, storageScope);
  const [tripDraftModalOpen, setTripDraftModalOpen] = useState(false);
  useLayoutEffect(() => { setTripDraftModalOpen(false); }, [target]);
  const [personalNotionDb, setPersonalNotionDb] = useState(state.notionDb || '');
  const [personalNotionStatus, setPersonalNotionStatus] = useState<PersonalNotionStatus | null>(null);
  const sharingSession = supabaseAuth.session;

  useModalOpenClass(tripDraftModalOpen);

  // Reconcile the Notion pill with the broker-held connection once per signed-in session:
  // the pill state is session-only, so without this it shows 未連接 (and keeps 中斷連接
  // disabled) after an app restart even when the server-side connection is still valid.
  const personalNotionFetchedRef = useRef(false);
  useEffect(() => {
    if (!cloudSyncAvailable || personalNotionFetchedRef.current) return;
    personalNotionFetchedRef.current = true;
    let cancelled = false;
    void (async () => {
      try {
        const result = await getPersonalNotionIntegration(state);
        if (cancelled) return;
        setPersonalNotionStatus(result);
        if (result.databaseId) setPersonalNotionDb(result.databaseId);
        const connected = result.status === 'connected';
        if (connected !== state.personalNotionConnected || (connected && !!result.databaseId && result.databaseId !== state.notionDb)) {
          applyPersonalNotionConnection(result.databaseId || '', connected);
        }
      } catch {
        // Offline / broker unreachable: keep the last known pill instead of flashing 未連接.
      }
    })();
    return () => { cancelled = true; };
    // Runs once per signed-in session; state is read at fetch time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cloudSyncAvailable]);

  const handleSupabaseSignOut = async () => {
    if (!onSignOut) return;
    setBusy('登出 Supabase');
    setStatus('');
    try {
      await onSignOut();
    } catch (err) {
      setStatus('登出失敗。請檢查網絡，再試一次。');
    } finally {
      setBusy('');
    }
  };

  const brokerReady = hasCredentialBrokerSession(state);
  const notionMirrorReady = canUseNotionMirror(state, cloudSyncAvailable, userEmail);
  const buildLabel = `v${APP_VERSION}`;
  const failedSyncCount = syncState?.failedCount || 0;
  const pendingSyncCount = syncState?.pendingCount || 0;
  const queueSummary = syncQueueSummary(state.syncQueue);
  const queuePendingCount = Math.max(pendingSyncCount, queueSummary.pending.length);
  const queueFailedCount = Math.max(failedSyncCount, queueSummary.failed.length);
  const showSyncRepair = (cloudSyncAvailable || notionMirrorReady) &&
    (queueFailedCount > 0 || syncState?.status === 'error' || !!state.syncError);

  useEffect(() => {
    setPersonalNotionDb(state.notionDb || '');
  }, [state.notionDb]);

  const review = useReviewTools(isBoss(userEmail), storageScope);
  const reviewOpen = review.opened;

  async function run(label: string, fn: () => Promise<string>) {
    setBusy(label);
    setStatus(`${label}…`);
    try {
      setStatus(await fn());
    } catch (error) {
      setStatus(`${label}失敗：${redactedError(error)}`);
    } finally {
      setBusy('');
    }
  }

  useEffect(() => {
    if (!initialSection) return;
    const frame = requestAnimationFrame(() => { openSettingsPanel(initialSection); onSectionOpened?.(); });
    return () => cancelAnimationFrame(frame);
  }, [initialSection]);

  function openSettingsPanel(id: string) {
    const trigger = document.querySelector<HTMLButtonElement>(`[aria-controls="${id}-panel"]`);
    if (!trigger) return;
    if (trigger.getAttribute('aria-expanded') !== 'true') trigger.click();
    trigger.focus({ preventScroll: true });
    // Let the results collapse and the keyboard close before positioning.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (trigger.isConnected && document.activeElement === trigger) {
        trigger.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' });
      }
    }));
  }

  function applyPersonalNotionConnection(databaseId: string, connected: boolean) {
    const cleanDb = databaseId.trim();
    setState((prev) => {
      const now = Date.now();
      const trips = (prev.trips || []).map((trip) => {
        const { notionDb: _notionDb, ...localTrip } = trip;
        return { ...localTrip, updatedAt: trip.updatedAt };
      });
      return migrateAppState({
        ...prev,
        notionDb: cleanDb || prev.notionDb,
        personalNotionConnected: connected,
        trips,
        settingsUpdatedAt: now,
        syncQueue: enqueueChange(prev.syncQueue, {
          type: 'settings',
          entityId: 'app-settings',
          op: 'upsert',
          payload: { updatedAt: now },
        }),
      });
    });
  }

  function requireNotionMirror(label: string) {
    if (notionMirrorReady) return true;
    const message = notionMirrorGuardMessage(state, cloudSyncAvailable, userEmail);
    setStatus(`${label} 已安全暫停：${message || 'Notion mirror 未設定。'}`);
    return false;
  }

  function applyTripDraft(draft: TripDraft, linkedPage?: string) {
    if (!isTripCurrent() || blockedReason || !tripDraft || draft.trip.id !== tripDraft.trip.id) {
      setStatus(blockedReason || '旅程或權限已改變，請重新開啟行程。');
      return;
    }
    const now = Date.now();
    setState(prev => {
      const next = applyReview(prev, activeTrip(prev), base, draft.trip, now, linkedPage);
      return next === prev ? prev : migrateAppState(next);
    });
    setTripDraft(null);
    setTripDraftModalOpen(false);
    setStatus(`已套用旅程：${draft.trip.name}`);
  }

  async function copyText(text: string, ok: string) {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(text);
      setStatus(ok);
    } catch {
      // Never dump the secret link into a toast — a prompt keeps it selectable for manual copy.
      window.prompt('複製呢條連結', text);
    }
  }

  const ctx: SettingsContext = {
    state,
    isTripCurrent,
    setState,
    updateState,
    busy,
    setBusy,
    setStatus,
    run,
    copyText,
    persons,
    currentTrip,
    trips,
    cloudSyncAvailable,
    userEmail,
    reviewOpen,
    onPull,
    onPush,
  };


  return (
    <section className="japanese-washi-bg w-full min-h-screen px-4 pb-28 pt-6 relative overflow-y-auto settings-tab settings-screen">
      <div className="japanese-sun-decor" />
      <div className="japanese-sakura-decor" />
      <div className="stack w-full relative z-10">
      <GlassCard className="settings-command">
        <div>
          <h2>常用設定</h2>
          <FindSetting open={openSettingsPanel} account={cloudSyncAvailable && !!updatePassword} />
          {showSyncRepair && (onPush || onPull) && (
            <div className="settings-sync-retry" role="group" aria-label="同步修復">
              <button type="button" className="secondary compact" disabled={!!busy} onClick={onRetryFailed} aria-label="重試同步">
                <RotateCcw size={14} /> 重試同步{queueFailedCount ? `（${queueFailedCount} 項失敗）` : ''}
              </button>
              {onPull && (
                <button type="button" className="secondary compact" disabled={!!busy} onClick={() => void onPull()} aria-label="拉取雲端資料">
                  <Cloud size={14} /> 拉取
                </button>
              )}
            </div>
          )}
          <div className="settings-preview-controls" aria-label="設定快速操作">
            <button type="button" onClick={() => openSettingsPanel('settings-trip')}>
              <Plane size={17} />
              <span>旅程</span>
              <small>{trips.length} 個</small>
            </button>
            <button type="button" onClick={() => openSettingsPanel('settings-trip-update')}>
              <Sparkles size={17} />
              <span>行程 AI</span>
              <small>更新</small>
            </button>
            <button type="button" onClick={() => openSettingsPanel('settings-data')}>
              <ShieldCheck size={17} />
              <span>備份</span>
              <small>資料管理</small>
            </button>
          </div>
        </div>
      </GlassCard>

      {reviewOpen && (
        <DiagnosticsPanels
          ctx={ctx}
          syncState={syncState}
          storageScope={storageScope}
          brokerReady={brokerReady}
          notionMirrorReady={notionMirrorReady}
          supabaseAccountId={supabaseAccountId}
          supabaseSessionExpiresAt={supabaseSessionExpiresAt}
          queuePendingCount={queuePendingCount}
          queueFailedCount={queueFailedCount}
          changeTab={changeTab}
          openSettingsPanel={openSettingsPanel}
        />
      )}
      <TripToolsSection
        ctx={ctx}
        notionMirrorReady={notionMirrorReady}
        syncState={syncState}
        openSettingsPanel={openSettingsPanel}
        onOpenPlannerView={onOpenPlannerView}
      />
      <PeopleSection ctx={ctx} />
      <AiModelsSection ctx={ctx} />
      <TripManagerSection ctx={ctx} scope={storageScope} openTripDraft={(draft) => { setTripDraft(draft); setTripDraftModalOpen(true); }} />
      <ExchangeRateSection ctx={ctx} />
      <TripSharingSection ctx={ctx} sharingSession={sharingSession} />
      <TripUpdateSection
        key={target}
        ctx={ctx}
        tripDraft={staleReview ? null : tripDraft}
        setTripDraft={setTripDraft}
        setTripDraftModalOpen={setTripDraftModalOpen}
        applyTripDraft={applyTripDraft}
        requireNotionMirror={requireNotionMirror}
      />
      <DataSection ctx={ctx} openConnections={() => openSettingsPanel('settings-credentials')} session={sharingSession} syncState={syncState} storageScope={storageScope} brokerReady={brokerReady} notionMirrorReady={notionMirrorReady} onReset={onReset} />
      <AccountSection
        ctx={ctx}
        updatePassword={updatePassword}
        onSignOut={onSignOut}
        onSignOutClick={handleSupabaseSignOut}
        onExit={onExit}
      />
      <ThemeSection ctx={ctx} />
      <CredentialsSection
        ctx={ctx}
        brokerReady={brokerReady}
        personalNotionStatus={personalNotionStatus}
        setPersonalNotionStatus={setPersonalNotionStatus}
        personalNotionDb={personalNotionDb}
        setPersonalNotionDb={setPersonalNotionDb}
        applyPersonalNotionConnection={applyPersonalNotionConnection}
      />
      {reviewOpen && <ItineraryJsonSection ctx={ctx} />}
      {reviewOpen && <ReviewLab />}

      {tripDraftModalOpen && tripDraft && (
        <TripReviewModal state={state} tripDraft={tripDraft} setTripDraftModalOpen={setTripDraftModalOpen} applyTripDraft={applyTripDraft}
          blockedReason={blockedReason} />
      )}

      {status && <Toast tone={/失敗|未連線|暫停|請輸入/.test(status) ? 'warning' : 'success'}>{status}</Toast>}

      <footer className="preferences-footer">
        {onReopenGuide && (
          <button type="button" className="secondary" onClick={onReopenGuide}>
            <Sparkles size={14} /> 重新開啟歡迎指南
          </button>
        )}
        {cloudSyncAvailable && onSignOut && (
          <button
            type="button"
            className="danger"
            disabled={!!busy}
            onClick={() => {
              if (window.confirm('確定要登出帳號？')) void handleSupabaseSignOut();
            }}
          >
            <LogOut size={16} /> 登出帳號
          </button>
        )}
        <BuildInfo build={buildLabel} review={review} />
      </footer>
      </div>
    </section>
  );
}
