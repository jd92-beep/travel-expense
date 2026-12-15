import { isVersionConflictError } from '../lib/changeJournal';
import { BarChart3, CalendarDays, CloudSun, Home, List, ScanLine, Settings, ChevronDown, ClipboardList, RefreshCw, Wifi, WifiOff, Smartphone, Archive, MoreHorizontal, Plus, X } from 'lucide-react';
import { KitTabIcon } from '../theme/kit/KitIcons';
import type { ReactNode } from 'react';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { JourneyMark } from './journey/JourneyCover';
import { useModalAccessibility } from '../lib/useModalAccessibility';
import { useModalOpenClass } from '../lib/useModalOpenClass';
import { MOBILE_PRIMARY_TABS, MORE_TABS, TAB_MANIFEST } from '../lib/tabs';
import type { SyncEngineState, TabId, AppState, TripProfile } from '../lib/types';
import { SyncStatusIndicator } from './SyncStatusIndicator';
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


const icons: Record<TabId, ReactNode> = {
  dashboard: <Home size={20} />,
  scan: <ScanLine size={20} />,
  timeline: <CalendarDays size={20} />,
  history: <List size={20} />,
  weather: <CloudSun size={20} />,
  stats: <BarChart3 size={20} />,
  settings: <Settings size={20} />,
};

const pageTitles: Record<TabId, string> = {
  dashboard: '我的旅程',
  scan: '收據掃描工作室',
  timeline: '行程時間線',
  history: '紀錄中心',
  weather: '目的地天氣',
  stats: '費用總覽',
  settings: '設定控制中心',
};

const COMPACT_RELEASE_NOTE_ID = 'compact-0.33.0-journey';
const COMPACT_RELEASE_NOTES = [
  { title: '沿途新面貌', detail: '新增風景插畫同大按鈕。' },
  { title: '行程工具', detail: '查看多日路線、航班同住宿，亦可匯出日曆。' },
  { title: '出發準備', detail: '每趟旅程都有獨立清單，可匯入或匯出。' },
  { title: '旅途翻翻卡', detail: '離線配對旅行用品。' },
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
  state,
  setState,
  updateState,
  onPull,
  onOpenNewTripWizard,
  onOpenTripTools,
}: {
  active: TabId;
  onTab: (tab: TabId) => void;
  children: ReactNode;
  syncState?: SyncEngineState;
  onRetryFailed?: () => void;
  state?: AppState;
  setState?: React.Dispatch<React.SetStateAction<AppState>>;
  updateState?: (patch: Partial<AppState>) => void;
  onPull?: () => Promise<void>;
  onOpenNewTripWizard?: () => void;
  onOpenTripTools: () => void;
}) {
  const { theme } = useTripTheme();
  const tabIcon = (id: TabId) => (theme.kit ? <KitTabIcon kit={theme.kit.style} tab={id} /> : icons[id]);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useModalAccessibility(moreOpen, () => setMoreOpen(false), () =>
    document.querySelector<HTMLButtonElement>('.journey-mobile-nav button[aria-current="page"]:not(.journey-more-trigger)') ?? undefined);
  useModalOpenClass(moreOpen);
  useEffect(() => {
    const closeMenu = () => setMoreOpen(false);
    window.addEventListener('hashchange', closeMenu);
    return () => window.removeEventListener('hashchange', closeMenu);
  }, []);
  const navigate = (tab: TabId) => {
    setMoreOpen(false);
    onTab(tab);
  };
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
      // Focus/visibility events and StrictMode remounts share the same advisory check budget.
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
    const wideDock = window.matchMedia('(min-width: 768px)');
    const handlePerformanceAndEffects = () => {
      const tier = getEffectsTier();
      if (wideDock.matches) setMoreOpen(false);

      // Stamp the tier on <html> so styles.css can scale densities/durations without JS.
      // `stable-effects` (the shadow/animation strip) now applies on lite ONLY — phones on
      // the balanced tier keep the Motion Layer running (compositor-safe animations only).
      const root = document.documentElement;
      root.classList.remove('fx-full', 'fx-balanced', 'fx-lite');
      root.classList.add(`fx-${tier}`);
      root.classList.toggle('stable-effects', tier === 'lite');
    };

    const queries = [
      wideDock,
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
    // iOS Safari keyboard covers the fixed dock. visualViewport shrinks while the
    // layout viewport stays the same — hide the dock so forms stay reachable.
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

  const primaryTabs = MOBILE_PRIMARY_TABS.map(id => TAB_MANIFEST.find(tab => tab.id === id)!);
  const secondaryTabs = MORE_TABS.map(id => TAB_MANIFEST.find(tab => tab.id === id)!);
  const moreActive = secondaryTabs.some(tab => tab.id === active);
  return (
    <div className={`app-shell journey-shell app-shell--${active}`} data-active-tab={active}>
      <a className="journey-skip-link" href="#journey-main" onClick={event => { event.preventDefault(); document.getElementById('journey-main')?.focus(); }}>跳至內容</a>
      {!online && <div className="top-notice offline">離線模式：資料會繼續保存在本機</div>}
      {updateReady && <div className="top-notice update">發現新版本<button type="button" onClick={() => location.reload()}>立即更新</button></div>}
      {!!syncState?.purgedTripCount && <div className="top-notice" role="status">你已被移出或旅程已刪除（{syncState.purgedTripCount} 個），相關共享紀錄已從本機移除。</div>}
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
          {active === 'timeline' && <button className="journey-tools-command" type="button" aria-haspopup="dialog" onClick={event => {
            event.currentTarget.focus({ preventScroll: true });
            onOpenTripTools();
          }}><ClipboardList size={17} />旅程工具</button>}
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
          {[...primaryTabs, ...secondaryTabs].map(tab => <button key={tab.id} type="button" aria-label={tab.label}
            aria-current={active === tab.id ? 'page' : undefined}
            className={`${secondaryTabs.includes(tab) ? 'journey-overflow-tab' : ''}${active === tab.id ? ' active' : ''}`}
            onClick={() => navigate(tab.id)}>{tabIcon(tab.id)}<span>{tab.label}</span></button>)}
          <button type="button" aria-label="更多" aria-haspopup="dialog" aria-expanded={moreOpen} aria-current={moreActive ? 'page' : undefined} className={`journey-more-trigger${moreActive ? ' active' : ''}`} onClick={event => {
            // Safari leaves pointer-activated buttons unfocused. Remember this opener for the dialog.
            event.currentTarget.focus({ preventScroll: true });
            setMoreOpen(true);
          }}><MoreHorizontal size={22} /><span>更多</span></button>
        </nav>
      </div>
      {moreOpen && createPortal(
        <div className="modal-backdrop journey-more-backdrop" onClick={() => setMoreOpen(false)}>
          <section ref={moreRef} className="journey-more-sheet" role="dialog" aria-modal="true" aria-label="更多旅程工具" onClick={event => event.stopPropagation()}>
            <div className="journey-sheet-handle" />
            <header>
              <h2>更多</h2>
              <button className="journey-icon-button" type="button" aria-label="關閉更多工具" onClick={() => setMoreOpen(false)}><X size={20} /></button>
            </header>
            <nav aria-label="其他分頁及工具">
              <button type="button" aria-haspopup="dialog" aria-label="旅程工具" aria-describedby="journey-tools-summary" onClick={() => { setMoreOpen(false); onOpenTripTools(); }}>
                <ClipboardList size={20} /><span>旅程工具<small id="journey-tools-summary">航班、住宿、清單及匯出</small></span><ChevronDown size={18} className="journey-chevron-right" />
              </button>
              {secondaryTabs.map(tab => <button key={tab.id} type="button" aria-current={active === tab.id ? 'page' : undefined} onClick={() => navigate(tab.id)}>
                {tabIcon(tab.id)}<span>{tab.label}<small>{tab.id === 'weather' ? '看看沿途天氣' : tab.id === 'stats' ? '預算、分帳與花費分析' : '旅程、主題與帳號管理'}</small></span><ChevronDown size={18} className="journey-chevron-right" />
              </button>)}
            </nav>
            {onOpenNewTripWizard && <button className="secondary" type="button" onClick={() => { setMoreOpen(false); onOpenNewTripWizard(); }}><Plus size={17} /> 建立新旅程</button>}
          </section>
        </div>,
        document.body,
      )}
    </div>
  );
}
