import { isVersionConflictError } from '../lib/changeJournal';
import { ChevronDown, RefreshCw, Wifi, WifiOff, Smartphone, Archive, Plus, AlertTriangle } from 'lucide-react';
import { ThemeTabIcon } from '../theme/kit/KitIcons';
import type { ReactNode } from 'react';
import { useEffect, useId, useRef, useState } from 'react';
import { JourneyMark } from './journey/JourneyCover';
import { TAB_MANIFEST } from '../lib/tabs';
import type { SyncEngineState, TabId, AppState, TripProfile } from '../lib/types';
import { SyncStatusIndicator } from './SyncStatusIndicator';
import { StorageNotice } from './StorageNotice';
import type { SaveProblem } from '../lib/useSnapshotWriter';
import { getEffectsTier } from '../lib/performance';
import { activeTrip, switchTrip } from '../domain/trip/normalize';
import { useTripTheme } from '../theme/tripTheme';

function TripDropdown({
  trips,
  activeTripId,
  onSelect,
  onCreateNew,
  label = '切換旅程 (Switch Trip)',
  align = 'left',
  className = '',
  children,
}: {
  trips: TripProfile[];
  activeTripId: string;
  onSelect: (tripId: string) => void;
  onCreateNew?: () => void;
  label?: string;
  align?: 'left' | 'right';
  className?: string;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: MouseEvent) => { if (!ref.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { setOpen(false); ref.current?.querySelector('button')?.focus(); } };
    document.addEventListener('mousedown', closeOutside);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('mousedown', closeOutside); document.removeEventListener('keydown', escape); };
  }, [open]);
  return <div className={`journey-trip-switch ${className}`} ref={ref} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false); }}>
    <button type="button" className="journey-trip-trigger" aria-label={label} aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>
      {children || <span>切換旅程</span>}<ChevronDown size={17} />
    </button>
    {open && <div id={id} className={`journey-trip-menu is-${align}`} aria-label="可選旅程">
      <p>我的旅程</p>
      <div>{trips.filter(trip => !trip.archived).map(trip => <button type="button" key={trip.id} aria-pressed={trip.id === activeTripId} onClick={() => { setOpen(false); ref.current?.querySelector('button')?.focus({ preventScroll: true }); onSelect(trip.id); }}>
        <strong>{trip.name}</strong><small>{trip.startDate} · {trip.destinationSummary || '未設定目的地'}</small>
      </button>)}</div>
      {onCreateNew && <button type="button" className="journey-new-trip" onClick={() => { setOpen(false); onCreateNew(); }}><Plus size={16} /> 建立新旅程</button>}
    </div>}
  </div>;
}

const pageTitles: Record<TabId, string> = {
  dashboard: '我的旅程',
  scan: '收據掃描工作室',
  timeline: '行程時間線',
  history: '紀錄中心',
  weather: '目的地天氣',
  stats: '費用總覽',
  settings: '設定控制中心',
};

const COMPACT_RELEASE_NOTE_ID = 'compact-0.45.0-journey';
const COMPACT_RELEASE_NOTES = [
  { title: '七格導航列', detail: '主頁、行程、紀錄、記帳、天氣、統計、設定一覽無遺。' },
  { title: '主題專屬圖示', detail: '27 個主題配備專屬彩色圖示與全新登入畫面。' },
  { title: '旅程工具搬入設定', detail: '航班、住宿、清單、小遊戲與匯出統一放於設定頁頂部。' },
  { title: '同步提示升級', detail: '共享旅程移除通知會列出名稱並提供一鍵處理。' },
];
const COMPACT_RELEASE_NOTES_SEEN_KEY = 'travel-expense-compact:release-notes-seen';
const DEPLOYMENT_CHECK_INTERVAL_MS = 5 * 60 * 1000;
const DEPLOYMENT_CHECK_QUERY = '__compact_deploy_check';

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice?: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
};

export function Shell({
  active,
  onTab,
  children,
  syncState,
  onRetryFailed,
  saveProblem,
  onRetrySave,
  onBackup,
  onDismissPurgedNotice,
  onManageTrips,
  state,
  setState,
  updateState,
  onPull,
  onOpenNewTripWizard,
}: {
  active: TabId;
  onTab: (tab: TabId) => void;
  children: ReactNode;
  syncState?: SyncEngineState;
  onRetryFailed?: () => void;
  saveProblem?: SaveProblem | null;
  onRetrySave?: () => void;
  onBackup?: () => void;
  onDismissPurgedNotice?: () => void;
  onManageTrips?: () => void;
  state?: AppState;
  setState?: React.Dispatch<React.SetStateAction<AppState>>;
  updateState?: (patch: Partial<AppState>) => void;
  onPull?: () => Promise<void>;
  onOpenNewTripWizard?: () => void;
}) {
  const { theme } = useTripTheme();
  const [online, setOnline] = useState(() => navigator.onLine);
  const [updateReady, setUpdateReady] = useState(false);
  const [installReady, setInstallReady] = useState(false);
  const [releaseNotesOpen, setReleaseNotesOpen] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const installPromptRef = useRef<BeforeInstallPromptEvent | null>(null);
  const deploymentCheckRef = useRef({ inFlight: false, lastCheckedAt: null as number | null });
  const [pulling, setPulling] = useState(false);

  const handlePullClick = async () => {
    if (!onPull) return;
    setPulling(true);
    try {
      await onPull();
    } catch (e) {
      console.error(e);
    } finally {
      setPulling(false);
    }
  };

  const trip = state ? activeTrip(state) : null;
  const activeTripName = trip ? trip.name : '我的旅程';

  const handleSwitchTrip = (tripId: string) => {
    if (!state) return;
    const patch = switchTrip(state, tripId);
    if (!patch) return;
    if (updateState) {
      updateState(patch);
    } else if (setState) {
      setState((prev) => ({ ...prev, ...patch }));
    }
  };

  useEffect(() => {
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    const onControllerChange = () => {
      setUpdateReady(true);
      try {
        setReleaseNotesOpen(localStorage.getItem(COMPACT_RELEASE_NOTES_SEEN_KEY) !== COMPACT_RELEASE_NOTE_ID);
      } catch {
        setReleaseNotesOpen(true);
      }
    };
    const checkForDeploymentUpdate = async () => {
      const check = deploymentCheckRef.current;
      if (check.inFlight || document.hidden || !navigator.onLine) return;
      const now = Date.now();
      if (check.lastCheckedAt !== null && now - check.lastCheckedAt < DEPLOYMENT_CHECK_INTERVAL_MS) return;
      const loadedScript = document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.src;
      if (!loadedScript) return;
      check.inFlight = true;
      check.lastCheckedAt = now;
      try {
        const indexUrl = new URL(import.meta.env.BASE_URL || '/', window.location.origin);
        indexUrl.searchParams.set(DEPLOYMENT_CHECK_QUERY, String(Date.now()));
        const response = await fetch(indexUrl, {
          cache: 'no-store',
          credentials: 'same-origin',
          headers: { Accept: 'text/html' },
        });
        if (!response.ok) return;
        const html = await response.text();
        const latestDocument = new DOMParser().parseFromString(html, 'text/html');
        const latestSource = latestDocument.querySelector<HTMLScriptElement>('script[type="module"][src]')?.getAttribute('src');
        if (!latestSource) return;
        const latestScript = new URL(latestSource, response.url).href;
        if (latestScript !== loadedScript) onControllerChange();
      } catch {
        // Version discovery is advisory and must never affect offline or sync state.
      } finally {
        check.inFlight = false;
      }
    };
    const onFocus = () => void checkForDeploymentUpdate();
    const onVisibilityChange = () => {
      if (!document.hidden) void checkForDeploymentUpdate();
    };
    const onBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      installPromptRef.current = event as BeforeInstallPromptEvent;
      setInstallReady(true);
    };
    void checkForDeploymentUpdate();
    const deploymentTimer = window.setInterval(() => void checkForDeploymentUpdate(), DEPLOYMENT_CHECK_INTERVAL_MS);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('focus', onFocus);
    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    document.addEventListener('visibilitychange', onVisibilityChange);
    navigator.serviceWorker?.addEventListener('controllerchange', onControllerChange);
    return () => {
      window.clearInterval(deploymentTimer);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      navigator.serviceWorker?.removeEventListener('controllerchange', onControllerChange);
    };
  }, []);

  const handleInstallClick = async () => {
    const promptEvent = installPromptRef.current;
    if (!promptEvent) return;
    try {
      await promptEvent.prompt();
      await promptEvent.userChoice?.catch(() => undefined);
    } finally {
      installPromptRef.current = null;
      setInstallReady(false);
    }
  };

  const handleReleaseNotesDismiss = () => {
    try {
      localStorage.setItem(COMPACT_RELEASE_NOTES_SEEN_KEY, COMPACT_RELEASE_NOTE_ID);
    } catch {
      // Local release notes must stay non-blocking if storage is unavailable.
    }
    setReleaseNotesOpen(false);
  };

  const failedSyncCount = syncState?.failedCount || 0;
  const pendingSyncCount = syncState?.pendingCount || 0;
  const hasSyncProblem = syncState?.status === 'error' || failedSyncCount > 0;
  const queueLabel = failedSyncCount
    ? `${failedSyncCount} 筆失敗${pendingSyncCount ? ` · ${pendingSyncCount} 筆待上傳` : ''}`
    : pendingSyncCount
      ? `${pendingSyncCount} 筆待上傳`
      : !online || syncState?.status === 'offline' ? '已暫停'
      : syncState?.status === 'error' ? '同步失敗'
      : syncState?.status === 'pushing' ? '上傳中'
      : syncState?.status === 'pulling' ? '下載中'
      : syncState?.status === 'synced' && syncState.lastSyncedAt ? '已同步'
      : '暫無待辦';

  useEffect(() => {
    const handlePerformanceAndEffects = () => {
      const tier = getEffectsTier();
      const root = document.documentElement;
      root.classList.remove('fx-full', 'fx-balanced', 'fx-lite');
      root.classList.add(`fx-${tier}`);
      root.classList.toggle('stable-effects', tier === 'lite');
    };

    const queries = [
      window.matchMedia('(min-width: 768px)'),
      window.matchMedia('(pointer: coarse)'),
      window.matchMedia('(prefers-reduced-motion: reduce)'),
    ];

    handlePerformanceAndEffects();

    for (const query of queries) {
      query.addEventListener('change', handlePerformanceAndEffects);
    }
    window.addEventListener('resize', handlePerformanceAndEffects);

    return () => {
      for (const query of queries) {
        query.removeEventListener('change', handlePerformanceAndEffects);
      }
      window.removeEventListener('resize', handlePerformanceAndEffects);
    };
  }, []);

  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return undefined;
    const update = () => {
      const shrink = window.innerHeight - vv.height;
      setKeyboardOpen(shrink > 120);
    };
    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
    };
  }, []);

  const purgedNames = syncState?.purgedTripNames?.filter(Boolean) || [];
  const purgedNamesLabel = purgedNames.length
    ? `「${purgedNames.slice(0, 3).join('、')}${purgedNames.length > 3 ? ` 等 ${purgedNames.length} 個` : ''}」`
    : `${syncState?.purgedTripCount || 0} 個`;

  return (
    <div className={`app-shell journey-shell app-shell--${active}`} data-active-tab={active}>
      <a className="journey-skip-link" href="#journey-main" onClick={event => { event.preventDefault(); document.getElementById('journey-main')?.focus(); }}>跳至內容</a>
      {saveProblem && onRetrySave && (saveProblem !== 'degraded' || active === 'settings') &&
        <StorageNotice problem={saveProblem} onRetry={onRetrySave} onBackup={onBackup} />}
      {!online && <div className="top-notice offline">{saveProblem === 'failed' ? '離線模式：同步已暫停' : '離線模式：資料會繼續保存在本機'}</div>}
      {updateReady && saveProblem !== 'failed' && <div className="top-notice update">發現新版本<button type="button" onClick={() => location.reload()}>立即更新</button></div>}
      {!!syncState?.purgedTripCount && (
        <div className="top-notice purged-trip-notice" role="status">
          <div className="purged-trip-copy">
            <AlertTriangle size={16} aria-hidden="true" />
            <span>
              你已被移出或雲端旅程已刪除（{purgedNamesLabel}），相關本機共享快取已清理。如仍需存取請擁有者重發邀請；如屬已刪舊旅程，關閉即可。
            </span>
          </div>
          <div className="purged-trip-actions">
            {onPull && <button type="button" disabled={pulling} onClick={handlePullClick}>{pulling ? '同步中…' : '重新同步'}</button>}
            {onManageTrips && <button type="button" onClick={onManageTrips}>管理旅程</button>}
            {onDismissPurgedNotice && <button type="button" className="purged-trip-dismiss" onClick={onDismissPurgedNotice}>知道了</button>}
          </div>
        </div>
      )}
      {hasSyncProblem && !updateReady && <div className="top-notice sync-problem-notice" role="status">
        <span>{/負數退款/.test(syncState?.error || '')
          ? '雲端暫不支援負數退款，已保留本機金額，未有上載。'
          : /存取權|permission denied|row-level security|\bRLS\b|42501/i.test(syncState?.error || '')
            ? '部分記帳未能同步，請檢查旅程權限。'
            : isVersionConflictError(syncState?.error)
              ? '版本有衝突，請到紀錄頁核對。'
              : '有資料同步失敗，請檢查連線或設定。'}
          {failedSyncCount ? `${failedSyncCount} 筆受影響。` : ''}</span>
        {onRetryFailed && <button type="button" onClick={onRetryFailed}>手動重試</button>}
      </div>}
      <header className="journey-topbar" aria-labelledby="journey-page-heading">
        <div className="journey-topbar-brand"><JourneyMark /><span>Travel Ledger</span></div>
        <div className="journey-page-title"><h1 id="journey-page-heading">{pageTitles[active]}</h1></div>
        <div className="journey-topbar-actions">
          {state && <TripDropdown trips={state.trips || []} activeTripId={trip?.id || ''} onSelect={handleSwitchTrip} onCreateNew={onOpenNewTripWizard} align="right"><span>{activeTripName}</span></TripDropdown>}
          {active === 'history' && onPull && <button className="journey-icon-button" type="button" disabled={pulling} onClick={handlePullClick} aria-label="重新同步"><RefreshCw size={18} className={pulling ? 'spin' : undefined} /></button>}
          {syncState && <div className="journey-sync-slot"><SyncStatusIndicator state={syncState} onRetry={onRetryFailed} /></div>}
        </div>
      </header>
      {active === 'settings' && <section className="compact-pwa-readiness" aria-label="Compact travel readiness"><span className={`pwa-chip ${online ? 'ok' : 'warning'}`}>{online ? <Wifi size={13} /> : <WifiOff size={13} />}{online ? '已連線' : '離線'}</span><span className="pwa-chip"><Archive size={13} />同步佇列 · {queueLabel}</span>{installReady && <button className="pwa-chip install" type="button" onClick={handleInstallClick}><Smartphone size={13} /> 安裝到主畫面</button>}</section>}
      {active === 'settings' && updateReady && releaseNotesOpen && <section className="compact-release-notes" aria-label="Compact release notes"><div className="compact-release-notes-head"><strong>這次更新</strong><button type="button" onClick={handleReleaseNotesDismiss}>知道了</button></div><div className="compact-release-note-list">{COMPACT_RELEASE_NOTES.map(note => <article key={note.title}><b>{note.title}</b><small>{note.detail}</small></article>)}</div></section>}
      <main id="journey-main" className="content" tabIndex={-1}>{children}</main>
      <div className={`fixed-tab-bar journey-dock${keyboardOpen ? ' is-keyboard-open' : ''}`}>
        <nav className="app-floating-dock-mobile journey-mobile-nav" aria-label="主要分頁">
          {TAB_MANIFEST.map((tab) => {
            const isCenter = tab.id === 'scan';
            const isActive = active === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-label={tab.label}
                aria-current={isActive ? 'page' : undefined}
                className={[
                  isCenter ? 'dock-item-scan journey-dock-center' : '',
                  isActive ? 'active' : '',
                ].filter(Boolean).join(' ')}
                onClick={() => onTab(tab.id)}
              >
                <ThemeTabIcon themeId={theme.id} tab={tab.id} active={isActive} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </nav>
      </div>
    </div>
  );
}
