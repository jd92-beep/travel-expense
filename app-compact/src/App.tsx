import { lazy, Suspense, useTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { ErrorBoundary } from './app/ErrorBoundary';
import { ReceiptEditor } from './components/ReceiptEditor';
import { Shell } from './components/Shell';
import { StorageNotice } from './components/StorageNotice';
import { LoadingState, TabSkeleton } from './components/ui';
import { Loader2 } from 'lucide-react';
import { activeTrip, stampReceiptForTrip, stableSpotId } from './domain/trip/normalize';
import { applyItineraryEdit, bakeItineraryOverrides, getItinerary } from './lib/domain';
import { hasCredentialBrokerSession, prepareGoogleAiSession, clearAccountAiData } from './lib/credentialBroker';
import { canUseNotionMirror } from './lib/notionAccess';
import { useAppState } from './lib/useAppState';
import { useSyncEngine } from './lib/useSyncEngine';
import { clearCredentialSession, clearStoredState } from './lib/storage';
import type { AppState, Person, Receipt, SyncQueueItem, TabId, TripInviteSummary, TripProfile, TripSharingInviteDraft } from './lib/types';
import { TAB_MANIFEST, tabDirection } from './lib/tabs';
import { isBoss } from './lib/constants';
import { AuthGate } from './security/AuthGate';
import { appRatePatchFromSnapshot, fetchLiveCurrencySnapshot, loadCurrencySnapshot, usableSnapshot, type CurrencySnapshot } from './lib/currency';
import { acceptSupabaseTripInvite, createSupabaseTripInvite, hasSupabaseSession, useSupabaseAuth } from './lib/supabase';
import { SupabaseGate } from './security/SupabaseGate';
import { clearIndexedState } from './storage/indexedDb';
import type { WelcomeGuideResult } from './components/WelcomeGuidePopup';
import { upsertSupabaseTrip } from './lib/supabase';
import { clearDeviceTrust } from './security/deviceTrust';
import { clearTrustedDevice } from './security/trustedDevice';
import { TripThemeProvider } from './theme/tripTheme';
import type { PlannerView } from './components/journey/JourneyPlanner';

const Dashboard = lazy(() => import('./tabs/Dashboard').then((module) => ({ default: module.Dashboard })));
const Scan = lazy(() => import('./tabs/Scan').then((module) => ({ default: module.Scan })));
const Timeline = lazy(() => import('./tabs/Timeline').then((module) => ({ default: module.Timeline })));
const History = lazy(() => import('./tabs/History').then((module) => ({ default: module.History })));
const Weather = lazy(() => import('./tabs/Weather').then((module) => ({ default: module.Weather })));
const Stats = lazy(() => import('./tabs/Stats').then((module) => ({ default: module.Stats })));
// The guide only mounts on demand; keep it (and ai.ts behind it) out of the boot chunk.
const WelcomeGuidePopup = lazy(() => import('./components/WelcomeGuidePopup').then((module) => ({ default: module.WelcomeGuidePopup })));
const Settings = lazy(() => import('./tabs/Settings').then((module) => ({ default: module.Settings })));

const VALID_TABS = new Set<TabId>(TAB_MANIFEST.map((item) => item.id));
const DEFAULT_LAUNCH_TAB: TabId = 'scan';
let bootCurrencyPromise: Promise<CurrencySnapshot> | null = null;

function safeTabId(value: unknown): TabId {
  return typeof value === 'string' && VALID_TABS.has(value as TabId) ? value as TabId : DEFAULT_LAUNCH_TAB;
}

function inviteTokenFromHash(): string {
  if (typeof window === 'undefined') return '';
  const rawHash = window.location.hash.slice(1);
  if (!rawHash.startsWith('accept-invite')) return '';
  const query = rawHash.includes('?') ? rawHash.slice(rawHash.indexOf('?') + 1) : '';
  return new URLSearchParams(query).get('token')?.trim() || '';
}

function fetchBootCurrencySnapshot(): Promise<CurrencySnapshot> {
  const cached = usableSnapshot(loadCurrencySnapshot());
  if (cached) return Promise.resolve(cached);
  bootCurrencyPromise ||= fetchLiveCurrencySnapshot().finally(() => {
    bootCurrencyPromise = null;
  });
  return bootCurrencyPromise;
}

// Synchronous first-paint hint: "is this phone still logged in?" so a cold open keeps the
// authenticated storage scope instead of flashing the login screen while supabase-js's async
// getSession() runs. Deliberately does NOT reject on an expired access_token and NEVER deletes
// storage — the access_token (JWT) expires ~hourly but the refresh_token is long-lived, and
// supabase-js silently mints a fresh access_token from it. The old code deleted the whole blob
// (refresh_token included) the moment the JWT expired, forcing a full re-login every ~1 hour.
// supabase-js owns eviction: it clears this key itself only when the refresh_token is truly dead.
function storedSupabaseSession(): Session | null {
  try {
    const raw = localStorage.getItem('travel-expense:supabase-auth:v1');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.user?.id || !parsed?.access_token) return null;
    return parsed as Session;
  } catch {
    return null;
  }
}

export function App() {
  const supabaseAuth = useSupabaseAuth();
  // Memoize the localStorage+JSON parse — it was previously recomputed on every render.
  const localSupabaseSession = useMemo(
    () => storedSupabaseSession(),
    // Recompute only when supabase-js resolves/changes the session.
    [supabaseAuth.session, supabaseAuth.loading],
  );
  // Trust the local hint only until supabase-js has resolved: once auth settles, a null session
  // means the refresh_token is genuinely dead → drop the hint so the login screen shows instead
  // of a broken "authenticated" state whose API calls all 401.
  // When Supabase isn't configured at all (e.g. env vars missing in this environment),
  // useSupabaseAuth's `loading` starts false and never flips true (there's no supabase client
  // to resolve), so the `loading` gate above never opens and the local hint was always thrown
  // away — silently downgrading a cloud-scoped session back to the local/default scope even
  // though the storage blob is a real, unexpired session. Only the CONFIGURED case needs the
  // loading gate (that's where a dead refresh_token must still show the login screen); when
  // unconfigured there is no async resolution to wait for, so trust the local hint unconditionally.
  const effectiveSupabaseSession = supabaseAuth.session
    || (supabaseAuth.configured ? (supabaseAuth.loading ? localSupabaseSession : null) : localSupabaseSession);
  const isCloudSyncActive = hasSupabaseSession(effectiveSupabaseSession);
  const userEmail = effectiveSupabaseSession?.user?.email || null;
  const storageScope = hasSupabaseSession(effectiveSupabaseSession) ? `supabase:${effectiveSupabaseSession.user.id}` : 'local';
  const { state, setState, updateState, upsertReceipt, deleteReceipt, resetLocal, flushPersist, setClearingDevice, isStorageReady, readFailed, retryLoad, saveProblem, retrySave } = useAppState(isCloudSyncActive, storageScope, userEmail);

  useEffect(() => {
    const session = supabaseAuth.session;
    if (session?.provider_token) void prepareGoogleAiSession({credentialBrokerUrl:state.credentialBrokerUrl}, session).catch(() => {});
  }, [supabaseAuth.session,state.credentialBrokerUrl]);

  const [globalOcrBusy, setGlobalOcrBusy] = useState('');
  const [batch, setBatch] = useState<Array<Receipt & { selected?: boolean }>>([]);
  const [guideLatched, setGuideLatched] = useState(false);
  const [guideClosed, setGuideClosed] = useState(false);
  const [isNewTripWizardOpen, setIsNewTripWizardOpen] = useState(false);
  const [acceptedInviteToken, setAcceptedInviteToken] = useState('');
  const inviteInFlight = useRef(new Set<string>());
  const bootSyncKeys = useRef(new Set<string>());
  const stateRef = useRef(state);
  stateRef.current = state;
  const scanTripId = activeTrip(state).id;
  const cloudAccountId = effectiveSupabaseSession?.user?.id || '';
  const scanScopeRef = useRef({ storageScope, tripId: scanTripId });
  if (scanScopeRef.current.storageScope !== storageScope || scanScopeRef.current.tripId !== scanTripId) {
    scanScopeRef.current = { storageScope, tripId: scanTripId };
  }
  const scanScope = scanScopeRef.current;

  // Client-side invite options the RPC does not own: `createAccountingPerson` adds the invitee
  // to the split list (equal-proportion default), `displayName` labels the pending invite row.
  const buildInvitePersons = (persons: Person[], shareRatios: Record<string, number>, drafts: TripSharingInviteDraft[]) => {
    let nextPersons = persons;
    let nextShareRatios = shareRatios;
    for (const draft of drafts.filter((invite) => invite.createAccountingPerson)) {
      const name = (draft.displayName || '').trim() || draft.email.split('@')[0] || draft.email;
      if (nextPersons.some((person) => person.name.trim().toLowerCase() === name.toLowerCase())) continue;
      const id = `p_invite_${draft.email.replace(/[^a-z0-9]+/gi, '_').toLowerCase()}`;
      if (nextPersons.some((person) => person.id === id)) continue;
      const existing = nextPersons.map((person) => Number(nextShareRatios[person.id]) || 0);
      const avg = existing.length ? existing.reduce((acc, value) => acc + value, 0) / existing.length : 1;
      nextPersons = [...nextPersons, { id, name, emoji: '👤', color: '#2D6E48' }];
      nextShareRatios = { ...nextShareRatios, [id]: Math.max(1, Math.round(avg)) };
    }
    return { persons: nextPersons, shareRatios: nextShareRatios };
  };

  // Invites that could not reach the server stay visible as local pending rows so the user can
  // regenerate the link from Settings → 旅程共享 instead of losing the invite entirely.
  const localInviteSummary = (draft: TripSharingInviteDraft): TripInviteSummary => ({
    id: `local_${draft.email}`,
    email: draft.email,
    role: draft.role,
    status: 'pending',
    expiresAt: '',
    createdAt: new Date().toISOString(),
    displayName: draft.displayName,
  });

  const handleSaveGuideTrip = async (result: WelcomeGuideResult | TripProfile) => {
    const guide = 'trip' in result
      ? result
      : { trip: result, persons: stateRef.current.persons, shareRatios: stateRef.current.shareRatios, sharingInvites: [] };
    const { trip, sharingInvites } = guide;
    const { persons, shareRatios } = buildInvitePersons(guide.persons, guide.shareRatios, sharingInvites || []);
    setGuideClosed(true);
    try {
      if (!supabaseAuth.session) throw new Error('Supabase session unavailable');
      const syncedTrip = await upsertSupabaseTrip(supabaseAuth.session, stateRef.current, trip);
      const createdInvites: TripInviteSummary[] = [];
      const failedInviteDrafts: TripSharingInviteDraft[] = [];
      for (const invite of sharingInvites || []) {
        try {
          createdInvites.push((await createSupabaseTripInvite(supabaseAuth.session, stateRef.current, syncedTrip, invite)).invite);
        } catch (inviteError) {
          console.warn('[WelcomeGuide] Failed to create trip invite:', inviteError);
          failedInviteDrafts.push(invite);
        }
      }
      const pendingLocal = failedInviteDrafts.map(localInviteSummary);
      const visibleTrip = (createdInvites.length || pendingLocal.length)
        ? {
          ...syncedTrip,
          sharing: {
            ...(syncedTrip.sharing || { role: 'owner' as const, memberCount: 1, pendingInviteCount: 0, isShared: false }),
            role: syncedTrip.sharing?.role || 'owner',
            isShared: true,
            pendingInviteCount: (syncedTrip.sharing?.pendingInviteCount || 0) + createdInvites.length + pendingLocal.length,
            invites: [...(syncedTrip.sharing?.invites || []), ...createdInvites, ...pendingLocal],
          },
        }
        : syncedTrip;
      setState((prev) => ({
        ...prev,
        trips: prev.trips?.length
          ? [...prev.trips.map((item) => ({ ...item, active: false })), visibleTrip]
          : [visibleTrip],
        activeTripId: visibleTrip.id,
        tripName: visibleTrip.name,
        tripDateRange: { start: visibleTrip.startDate, end: visibleTrip.endDate },
        budget: visibleTrip.budget ?? 0,
        tripCurrency: visibleTrip.currencies?.find((currency) => currency !== 'HKD') || prev.tripCurrency,
        customItinerary: visibleTrip.itinerary || [],
        itineraryOverrides: {},
        persons,
        shareRatios,
        settingsUpdatedAt: Date.now(),
      }));
      if (failedInviteDrafts.length) {
        updateState({ syncError: `有 ${failedInviteDrafts.length} 個邀請未送出，可到「設定 → 旅程共享」重建連結。` });
      }
    } catch (error) {
      const pendingLocal = (sharingInvites || []).map(localInviteSummary);
      const offlineTrip = pendingLocal.length
        ? {
          ...trip,
          sharing: {
            role: 'owner' as const,
            memberCount: 1,
            isShared: true,
            pendingInviteCount: pendingLocal.length,
            invites: pendingLocal,
          },
        }
        : trip;
      const now = Date.now();
      const queue: SyncQueueItem = {
        id: `sync_${now}_${(typeof crypto !== 'undefined' && crypto.randomUUID)
          ? crypto.randomUUID()
          : Math.random().toString(16).slice(2)}`,
        type: 'trip',
        entityId: trip.id,
        op: 'upsert',
        status: 'queued',
        attempts: 0,
        error: error instanceof Error
          ? (error as Error & { backendError?: string }).backendError || error.message
          : String(error),
        createdAt: now,
        updatedAt: now,
        payload: {
          notionPageId: trip.notionPageId,
          supabaseId: trip.supabaseId,
          sourceId: trip.sourceId || trip.id,
          updatedAt: trip.updatedAt,
        },
      };
      setState((prev) => ({
        ...prev,
        trips: prev.trips?.length
          ? [...prev.trips.map((item) => ({ ...item, active: false })), offlineTrip]
          : [offlineTrip],
        activeTripId: offlineTrip.id,
        tripName: offlineTrip.name,
        tripDateRange: { start: offlineTrip.startDate, end: offlineTrip.endDate },
        budget: offlineTrip.budget ?? 0,
        tripCurrency: offlineTrip.currencies?.find((currency) => currency !== 'HKD') || prev.tripCurrency,
        customItinerary: offlineTrip.itinerary || [],
        itineraryOverrides: {},
        persons,
        shareRatios,
        settingsUpdatedAt: now,
        syncQueue: [
          ...(prev.syncQueue || []).filter((item) => item.type !== queue.type || item.entityId !== queue.entityId),
          queue,
        ],
        syncError: '',
        globalSyncStatus: 'queued',
      }));
    }
  };

  // Dismissal is session-only: no placeholder trip is written, so the guide simply reappears on
  // the next launch while the account still has no trips.
  const handleDismissGuide = () => {
    setGuideClosed(true);
  };

  const autoShowGuide =
    hasSupabaseSession(effectiveSupabaseSession) &&
    !isBoss(userEmail) &&
    (state.trips || []).length === 0 &&
    isStorageReady;

  // Latch the guide open once shown: the boot pull landing trips underneath must not unmount the
  // popup mid-use and discard typed input. It closes only on save or explicit dismiss.
  useEffect(() => {
    if (autoShowGuide) setGuideLatched(true);
  }, [autoShowGuide]);

  const showGuide = guideLatched && !guideClosed;

  const handleReopenGuide = () => {
    setGuideLatched(true);
    setGuideClosed(false);
  };

  const syncEngine = useSyncEngine(state, setState, effectiveSupabaseSession);
  const { pull, sync } = syncEngine;
  const [tab, setTab] = useState<TabId>(() => safeTabId((typeof window !== 'undefined' && window.location.hash.slice(1)) || DEFAULT_LAUNCH_TAB));
  const [settingsSection, setSettingsSection] = useState('');
  const [plannerView, setPlannerView] = useState<PlannerView>('schedule');
  const [plannerDay, setPlannerDay] = useState<{ scope: string; tripId: string; date: string }>();
  const selectedPlannerDate = plannerDay?.scope === storageScope && plannerDay.tripId === scanTripId ? plannerDay.date : undefined;
  const selectPlannerDate = (date: string) => setPlannerDay({ scope: storageScope, tripId: scanTripId, date });
  const [navigating, startTabTransition] = useTransition();
  const [direction, setDirection] = useState<number>(0);
  const [foreground, setEditing] = useState<Receipt | 'calculator' | null | undefined>(undefined);
  const [scanDrafts, setScanDrafts] = useState<Receipt[]>([]);
  // A background result must never replace a manual draft, including a new (null) one.
  const editing = foreground === 'calculator' ? null : foreground !== undefined ? foreground : scanDrafts[0];
  const closeEditor = () => {
    if (foreground !== undefined) setEditing(undefined);
    else setScanDrafts(rows => rows.slice(1));
  };
  useLayoutEffect(() => {
    setEditing(undefined);
    setScanDrafts([]);
    setBatch([]);
    setGlobalOcrBusy('');
  }, [scanScope]);
  // Background extraction may finish after Scan unmounts, but never after leaving its trip.
  const acceptScanDraft = useCallback((receipt: Receipt) => {
    if (scanScopeRef.current === scanScope) setScanDrafts(rows => [...rows, receipt]);
  }, [scanScope]);
  const acceptScanBatch = useCallback((next: Parameters<typeof setBatch>[0]) => {
    if (scanScopeRef.current === scanScope) setBatch(next);
  }, [scanScope]);
  const acceptScanBusy = useCallback((busy: string) => {
    if (scanScopeRef.current === scanScope) setGlobalOcrBusy(busy);
  }, [scanScope]);
  const bootSyncScheduledKey = useRef('');
  const bootSyncInitiated = useRef(false);
  const didHydrateTab = useRef(false);
  const receiptCountRef = useRef(state.receipts.length);
  receiptCountRef.current = state.receipts.length;
  const safeTab = safeTabId(tab);
  const requestedTab = useRef(safeTab);
  const returningToItinerary = useRef(false);
  const selectTab = useCallback((next: TabId) => {
    const previous = requestedTab.current;
    if (previous === next) return;
    requestedTab.current = next;
    startTabTransition(() => {
      setDirection(tabDirection(previous, next));
      setTab(next);
    });
    updateState({ lastTab: next });
  }, [startTabTransition, updateState]);
  useLayoutEffect(() => {
    // A new task starts at its heading, not at the previous tab's deep scroll position.
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  }, [safeTab]);
  const clearSupabaseDeviceData = async () => {
    setClearingDevice(true);
    try {
      if (effectiveSupabaseSession) clearAccountAiData(effectiveSupabaseSession);
      clearStoredState(storageScope);
      await clearIndexedState(storageScope);
      clearCredentialSession();
      await clearDeviceTrust();
      await clearTrustedDevice();
      try { localStorage.removeItem('boss-japan-tracker:theme:v1'); } catch { /* explicit device clear stays best-effort */ }
    } catch (error) {
      setClearingDevice(false);
      throw error;
    }
  };
  const signOut = async () => {
    try { await supabaseAuth.signOut(); }
    catch (error) {
      // The account remains in use if sign-out failed. Do not lose future edits.
      setClearingDevice(false);
      throw error;
    }
  };

  const attemptInviteAccept = useCallback((rawToken: string) => {
    const token = rawToken.trim();
    if (!token || token === acceptedInviteToken || inviteInFlight.current.has(token)) return;
    const clearHash = () => window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    if (!hasSupabaseSession(effectiveSupabaseSession)) {
      // Logged out: stash the token so the login screen can mention it and the session-ready
      // effect below picks it up after sign-in. Remove the hash so re-clicking the link re-fires.
      try { localStorage.setItem('travel-expense:pending-invite-token', token); } catch { /* best effort */ }
      clearHash();
      return;
    }
    inviteInFlight.current.add(token);
    acceptSupabaseTripInvite(effectiveSupabaseSession, token)
      .then(async (accepted) => {
        try { localStorage.removeItem('travel-expense:pending-invite-token'); } catch { /* best effort */ }
        // Mark accepted only on success — a failed attempt must stay retryable.
        setAcceptedInviteToken(token);
        window.history.replaceState(null, '', '#settings');
        requestedTab.current = 'settings';
        setTab('settings');
        // Activate the accepted trip before pull so first visit shows the right people/itinerary.
        if (accepted?.tripId) {
          updateState({ activeTripId: accepted.tripId });
        }
        await pull();
      })
      .catch((inviteError) => {
        console.error('[TripInvite] accept failed:', inviteError);
        const msg = inviteError instanceof Error ? inviteError.message : 'Trip invite accept failed';
        // Only drop the stashed token on definitive failure (expired/invalid). A transient
        // network/5xx error must keep it so the session-ready effect can retry after reload.
        const definitive = /expired|invalid|not accepted|already|revoked/i.test(msg);
        if (definitive) {
          try { localStorage.removeItem('travel-expense:pending-invite-token'); } catch { /* best effort */ }
        }
        // Clear the stranded hash so re-clicking the invite link triggers a fresh attempt.
        clearHash();
        updateState({
          syncError: /expired/i.test(msg)
            ? '邀請已過期，請管理員重新邀請。'
            : `加入旅程失敗：${msg}。可以再撳一次邀請連結重試。`,
        });
      })
      .finally(() => {
        inviteInFlight.current.delete(token);
      });
  }, [acceptedInviteToken, effectiveSupabaseSession, pull, updateState]);

  // Mount: the app was opened via an #accept-invite?token=... link.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const token = inviteTokenFromHash();
    if (token) attemptInviteAccept(token);
  }, [attemptInviteAccept]);

  // Session ready: accept a pending invite stored while logged out.
  useEffect(() => {
    if (!hasSupabaseSession(effectiveSupabaseSession)) return;
    let pendingToken = '';
    try { pendingToken = (localStorage.getItem('travel-expense:pending-invite-token') || '').trim(); } catch { /* best effort */ }
    if (pendingToken) attemptInviteAccept(pendingToken);
  }, [effectiveSupabaseSession, attemptInviteAccept]);

  useEffect(() => {
    const onLocationChange = () => {
      returningToItinerary.current = false;
      const rawHash = window.location.hash.slice(1);
      if (rawHash.startsWith('accept-invite')) {
        // App already running: clicking an invite link only changes the hash — run the same
        // accept flow here instead of ignoring it.
        const token = inviteTokenFromHash();
        if (token) attemptInviteAccept(token);
        return;
      }
      const next = safeTabId(rawHash);
      // Fix Bug 9.1: Correct url hash address bar if corrupt
      if (rawHash && rawHash !== next) {
        window.history.replaceState(null, '', `#${next}`);
      }
      selectTab(next);
    };
    window.addEventListener('popstate', onLocationChange);
    window.addEventListener('hashchange', onLocationChange);
    return () => {
      window.removeEventListener('popstate', onLocationChange);
      window.removeEventListener('hashchange', onLocationChange);
    };
  }, [selectTab, attemptInviteAccept]);

  // Open the app on Scan unless the URL explicitly requests another tab.
  useEffect(() => {
    if (didHydrateTab.current) return;
    didHydrateTab.current = true;
    const hash = window.location.hash.slice(1);
    if (!hash) {
      requestedTab.current = DEFAULT_LAUNCH_TAB;
      setTab(DEFAULT_LAUNCH_TAB);
      if (state.lastTab !== DEFAULT_LAUNCH_TAB) updateState({ lastTab: DEFAULT_LAUNCH_TAB });
    }
  }, [state.lastTab, updateState]);

  useEffect(() => {
    // Fixed mode: the user pre-exchanged currency before the trip and locked in that rate — skip the
    // background live-rate fetch entirely (not just discard its result), so fixed mode also means no
    // wasted network call on every boot.
    // Wait for storage hydration: rateMode is restored from localStorage/IndexedDB asynchronously,
    // and applying a live rate before that would overwrite a fixed pre-trip rate.
    if (!isStorageReady) return undefined;
    if (state.rateMode === 'fixed') return undefined;
    let alive = true;
    fetchBootCurrencySnapshot().then(snapshot => {
      if (!alive) return;
      if (snapshot.rates.JPY) {
        setState((current) => {
          // Re-check: the user could have switched to fixed mode while this fetch was in flight.
          if (current.rateMode === 'fixed') return current;
          return { ...current, ...appRatePatchFromSnapshot(snapshot) };
        });
        console.log('[App] Auto-updated live exchange rate:', snapshot.rates.JPY, 'from', snapshot.source);
      }
    }).catch(() => {
      // Background rate refresh is best-effort; Settings/Scan expose explicit
      // refresh errors when the user asks for a live rate.
    });
    return () => {
      alive = false;
    };
  }, [isStorageReady, state.rateMode, setState]);

  useEffect(() => {
    bootSyncInitiated.current = false;
    bootSyncScheduledKey.current = '';
    // Also forget completed boot-sync keys: signing out of A and back into A within one app
    // session must re-trigger the boot pull, not silently skip it.
    bootSyncKeys.current.clear();
    if (supabaseAuth.configured) clearCredentialSession();
  }, [storageScope, supabaseAuth.configured]);

  // Fix Bug 8.1: Lock automatic bootPull/bootSync logic behind bootSyncInitiated.current
  useEffect(() => {
    if (bootSyncInitiated.current) return;
    if (!isStorageReady) return;
    if (!navigator.onLine) return;
    // The stored hint may carry a JWT that expired while the app sat unused; wait for supabase-js
    // to refresh it, or the first pull is rejected with "JWT expired" and paints the sync banner.
    if (supabaseAuth.configured && supabaseAuth.loading) return;
    if (!hasSupabaseSession(effectiveSupabaseSession) && !canUseNotionMirror(state, false, userEmail)) return;

    const bootSyncKey = [
      hasSupabaseSession(effectiveSupabaseSession) ? `supabase:${effectiveSupabaseSession.user.id}` : hasCredentialBrokerSession(state) ? `broker:${state.credentialSessionExpiresAt || 0}` : 'local-dev-credential',
      receiptCountRef.current === 0 ? 'pull' : 'sync',
    ].join(':');
    if (bootSyncKeys.current.has(bootSyncKey) || bootSyncScheduledKey.current === bootSyncKey) return;
    bootSyncScheduledKey.current = bootSyncKey;

    const timer = window.setTimeout(() => {
      bootSyncScheduledKey.current = '';
      if (bootSyncKeys.current.has(bootSyncKey) || bootSyncInitiated.current) return;
      bootSyncKeys.current.add(bootSyncKey);
      bootSyncInitiated.current = true;
      if (receiptCountRef.current === 0) {
        void pull();
      } else {
        void sync({ auto: true });
      }
    }, 800);
    return () => {
      window.clearTimeout(timer);
      if (!bootSyncKeys.current.has(bootSyncKey)) bootSyncScheduledKey.current = '';
    };
  }, [isStorageReady, state.credentialSession, state.credentialSessionExpiresAt, pull, sync, effectiveSupabaseSession, userEmail, supabaseAuth.configured, supabaseAuth.loading]);

  // One-shot migration: fold legacy per-spot itinerary overrides (personal memo layer)
  // into the trip itinerary so they survive AI updates and reach shared-trip members.
  // Viewers keep the old local-only behaviour — they can't push trip changes.
  useEffect(() => {
    if (!isStorageReady) return;
    setState((prev) => {
      if (!Object.keys(prev.itineraryOverrides || {}).length) return prev;
      if (activeTrip(prev).sharing?.role === 'viewer') return prev;
      const baked = bakeItineraryOverrides(prev);
      if (!baked) return prev;
      return { ...applyItineraryEdit(prev, baked), itineraryOverrides: {} };
    });
  }, [isStorageReady, setState]);

  // Auto-connect Notion for Boss when Supabase session is available
  useEffect(() => {
    if (!hasSupabaseSession(supabaseAuth.session)) return;
    if (state.personalNotionConnected) return;
    if (!isBoss(userEmail)) return;

    const DEFAULT_NOTION_DB = '3438d94d5f7c81878221fcda6d65d39d';
    const needsDb = !state.notionDb || state.notionDb !== DEFAULT_NOTION_DB;
    const needsSync = !state.autoSync;

    if (needsDb || needsSync) {
      const patch: Record<string, unknown> = {};
      if (needsDb) patch.notionDb = DEFAULT_NOTION_DB;
      if (needsSync) patch.autoSync = true;
      updateState(patch as Partial<AppState>);
    }
  }, [supabaseAuth.session, state.personalNotionConnected, state.notionDb, state.autoSync, userEmail, updateState]);

  const changeTab = useCallback((next: TabId, entry?: { fromItinerary: true }) => {
    const normalized = safeTabId(next);
    const hash = `#${normalized}`;
    if (typeof window !== 'undefined' && window.location.hash !== hash) {
      returningToItinerary.current = false;
      window.history.pushState(entry ?? null, '', hash);
    }
    selectTab(normalized);
  }, [selectTab]);
  const openItineraryExpenses = () => {
    // A slow tab transition can leave the itinerary visible after changing the URL.
    // Use the visible itinerary as the history entry the overview returns to.
    if (window.location.hash !== '#timeline') window.history.replaceState(null, '', '#timeline');
    changeTab('stats', { fromItinerary: true });
  };
  const canReturnToItinerary = safeTab === 'stats' && window.location.hash === '#stats' && window.history.state?.fromItinerary === true;
  const returnToItinerary = () => {
    if (returningToItinerary.current) return;
    if (canReturnToItinerary) {
      returningToItinerary.current = true;
      window.history.back();
    } else changeTab('timeline');
  };
  const navigateFromDock = (next: TabId) => {
    if (next === 'timeline' && canReturnToItinerary) returnToItinerary();
    else changeTab(next);
  };

  const importReceipts = (receipts: Receipt[]) => {
    if (scanScopeRef.current !== scanScope) return;
    for (const receipt of receipts) {
      upsertReceipt(stampReceiptForTrip(state, receipt));
    }
  };


  const handleSyncRetry = useCallback(() => {
    syncEngine.retryFailedItems();
  }, [syncEngine]);

  const handleOpenNewTripWizard = useCallback(() => {
    setIsNewTripWizardOpen(true);
  }, []);

  const appContent = readFailed ? (
    <main className="storage-recovery"><StorageNotice problem="unreadable" onRetry={retryLoad} /></main>
  ) : !isStorageReady ? <LoadingState label="載入本機帳本" /> : (
    <>
      {showGuide && (
        <Suspense fallback={null}>
          <WelcomeGuidePopup
            state={state}
            onSave={handleSaveGuideTrip}
            onDismiss={handleDismissGuide}
          />
        </Suspense>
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
      <Shell active={safeTab} onTab={navigateFromDock}
        saveProblem={saveProblem} onRetrySave={retrySave}
        onBackup={() => { setSettingsSection('settings-data'); changeTab('settings'); }}
        syncState={syncEngine.engineState} onRetryFailed={handleSyncRetry} onDismissPurgedNotice={syncEngine.dismissPurgedNotice} onManageTrips={() => { setSettingsSection('settings-trip'); changeTab('settings'); }} state={state} setState={setState} updateState={updateState} onPull={syncEngine.pull} onOpenNewTripWizard={handleOpenNewTripWizard}>
        {navigating && <div className="compact-route-pending" role="status"><span className="sr-only">載入分頁</span></div>}
        <Suspense fallback={<TabSkeleton label="載入分頁" />}>
          <div className="compact-route" data-direction={direction} key={safeTab}>
            <ErrorBoundary>
              {safeTab === 'dashboard' && <Dashboard selectedDate={selectedPlannerDate} onSelectDate={selectPlannerDate} key={`${storageScope}:${scanTripId}`} state={state} setState={setState} updateState={updateState} onOpen={setEditing} onTab={changeTab} onPlanner={(view) => { setPlannerView(view); changeTab('timeline'); }} onManual={() => setEditing(null)} isWizardOpen={isNewTripWizardOpen} setIsWizardOpen={setIsNewTripWizardOpen} />}
              {safeTab === 'scan' && (
                <Scan
                  key={JSON.stringify([storageScope, scanTripId])}
                  cloudAccountId={cloudAccountId}
                  state={state}
                  updateState={updateState}
                  onManual={calculate => setEditing(calculate ? 'calculator' : null)}
                  onDraft={acceptScanDraft}
                  onImport={importReceipts}
                  onPull={syncEngine.pull}
                  cloudSyncAvailable={isCloudSyncActive}
                  processing={!!globalOcrBusy}
                  isCurrentTrip={() => scanScopeRef.current === scanScope}
                  onBusyChange={acceptScanBusy}
                  batch={batch}
                  setBatch={acceptScanBatch}
                />
              )}
              {safeTab === 'timeline' && <Timeline selectedDate={selectedPlannerDate} onSelectDate={selectPlannerDate} key={`${storageScope}:${scanTripId}`} state={state} setState={setState} scope={storageScope} plannerView={plannerView} onPlannerView={setPlannerView} onExpenses={openItineraryExpenses} />}
              {safeTab === 'history' && (
                <History
                  state={state}
                  setState={setState}
                  onOpen={setEditing}
                  onConfirmPending={(receipt) => {
                    const next = stampReceiptForTrip(state, { ...receipt, store: receipt.store.replace(/^⏳\s*/, ''), syncStatus: (isCloudSyncActive || canUseNotionMirror(state, false, userEmail)) ? 'queued' : 'local' });
                    upsertReceipt(next);
                  }}
                  onFlushPersist={flushPersist}
                />
              )}
              {safeTab === 'weather' && <Weather state={state} />}
              {safeTab === 'stats' && <Stats state={state} onRecord={upsertReceipt} setState={setState} updateState={updateState} onTab={changeTab} onReturnToItinerary={canReturnToItinerary ? returnToItinerary : undefined} />}
              {safeTab === 'settings' && <Settings initialSection={settingsSection} onSectionOpened={() => setSettingsSection('')} state={state} setState={setState} updateState={updateState} onReset={resetLocal} syncState={syncEngine.engineState} onPull={syncEngine.pull} onPush={syncEngine.push} onRetryFailed={handleSyncRetry} cloudSyncAvailable={isCloudSyncActive} storageScope={storageScope} supabaseAccountId={effectiveSupabaseSession?.user?.id || ''} supabaseSessionExpiresAt={(effectiveSupabaseSession?.expires_at || 0) * 1000} changeTab={changeTab} updatePassword={supabaseAuth.updatePassword} userEmail={userEmail} onSignOut={signOut} onClearDeviceData={clearSupabaseDeviceData} onReopenGuide={handleReopenGuide} onOpenPlannerView={(view) => { setPlannerView(view); changeTab('timeline'); }} />}
            </ErrorBoundary>
          </div>
        </Suspense>
        <ErrorBoundary>
          {editing !== undefined && (
        <ReceiptEditor
          key={editing?.id ?? 'new'}
          state={state}
          receipt={editing}
          startInCalculator={foreground === 'calculator'}
          currentUserId={effectiveSupabaseSession?.user?.id || ''}
          onCancel={closeEditor}
          onSave={(receipt) => {
            const stamped = stampReceiptForTrip(state, receipt);
            upsertReceipt(stamped);
            closeEditor();
          }}
          onDelete={(receipt) => {
            deleteReceipt(receipt);
            closeEditor();
          }}
          onAddToItinerary={(receipt) => {
            const selectedTripId = activeTrip(state).id;
            if (activeTrip(state).sharing?.role === 'viewer') return;
            if (!getItinerary(state).some((day) => day.date === receipt.date)) {
              alert('收據日期超出行程，請先調整日期。');
              return;
            }
            setState((prev) => {
              const trip = activeTrip(prev);
              if (trip.id !== selectedTripId || trip.sharing?.role === 'viewer') return prev;
              const itinerary = (bakeItineraryOverrides(prev) || getItinerary(prev)).map((day) => ({ ...day, spots: [...day.spots] }));
              const target = itinerary.find((day) => day.date === receipt.date);
              if (!target) return prev;
              const spotId = stableSpotId(trip.id, target.date, target.spots.length, { time: receipt.time || '12:00', name: receipt.store || '新增行程' });
              const spot = {
                id: spotId,
                spotId,
                time: receipt.time || '12:00',
                name: receipt.store || '新增行程',
                type: receipt.category || 'other',
                note: receipt.note || receipt.bookingRef || '',
                address: receipt.address || '',
                mapUrl: receipt.mapUrl || '',
              };
              target.spots = [...target.spots, spot].sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')));
              return applyItineraryEdit({ ...prev, itineraryOverrides: {} }, itinerary);
            });
            closeEditor();
            changeTab('timeline');
          }}
        />
      )}
        </ErrorBoundary>
      </Shell>
    </>
  );

  if (supabaseAuth.configured) {
    // isStorageReady (not isHydratingScope) is the correct gate here: isHydratingScope flips false
    // right after the synchronous localStorage read, before the async IndexedDB merge lands, letting
    // the app render with a pre-merge (possibly stale/incomplete) snapshot for one paint. isStorageReady
    // additionally waits for indexedReadyScope, matching how showGuide already gates below.
    if (hasSupabaseSession(supabaseAuth.session) && !isStorageReady && !readFailed) {
      return <TripThemeProvider state={state} ready={isStorageReady}><LoadingState label="載入帳號資料" /></TripThemeProvider>;
    }
    return <TripThemeProvider state={state} ready={isStorageReady} signedOut={!supabaseAuth.session}><SupabaseGate auth={supabaseAuth}>{appContent}</SupabaseGate></TripThemeProvider>;
  }


  return (
    <TripThemeProvider state={state} ready={isStorageReady}><AuthGate
      credentialBrokerUrl={state.credentialBrokerUrl}
      onBrokerSession={(session) => updateState({
        credentialSession: session.credentialSession,
        credentialSessionExpiresAt: session.credentialSessionExpiresAt,
      })}
      onUnlocked={() => {
        // Preserve deep links; only force dashboard when no tab hash is present.
        if (typeof window === 'undefined' || !window.location.hash || window.location.hash === '#') {
          changeTab('dashboard');
        }
      }}
      onOfflineMode={(message) => updateState({ syncError: message })}
    >
      {appContent}
    </AuthGate></TripThemeProvider>
  );
}
