import { Calculator, Camera, Check, ImageIcon, LoaderCircle, Mail, Mic, PenLine, RefreshCw, Repeat2, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, useId, type ChangeEvent, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { StatefulActionButton, Toast } from '../components/ui';
import { JourneyCover } from '../components/journey/JourneyCover';
import { GoogleReceiptOcr } from '../components/GoogleReceiptOcr';
import { RateReference } from '../components/RateReference';
import { CalculatorButton } from '../components/AmountCalculator';
import { CurrencyCalculator, RateModeSwitch } from '../components/CurrencyTools';
import { automaticNotice } from '../lib/modelPolicy';
import { isQuotaOrRateLimitError, parseTextWithAi, scanReceiptImage } from '../lib/ai';
import { convertAmount, convertReference, pairSnapshot, parseReferenceAmount, currencyPrefix, fetchLiveCurrencySnapshot, formatReceiptAmount, loadCurrencySnapshot, usableSnapshot, SUPPORTED_CURRENCIES, type CurrencySnapshot } from '../lib/currency';
import { categoryById, displayStore, getItinerary, getPersons, receiptCurrencyForDate, getReceiptTripAmount, getResolvedTripCurrency, isPendingReceipt, receiptTimeZone } from '../lib/domain';
import { useTripDay } from '../../../contracts/ui/useTripDay';
import { isExpenseReceipt, isRepayment } from '../../../contracts/settlement';
import { accountingRate, formatRate, pairLabel, settingsFixedRate } from '../lib/rateMode';
import { redactedError } from '../lib/credentialBroker';
import type { AppState, Receipt } from '../lib/types';
import { useModalOpenClass } from '../lib/useModalOpenClass';
import { activeTrip, scopedReceiptsForTrip } from '../domain/trip/normalize';
import type { SettingsUpdate } from '../lib/useAppState';
import { currencyDigits } from '../../../contracts/ledger-money';
import { CATEGORIES, PAYMENTS } from '../lib/constants';
import { opaqueId } from '../../../contracts/trip-draft';
import { ReviewBatch, QuickLines } from '../../../contracts/ui/ReviewBatch';
import { useReceiptCapture } from '../../../contracts/ui/useReceiptCapture';
import type { ReviewRow } from '../../../contracts/receipt-batch';
import '../styles/scan.css';

type ScanMode = 'scan' | 'voice' | 'email';

const CAMERA_INPUT_ID = 'scan-camera-input';
const GALLERY_INPUT_ID = 'scan-gallery-input';
const EMAIL_IMAGE_INPUT_ID = 'scan-email-image-input';
const DAY_MS = 86_400_000;
const STAMP_LIMIT = 9;
const VOICE_EXAMPLES = ['Lawson 買三文治 420 yen', '名古屋城門票 1000 yen', '鰻魚飯三吃 4800 yen', '地鐵 Suica 增值 2000 yen'];

function ymdMs(ymd: string | undefined): number {
  return ymd && /^\d{4}-\d{2}-\d{2}$/.test(ymd) ? Date.parse(`${ymd}T00:00:00Z`) : Number.NaN;
}

// Where today sits in the trip: "第 3 日 / 6", "出發前 4 日" or "旅程已完".
function tripDayLabel(today: string, start?: string, end?: string): string {
  const t = ymdMs(today);
  const s = ymdMs(start);
  const e = ymdMs(end);
  if (!Number.isFinite(t) || !Number.isFinite(s)) return '';
  if (t < s) return `出發前 ${Math.round((s - t) / DAY_MS)} 日`;
  if (Number.isFinite(e) && t > e) return '旅程已完';
  const day = Math.round((t - s) / DAY_MS) + 1;
  return Number.isFinite(e) ? `第 ${day} 日 / ${Math.round((e - s) / DAY_MS) + 1}` : `第 ${day} 日`;
}

// Stamp shape + ink follow the spend type: round for eating/shopping, ticket-square for getting
// around, oval for stays and admissions — so the page reads at a glance.
function stampKind(category?: string): 'round' | 'ticket' | 'oval' {
  if (category === 'transport' || category === 'flight') return 'ticket';
  if (category === 'lodging' || category === 'ticket' || category === 'localtour') return 'oval';
  return 'round';
}

// A stable small tilt per receipt so stamps look hand-pressed but never jump between renders.
function stampTilt(id: string): number {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) hash = (hash * 31 + id.charCodeAt(i)) | 0;
  return (Math.abs(hash) % 13) - 6;
}

export function Scan({
  updateState,
  onManual,
  onDraft,
  onOpen,
  covered,
  writable,
  processing,
  isCurrentTrip,
  status,
  setStatus,
  onImport,
  onPull,
  cloudSyncAvailable = false,
  cloudAccountId = '',
  state,
  onBusyChange,
  batch,
  setBatch,
}: {
  updateState: (change: SettingsUpdate) => void;
  onManual: (calculate?: boolean) => void;
  onDraft: (receipt: Receipt) => void;
  onImport: (receipts: Receipt[]) => boolean;
  onOpen: (receipt: Receipt) => void;
  covered: boolean;
  writable: boolean;
  processing: boolean;
  isCurrentTrip: (id?: string) => boolean;
  status: string;
  setStatus: (message: string) => void;
  onPull?: () => Promise<void>;
  cloudSyncAvailable?: boolean;
  cloudAccountId?: string;
  state: AppState;
  onBusyChange?: (busy: string) => void;
  batch: ReviewRow<Receipt>[];
  setBatch: React.Dispatch<React.SetStateAction<ReviewRow<Receipt>[]>>;
}) {
  const cameraRef = useRef<HTMLInputElement | null>(null);
  const galleryRef = useRef<HTMLInputElement | null>(null);
  const emailImageRef = useRef<HTMLInputElement | null>(null);
  const speechRef = useRef<any>(null);
  const [isListening, setIsListening] = useState(false);
  const mountedRef = useRef(true);
  const [busy, setBusy] = useState('');
  const setBusyWithGlobal = useCallback((val: string) => {
    setBusy(val);
    onBusyChange?.(val);
  }, [onBusyChange]);

  const [voiceText, setVoiceText] = useState('');
  const [emailText, setEmailText] = useState('');

  const [mode, setMode] = useState<ScanMode>('scan');
  const modePanelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (mode === 'scan') return;
    const frame = requestAnimationFrame(() => {
      modePanelRef.current?.querySelector('textarea')?.focus({ preventScroll: true });
      modePanelRef.current?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    });
    return () => cancelAnimationFrame(frame);
  }, [mode]);
  const [fxOpen, setFxOpen] = useState(false);
  const [calcOpen, setCalcOpen] = useState(false);
  const occupied = !writable || processing || !!busy || batch.length > 0;
  const [lastDraft, setLastDraft] = useState<Receipt | null>(null);
  const trip = activeTrip(state);
  // A chosen accounting currency outranks a guess based on place names.
  const tripCurrency = getResolvedTripCurrency(state, trip);
  const referenceCodes = [...new Set([tripCurrency, ...SUPPORTED_CURRENCIES])];
  const [from, setFrom] = useState(tripCurrency);
  const [to, setTo] = useState('HKD');
  const [amount, setAmount] = useState('1000');
  const [fx, setFx] = useState<CurrencySnapshot | null>(() => loadCurrencySnapshot());
  const fxRequestRef = useRef(0);
  const [fxError, setFxError] = useState('');
  const [fxRefreshing, setFxRefreshing] = useState(false);
  const fxAmountErrorId = useId();
  const stateRef = useRef(state);
  stateRef.current = state;
  const mountedAtRef = useRef(Date.now());
  useEffect(() => {
    setFrom(tripCurrency);
  }, [tripCurrency]);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (speechRef.current) {
        try {
          speechRef.current.abort();
        } catch {}
      }
      speechRef.current = null;
    };
  }, []);

  useModalOpenClass(fxOpen);

  const rawFxAmount = amount.trim();
  const fxAmount = parseReferenceAmount(rawFxAmount);
  const fxAmountInvalid = rawFxAmount !== '' && !Number.isFinite(fxAmount);
  const pair = pairSnapshot(state, fx, from, to);
  const converted = convertReference(fxAmount, from, to, state, pair);
  const fxFixed = state.rateMode === 'fixed';
  // A live confirmation writes a new snapshot; do not keep converting with the sheet's older cache.
  useEffect(() => {
    if (state.rateMode !== 'fixed') setFx(loadCurrencySnapshot());
  }, [state.rateMode, state.rateTable]);

  useEffect(() => {
    fxRequestRef.current += 1;
    setFxRefreshing(false);
    setFxError('');
    if (!fxOpen || stateRef.current.rateMode === 'fixed') return;
    const cached = usableSnapshot(loadCurrencySnapshot());
    if (cached && cached.rates[tripCurrency]) { setFx(cached); return; }
    void handleFxRefresh();
  }, [fxOpen, state.activeTripId, tripCurrency, state.rateMode]);

  const openDraft = useCallback((receipt: Receipt) => {
    if (mountedRef.current) setLastDraft(receipt);
    onDraft(receipt);
  }, [onDraft]);
  const itinerary = useMemo(() => getItinerary(state), [state]);
  const today = useTripDay(receiptTimeZone(state, itinerary));
  const entryCurrency = receiptCurrencyForDate(state, today, itinerary);
  const ledgerCurrency = tripCurrency;
  const ledgerPrefix = currencyPrefix(ledgerCurrency);
  const todayStamps = useMemo(() => scopedReceiptsForTrip(state, trip)
    .filter((receipt) => receipt.date === today)
    .sort((a, b) => String(b.time || '').localeCompare(String(a.time || '')) || (b.createdAt || 0) - (a.createdAt || 0)),
  [state, trip, today]);
  const todayTotal = useMemo(
    () => todayStamps.filter(isExpenseReceipt).reduce((sum, receipt) => sum + getReceiptTripAmount(receipt, state, ledgerCurrency), 0),
    [todayStamps, state, ledgerCurrency],
  );
  const dayLabel = tripDayLabel(today, trip.startDate, trip.endDate);
  const rate = accountingRate(state, tripCurrency);
  const locked = settingsFixedRate(state, tripCurrency) != null;
  const toggleMode = (next: ScanMode) => setMode((current) => (current === next ? 'scan' : next));

  const people = useMemo(() => getPersons(state), [state]);
  const primary = (day: string) => receiptCurrencyForDate(state, day, itinerary);
  const { handleImage, handleEmailImages, handleText, lastScanFile, reading } = useReceiptCapture<Receipt>({
    tripId: trip.id, primary, personId: people[0]?.id || '', occupied, current: isCurrentTrip,
    busy: setBusyWithGlobal, notify: setStatus, draft: openDraft, review: setBatch,
    scan: (file, preview) => scanReceiptImage(file, state, preview, isCurrentTrip),
    parse: (text, source) => parseTextWithAi(text, state, source, isCurrentTrip),
    blank: () => ({
      id: 'manual_' + opaqueId(), tripId: trip.id, tripLinkSource: 'explicit', store: '', date: '', total: 0,
      category: 'other', payment: '', splitMode: 'shared', personId: people[0]?.id || '', createdAt: Date.now(),
    }),
    quota: isQuotaOrRateLimitError, message: redactedError,
  });
  function reopenDraft() {
    if (!lastDraft) return;
    const saved = state.receipts.find(r => r.id === lastDraft.id && r.tripId === trip.id);
    if (saved) onOpen(saved);
    else openDraft(lastDraft);
  }

  const handleCameraChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (file) void handleImage(file);
  }, [handleImage]);

  const handleGalleryChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files || []);
    event.currentTarget.value = '';
    if (files.length > 1) void handleEmailImages(files, true);
    else if (files.length) void handleImage(files[0]);
  }, [handleImage, handleEmailImages]);

  // Preserve native picker activation. Each change handler already resets the
  // input value, so selecting the same photo never needs a delayed remount.
  function triggerCamera() {
    setMode('scan');
    cameraRef.current?.click();
  }

  function triggerGallery() {
    setMode('scan');
    galleryRef.current?.click();
  }

  async function handleVoiceParse() {
    await handleText('voice', voiceText, () => setVoiceText(value => value === voiceText ? '' : value));
  }

  async function startSpeech() {
    if (occupied || isListening || !isCurrentTrip()) return;
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setStatus('暫不支援語音輸入，請貼上文字。');
      return;
    }
    if (speechRef.current) {
      try {
        speechRef.current.abort();
      } catch {}
    }
    const rec = new SpeechRecognition();
    rec.lang = 'yue-Hant-HK';
    rec.continuous = false;
    rec.interimResults = false;
    rec.onresult = (event: any) => {
      if (!mountedRef.current) return;
      if (speechRef.current === rec && isCurrentTrip()) {
        const text = event.results?.[0]?.[0]?.transcript;
        if (text) setVoiceText(value => [value.trim(), text].filter(Boolean).join('，'));
      }
    };
    rec.onerror = (event: any) => {
      if (!mountedRef.current) return;
      setIsListening(false);
      setStatus(`語音失敗：${event.error || 'unknown'}`);
    };
    rec.onend = () => {
      if (speechRef.current === rec) speechRef.current = null;
      if (mountedRef.current) setIsListening(false);
    };
    speechRef.current = rec;
    try {
      rec.start();
      setIsListening(true);
    } catch {
      speechRef.current = null;
      setIsListening(false);
      setStatus('無法啟動語音，請檢查咪高峰權限或直接輸入。');
    }
  }

  async function handleEmailParse() {
    await handleText('email', emailText, () => setEmailText(value => value === emailText ? '' : value));
  }

  const handleEmailImagesChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    const files = event.currentTarget.files ? Array.from(event.currentTarget.files) : [];
    event.currentTarget.value = '';
    if (files.length) void handleEmailImages(files);
  }, [handleEmailImages]);

  async function handlePullPending() {
    if (!navigator.onLine) {
      setStatus('離線模式，無法拉取雲端資料。');
      return;
    }
    setBusy('cloud');
    setStatus('從雲端拉取最新資料…');
    try {
      await onPull?.();
      if (!mountedRef.current) return;
      setStatus('已從雲端更新。');
    } catch (error) {
      if (!mountedRef.current) return;
      setStatus(`雲端同步失敗：${redactedError(error)}`);
    } finally {
      if (mountedRef.current) setBusy('');
    }
  }

  async function handleFxRefresh() {
    if (stateRef.current.rateMode === 'fixed') return;
    const request = ++fxRequestRef.current;
    const tripId = stateRef.current.activeTripId;
    const isCurrent = () => mountedRef.current && request === fxRequestRef.current
      && stateRef.current.activeTripId === tripId && stateRef.current.rateMode !== 'fixed';
    setFxRefreshing(true);
    setFxError('');
    try {
      const snapshot = await fetchLiveCurrencySnapshot();
      if (!isCurrent()) return;
      setFx(snapshot);
      if (!pairSnapshot(stateRef.current, snapshot, from, to)) {
        setFxError('暫未有完整貨幣報價，保留原有記帳設定。');
        return;
      }
      setStatus('已更新參考匯率，記帳匯率不變。');
    } catch (error) {
      if (isCurrent()) setFxError(`未能更新參考匯率：${redactedError(error)} 保留原有記帳設定。`);
    } finally {
      if (isCurrent()) setFxRefreshing(false);
    }
  }

  const fxContainerRef = useRef<HTMLDivElement>(null);
  const fxPrevFocusRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!fxOpen) return;
    fxPrevFocusRef.current = document.activeElement as HTMLElement;
    fxContainerRef.current?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); setFxOpen(false); }
      if (e.key === 'Tab' && fxContainerRef.current) {
        const focusable = [...fxContainerRef.current.querySelectorAll<HTMLElement>('button:not(:disabled), summary, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
          .filter((element) => element.getClientRects().length > 0
            && (element.tagName === 'SUMMARY' || !element.closest('details:not([open])')));
        if (!focusable.length) return;
        const first = focusable[0]; const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => { document.removeEventListener('keydown', handleKeyDown); fxPrevFocusRef.current?.focus?.(); };
  }, [fxOpen]);

  return (
    <section className="scan-page w-full min-h-screen px-4 pb-28 pt-5">
      <input disabled={occupied} id={CAMERA_INPUT_ID} ref={cameraRef} className="visually-hidden-file" type="file" accept="image/*" capture="environment" onChange={handleCameraChange} />
      <input disabled={occupied} id={GALLERY_INPUT_ID} ref={galleryRef} className="visually-hidden-file" type="file" accept="image/*" multiple onChange={handleGalleryChange} />
      <input disabled={occupied} id={EMAIL_IMAGE_INPUT_ID} ref={emailImageRef} className="visually-hidden-file" type="file" accept="image/*" multiple onChange={handleEmailImagesChange} />

      <div className="scan-layout">
        <div className="scan-desk">
          <header className="scan-visa">
            <div className="scan-visa-row">
              <h2>{trip.name || state.tripName || '目前旅程'}</h2>
              <button type="button" className="scan-rate" aria-label="匯率 Exchange Rate" onClick={() => setFxOpen(true)}>
                <small>1 HKD</small>
                <strong>{tripCurrency === 'HKD' ? 'HKD' : `${formatRate(rate)} ${tripCurrency}`}</strong>
                <span>匯率</span>
              </button>
            </div>
            <p className="scan-visa-trip">
              {trip.startDate && <span>{trip.startDate.slice(5).replace('-', '/')} – {(trip.endDate || '').slice(5).replace('-', '/')}</span>}
              {dayLabel && <b>{dayLabel}</b>}
            </p>
          </header>

          <div className="planner-capture-panel"><div className="planner-panel-heading"><div><Camera size={18} /><h3>收據掃描</h3></div><span>相片交畀 AI · 你嚟確認</span></div>
          {automaticNotice(state.scanModel, true) && <p className="rb-privacy">{automaticNotice(state.scanModel, true)}</p>}
          <JourneyCover trip={trip} className="planner-scan-cover" />
          <div className="scan-press" aria-live="polite">
            {reading ? (
              <div className="scan-reading" role="status">
                <span className="scan-reading-photo">
                  {reading.preview ? <img src={reading.preview} alt="" /> : <Camera size={24} aria-hidden="true" />}
                </span>
                <ol className="scan-reading-steps">
                  <li className={reading.phase === 'prepare' ? 'is-active' : 'is-done'}>
                    {reading.phase === 'prepare' ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <Check size={16} aria-hidden="true" />}
                    整理相片
                  </li>
                  <li className={reading.phase === 'read' ? 'is-active' : ''}>
                    {reading.phase === 'read' ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <span className="scan-step-dot" aria-hidden="true" />}
                    AI 讀緊店名、金額、日期
                  </li>
                  <li>
                    <span className="scan-step-dot" aria-hidden="true" />
                    打開確認表
                  </li>
                </ol>
              </div>
            ) : (
              <button type="button" className="scan-stamp-shutter" aria-label="相機：掃描收據" disabled={occupied} onClick={triggerCamera}>
                <span className="scan-stamp-face">
                  <Camera size={30} aria-hidden="true" />
                  <strong>掃描收據</strong>
                  <small className="scan-ai-flag">AI</small>
                </span>
              </button>
            )}
          </div>

          </div>
          <nav className="scan-routes" aria-label="其他記帳方式">
            <button type="button" className="scan-route" aria-label="相簿" disabled={occupied} onClick={triggerGallery}>
              <i className="scan-route-ring" aria-hidden="true"><ImageIcon size={22} /></i>
              <span>相簿</span><small>可多選・每相一張單</small>
            </button>
            <button type="button" className="scan-route" aria-label="語音" disabled={!writable} aria-pressed={mode === 'voice'} onClick={() => toggleMode('voice')}>
              <i className="scan-route-ring" aria-hidden="true"><Mic size={22} /></i>
              <span>語音</span><small>講低剛才消費</small>
            </button>
            <button type="button" className="scan-route" aria-label="Email" disabled={!writable} aria-pressed={mode === 'email'} onClick={() => toggleMode('email')}>
              <i className="scan-route-ring" aria-hidden="true"><Mail size={22} /></i>
              <span>Email</span><small>預訂及截圖</small>
            </button>
            <button type="button" className="scan-route" aria-label="手動" disabled={!writable} onClick={() => onManual()}>
              <i className="scan-route-ring" aria-hidden="true"><PenLine size={22} /></i>
              <span>手動</span><small>自行填寫紀錄</small>
            </button>
          </nav>

          {batch.length > 0 && <ReviewBatch<Receipt> rows={batch} stored={state.receipts} trip={trip}
            currencies={SUPPORTED_CURRENCIES} people={people} categories={CATEGORIES} payments={PAYMENTS}
            change={setBatch} save={onImport} status={status} notice={setStatus}
            covered={covered || fxOpen || calcOpen}
            calculator={(currency, input, apply) => <CalculatorButton label="批次金額"
              currency={currency} exchange={{ state }} initial={input} onApply={apply} />}
          />}
          <div className="scan-calculators">
            {writable && import.meta.env.VITE_GOOGLE_RECEIPT_OCR === '1' && (
              <GoogleReceiptOcr key={trip.id} state={state} tripId={trip.id} accountId={cloudAccountId} onDraft={openDraft} />
            )}
            <button type="button" className="scan-calc-launch" aria-haspopup="dialog" onClick={() => setCalcOpen(true)}>
              <strong><Repeat2 size={19} aria-hidden="true" />貨幣計數機</strong>
              <small>{tripCurrency === 'HKD' ? '港幣計算' : `${tripCurrency} · ${locked ? '固定' : '參考'} ${formatRate(rate)}`}</small>
            </button>
            {writable && (
              <button type="button" className="scan-amount-launch" aria-label="金額計數機" aria-haspopup="dialog" onClick={() => onManual(true)}>
                <strong><Calculator size={19} aria-hidden="true" />金額計數機</strong>
                <small>{entryCurrency} · 記帳</small>
              </button>
            )}
          </div>

          {writable ? <QuickLines day={today} primary={primary} personId={people[0]?.id || ''} tripId={trip.id}
            disabled={occupied} onReview={rows => {
              if (isCurrentTrip()) { setStatus(''); setBatch(rows); }
            }} /> : <p className="rb-privacy" role="status">呢個旅程只供檢視，唔可以新增開支或傳送收據。</p>}

          {mode === 'voice' && (
            <div ref={modePanelRef} className="scan-sheet" role="region" aria-label="語音記帳">
              <p className="muted">語音由裝置或瀏覽器服務處理。按「解析」會將文字交畀所選 AI。{automaticNotice(state.voiceModel)}</p>
              <div className="scan-sheet-actions">
                <button className="secondary" type="button" onClick={startSpeech} disabled={isListening || occupied}>
                  <Mic size={18} className={isListening ? 'scan-listening' : ''} aria-hidden="true" /> {isListening ? '聆聽中…' : '開始聽'}
                </button>
                <StatefulActionButton className="primary" type="button" disabled={!voiceText.trim() || occupied || isListening} onClick={handleVoiceParse}>解析</StatefulActionButton>
              </div>
              <textarea value={voiceText} onChange={(e) => setVoiceText(e.target.value)} rows={3} aria-label="語音文字" placeholder="例：全家飯糰 580 日圓，Suica 付款" />
              <div className="scan-examples">
                {VOICE_EXAMPLES.map((phrase) => (
                  <button key={phrase} type="button" onClick={() => setVoiceText(phrase)}>{phrase}</button>
                ))}
              </div>
            </div>
          )}

          {mode === 'email' && (
            <div ref={modePanelRef} className="scan-sheet" role="region" aria-label="Email 記帳">
              <div className="scan-sheet-actions">
                <button className="secondary" type="button" disabled={occupied} onClick={handlePullPending}>
                  <RefreshCw size={18} className={busy === 'notion' || busy === 'cloud' ? 'spin' : ''} aria-hidden="true" /> 即時同步
                </button>
              </div>
              <p className="muted">不讀取共享信箱。解析時會將文字或截圖交畀所選 AI，請先刪去唔需要嘅個人資料。{automaticNotice(state.emailModel)}{automaticNotice(state.scanModel, true)}</p>
              <textarea value={emailText} onChange={(e) => setEmailText(e.target.value)} rows={4} aria-label="Email 文字" placeholder="貼上預訂確認信" />
              <div className="scan-sheet-actions">
                <StatefulActionButton className="primary" type="button" disabled={!emailText.trim() || occupied} onClick={handleEmailParse}>
                  解析文字
                </StatefulActionButton>
                <button className="secondary" type="button" disabled={occupied} onClick={() => emailImageRef.current?.click()}>
                  揀 email 截圖
                </button>
              </div>
            </div>
          )}

          {(lastScanFile || lastDraft) && (
            <div className="scan-last">
              <span>上次掃描：{lastScanFile ? lastScanFile.name : '未有'} · 上次草稿：{lastDraft ? displayStore(lastDraft) || '未命名' : '未有'}</span>
              <button type="button" disabled={!lastScanFile || occupied} onClick={() => handleImage(lastScanFile || undefined)}>
                <RefreshCw size={14} aria-hidden="true" /> 重試上一張
              </button>
              <button type="button" disabled={occupied || !lastDraft} onClick={reopenDraft}>
                <Repeat2 size={14} aria-hidden="true" /> 重開上次草稿
              </button>
            </div>
          )}
        </div>

        <section className="scan-ledger" aria-labelledby="scan-ledger-title">
          <header className="scan-ledger-head">
            <h3 id="scan-ledger-title">今日入帳</h3>
            <span>{todayStamps.length} 筆 · <b>{ledgerPrefix}{formatReceiptAmount(todayTotal)}</b></span>
          </header>
          {todayStamps.length ? (
            <ul className="scan-stamps">
              {todayStamps.slice(0, STAMP_LIMIT).map((receipt) => {
                const pending = isPendingReceipt(receipt);
                const fresh = (receipt.createdAt || 0) > mountedAtRef.current;
                return (
                  <li key={receipt.id}>
                    <button
                      type="button"
                      className={`scan-stamp scan-stamp--${stampKind(receipt.category)}${pending ? ' is-pending' : ''}${fresh ? ' is-fresh' : ''}`}
                      style={{ '--stamp-tilt': `${stampTilt(receipt.id)}deg` } as CSSProperties}
                      onClick={() => onOpen(receipt)}
                    >
                      <small>{isRepayment(receipt) ? '還款' : categoryById(receipt.category).name}{receipt.time ? ` · ${receipt.time}` : ''}</small>
                      <strong>{ledgerPrefix}{formatReceiptAmount(getReceiptTripAmount(receipt, state, ledgerCurrency))}</strong>
                      <span>{displayStore(receipt) || '未命名'}</span>
                      {pending && <em>待確認</em>}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="scan-stamps-empty">
              <span aria-hidden="true" />
              <p><strong>今日未有入帳</strong>拍照或手動記低第一筆開支。</p>
            </div>
          )}
          {todayStamps.length > STAMP_LIMIT && <p className="scan-stamps-more">仲有 {todayStamps.length - STAMP_LIMIT} 筆，喺「紀錄」睇晒。</p>}
        </section>
      </div>

      {!batch.length && status && <Toast tone={/失敗|未能|error/i.test(status) ? 'warning' : 'info'}>{status}</Toast>}
      {/* Portal to <body>: the tab's animated wrapper would otherwise anchor position:fixed to itself. */}
      {fxOpen && createPortal(
        <div ref={fxContainerRef} className="modal-backdrop" role="dialog" aria-modal="true" aria-label={fxFixed ? '固定匯率' : '即時匯率'} onClick={() => setFxOpen(false)}>
          <div className="modal sheet scan-fx-modal" onClick={(event) => event.stopPropagation()}>
            <div className="modal-head">
              <div>
                <h2>{fxFixed ? '固定匯率' : '即時匯率'}</h2>
                <p className="muted">{fxFixed ? (locked ? '匯率已鎖定。' : '未有此幣種的手動匯率。') : '匯率只供參考，以帳單為準。'}</p>
              </div>
              <button className="icon-btn" type="button" aria-label="關閉" onClick={() => setFxOpen(false)}><X size={18} /></button>
            </div>
            <RateModeSwitch key={`${state.activeTripId}:${tripCurrency}`} state={state} updateState={updateState} />
            <div className="scan-fx-result" aria-live="polite">
              <span>{Number.isFinite(fxAmount) ? fxAmount.toLocaleString('en-US', { maximumFractionDigits: 10 }) : '—'} {from}</span>
              <strong>{!rawFxAmount ? '輸入金額以計算' : fxAmountInvalid ? '請修正金額' : !Number.isFinite(converted) ? '未能換算' : `${converted.toLocaleString('en-US', { maximumFractionDigits: currencyDigits(to) })} ${to}`}</strong>
              {from !== to && pair && <small>參考 · {pairLabel(pair, from, to)}</small>}
            </div>
            <div className="scan-fx-panel">
              <div className="calc-field-row">
                <label>
                  <span>金額</span>
                  <input type="text" inputMode="decimal" value={amount} aria-invalid={fxAmountInvalid || undefined} aria-describedby={fxAmountInvalid ? fxAmountErrorId : undefined} onChange={(e) => setAmount(e.target.value)} />
                </label>
                <CalculatorButton label="換算金額" currency={from} initial={amount} kind="conversion"
                  exchange={{ state, otherCurrency: to, perHkd: convertAmount(1, 'HKD', from === 'HKD' ? to : from, state, pair) }} onApply={setAmount} />
              </div>
              <label>
                <span>由</span>
                <select value={from} onChange={(e) => setFrom(e.target.value)}>
                  {referenceCodes.map((code) => <option key={code} value={code}>{code}</option>)}
                </select>
              </label>
              <button className="scan-fx-swap" type="button" aria-label="調轉貨幣" onClick={() => { setFrom(to); setTo(from); }}>
                <Repeat2 size={20} />
              </button>
              <label>
                <span>兌換為</span>
                <select value={to} onChange={(e) => setTo(e.target.value)}>
                  {referenceCodes.map((code) => <option key={code} value={code}>{code}</option>)}
                </select>
              </label>
            </div>
            {fxAmountInvalid && <p id={fxAmountErrorId} role="alert">請輸入完整數值，例如 2,480 或 24.80。</p>}
            {fxError && <p role="alert">{fxError}</p>}
            <div className="scan-fx-actions">
              <button className="secondary" type="button" onClick={() => { setFrom(tripCurrency); setTo('HKD'); }}>使用旅程貨幣</button>
              {!fxFixed && (
                <button className="primary" type="button" disabled={fxRefreshing} onClick={handleFxRefresh}>
                  <RefreshCw size={16} className={fxRefreshing ? 'spin' : ''} /> {fxRefreshing ? '更新中…' : '更新匯率'}
                </button>
              )}
            </div>
            <RateReference state={state} currency={from} other={to} snapshot={fx} />
          </div>
        </div>,
        document.body,
      )}
      {calcOpen && <CurrencyCalculator key={`${state.activeTripId}:${tripCurrency}`} state={state} onClose={() => setCalcOpen(false)} />}
    </section>
  );
}
