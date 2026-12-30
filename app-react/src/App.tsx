import { syncNoticeKey } from '../../contracts/sync-display';
import { PhotoSession } from '../../contracts/ui/PhotoSession';
import { StorageNotice } from '../../contracts/ui/StorageNotice';
import { downloadCurrentTrip } from './lib/tripBackup';
import { useCaptureQueue } from '../../contracts/ui/useCaptureQueue';
import { clearAccountSidecars, clearScopeSidecars, clearDeviceCopies, removeDeviceEntry } from '../../contracts/device-clearance';
import { type ExitAction } from '../../contracts/account-exit';
import { useAccountExit, type StartExit } from '../../contracts/ui/useAccountExit';
import { TripInvitation, useInviteInbox } from '../../contracts/ui/TripInvitation';
import { switchTrip } from '../../contracts/trip-selection';
import { insertGuide, prepareGuide } from '../../contracts/trip-guide';
import { clearAccountAiData, prepareGoogleAiSession } from './lib/credentialBroker';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { ErrorBoundary } from './app/ErrorBoundary';
import { ReceiptEditor } from './components/ReceiptEditor';
import { Shell } from './components/Shell';
import { LoadingState } from './components/ui';
import { Loader2 } from 'lucide-react';
import { activeTrip, stableSpotId } from './domain/trip/normalize';
import { applyItineraryEdit, bakeItineraryOverrides } from './lib/domain';
import { hasCredentialBrokerSession } from './lib/credentialBroker';
import { canUseNotionMirror } from './lib/notionAccess';
import { useAppState } from './lib/useAppState';
import { useSyncEngine } from './lib/useSyncEngine';
import { DeviceResetGate, type BeginReset } from '../../contracts/ui/DeviceResetGate';
import { clearCurrencyCache } from './lib/currency';
import { clearCredentialSession, clearStoredState, clearStoredCredentials } from './lib/storage';
import { clearIndexedState } from './storage/indexedDb';
import type { Receipt, SyncQueueItem, TabId } from './lib/types';
import { TAB_MANIFEST } from './lib/tabs';
import { isBoss } from './lib/constants';
import { AuthGate } from './security/AuthGate';
import { HyperframeBackground } from './components/HyperframeBackground';
import { useRateBootstrap } from '../../contracts/ui/useRateBootstrap';
import { acceptSupabaseTripInvite, compareSupabaseReceipt, hasSupabaseSession, readReceiptPhoto, useSupabaseAuth } from './lib/supabase';
import { SupabaseGate } from './security/SupabaseGate';
import { WelcomeGuidePopup, type WelcomeGuideResult } from './components/WelcomeGuidePopup';
import { clearTrustedDevice } from './security/trustedDevice';
import { clearDeviceTrust } from './security/deviceTrust';
import { TripThemeProvider } from './theme/tripTheme';

const Dashboard = lazy(() => import('./tabs/Dashboard').then((module) => ({ default: module.Dashboard })));
const Scan = lazy(() => import('./tabs/Scan').then((module) => ({ default: module.Scan })));
const Timeline = lazy(() => import('./tabs/Timeline').then((module) => ({ default: module.Timeline })));
const History = lazy(() => import('./tabs/History').then((module) => ({ default: module.History })));
const Weather = lazy(() => import('./tabs/Weather').then((module) => ({ default: module.Weather })));
const Stats = lazy(() => import('./tabs/Stats').then((module) => ({ default: module.Stats })));
const Settings = lazy(() => import('./tabs/Settings').then((module) => ({ default: module.Settings })));

const VALID_TABS = new Set<TabId>(TAB_MANIFEST.map((item) => item.id));
const DEFAULT_LAUNCH_TAB: TabId = 'scan';
const bootSyncKeys = new Set<string>();

function safeTabId(value: unknown): TabId {
  return typeof value === 'string' && VALID_TABS.has(value as TabId) ? value as TabId : DEFAULT_LAUNCH_TAB;
}

export function App() {
  const supabaseAuth = useSupabaseAuth();
  const inbox = useInviteInbox(supabaseAuth.configured, supabaseAuth.session?.user?.id);
  useEffect(() => {
    if (supabaseAuth.configured && !supabaseAuth.loading && !supabaseAuth.session) clearCredentialSession();
  }, [supabaseAuth.configured, supabaseAuth.loading, supabaseAuth.session]);
  const exit = useAccountExit({
    account: supabaseAuth.session?.user.id,
    deleteAccount: supabaseAuth.deleteUserAccount,
    signOut: supabaseAuth.signOut,
    clear: async sameAccount => {
      const session = supabaseAuth.session;
      if (!session?.user.id) throw new Error('Missing account');
      const scope = 'supabase:' + session.user.id;
      await clearDeviceCopies([
        () => clearStoredState(scope),
        () => clearAccountSidecars(session.user.id, sameAccount),
        () => clearIndexedState(scope),
        () => clearAccountAiData(session),
        ...(sameAccount ? [
          () => inbox.dismiss(), () => clearCredentialSession(true),
          () => clearDeviceTrust(true), () => clearTrustedDevice(true),
        ] : []),
      ]);
    },
  });
  if (exit.screen) return exit.screen;
  // Don't mount a ledger, sync engine, background services or editors behind
  // the sign-in screen. Only an SDK-confirmed account owns a configured app.
  if (supabaseAuth.configured && (supabaseAuth.loading || !hasSupabaseSession(supabaseAuth.session))) {
    const gate = <SupabaseGate auth={supabaseAuth} invitation={inbox.notice}>{null}</SupabaseGate>;
    return gate;
  }
  const effectiveSupabaseSession = supabaseAuth.session;
  const storageScope = hasSupabaseSession(effectiveSupabaseSession) ? `supabase:${effectiveSupabaseSession.user.id}` : 'local';
  return <DeviceResetGate key={storageScope} scope={storageScope} clear={current => clearDeviceCopies([
    () => clearStoredState(storageScope), () => clearIndexedState(storageScope, current),
    () => clearStoredCredentials(), () => clearDeviceTrust(true), () => clearTrustedDevice(true, current),
    () => clearCurrencyCache(true), () => removeDeviceEntry('boss-japan-tracker:theme:v1'),
    () => effectiveSupabaseSession?.user.id
      ? clearAccountSidecars(effectiveSupabaseSession.user.id, true) : clearScopeSidecars(storageScope),
    () => effectiveSupabaseSession && clearAccountAiData(effectiveSupabaseSession),
  ])}>
    {beginReset => <PhotoSession session={supabaseAuth.session} read={readReceiptPhoto}>
      <AccountApp startExit={exit.start} beginReset={beginReset} storageScope={storageScope} supabaseAuth={supabaseAuth}
        inbox={inbox} effectiveSupabaseSession={effectiveSupabaseSession} />
    </PhotoSession>}
  </DeviceResetGate>;
}

function AccountApp({ storageScope, supabaseAuth, inbox, effectiveSupabaseSession, startExit, beginReset }: {
  beginReset: BeginReset;
  startExit: StartExit;
  storageScope: string;
  supabaseAuth: ReturnType<typeof useSupabaseAuth>;
  inbox: ReturnType<typeof useInviteInbox>;
  effectiveSupabaseSession: Session | null;
}) {
  const isCloudSyncActive = hasSupabaseSession(effectiveSupabaseSession);
  const userEmail = effectiveSupabaseSession?.user?.email || null;
  const cloudAccountId = effectiveSupabaseSession?.user?.id || '';
  const { state, setState, updateState, upsertReceipt, appendReceipts, deleteReceipt, resolveReceipt,
    pausePersistence, isHydratingScope, readFailed, saveProblem, retryLoad, retrySave, saveNow } = useAppState(isCloudSyncActive, storageScope, userEmail, cloudAccountId);
  useEffect(() => {
    const session = supabaseAuth.session;
    if (!isHydratingScope && session?.provider_token) void prepareGoogleAiSession({credentialBrokerUrl:state.credentialBrokerUrl},session).catch(() => {});
  }, [isHydratingScope, supabaseAuth.session, state.credentialBrokerUrl]);

  
  const { globalOcrBusy, batch, status: captureStatus, report, editing, original, closeEditor, setEditing, writable,
    isCurrentTrip, acceptScanDraft, acceptScanBatch, acceptScanBusy } =
    useCaptureQueue<Receipt>(storageScope, activeTrip(state), cloudAccountId);
  const [tripNotice, setTripNotice] = useState('');
  const [guideLatched, setGuideLatched] = useState(false);
  const [guideClosed, setGuideClosed] = useState(false);

  const handleSaveGuideTrip = (result: WelcomeGuideResult) => {
    const guide = prepareGuide(result);
    if (supabaseAuth.session) syncEngine.requestGuide(guide.trip.id);
    setState(prev => ({ ...prev, ...insertGuide(prev, guide) }));
    if (result.sharingInvites.length) setTripNotice('邀請草稿已保留，請到「設定 → 旅程共享」查看連結。');
    setGuideClosed(true);
  };

  // A late boot pull must not erase a guide already being edited.
  const autoShowGuide = isCloudSyncActive && !isBoss(userEmail) && !state.trips?.length
    && inbox.ready && !inbox.pending && !isHydratingScope;
  useEffect(() => {
    if (autoShowGuide) setGuideLatched(true);
  }, [autoShowGuide]);
  const showGuide = guideLatched && !guideClosed;
  const reopenGuide = () => { setGuideLatched(true); setGuideClosed(false); };

  const syncEngine = useSyncEngine(state, setState, effectiveSupabaseSession, setTripNotice, !isHydratingScope);
  const { pull, sync } = syncEngine;
  const [tab, setTab] = useState<TabId>(() => safeTabId((typeof window !== 'undefined' && window.location.hash.slice(1)) || DEFAULT_LAUNCH_TAB));
  const bootSyncScheduledKey = useRef('');
  const bootSyncInitiated = useRef(false);
  const didHydrateTab = useRef(false);
  const receiptCountRef = useRef(state.receipts.length);
  receiptCountRef.current = state.receipts.length;
  const safeTab = safeTabId(tab);
  const exitAccount: ExitAction = (kind, confirmation) =>
    startExit(kind, confirmation, pausePersistence);

  useEffect(() => {
    const onHash = () => {
      const rawHash = window.location.hash.slice(1);
      if (rawHash.startsWith('accept-invite')) return;
      const next = safeTabId(rawHash);
      // Fix Bug 9.1: Correct url hash address bar if corrupt
      if (rawHash && rawHash !== next) {
        window.history.replaceState(null, '', `#${next}`);
      }
      setTab(next);
      updateState({ lastTab: next });
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [updateState]);

  // Open the app on Scan unless the URL explicitly requests another tab.
  useEffect(() => {
    if (isHydratingScope || didHydrateTab.current) return;
    didHydrateTab.current = true;
    const hash = window.location.hash.slice(1);
    if (!hash) {
      setTab(DEFAULT_LAUNCH_TAB);
      if (state.lastTab !== DEFAULT_LAUNCH_TAB) updateState({ lastTab: DEFAULT_LAUNCH_TAB });
    }
  }, [isHydratingScope, state.lastTab, updateState]);

  useRateBootstrap(!isHydratingScope, state, setState);

  useEffect(() => {
    bootSyncInitiated.current = false;
    bootSyncScheduledKey.current = '';
    if (supabaseAuth.configured) clearCredentialSession();
  }, [storageScope, supabaseAuth.configured]);

  // Fix Bug 8.1: Lock automatic bootPull/bootSync logic behind bootSyncInitiated.current
  useEffect(() => {
    if (bootSyncInitiated.current) return;
    if (isHydratingScope) return;
    if (!navigator.onLine) return;
    if (!isCloudSyncActive && !canUseNotionMirror(state, false, userEmail)) return;

    const bootSyncKey = [
      isCloudSyncActive ? `supabase:${effectiveSupabaseSession.user.id}` : hasCredentialBrokerSession(state) ? `broker:${state.credentialSessionExpiresAt || 0}` : 'local-dev-credential',
      !state.autoSync || receiptCountRef.current === 0 ? 'pull' : 'sync',
    ].join(':');
    if (bootSyncKeys.has(bootSyncKey) || bootSyncScheduledKey.current === bootSyncKey) return;
    bootSyncScheduledKey.current = bootSyncKey;

    const timer = window.setTimeout(() => {
      bootSyncScheduledKey.current = '';
      if (bootSyncKeys.has(bootSyncKey) || bootSyncInitiated.current) return;
      bootSyncKeys.add(bootSyncKey);
      bootSyncInitiated.current = true;
      if (!state.autoSync || receiptCountRef.current === 0) {
        void pull();
      } else {
        console.log('[App] Boot sync — existing local data');
        void sync();
      }
    }, 800);
    return () => {
      window.clearTimeout(timer);
      if (!bootSyncKeys.has(bootSyncKey)) bootSyncScheduledKey.current = '';
    };
  }, [effectiveSupabaseSession, isCloudSyncActive, isHydratingScope, state, pull, sync, userEmail]);

  useEffect(() => {
    if (isHydratingScope) return;
    setState((prev) => {
      if (!Object.keys(prev.itineraryOverrides || {}).length) return prev;
      if (activeTrip(prev).sharing?.role === 'viewer') return prev;
      const baked = bakeItineraryOverrides(prev);
      if (!baked) return prev;
      console.log('[App] Baking itinerary overrides into trip itinerary (one-shot migration)');
      return { ...applyItineraryEdit(prev, baked), itineraryOverrides: {} };
    });
  }, [isHydratingScope, setState]);

  const changeTab = (next: TabId) => {
    const normalized = safeTabId(next);
    setTab(normalized);
    updateState({ lastTab: normalized });
    const hash = `#${normalized}`;
    if (typeof window !== 'undefined' && window.location.hash !== hash) {
      window.history.pushState(null, '', hash);
    }
  };

  const importReceipts = (rows: Receipt[]) => isCurrentTrip() && appendReceipts(rows);
  const staleEntry = () => alert('呢筆紀錄、旅程或權限已變更，未有修改。請重新開啟最新紀錄。');

  const syncDestination = isCloudSyncActive ? 'Supabase' : canUseNotionMirror(state, false, userEmail) ? 'Notion' : 'device';
  const noticeKey = syncNoticeKey(state, syncDestination);
  const handleSyncRetry = () => {
    syncEngine.retryFailedItems();
  };

  const appContent = (
    <TripThemeProvider state={state}>
      <HyperframeBackground />
      {inbox.pending && hasSupabaseSession(supabaseAuth.session) && (
        <TripInvitation key={inbox.pending.key} inbox={inbox} email={userEmail || undefined} trips={state.trips}
          editing={showGuide || editing !== undefined || batch.length > 0 || !!globalOcrBusy}
          accept={token => acceptSupabaseTripInvite(supabaseAuth.session!, token)} pull={pull}
          open={id => {
            const patch = switchTrip(state, id);
            if (patch) { updateState(patch); changeTab('dashboard'); }
          }} />
      )}
      {showGuide && (
        <WelcomeGuidePopup authenticated={isCloudSyncActive}
          state={state}
          onSave={handleSaveGuideTrip}
          onDismiss={() => setGuideClosed(true)}
        />
      )}
      {globalOcrBusy && (
        <div className="global-ocr-floating-badge">
          <Loader2 className="global-ocr-floating-spinner" size={14} />
          <span className="global-ocr-floating-text">
            {globalOcrBusy === 'ocr' && 'AI 正在背景辨識收據...'}
            {globalOcrBusy === 'email-image' && 'AI 正在背景解析截圖...'}
            {globalOcrBusy === 'voice' && 'AI 正在背景解析語音...'}
            {globalOcrBusy === 'email' && 'AI 正在背景解析郵件...'}
            {(!['ocr', 'email-image', 'voice', 'email'].includes(globalOcrBusy)) && 'AI 正在背景處理中...'}
          </span>
        </div>
      )}
      <Shell active={safeTab} onTab={changeTab} syncState={syncEngine.engineState} onRetryFailed={handleSyncRetry}
        syncDestination={syncDestination}
        noticeHidden={!!noticeKey && noticeKey === state.syncNoticeAcknowledged}
        onConfirmNotice={() => setState(current => noticeKey && syncNoticeKey(current, syncDestination) === noticeKey
          ? { ...current, syncNoticeAcknowledged: noticeKey } : current)}
        saveProblem={saveProblem} onRetrySave={retrySave} onBackup={() => downloadCurrentTrip(state)}>
        {tripNotice && <div className="invitation-note" role="status"><span>{tripNotice}</span>
          <button type="button" onClick={() => setTripNotice('')}>知道了</button></div>}
        <ErrorBoundary key={safeTab}>
          <Suspense fallback={<LoadingState label="載入分頁" />}>
            {/* Keep a single tree when the viewport crosses the reduced-effects
                breakpoint. Replacing its parent remounted every in-progress form. */}
            <div className="w-full h-full">
              {safeTab === 'dashboard' && <Dashboard state={state} setState={setState} updateState={updateState} onOpen={setEditing} onTab={changeTab} onManual={() => setEditing(null)} />}
              {safeTab === 'scan' && (
                <Scan
                  state={state}
                  onManual={() => setEditing(null)}
                  key={JSON.stringify([storageScope, activeTrip(state).id, writable])}
                  processing={!!globalOcrBusy}
                  isCurrentTrip={isCurrentTrip}
                  onOpen={setEditing}
                  writable={writable}
                  covered={editing !== undefined}
                  onDraft={acceptScanDraft}
                  onImport={importReceipts}
                  onPull={syncEngine.pull}
                  cloudSyncAvailable={isCloudSyncActive}
                  onBusyChange={acceptScanBusy}
                  status={captureStatus}
                  setStatus={report}
                  batch={batch}
                  setBatch={acceptScanBatch}
                />
              )}
              {safeTab === 'timeline' && <Timeline state={state} setState={setState} onOpen={setEditing} />}
              {safeTab === 'history' && (
                <History
                  key={JSON.stringify([storageScope, activeTrip(state).id, state.tripAccessRevision])}
                  currentUserId={cloudAccountId}
                  state={state}
                  onResolve={resolveReceipt}
                  onCompare={supabaseAuth.configured && effectiveSupabaseSession
                    ? (row, signal) => compareSupabaseReceipt(effectiveSupabaseSession, state, row, signal)
                    : undefined}
                  updateState={updateState}
                  onOpen={setEditing}
                  onPull={syncEngine.pull}
                  cloudSyncAvailable={isCloudSyncActive}
                />
              )}
              {safeTab === 'weather' && <Weather state={state} />}
              {safeTab === 'stats' && <Stats state={state} onRecord={upsertReceipt} updateState={updateState} />}
              {safeTab === 'settings' && <Settings onReopenGuide={reopenGuide} supabaseAuth={supabaseAuth} state={state} setState={setState} updateState={updateState} onReset={() => beginReset(pausePersistence)} saveNow={saveNow} syncState={syncEngine.engineState} onPull={syncEngine.pull} onPush={syncEngine.push} onPushSettings={syncEngine.pushSettings} cloudSyncAvailable={isCloudSyncActive} storageScope={storageScope} updatePassword={supabaseAuth.updatePassword} userEmail={userEmail} onSignOut={supabaseAuth.signOut} onExit={exitAccount} />}
            </div>
          </Suspense>
          {editing !== undefined && (
        <ReceiptEditor
          key={editing?.id ?? 'new'}
          currentUserId={effectiveSupabaseSession?.user?.id || ''}
          state={state}
          receipt={editing}
          captureIssue={!original && editing?.source === 'react-ocr-manual' ? captureStatus : undefined}
          onCancel={closeEditor}
          onSave={(receipt) => {
            if (isCurrentTrip() && upsertReceipt(receipt, original)) closeEditor();
            else staleEntry();
          }}
          onDelete={original ? receipt => {
            if (isCurrentTrip() && deleteReceipt(receipt)) closeEditor();
            else staleEntry();
          } : undefined}
          onAddToItinerary={(receipt) => {
            if (!isCurrentTrip()) return;
            const selected = activeTrip(state);
            if (!selected.itinerary.some(day => day.date === receipt.date)) {
              alert('收據日期超出行程，請先調整日期。');
              return;
            }
            setState((prev) => {
              const trip = activeTrip(prev);
              if (trip.id !== selected.id || trip.archived || trip.sharing?.role === 'viewer') return prev;
              const now = Date.now();
              const itinerary = trip.itinerary.map((day) => ({ ...day, spots: day.spots.map((spot) => ({ ...spot })) }));
              const target = itinerary.find(day => day.date === receipt.date);
              if (!target) return prev;
              const spot = {
                id: stableSpotId(trip.id, target.date, target.spots.length, { time: receipt.time || '12:00', name: receipt.store || '新增行程' }),
                spotId: stableSpotId(trip.id, target.date, target.spots.length, { time: receipt.time || '12:00', name: receipt.store || '新增行程' }),
                time: receipt.time || '12:00',
                name: receipt.store || '新增行程',
                type: receipt.category || 'other',
                note: receipt.note || receipt.bookingRef || '',
                address: receipt.address || '',
                mapUrl: receipt.mapUrl || '',
              };
              target.spots = [...target.spots, spot].sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')));
              const trips = (prev.trips || []).map((item) => item.id === trip.id ? { ...item, itinerary, version: item.version + 1, updatedAt: now } : item);
              const queue: SyncQueueItem = {
                id: `sync_${now}_${Math.random().toString(16).slice(2)}`,
                type: 'trip',
                entityId: trip.id,
                op: 'update',
                status: 'queued',
                attempts: 0,
                createdAt: now,
                updatedAt: now,
                payload: {
                  notionPageId: trip.notionPageId,
                  sourceId: trip.sourceId || trip.id,
                  updatedAt: now,
                },
              };
              return {
                ...prev,
                trips,
                customItinerary: itinerary,
                syncQueue: [
                  ...(prev.syncQueue || []).filter((item) => item.type !== queue.type || item.entityId !== queue.entityId),
                  queue,
                ],
              };
            });
            closeEditor();
            changeTab('timeline');
          }}
        />
      )}
        </ErrorBoundary>
      </Shell>
    </TripThemeProvider>
  );

  if (readFailed) {
    return <main className="storage-recovery"><StorageNotice problem="unreadable" onRetry={retryLoad} /></main>;
  }
  if (isHydratingScope) return <LoadingState label="載入帳號資料" />;
  if (supabaseAuth.configured) {
    return appContent;
  }

  return (
    <AuthGate
      credentialBrokerUrl={state.credentialBrokerUrl}
      onBrokerSession={(session) => updateState(session)}
      onUnlocked={() => {
        changeTab('dashboard');
      }}
    >
      {appContent}
    </AuthGate>
  );
}
