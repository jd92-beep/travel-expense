import { clearTrust } from '../../../contracts/device-clearance';
import { AccountActions } from '../../../contracts/ui/AccountActions';
import type { ExitAction } from '../../../contracts/account-exit';
import { TripSharing } from '../../../contracts/ui/TripSharing';
import { sharingLabel } from '../../../contracts/trip-sharing';
import { afterLeavingTrip } from '../../../contracts/ledger-access';
import { withTimeout } from '../../../contracts/ledger-request';
import { canonicalizeItineraryRange } from '../domain/trip/itineraryContract';
import { discardLocalTrip } from '../../../contracts/trip-lifecycle';
import { editTrip } from '../../../contracts/trip-management';
import { TripManager } from '../../../contracts/ui/TripManager';
import { insertTrip } from '../../../contracts/trip-selection';
import { PasswordUpdate } from '../../../contracts/ui/PasswordUpdate';
import { Eye as ShowPassword, EyeOff as HidePassword } from 'lucide-react';
import { switchTrip } from '../../../contracts/trip-selection';
import { currencyOfTrip } from '../../../contracts/trip-currency';
import { moneyText, newMemberWeight } from '../../../contracts/ledger-money';
import { refersToPerson } from '../../../contracts/settlement';
import { peopleForSwitch, resolvedWeights } from '../../../contracts/ledger-people';
import { BackupError, clampFinite } from '../../../contracts/portable-data';
import { applyBackup, readBackupFile, stillTargets, type BackupImportPreview } from '../../../contracts/portable-ledger';
import { currentAiSession, savePersonalKey, type AiProvider } from '../lib/credentialBroker';
import { AlertTriangle, CheckCircle2, Cloud, Copy, Download, KeyRound, LogOut, Plane, Plus, RotateCcw, Server, ShieldCheck, Sparkles, Trash2, Upload, UserMinus, Users } from 'lucide-react';
import type { Dispatch, SetStateAction } from 'react';
import { useEffect, useRef, useState, version as reactVersion } from 'react';
import { AccordionCard } from '../components/AccordionCard';
import { AvatarBadge } from '../components/AvatarBadge';
import { parseTripParagraph, testGoogleBackupConnection, testKimiConnection } from '../lib/ai';
import { activeTrip, createTripProfile, migrateAppState, normalizeTripIntelligence, scopedReceiptsForTrip } from '../domain/trip/normalize';
import { AI_MODELS, APP_VERSION, DEFAULT_STATE, DEFAULT_TRIP_UPDATE_MODEL_ID, ITINERARY } from '../lib/constants';
import {
  brokerHealth,
  disconnectPersonalNotionIntegration,
  getPersonalNotionIntegration,
  getConnectionStatus,
  hasCredentialBrokerSession,
  isAllowedCredentialBrokerUrl,
  redactedError,
  registerPersonalNotionIntegration,
  rotateProviderCredential,
  unlockCredentialBroker,
  type CredentialProvider,
  type ConnectionStatus,
  type PersonalNotionStatus,
  type ProviderStatus,
} from '../lib/credentialBroker';
import { fetchLiveCurrencySnapshot, SUPPORTED_CURRENCIES } from '../lib/currency';
import { bakeItineraryOverrides, computeSettlements, downloadJson, exportCsv, getItinerary, getPersons, isPendingReceipt, validateItinerary } from '../lib/domain';
import {
  diagnoseNotionSchema,
  diagnoseReactReceiptMapping,
  migrateNotionSchema,
  pullAll,
  pushSettingsMeta,
  pushTripPage,
  testNotion,
  type ReactMappingDiagnostics,
} from '../lib/notion';
import { canUseNotionMirror, configuredNotionDatabaseId, hasUserScopedNotionDatabase, notionMirrorGuardMessage } from '../lib/notionAccess';
import type { AppState, Person, Receipt, SyncEngineState, SyncQueueItem, TripDraft, TripProfile } from '../lib/types';
import { clearCredentialSession, saveState, stripPortableBackupState } from '../lib/storage';
import { createSupabaseTripInvite, inviteLinkForToken, leaveSupabaseTrip, removeSupabaseTripMember, revokeSupabaseTripInvite, updateSupabaseTripMemberRole, type useSupabaseAuth } from '../lib/supabase';
import { clearDeviceTrust } from '../security/deviceTrust';
import { clearTrustedDevice } from '../security/trustedDevice';
import { GlassCard, StatefulActionButton, StatusPill, Toast } from '../components/ui';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../components/ui/tooltip';
import { generateMockReceipts, simulateTabSwitching } from '../lib/stressTest';

const COLORS = ['#CC2929', '#FF91A4', '#2D5A8E', '#059669', '#D97706', '#7C3AED', '#0891B2', '#DB2777'];

function formatSyncTime(value?: number): string {
  if (!value) return '未同步';
  const diff = Date.now() - value;
  if (diff < 60_000) return '剛剛';
  if (diff < 3_600_000) return `${Math.max(1, Math.round(diff / 60_000))} 分鐘前`;
  if (diff < 86_400_000) return `${Math.max(1, Math.round(diff / 3_600_000))} 小時前`;
  return new Date(value).toLocaleString('zh-HK', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function syncConfidenceTone(syncState: SyncEngineState | undefined, cloudSyncAvailable: boolean): 'ok' | 'warning' | 'danger' {
  if (syncState?.status === 'error' || syncState?.status === 'offline') return 'danger';
  if (!cloudSyncAvailable || (syncState?.pendingCount || 0) > 0 || syncState?.status === 'queued') return 'warning';
  return 'ok';
}

export function Settings({
  supabaseAuth,
  state,
  setState,
  updateState,
  onReset,
  syncState,
  onPull,
  onPush,
  onPushSettings,
  cloudSyncAvailable = false,
  storageScope = 'local',
  changeTab,
  updatePassword,
  userEmail = null,
  onSignOut,
  onExit,
  onReopenGuide,
}: {
  supabaseAuth: Pick<ReturnType<typeof useSupabaseAuth>, 'session'>;
  state: AppState;
  setState: Dispatch<SetStateAction<AppState>>;
  updateState: (patch: Partial<AppState>) => void;
  onReset: () => void;
  syncState?: SyncEngineState;
  onPull?: () => Promise<void>;
  onPush?: () => Promise<void>;
  onPushSettings?: () => Promise<void>;
  cloudSyncAvailable?: boolean;
  storageScope?: string;
  changeTab?: (tabId: any) => void;
  updatePassword?: (password: string) => Promise<void>;
  userEmail?: string | null;
  onSignOut?: () => Promise<void> | void;
  onExit?: ExitAction;
  onReopenGuide: () => void;
}) {
  const persons = getPersons(state);
  const currentTrip = activeTrip(state);
  const trips = state.trips?.length ? state.trips : [currentTrip];
  const readOnlyParty = currentTrip.sharing?.role === 'viewer' || currentTrip.sharing?.role === 'editor';
  const settlement = computeSettlements(state);
  const tripPrefix = settlement.currency === 'JPY' ? '¥' : settlement.currency + ' ';
  const weights = resolvedWeights(persons, state.shareRatios);
  const ratioTotal = Object.values(weights).reduce((sum, n) => sum + n, 0);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState('');
  const [newPersonName, setNewPersonName] = useState('');
  const [tripParagraph, setTripParagraph] = useState('');
  const [tripDraft, setTripDraft] = useState<TripDraft | null>(null);
  const tripUpdateModelId = state.tripUpdateModel || DEFAULT_TRIP_UPDATE_MODEL_ID;
  const tripUpdateModelName = AI_MODELS.find(m => m.id === tripUpdateModelId)?.name || tripUpdateModelId;
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus | null>(null);
  const [rotationProvider, setRotationProvider] = useState<CredentialProvider>('notion');
  const [rotationSecret, setRotationSecret] = useState('');
  const [rotationAdmin, setRotationAdmin] = useState('');
  const [rotationDb, setRotationDb] = useState(state.notionDb || '');
  const [brokerPassword, setBrokerPassword] = useState('');
  const [personalNotionToken, setPersonalNotionToken] = useState('');
  const [personalNotionDb, setPersonalNotionDb] = useState(state.notionDb || '');
  const [personalNotionStatus, setPersonalNotionStatus] = useState<PersonalNotionStatus | null>(null);
  const [schemaDiag, setSchemaDiag] = useState<Array<{ name: string; type: string; mapped: string | null }> | null>(null);
  const [mappingDiag, setMappingDiag] = useState<ReactMappingDiagnostics | null>(null);

  const sharingSession = supabaseAuth.session;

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

  const itineraryInput = useRef<HTMLInputElement | null>(null);
  const [backupPreview, setBackupPreview] = useState<BackupImportPreview | null>(null);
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
  const brokerReady = hasCredentialBrokerSession(state);
  const notionMirrorReady = canUseNotionMirror(state, cloudSyncAvailable, userEmail);
  const userScopedNotionDb = hasUserScopedNotionDatabase(state);
  const publicSupabaseOnly = cloudSyncAvailable && !notionMirrorReady;
  const resolvedNotionDb = configuredNotionDatabaseId(state);
  const notionMirrorDbLabel = notionMirrorReady ? resolvedNotionDb : 'Personal Notion 未連接';
  const notionActionDisabled = !!busy || publicSupabaseOnly;
  const pendingQueue = state.syncQueue?.filter((item) => item.status !== 'synced') || [];
  const failedQueue = pendingQueue.filter((item) => item.status === 'error' || item.status === 'failed');
  const safeStorageScope = storageScope.startsWith('supabase:') ? 'Supabase scoped cache' : 'Local device cache';
  const syncConfidence = syncConfidenceTone(syncState, cloudSyncAvailable);
  const syncConfidenceLabel = syncConfidence === 'ok' ? 'Ready' : syncConfidence === 'danger' ? 'Needs attention' : 'Watch';
  const buildLabel = `v${APP_VERSION} · ${import.meta.env.MODE} · React ${reactVersion}`;

  useEffect(() => {
    setPersonalNotionDb(state.notionDb || '');
  }, [state.notionDb]);

  const [clickCount, setClickCount] = useState(0);
  const [showStressPanel, setShowStressPanel] = useState(() => localStorage.getItem('__stress_panel_unlocked') === 'true');
  const [stressLatency, setStressLatency] = useState(() => localStorage.getItem('__stress_latency') === 'true');
  const [stressFault, setStressFault] = useState(() => localStorage.getItem('__stress_fault') === 'true');

  const handleVersionClick = () => {
    setClickCount((prev) => {
      const next = prev + 1;
      if (next >= 5) {
        setShowStressPanel(true);
        localStorage.setItem('__stress_panel_unlocked', 'true');
        setStatus('🔓 已成功解鎖「開發者極限壓力與故障測試面板」！🚀✨');
        return 0;
      }
      return next;
    });
  };

  const toggleStressLatency = (val: boolean) => {
    localStorage.setItem('__stress_latency', String(val));
    setStressLatency(val);
    setStatus(val ? '⏳ 已開啟 5 秒同步網絡延遲模擬' : '⚡ 已關閉同步網絡延遲模擬');
  };

  const toggleStressFault = (val: boolean) => {
    localStorage.setItem('__stress_fault', String(val));
    setStressFault(val);
    setStatus(val ? '⚠️ 已開啟 Notion 同步 500 伺服器故障模擬' : '✅ 已關閉 Notion 同步故障模擬');
  };

  const handleMassInject = () => {
    void run('瞬間導入 1000 筆名古屋消費', async () => {
      const mockReceipts = generateMockReceipts(1000);
      setState((prev) => migrateAppState({
        ...prev,
        receipts: [...prev.receipts, ...mockReceipts],
      }));
      return '🎉 成功瞬間導入 1,000 筆 Nagoya 消費數據！請去 History 或 Dashboard 滾動驗收！';
    });
  };

  const handleTabSwitchTest = () => {
    if (!changeTab) {
      setStatus('⚠️ changeTab prop 缺失，無法啟動切換壓力測試');
      return new Promise<string>((resolve) => resolve('changeTab is missing'));
    }
    return run('自動高頻 Tab 切換壓力測試', async () => {
      return new Promise((resolve) => {
        simulateTabSwitching(changeTab, () => {
          resolve('🎉 自動 Tab 極速切換壓力測試完成！WebGL 內存已強制回收，React 狀態穩定！');
        });
      });
    });
  };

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

  function statusFor(provider: CredentialProvider): ProviderStatus {
    return connectionStatus?.providers.find((item) => item.provider === provider) || { provider, status: 'unknown' };
  }

  function statusPill(provider: CredentialProvider) {
    const item = statusFor(provider);
    const ok = item.status === 'connected';
    return <span className={`pill ${ok ? 'ok' : item.status === 'missing' ? '' : 'hot'}`}>{ok ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />} {provider}: {item.status}</span>;
  }

  async function refreshCredentialStatus() {
    await run('Credential status', async () => {
      const [health, statusResult] = await Promise.all([
        brokerHealth(state),
        getConnectionStatus(state),
      ]);
      setConnectionStatus(statusResult);
      return `${health} · ${statusResult.providers.map((item) => `${item.provider}:${item.status}`).join(' · ')}`;
    });
  }

  async function connectCredentialBroker() {
    const password = brokerPassword.trim();
    if (!password) {
      setStatus('請輸入 Credential Broker password');
      return;
    }
    try {
      await run('Connect broker', async () => {
        const session = await unlockCredentialBroker(
          password,
          { credentialBrokerUrl: state.credentialBrokerUrl },
          undefined,
          { persist: !cloudSyncAvailable },
        );
        updateState({
          credentialSession: session.credentialSession,
          credentialSessionExpiresAt: session.credentialSessionExpiresAt,
        });
        if (cloudSyncAvailable) clearCredentialSession();
        return cloudSyncAvailable
          ? 'Broker session 已連上；今次 Supabase session 可使用 AI，並可同步 mirror 到 Notion。'
          : 'Broker session 已連上。';
      });
    } finally {
      setBrokerPassword('');
    }
  }

  async function rotateCredential() {
    try {
      if (!requireBroker('Rotate credential')) return;
      if (!rotationSecret.trim() || !rotationAdmin.trim()) {
        setStatus('請輸入新 credential 同 admin maintenance passphrase');
        return;
      }
      await run(`Rotate ${rotationProvider}`, async () => {
        const statusResult = await rotateProviderCredential(
          state,
          rotationProvider,
          rotationSecret,
          rotationAdmin,
          rotationProvider === 'notion' ? { databaseId: rotationDb.trim() || state.notionDb } : {},
        );
        setConnectionStatus((prev) => ({
          broker: prev?.broker || 'online',
          providers: [
            ...(prev?.providers || []).filter((item) => item.provider !== rotationProvider),
            statusResult,
          ],
        }));
        return `${rotationProvider} 已安全更新：${statusResult.status}`;
      });
    } finally {
      setRotationSecret('');
      setRotationAdmin('');
    }
  }

  function applyPersonalNotionConnection(databaseId: string, connected: boolean) {
    const cleanDb = databaseId.trim();
    setState((prev) => {
      const now = Date.now();
      const trips = (prev.trips || []).map((trip) => {
        const { notionDb: _notionDb, ...localTrip } = trip;
        return { ...localTrip, updatedAt: trip.updatedAt };
      });
      const latest = new Map<string, SyncQueueItem>();
      const settingsItem: SyncQueueItem = {
        id: `sync_${now}_${Math.random().toString(16).slice(2)}`,
        type: 'settings',
        entityId: 'app-settings',
        op: 'upsert',
        status: 'queued',
        attempts: 0,
        createdAt: now,
        updatedAt: now,
        payload: { updatedAt: now },
      };
      for (const item of [...(prev.syncQueue || []), settingsItem]) {
        if (item.status === 'synced') continue;
        latest.set(`${item.type}:${item.entityId}`, item);
      }
      return migrateAppState({
        ...prev,
        notionDb: cleanDb || prev.notionDb,
        personalNotionConnected: connected,
        trips,
        settingsUpdatedAt: now,
        syncQueue: [...latest.values()],
      });
    });
  }

  async function refreshPersonalNotion() {
    if (!cloudSyncAvailable) {
      setStatus('Personal Notion 需要先登入 Supabase。');
      return;
    }
    await run('Personal Notion status', async () => {
      const result = await getPersonalNotionIntegration(state);
      setPersonalNotionStatus(result);
      if (result.databaseId) {
        setPersonalNotionDb(result.databaseId);
        applyPersonalNotionConnection(result.databaseId, result.status === 'connected');
      } else {
        applyPersonalNotionConnection('', result.status === 'connected');
      }
      return result.status === 'connected'
        ? `Personal Notion 已連接：${result.databaseId || 'database ready'}`
        : `Personal Notion 狀態：${result.status}`;
    });
  }

  async function connectPersonalNotion() {
    if (!cloudSyncAvailable) {
      setStatus('請先登入 Supabase，先可以綁定你自己嘅 Notion notebook。');
      return;
    }
    const secret = personalNotionToken.trim();
    const databaseId = personalNotionDb.trim();
    if (!secret || !databaseId) {
      setStatus('請輸入你自己嘅 Notion connector secret 同 database ID。');
      return;
    }
    try {
      await run('Connect Personal Notion', async () => {
        const result = await registerPersonalNotionIntegration(state, secret, databaseId);
        setPersonalNotionStatus(result);
        applyPersonalNotionConnection(result.databaseId || databaseId, result.status === 'connected');
        return `Personal Notion 已安全連接：${result.databaseId || databaseId}`;
      });
    } finally {
      setPersonalNotionToken('');
    }
  }

  async function disconnectPersonalNotion() {
    if (!cloudSyncAvailable) {
      setStatus('請先登入 Supabase。');
      return;
    }
    await run('Disconnect Personal Notion', async () => {
      const result = await disconnectPersonalNotionIntegration(state);
      setPersonalNotionStatus(result);
      applyPersonalNotionConnection('', false);
      return '已斷開 Personal Notion mirror；Supabase 資料仍會保留。';
    });
  }

  async function refreshRate() {
    await run('更新匯率', async () => {
      const snapshot = await fetchLiveCurrencySnapshot();
      updateState({ rate: Number(snapshot.rates.JPY.toFixed(4)) });
      return `已更新：1 HKD = ${snapshot.rates.JPY.toFixed(2)} JPY（${snapshot.source}）`;
    });
  }

  function requireBroker(label: string, allowCloudSync = false) {
    if (brokerReady || (allowCloudSync && cloudSyncAvailable)) return true;
    setStatus(`${label} 已安全暫停：Credential Broker session 未連線；未送出任何 provider key/token。`);
    return false;
  }

  function requireNotionMirror(label: string) {
    if (notionMirrorReady) return true;
    const message = notionMirrorGuardMessage(state, cloudSyncAvailable, userEmail);
    setStatus(`${label} 已安全暫停：${message || 'Notion mirror 未設定。'}`);
    return false;
  }

  function updatePerson(id: string, patch: Partial<Person>) {
    updateState({ persons: persons.map((p) => (p.id === id ? { ...p, ...patch } : p)) });
  }

  function addPerson() {
    const name = newPersonName.trim();
    if (!name) {
      setStatus('請先輸入旅伴名字');
      return;
    }
    const next: Person = {
      id: `p_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 6)}`,
      name,
      emoji: '旅',
      color: COLORS[persons.length % COLORS.length],
    };
    updateState({ persons: [...persons, next], shareRatios: { ...state.shareRatios, [next.id]: newMemberWeight(Object.values(weights)) } });
    setNewPersonName('');
    setStatus(`已新增旅伴：${next.name}`);
  }

  function removePerson(id: string) {
    if (persons.length <= 1) {
      setStatus('最少要保留一位旅伴');
      return;
    }
    const used = scopedReceiptsForTrip(state, currentTrip).some(r => refersToPerson(r, id, persons[0]?.id));
    if (used) {
      setStatus('這位旅伴仍有付款、分攤或代付紀錄。請先更改相關紀錄，避免轉錯帳。');
      return;
    }
    if (!window.confirm('移除旅伴「' + persons.find(p => p.id === id)?.name + '」？未指定分攤的共同開支會按新比例重算。')) return;
    const shareRatios = { ...state.shareRatios };
    delete shareRatios[id];
    const nextPersons = persons.filter(p => p.id !== id);
    updateState({
      persons: nextPersons, shareRatios,
      peopleByTripId: { ...state.peopleByTripId, [currentTrip.id]: nextPersons },
      shareRatiosByTripId: { ...state.shareRatiosByTripId, [currentTrip.id]: shareRatios },
    });
    setStatus('已移除旅伴。');
  }

  function resetShareRatios() {
    updateState({ shareRatios: Object.fromEntries(persons.map((person) => [person.id, 1])) });
    setStatus('已重設為均分比例');
  }

  function saveLocalSettingsNow() {
    saveState(migrateAppState(state), storageScope);
    setStatus('本機設定已保存；provider credentials/session 已自動排除。');
  }

  async function pullPendingEmail() {
    if (!requireNotionMirror('Pull pending email')) return;
    await run('Pull pending email', async () => {
      const pulled = await pullAll(state);
      const pending = pulled.filter(isPendingReceipt);
      if (pending.length) {
        setState((prev) => {
          const map = new Map(prev.receipts.map((receipt) => [receipt.id, receipt]));
          for (const receipt of pending) map.set(receipt.id, { ...map.get(receipt.id), ...receipt });
          return migrateAppState({ ...prev, receipts: [...map.values()] });
        });
      }
      return pending.length ? `已拉取 ${pending.length} 筆待確認 email 紀錄` : `已同步檢查 ${pulled.length} 筆，暫時無待確認 email`;
    });
  }

  function applyTripDraft(draft: TripDraft) {
    setState((prev) => {
      const prevTrips = prev.trips?.length ? prev.trips : [activeTrip(prev)];
      const exists = prevTrips.some((trip) => trip.id === draft.trip.id);
      const tripsNext = exists
        ? prevTrips.map((trip) => trip.id === draft.trip.id ? { ...draft.trip, active: true, archived: false } : { ...trip, active: false })
        : [...prevTrips.map((trip) => ({ ...trip, active: false })), { ...draft.trip, active: true, archived: false }];
      return migrateAppState({
        ...prev,
        ...peopleForSwitch(prev, draft.trip.id),
        activeTripId: draft.trip.id,
        trips: tripsNext,
        tripName: draft.trip.name,
        tripDateRange: { start: draft.trip.startDate, end: draft.trip.endDate },
        tripCurrency: currencyOfTrip(draft.trip, prev.tripCurrency),
        budget: draft.trip.budget ?? (draft.trip.id === prev.activeTripId ? prev.budget : 0),
        customItinerary: draft.trip.itinerary,
        syncQueue: [...(prev.syncQueue || []), {
          id: `sync_${Date.now()}_${Math.random().toString(16).slice(2)}`,
          type: 'trip',
          entityId: draft.trip.id,
          op: exists ? 'update' : 'create',
          status: 'queued',
          attempts: 0,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          payload: {
            sourceId: draft.trip.sourceId || `trip_${draft.trip.id}`,
            updatedAt: draft.trip.updatedAt,
          },
        }],
      });
    });
    setTripDraft(null);
    setStatus(`已套用旅程：${draft.trip.name}`);
  }

  function safeBackupState() {
    const itinerary = bakeItineraryOverrides(state) || getItinerary(state);
    return stripPortableBackupState({
      ...state, activeTripId: currentTrip.id, trips: [{ ...currentTrip, itinerary }],
      customItinerary: itinerary, receipts: scopedReceiptsForTrip(state, currentTrip),
    });
  }

  async function importItinerary(file?: File) {
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const result = validateItinerary(parsed);
      if (!result.ok) throw new Error(result.error);
      if (!result.itinerary.length) throw new Error('行程為空');
      const nextTrip = {
        ...currentTrip,
        itinerary: result.itinerary,
        startDate: result.itinerary[0].date,
        endDate: result.itinerary[result.itinerary.length - 1].date,
        version: currentTrip.version + 1,
        updatedAt: Date.now(),
      };
      updateState({
        trips: trips.map((trip) => trip.id === currentTrip.id ? nextTrip : trip),
        customItinerary: result.itinerary,
        itineraryOverrides: {},
        tripDateRange: { start: nextTrip.startDate, end: nextTrip.endDate },
      });
      setStatus(`已匯入 ${result.itinerary.length} 日行程`);
    } catch (error) {
      setStatus(`行程匯入失敗：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      if (itineraryInput.current) itineraryInput.current.value = '';
    }
  }

  async function copyShortcutUrl() {
    const url = `shortcuts://run-shortcut?name=${encodeURIComponent('Travel Expense Email')}&input=${encodeURIComponent('ftjdfr+expense@gmail.com')}`;
    await copyPublicShortcutText(url, '已複製 Shortcut URL 範本');
  }

  async function copyPublicShortcutText(text: string, ok: string) {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(text);
      setStatus(ok);
    } catch {
      // These are static public Shortcut templates, never invitation links.
      setStatus(text);
    }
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
      downloadJson(currentTrip.name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').slice(0, 70) + '-backup.json', safeBackupState());
    } catch (error) {
      setStatus(error instanceof BackupError ? error.message : '未能匯出備份，請重試。');
    }
  }

  return (
    <section className="japanese-washi-bg w-full min-h-screen px-4 pb-28 pt-6 relative overflow-y-auto settings-tab settings-screen">
      <div className="japanese-sun-decor" />
      <div className="japanese-sakura-decor" />
      <div className="stack w-full relative z-10">
      <GlassCard className="settings-command">
        <div>
          <h2>設定控制中心 ⚙️</h2>
          <TooltipProvider>
            <div className="stats-status-row settings-status-tooltips">
              <Tooltip>
                <TooltipTrigger asChild>
                  <span><StatusPill tone="info"><Plane size={14} /> {trips.length} 個旅程</StatusPill></span>
                </TooltipTrigger>
                <TooltipContent>目前保存在此帳號/裝置嘅旅程數量</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <span><StatusPill tone={brokerReady ? 'ok' : 'warning'}><Server size={14} /> Broker {brokerReady ? 'session active' : 'session missing'}</StatusPill></span>
                </TooltipTrigger>
                <TooltipContent>Credential Broker unlock/session 狀態</TooltipContent>
              </Tooltip>
              {syncState && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span><StatusPill tone={syncState.status === 'error' ? 'danger' : syncState.pendingCount ? 'warning' : 'ok'}><Cloud size={14} /> Sync {syncState.status}{syncState.pendingCount ? ` · ${syncState.pendingCount}` : ''}</StatusPill></span>
                  </TooltipTrigger>
                  <TooltipContent>雲端同步狀態與等待上傳隊列</TooltipContent>
                </Tooltip>
              )}
              <Tooltip>
                <TooltipTrigger asChild>
                  <span><StatusPill tone="neutral"><ShieldCheck size={14} /> {buildLabel}</StatusPill></span>
                </TooltipTrigger>
                <TooltipContent>目前前端 build / security marker</TooltipContent>
              </Tooltip>
            </div>
          </TooltipProvider>
        </div>
      </GlassCard>

      <GlassCard className="settings-sync-confidence" tone="control">
        <div className="section-head">
          <h2><Cloud size={20} /> 同步信心中心</h2>
          <StatusPill tone={syncConfidence}>{syncConfidenceLabel}</StatusPill>
        </div>
        <div className="settings-sync-confidence-grid">
          <div>
            <span>Supabase</span>
            <strong>{cloudSyncAvailable ? '已登入雲端' : '未登入'}</strong>
            <small>{cloudSyncAvailable ? '資料會按帳號隔離同步' : '目前只保存在本機'}</small>
          </div>
          <div>
            <span>Notion Mirror</span>
            <strong>{notionMirrorReady ? '已連接個人 notebook' : publicSupabaseOnly ? 'Supabase only' : '未連接'}</strong>
            <small>{notionMirrorReady ? notionMirrorDbLabel : 'Notion 係可選備份，不影響 Supabase'}</small>
          </div>
          <div>
            <span>Pending Queue</span>
            <strong>{pendingQueue.length} 項</strong>
            <small>{failedQueue.length ? `${failedQueue.length} 項需要重試` : state.autoSync ? 'Auto sync 已開啟' : 'Auto sync 未開啟'}</small>
          </div>
          <div>
            <span>Last Sync</span>
            <strong>{formatSyncTime(syncState?.lastSyncedAt || state.lastSyncedAt)}</strong>
            <small>{syncState?.status ? `Status: ${syncState.status}` : safeStorageScope}</small>
          </div>
        </div>
        {(syncState?.error || state.syncError) && (
          <p className="settings-sync-confidence-error">
            <AlertTriangle size={15} /> {syncState?.error || state.syncError}
          </p>
        )}
      </GlassCard>

      <AccordionCard id="settings-trip" eyebrow="Trip Manager" title="旅程管理器" meta={<span className="pill">{trips.length} 個旅程</span>}>
        <TripManager state={state} scope={storageScope} trips={trips} current={currentTrip} currencies={SUPPORTED_CURRENCIES} expanded
          select={id => {
            const patch = switchTrip({ ...state, trips }, id);
            if (patch) updateState(patch);
          }}
          create={data => {
            const trip = createTripProfile(data);
            setState(prev => migrateAppState({ ...prev, ...insertTrip(prev, trip) }));
            setStatus('已建立並切換到新旅程：' + trip.name);
          }}
          edit={change => setState(prev => {
            const next = editTrip(prev, change, (trip: TripProfile, currency, datesChanged) => ({
              ...trip,
              intelligence: normalizeTripIntelligence({
                ...trip.intelligence, primaryCurrency: currency, source: 'manual', updatedAt: trip.updatedAt,
              }, trip.destinationSummary, currency, trip.intelligence?.timezone || trip.timezones?.[0]),
              itinerary: datesChanged ? canonicalizeItineraryRange({
                tripId: trip.id, startDate: trip.startDate, endDate: trip.endDate, itinerary: trip.itinerary,
                fallbackCurrency: currency, fallbackRegion: trip.destinationSummary, fallbackTimezone: trip.timezones?.[0],
              }).itinerary : trip.itinerary,
            }));
            return next === prev ? prev : migrateAppState(next);
          })}
          discard={(impact, typed) => setState(prev => discardLocalTrip(prev, impact, typed, DEFAULT_STATE.persons))}
          guide={<button className="secondary" type="button" onClick={onReopenGuide}>重新開啟歡迎指南</button>}
        />

        <div style={{ marginTop: '1.5rem', borderTop: '1px dashed rgba(255,255,255,0.1)', paddingTop: '1.5rem' }}>
          <div className="form-grid">
            <label>即時匯率（1 HKD = JPY）
              <input type="number" min="0.01" step="0.01" value={state.rate} onChange={(e) => {
                const val = parseFloat(e.target.value);
                const safe = Number.isFinite(val) && val > 0 ? Math.min(1_000_000, val) : 20.36;
                updateState({ rate: safe });
              }} />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>
              <button className="secondary" type="button" disabled={!!busy} onClick={refreshRate} style={{ width: '100%', height: '42px' }}>
                {busy === '更新匯率' ? <RotateCcw size={18} className="spin" /> : <RotateCcw size={18} />} 更新匯率
              </button>
            </label>
          </div>
        </div>

        <div style={{ marginTop: '1rem' }}>
          <label className="check-row">
            <input type="checkbox" checked={state.statsIncludeTransportLodging} onChange={(e) => updateState({ statsIncludeTransportLodging: e.target.checked })} />
            反轉首頁統計：總消費排除機票/住宿，今日/日均包括全部
          </label>
          <label className="check-row">
            <input type="checkbox" checked={state.top10IncludeBigItems} onChange={(e) => updateState({ top10IncludeBigItems: e.target.checked })} />
            TOP 10 包括機票/住宿/大型交通
          </label>
        </div>
      </AccordionCard>

      <AccordionCard id="settings-trip-sharing" eyebrow="共享" title="旅程共享 👥" icon={<Users />}
        meta={<span className="pill">{sharingLabel(currentTrip)}</span>}>
        <TripSharing trip={currentTrip} state={state} setState={setState} busy={!!busy} refresh={onPull} push={onPush}
          api={cloudSyncAvailable && sharingSession ? {
            account: sharingSession.user.id, email: sharingSession.user.email || '',
            link: inviteLinkForToken,
            create: draft => createSupabaseTripInvite(sharingSession, currentTrip, draft),
            revoke: id => revokeSupabaseTripInvite(sharingSession, id),
            role: (id, role) => updateSupabaseTripMemberRole(sharingSession, currentTrip, id, role),
            remove: id => removeSupabaseTripMember(sharingSession, currentTrip, id),
            leave: async () => {
              await withTimeout(leaveSupabaseTrip(sharingSession, currentTrip));
              setState(prev => afterLeavingTrip(prev, currentTrip, DEFAULT_STATE.persons));
            },
          } : undefined} />
      </AccordionCard>

      <AccordionCard id="settings-trip-update" eyebrow="Trip Update AI" title="AI 行程更新" icon={<Sparkles />}>
        <p className="muted">目前 primary：{tripUpdateModelName}。貼入新旅程或補充行程 paragraph，AI 會先產生 preview；確認後先會更新本機 trip，同步時會建立/更新 Notion trip note。</p>
        <textarea
          rows={6}
          value={tripParagraph}
          onChange={(e) => setTripParagraph(e.target.value)}
          placeholder="例：下次 2026-07-10 至 2026-07-15 去首爾，第一晚住弘大..."
        />
        <div className="action-row wrap">
          <button
            className="primary"
            type="button"
            disabled={!tripParagraph.trim() || !!busy}
            onClick={() => run('分析行程', async () => {
              setTripDraft(null);
              const draft = await parseTripParagraph(tripParagraph, state);
              const hasSpots = draft?.trip?.itinerary?.some(day => day.spots?.length);
              if (!hasSpots) {
                throw new Error(draft?.warnings?.join(' | ') || '未能抽取日程景點，請檢查貼入嘅文字。');
              }
              setTripDraft(draft);
              return `已產生 preview：${draft.trip.name}`;
            })}
          >
            <Plane size={18} /> 用已選模型分析
          </button>
          {tripDraft && <button className="secondary" type="button" onClick={() => setTripDraft(null)}>清除 preview</button>}
        </div>
        {tripDraft && (
          <div className="trip-preview">
            <h3>{tripDraft.trip.name}</h3>
            <p className="muted">{tripDraft.summary}</p>
            <div className="mini-list">
              <span>{tripDraft.trip.startDate} → {tripDraft.trip.endDate}</span>
              <span>{tripDraft.trip.destinationSummary}</span>
              <span>{tripDraft.trip.itinerary.length} 日 · {tripDraft.trip.currencies.join(', ')}</span>
              {tripDraft.changes.map((change, index) => <span key={`${change}-${index}`}>{change}</span>)}
              {tripDraft.warnings.map((warning, index) => <span key={`${warning}-${index}`}>Warning: {warning}</span>)}
            </div>
            <div className="action-row wrap">
              <button className="primary" type="button" onClick={() => applyTripDraft(tripDraft)}>套用到 React</button>
              <button className="secondary" type="button" disabled={!!busy} onClick={() => {
                if (!requireNotionMirror('建立 Notion Trip')) return;
                void run('建立 Notion Trip', async () => {
                const synced = await pushTripPage(state, tripDraft.trip);
                applyTripDraft({ ...tripDraft, trip: synced });
                return `Notion trip note 已更新：${synced.name}`;
                });
              }}>套用並同步 Notion</button>
            </div>
          </div>
        )}
      </AccordionCard>

      <AccordionCard id="settings-itinerary-json" title="行程 JSON" meta={<span className="pill">{getItinerary(state).length} 日</span>}>
        <input ref={itineraryInput} hidden type="file" accept="application/json,.json" onChange={(e) => importItinerary(e.target.files?.[0])} />
        <div className="action-row wrap">
          <button className="secondary" type="button" onClick={() => downloadJson(`${state.tripName || 'trip'}-itinerary.json`, getItinerary(state))}><Download size={18} /> 匯出行程</button>
          <button className="secondary" type="button" onClick={() => itineraryInput.current?.click()}><Upload size={18} /> 匯入行程</button>
          <button className="danger" type="button" onClick={() => updateState({ customItinerary: null, itineraryOverrides: {}, tripDateRange: { start: ITINERARY[0].date, end: ITINERARY[ITINERARY.length - 1].date } })}><RotateCcw size={18} /> 還原預設</button>
        </div>
      </AccordionCard>

      <AccordionCard id="settings-people" title="旅伴 / 分帳比例" meta={<span className="pill">{persons.length} 人</span>}>
      {readOnlyParty && <p className="muted">只有旅程擁有人及管理員可以編輯旅伴和分帳比例。</p>}
      <fieldset disabled={readOnlyParty} style={{ minWidth: 0, border: 0, padding: 0, margin: 0 }}>
        {persons.map((p) => (
          <div className="person-edit" key={p.id}>
            <AvatarBadge person={p} />
            <input value={p.name} onChange={(e) => updatePerson(p.id, { name: e.target.value })} aria-label={`${p.name} name`} />
            <input type="color" value={p.color} onChange={(e) => updatePerson(p.id, { color: e.target.value })} aria-label={`${p.name} color`} />
            <input type="number" min={0} value={weights[p.id]} onChange={(e) => updateState({ shareRatios: { ...state.shareRatios, [p.id]: clampFinite(e.target.value, 1, 0, 1000) } })} aria-label={`${p.name} ratio`} />
            <button className="icon-btn" type="button" onClick={() => removePerson(p.id)} aria-label={`remove ${p.name}`}><Trash2 size={16} /></button>
          </div>
        ))}
        <div className="person-add">
          <input value={newPersonName} onChange={(e) => setNewPersonName(e.target.value)} placeholder="旅伴名字" />
          <button className="primary" type="button" onClick={addPerson}><Plus size={18} /> 新增</button>
        </div>
      </fieldset>
      <div className="mini-list">
        <span>比例總和：{ratioTotal} · Shared {tripPrefix}{moneyText(settlement.sharedTotal, settlement.currency)}</span>
        {settlement.transfers.map((t) => <span key={`${t.from.id}-${t.to.id}`}>{t.from.name} → {t.to.name} {tripPrefix}{moneyText(t.amount, settlement.currency)}</span>)}
        {settlement.problems.length > 0 && <span role="status">有 {settlement.problems.length} 項資料待核對，請到統計查看。暫不建議轉帳。</span>}
        {!settlement.problems.length && !settlement.transfers.length && <span>暫時唔需要互相轉帳</span>}
        {!settlement.problems.length && settlement.balances.map((b) => <span key={b.id}>{b.name}: 已付 shared {tripPrefix}{moneyText(b.paidShared, settlement.currency)} · 應付 {tripPrefix}{moneyText(b.shouldPayShared, settlement.currency)}</span>)}
        {settlement.crossPrivate.map((item) => <span key={item.id + '-' + item.payer.id}>私人代付：{item.payer.name} 幫 {item.beneficiary.name} 付 {tripPrefix}{moneyText(item.amount, settlement.currency)} · {item.store}</span>)}
      </div>
      <div className="action-row wrap">
        <button className="secondary" type="button" disabled={readOnlyParty} onClick={resetShareRatios}>重設為均分</button>
      </div>
      </AccordionCard>

      <AccordionCard id="settings-credentials" eyebrow="Server-side vault" title="Credentials & Connection" icon={<KeyRound />}>
        <p className="muted">個人 AI 憑證只會以加密封套儲存喺呢部裝置。Notion 連接由 Credential Broker 管理。</p>
        <label>Credential Broker URL
          <input value={isAllowedCredentialBrokerUrl(state.credentialBrokerUrl) ? state.credentialBrokerUrl || '' : ''} readOnly aria-readonly="true" />
        </label>
        <div className="credential-status-grid">
          <span className={`pill ${brokerReady || cloudSyncAvailable ? 'ok' : 'hot'}`}>
            <Server size={14} /> Session: {brokerReady ? 'active' : cloudSyncAvailable ? 'active (Supabase)' : 'missing'}
          </span>
          <span className={`pill ${notionMirrorReady ? 'ok' : 'hot'}`}>
            <Cloud size={14} /> Notion mirror: {notionMirrorReady ? 'scoped' : userScopedNotionDb ? 'needs connect' : 'needs own DB'}
          </span>
          {statusPill('notion')}
          {statusPill('kimi')}
          {statusPill('google')}
          {statusPill('weatherapi')}
        </div>
        {!brokerReady && !cloudSyncAvailable && (
          <div className="form-grid">
            <label>Broker password
              <input
                type="password"
                value={brokerPassword}
                onChange={(e) => setBrokerPassword(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void connectCredentialBroker(); }}
                autoComplete="current-password"
                placeholder="Enable AI / Notion mirror"
              />
            </label>
            <button className="primary" type="button" disabled={!!busy || !brokerPassword.trim()} onClick={() => void connectCredentialBroker()}>
              <ShieldCheck size={18} /> Connect Broker
            </button>
          </div>
        )}
        {!brokerReady && cloudSyncAvailable && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '12px 16px', background: 'rgba(52, 211, 153, 0.08)', border: '1px solid rgba(52, 211, 153, 0.25)', borderRadius: '12px', color: '#047857', fontSize: '13px', fontWeight: 700, marginTop: '16px', width: '100%' }}>
            <Sparkles size={16} className="spin-once" style={{ color: '#059669', flexShrink: 0 }} />
            <span>已登入 Supabase 帳號，AI 智能記帳已自動激活，免輸入解鎖密碼！🔓🤖</span>
          </div>
        )}
        <div className="action-row wrap">
          <button className="secondary" type="button" disabled={!!busy} onClick={refreshCredentialStatus}>
            Test all connections
          </button>
          <button className="secondary" type="button" disabled={!!busy} onClick={() => run('測試 Kimi', async () => testKimiConnection(state))}>
            Test Kimi
          </button>
          <button className="secondary" type="button" disabled={!!busy} onClick={() => run('測試 Google backup', async () => testGoogleBackupConnection(state))}>
            Test Google
          </button>
        </div>
        {import.meta.env.DEV && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) && (<div className="rotation-box">
          <div className="form-grid">
            <label>Provider
              <select value={rotationProvider} onChange={(e) => setRotationProvider(e.target.value as CredentialProvider)}>
                <option value="notion">Notion token</option>
                    <option value="weatherapi">WeatherAPI.com key</option>
              </select>
            </label>
            <label>Admin maintenance passphrase
              <input type="password" value={rotationAdmin} onChange={(e) => setRotationAdmin(e.target.value)} autoComplete="off" />
            </label>
          </div>
          <label>New credential
            <input type="password" value={rotationSecret} onChange={(e) => setRotationSecret(e.target.value)} autoComplete="off" placeholder="Only sent once to Credential Broker" />
          </label>
          {rotationProvider === 'notion' && (
            <label>Notion database ID（可選）
              <input value={rotationDb} onChange={(e) => setRotationDb(e.target.value)} />
            </label>
          )}
          <button className="primary" type="button" disabled={!!busy} onClick={rotateCredential}>
            <ShieldCheck size={18} /> Rotate safely
          </button>
        </div>)}
      </AccordionCard>

      <AccordionCard id="settings-ai-models" eyebrow="Model routing" title="AI 模型選擇" icon={<Sparkles />}>
        <form onSubmit={async event => {
          event.preventDefault();
          const form = event.currentTarget;
          const input = form.elements.namedItem('personalKey') as HTMLInputElement;
          const secret = input.value.trim(); input.value = '';
          const provider = (form.elements.namedItem('provider') as HTMLSelectElement).value as AiProvider;
          try {
            const session = await currentAiSession();
            if (!session || session.user.email !== userEmail) throw new Error('請先用 Google 登入。');
            await savePersonalKey(state,session.user.id,provider,secret); setStatus('已儲存本機加密封套。');
          } catch (error) { setStatus(redactedError(error)); }
        }}>
          <label>個人供應商<select name="provider"><option value="kimi">Kimi</option><option value="google">Google</option><option value="mimo">MiMo</option><option value="volcano">Volcano</option></select></label>
          <label>個人 API key<input name="personalKey" required type="password" autoComplete="off" maxLength={2048}/></label>
          <button type="submit" className="secondary">加密並儲存在呢部裝置</button>
        </form>
        <p className="muted">每項功能只會使用你揀嘅模型。如遇錯誤或超出限額，唔會改用其他供應商。</p>
        <div className="form-grid">
          <label>Scan model
            <select value={state.scanModel} onChange={(e) => updateState({ scanModel: e.target.value })}>
              {AI_MODELS.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}
            </select>
          </label>
          <label>Voice model
            <select value={state.voiceModel} onChange={(e) => updateState({ voiceModel: e.target.value })}>
              {AI_MODELS.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}
            </select>
          </label>
        </div>
        <label>Email model
          <select value={state.emailModel} onChange={(e) => updateState({ emailModel: e.target.value })}>
            {AI_MODELS.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}
          </select>
        </label>
        <label>Trip update model
          <select value={state.tripUpdateModel || DEFAULT_TRIP_UPDATE_MODEL_ID} onChange={(e) => updateState({ tripUpdateModel: e.target.value })}>
            {AI_MODELS.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}
          </select>
        </label>
        <label>Google backup model
          <input value={state.googleBackupModel || ''} onChange={(e) => updateState({ googleBackupModel: e.target.value })} />
        </label>
      </AccordionCard>

      <AccordionCard id="settings-notion" title="Notion Sync" icon={<Cloud />}>
        {cloudSyncAvailable && (
          <p className="muted">Public Supabase mode 只會 mirror 到你自己設定嘅 Notion database。未設定前，app 只同步 Supabase，唔會使用預設共享 Notion notebook。</p>
        )}
        {cloudSyncAvailable && (
          <div className="rotation-box">
            <div className="section-head">
              <h2>個人 Notion notebook</h2>
              <span className={`pill ${personalNotionStatus?.status === 'connected' ? 'ok' : 'hot'}`}>
                {personalNotionStatus?.status || 'not checked'}
              </span>
            </div>
            <p className="muted">呢度只綁定目前 Supabase 帳號。Connector secret 會直接送去 Credential Broker 加密保存，唔會寫入 browser、backup、Supabase row 或 GitHub。</p>
            <label>Personal Notion database ID
              <input value={personalNotionDb} onChange={(e) => setPersonalNotionDb(e.target.value)} placeholder="你自己 Notion database ID" />
            </label>
            <label>Personal Notion connector secret
              <input
                type="password"
                value={personalNotionToken}
                onChange={(e) => setPersonalNotionToken(e.target.value)}
                placeholder="貼上你自己 Notion connector secret"
                autoComplete="off"
              />
            </label>
            <div className="action-row wrap">
              <button className="secondary" type="button" disabled={!!busy} onClick={() => void refreshPersonalNotion()}>
                Check Personal Notion
              </button>
              <button className="primary" type="button" disabled={!!busy || !personalNotionToken.trim() || !personalNotionDb.trim()} onClick={() => void connectPersonalNotion()}>
                <ShieldCheck size={18} /> Connect Personal Notion
              </button>
              <button className="danger" type="button" disabled={!!busy || personalNotionStatus?.status !== 'connected'} onClick={() => void disconnectPersonalNotion()}>
                Disconnect
              </button>
            </div>
          </div>
        )}
        {cloudSyncAvailable ? (
          <label>Notion mirror database
            <input value={notionMirrorDbLabel} disabled readOnly />
          </label>
        ) : (
          <label>Database ID
            <input value={state.notionDb} onChange={(e) => updateState({ notionDb: e.target.value })} />
          </label>
        )}
        <label className="check-row">
          <input type="checkbox" checked={state.autoSync} onChange={(e) => updateState({ autoSync: e.target.checked })} />
          儲存 receipt 後自動同步
        </label>
        <div className="action-row wrap">
          <button
            className="secondary"
            type="button"
            disabled={notionActionDisabled}
            onClick={() => {
              if (!requireNotionMirror('診斷 Notion 資料庫')) return;
              void run('診斷 Notion 資料庫', async () => {
                const diag = await diagnoseNotionSchema(state);
                setSchemaDiag(diag);
                const unmapped = diag.filter((d) => !d.mapped);
                return `發現 ${diag.length} 個欄位，${unmapped.length} 個未映射`;
              });
            }}
          >
            診斷資料庫結構
          </button>
          <button
            className="secondary"
            type="button"
            disabled={notionActionDisabled}
            onClick={() => {
              if (!requireNotionMirror('檢查 Mapping')) return;
              void run('檢查 Mapping', async () => {
                const diag = await diagnoseReactReceiptMapping(state);
                setMappingDiag(diag);
                return `已掃描 ${diag.scanned} pages；候選 receipt ${diag.receiptCandidates}；skip ${diag.skipped}；issues ${diag.issues.length}`;
              });
            }}
          >
            檢查 Mapping
          </button>
        </div>
        {schemaDiag && (
          <div style={{ marginTop: 12, overflow: 'auto' }}>
            <table style={{ width: '100%', fontSize: 13, borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid #D9CFC2' }}>
                  <th style={{ textAlign: 'left', padding: '4px 8px' }}>Property</th>
                  <th style={{ textAlign: 'left', padding: '4px 8px' }}>Type</th>
                  <th style={{ textAlign: 'left', padding: '4px 8px' }}>Mapped</th>
                </tr>
              </thead>
              <tbody>
                {schemaDiag.map((d) => (
                  <tr key={d.name} style={{ borderBottom: '1px solid #E8DDD0' }}>
                    <td style={{ padding: '4px 8px' }}>{d.name}</td>
                    <td style={{ padding: '4px 8px' }}>{d.type}</td>
                    <td style={{ padding: '4px 8px' }}>
                      {d.mapped ? (
                        <span style={{ color: '#2D6E48' }}>✅ {d.mapped}</span>
                      ) : (
                        <span style={{ color: '#C23B5E' }}>❌ (not mapped)</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {mappingDiag && (
          <div style={{ marginTop: 12, overflow: 'auto' }}>
            <div className="action-row wrap" style={{ marginBottom: 10 }}>
              <span className="pill">Scanned {mappingDiag.scanned}</span>
              <span className="pill">Receipts {mappingDiag.receiptCandidates}</span>
              <span className="pill">Skipped {mappingDiag.skipped}</span>
              <span className={`pill ${mappingDiag.counts['conflicting-duplicate'] ? 'hot' : ''}`}>Conflicts {mappingDiag.counts['conflicting-duplicate']}</span>
              <span className="pill">Duplicate family {mappingDiag.counts['duplicate-family']}</span>
              <span className="pill">Meta fallback {mappingDiag.counts['meta-fallback']}</span>
            </div>
            <table style={{ width: '100%', fontSize: 13, borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid #D9CFC2' }}>
                  <th style={{ textAlign: 'left', padding: '4px 8px' }}>Page</th>
                  <th style={{ textAlign: 'left', padding: '4px 8px' }}>Kind</th>
                  <th style={{ textAlign: 'left', padding: '4px 8px' }}>Field</th>
                  <th style={{ textAlign: 'left', padding: '4px 8px' }}>Detail</th>
                </tr>
              </thead>
              <tbody>
                {mappingDiag.issues.slice(0, 40).map((issue, index) => (
                  <tr key={`${issue.pageId}-${issue.kind}-${issue.field}-${index}`} style={{ borderBottom: '1px solid #E8DDD0' }}>
                    <td style={{ padding: '4px 8px' }}>{issue.title}</td>
                    <td style={{ padding: '4px 8px' }}>{issue.kind}</td>
                    <td style={{ padding: '4px 8px' }}>{issue.field}</td>
                    <td style={{ padding: '4px 8px' }}>{issue.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {mappingDiag.issues.length > 40 && <p className="muted" style={{ marginTop: 8 }}>只顯示首 40 項 issue。</p>}
          </div>
        )}
        <div className="action-row wrap">
          <button className="secondary" type="button" disabled={!!busy} onClick={saveLocalSettingsNow}>Save Local Settings</button>
          <button className="secondary" type="button" disabled={notionActionDisabled} onClick={() => {
            if (!requireNotionMirror('測試 Notion')) return;
            void run('測試 Notion', async () => `連線正常：${await testNotion(state)}`);
          }}>測試</button>
          <StatefulActionButton className="secondary" type="button" disabled={!!busy} onClick={() => {
            if (!requireBroker('Pull', true)) return;
            void run('Pull', async () => {
            await onPull?.();
            return '已透過 Sync Engine 拉取雲端資料';
            });
          }}><Download size={18} /> {publicSupabaseOnly ? 'Pull Supabase' : 'Pull'}</StatefulActionButton>
          <StatefulActionButton className="primary" type="button" disabled={!!busy} onClick={() => {
            if (!requireBroker('Push', true)) return;
            void run('Push', async () => {
              await onPush?.();
              return '已透過 Sync Engine 推送 pending queue';
            });
          }}>
            <Upload size={18} /> {publicSupabaseOnly ? 'Push Supabase' : 'Push All'}
          </StatefulActionButton>
          <button className="secondary" type="button" disabled={!!busy} onClick={() => {
            saveLocalSettingsNow();
            if (!requireBroker('Save & Push Settings', true)) return;
            void run('Save & Push Settings', async () => {
            if (onPushSettings) await onPushSettings();
            else await pushSettingsMeta(state);
            return '已推送 non-secret settings meta';
            });
          }}>{publicSupabaseOnly ? 'Save & Push Supabase Settings' : 'Save & Push Settings'}</button>
          <button className="secondary" type="button" disabled={notionActionDisabled} onClick={() => {
            if (!requireNotionMirror('Schema migrate')) return;
            void run('Schema', async () => migrateNotionSchema(state));
          }}>美化 Schema</button>
        </div>
      </AccordionCard>

      <AccordionCard id="settings-email" title="Email / Shortcut" icon={<Copy />}>
        <p className="muted">
          {cloudSyncAvailable
            ? 'Public Supabase mode 不使用共享 Gmail inbox。請喺 Scan 貼上 email 文字或截圖；如已連接個人 Notion，可拉取你自己 notebook 入面嘅待確認紀錄。'
            : 'Forward email 去 ftjdfr+expense@gmail.com；或者用 Shortcut URL 將文字送入同一流程。'}
        </p>
        <div className="action-row wrap">
          <button className="secondary" type="button" disabled={!!busy} onClick={() => void pullPendingEmail()}><Download size={18} /> Pull pending email</button>
          {!cloudSyncAvailable && (
            <>
              <button className="secondary" type="button" onClick={copyShortcutUrl}><Copy size={18} /> 複製 Shortcut URL</button>
              <button className="secondary" type="button" onClick={() => copyPublicShortcutText('ftjdfr+expense@gmail.com', '已複製 Gmail 地址')}><Copy size={18} /> 複製 Gmail</button>
            </>
          )}
        </div>
      </AccordionCard>

      {cloudSyncAvailable && updatePassword && (
        <AccordionCard id="settings-supabase-account" eyebrow="Supabase Auth" title="雲端帳號與密碼設定 🔐" icon={<KeyRound />}>
          <p className="muted">
            你可以為目前嘅帳號設定或修改密碼。設定密碼後，你喺其他裝置登入時，除咗用 Email 連結之外，亦可以直接輸入 Email 同密碼登入！
          </p>
          <GlassCard className="settings-account-card">
            <div className="settings-account-copy">
              <span className="eyebrow">目前帳號</span>
              <strong>{userEmail || 'Supabase 帳號'}</strong>
              <small>帳號操作集中喺 Settings，避免主畫面右上角阻住 app 操作。</small>
            </div>
            <div className="action-row wrap">
              {onSignOut && (
                <button className="secondary" type="button" disabled={!!busy} onClick={() => void handleSupabaseSignOut()} aria-label="登出 Supabase">
                  <LogOut size={18} /> 登出
                </button>
              )}
            </div>
          </GlassCard>
          <PasswordUpdate update={updatePassword} busy={!!busy} setBusy={setBusy} icons={{ Eye: ShowPassword, EyeOff: HidePassword }} />
          {onExit && <AccountActions state={state} email={userEmail || null} busy={!!busy} onExit={onExit}
            deviceIcon={<Trash2 size={18} />} accountIcon={<UserMinus size={18} />} />}
        </AccordionCard>
      )}

      <AccordionCard id="settings-data" title="資料管理 / Security" icon={<ShieldCheck />}>
        <input ref={backupInput} hidden type="file" accept="application/json,.json" onChange={(e) => importBackup(e.target.files?.[0])} />
        <div className="action-row wrap">
          <button className="secondary" type="button" onClick={() => exportCsv(state)}><Download size={18} /> 匯出 CSV（目前旅程）</button>
          <button className="secondary" type="button" onClick={exportBackup}><Download size={18} /> 匯出 Backup JSON（目前旅程）</button>
          <button className="secondary" type="button" onClick={() => backupInput.current?.click()}><Upload size={18} /> 匯入 Backup JSON</button>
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
        <div className="action-row wrap">
          <button className="danger" type="button" onClick={() => { clearCredentialSession(); updateState({ credentialSession: '', credentialSessionExpiresAt: 0 }); }}><KeyRound size={18} /> 清除 broker session</button>
          <button className="danger" type="button" disabled={!!busy} onClick={async () => {
          setBusy('清除裝置信任');
          const cleared = await clearTrust([
            () => clearDeviceTrust(true), () => clearTrustedDevice(true), () => clearCredentialSession(true),
          ]);
          updateState({ credentialSession: '', credentialSessionExpiresAt: 0 });
          setStatus(cleared ? '已清除此裝置信任，下次開 app 會重新鎖定。' : '未能確認清除裝置信任。請重試，完成前唔好交畀其他人使用。');
          setBusy('');
        }}><ShieldCheck size={18} /> 清除裝置信任</button>
          <button className="danger" type="button" disabled={!!busy} onClick={async () => {
            if (!window.confirm('確定清除 React 本地紀錄？')) return;
            setBusy('清除資料');
            try {
              await onReset();
              setStatus('已清除 React 本地紀錄、broker session、裝置信任同快取。');
            } catch (error) {
              setStatus(`清除失敗：${redactedError(error)}`);
            } finally {
              setBusy('');
            }
          }}><RotateCcw size={18} /> 清除本地資料</button>
        </div>
        <div className="settings-backup-safety" aria-label="Backup safety scope">
          <span><ShieldCheck size={15} /> CSV / Backup JSON 只包含目前旅程，不會匯出其他旅程紀錄。</span>
          <span><KeyRound size={15} /> Backup 不包含 API key、Notion token、broker session 或解鎖 secret。</span>
          <span><AlertTriangle size={15} /> 匯入 Backup 時會丟棄外部 cloud IDs、sync queue、舊 Trip links 同 credential 欄位。</span>
        </div>
        <div className="mini-list">
          <span onClick={handleVersionClick} style={{ cursor: 'pointer', userSelect: 'none' }}>
            Build: {buildLabel} {clickCount > 0 ? `(${clickCount}/5)` : ''} {showStressPanel ? '🔓' : '🔒'}
          </span>
        </div>
      </AccordionCard>

      {showStressPanel && (
        <AccordionCard id="settings-stress-test" eyebrow="Stress Test Portal" title="極限壓力與故障測試面板 🚀" icon={<Sparkles />}>
          <p className="muted">呢度係專為 Boss 設計嘅 Premium 測試中心！你可以一鍵模擬高達 1,000 筆數據、網絡延遲、API 斷網故障以及 Tab 內存洩漏測試！</p>
          
          <div className="action-row wrap" style={{ marginBottom: '1rem' }}>
            <button className="primary" type="button" disabled={!!busy} onClick={handleMassInject}>
              瞬間導入 1,000 筆名古屋消費 📊
            </button>
            <button className="secondary" type="button" disabled={!!busy} onClick={handleTabSwitchTest}>
              高頻 Tab 切換洩漏監測 🔄
            </button>
            <button className="danger" type="button" onClick={() => {
              if (window.confirm('確定清除所有壓力測試導入的模擬數據？')) {
                setState(prev => ({
                  ...prev,
                  receipts: prev.receipts.filter(r => r.source !== 'mock_stress_test')
                }));
                setStatus('🧹 已成功清空所有壓力測試數據！');
              }
            }}>
              清空壓力測試數據 🧹
            </button>
          </div>

          <div className="stack" style={{ gap: '0.8rem', padding: '10px 0' }}>
            <label className="check-row" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}>
              <input type="checkbox" checked={stressLatency} onChange={(e) => toggleStressLatency(e.target.checked)} />
              <span>模擬 Notion 同步 5 秒網絡延遲 ⏳</span>
            </label>
            <label className="check-row" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}>
              <input type="checkbox" checked={stressFault} onChange={(e) => toggleStressFault(e.target.checked)} />
              <span style={{ color: stressFault ? '#CC2929' : 'inherit' }}>
                模擬 Notion 同步 500 伺服器故障 (Sync 容災測試) ⚠️
              </span>
            </label>
          </div>

          <div className="mini-list" style={{ marginTop: '0.5rem' }}>
            <span>數據規模：當前 receipts 共 {state.receipts.length} 筆 (其中 mock 數據 {state.receipts.filter(r => r.source === 'mock_stress_test').length} 筆)。</span>
            <span>網絡狀態代理：{stressLatency ? '延遲 (5s) ⏳' : '正常 ⚡'} · {stressFault ? '伺服器故障模擬中 (500) ⚠️' : '連線正常 ✅'}</span>
          </div>
        </AccordionCard>
      )}

      {status && <Toast tone={/失敗|未連線|暫停|請輸入/.test(status) ? 'warning' : 'success'}>{status}</Toast>}
      </div>
    </section>
  );
}
