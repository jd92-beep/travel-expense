import { Camera, CheckCircle2, Mic, RefreshCw, Repeat2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type CSSProperties } from 'react';
import { ActionRippleButton, GlassCard, Reveal, StatefulActionButton, StatusPill, Toast } from '../components/ui';
import { ShimmerButton } from '../components/ui/shimmer-button';
import { isQuotaOrRateLimitError, parseTextWithAi, scanReceiptImage } from '../lib/ai';
import { convertAmount, fetchLiveCurrencySnapshot, loadCurrencySnapshot, SUPPORTED_CURRENCIES, type CurrencySnapshot } from '../lib/currency';
import { CATEGORIES } from '../lib/constants';
import { opaqueId } from '../../../contracts/trip-draft';
import { perHkdForCurrency } from '../../../contracts/ledger-currency';
import { ReviewBatch, QuickLines } from '../../../contracts/ui/ReviewBatch';
import { useReceiptCapture } from '../../../contracts/ui/useReceiptCapture';
import type { ReviewRow } from '../../../contracts/receipt-batch';
import { getItinerary, getPersons, receiptCurrencyForDate, todayForReceipts } from '../lib/domain';
import { activeTrip } from '../domain/trip/normalize';
import { redactedError } from '../lib/credentialBroker';
import type { AppState, Receipt } from '../lib/types';
import scanMasterpieceSuite from '../assets/scan/scan-masterpiece-suite.png';
import travelAiAtlas from '../assets/atmosphere/travel-ai-atlas.webp';

type ScanMode = 'scan' | 'voice' | 'email' | 'currency';
const CAMERA_INPUT_ID = 'scan-camera-input';
const GALLERY_INPUT_ID = 'scan-gallery-input';
const EMAIL_IMAGE_INPUT_ID = 'scan-email-image-input';
const scanSuiteStyle = { backgroundImage: `url(${scanMasterpieceSuite})` };
const travelAtlasStyle = { '--travel-ai-atlas': `url(${travelAiAtlas})` } as CSSProperties;

export function Scan({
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
  state,
  onBusyChange,
  batch,
  setBatch,
}: {
  onManual: () => void;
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
  state: AppState;
  onBusyChange?: (busy: string) => void;
  batch: ReviewRow<Receipt>[];
  setBatch: React.Dispatch<React.SetStateAction<ReviewRow<Receipt>[]>>;
}) {
  const cameraRef = useRef<HTMLInputElement | null>(null);
  const galleryRef = useRef<HTMLInputElement | null>(null);
  const emailImageRef = useRef<HTMLInputElement | null>(null);
  const speechRef = useRef<any>(null);
  const mountedRef = useRef(true);
  const [busy, setBusy] = useState('');
  const setBusyWithGlobal = useCallback((val: string) => {
    setBusy(val);
    onBusyChange?.(val);
  }, [onBusyChange]);

  const [voiceText, setVoiceText] = useState('');
  const [emailText, setEmailText] = useState('');

  const [mode, setMode] = useState<ScanMode>('scan');
  const trip = activeTrip(state);
  const itinerary = useMemo(() => getItinerary(state), [state]);
  const today = todayForReceipts(state, itinerary);
  const [isListening, setIsListening] = useState(false);
  const occupied = !writable || processing || !!busy || batch.length > 0;
  const [lastDraft, setLastDraft] = useState<Receipt | null>(null);
  const [from, setFrom] = useState('JPY');
  const [to, setTo] = useState('HKD');
  const [amount, setAmount] = useState('1000');
  const [fx, setFx] = useState<CurrencySnapshot | null>(() => loadCurrencySnapshot());
  const rate = perHkdForCurrency(state, 'JPY');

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

  const converted = useMemo(() => {
    const n = Number(amount) || 0;
    return convertAmount(n, from, to, state, fx);
  }, [amount, from, to, state, fx]);

  const openDraft = useCallback((receipt: Receipt) => {
    if (mountedRef.current) setLastDraft(receipt);
    onDraft(receipt);
  }, [onDraft]);

  const people = useMemo(() => getPersons(state), [state]);
  const primary = (day: string) => receiptCurrencyForDate(state, day, itinerary);
  const { handleImage, handleEmailImages, handleText, lastScanFile } = useReceiptCapture<Receipt>({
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
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (file) void handleImage(file);
  }, [handleImage]);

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
      setStatus('呢個瀏覽器唔支援 Web Speech API，可以直接貼語音文字。');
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
      setStatus('已透過 Sync Engine 拉取雲端資料。');
    } catch (error) {
      if (!mountedRef.current) return;
      setStatus(`雲端同步失敗：${redactedError(error)}`);
    } finally {
      if (mountedRef.current) setBusy('');
    }
  }

  async function handleFxRefresh() {
    setBusy('fx');
    try {
      const snapshot = await fetchLiveCurrencySnapshot();
      if (!mountedRef.current) return;
      setFx(snapshot);
      setStatus(`已更新匯率：1 HKD = ${snapshot.rates.JPY.toFixed(2)} JPY（${snapshot.source}）`);
    } catch (error) {
      if (!mountedRef.current) return;
      setStatus(`匯率更新失敗：${redactedError(error)}`);
    } finally {
      if (mountedRef.current) setBusy('');
    }
  }

  return (
    <section className="japanese-washi-bg w-full min-h-screen px-4 pb-28 pt-6 relative overflow-y-auto scan-screen" style={travelAtlasStyle}>
      <div className="japanese-sun-decor" />
      <div className="japanese-sakura-decor" />
      <div className="stack w-full relative z-10">
        <input disabled={occupied} id={CAMERA_INPUT_ID} ref={cameraRef} className="visually-hidden-file" type="file" accept="image/*" capture="environment" onChange={handleCameraChange} />
      <input disabled={occupied} id={GALLERY_INPUT_ID} ref={galleryRef} className="visually-hidden-file" type="file" accept="image/*" onChange={handleGalleryChange} />
      <input disabled={occupied} id={EMAIL_IMAGE_INPUT_ID} ref={emailImageRef} className="visually-hidden-file" type="file" accept="image/*" multiple onChange={handleEmailImagesChange} />

          {writable && <p className="rb-privacy">掃描、解析會將相片或文字交畀所選 AI。語音由裝置或瀏覽器服務處理。</p>}
      <Reveal className="scan-reveal">
      <GlassCard className="scan-hero-card relative overflow-hidden p-6 sm:p-8 rounded-[40px] border-[2px] border-white shadow-[0_20px_60px_-15px_rgba(0,0,0,0.15),inset_0_0_40px_rgba(255,255,255,1)] bg-white/50 backdrop-blur-3xl mb-6">
        <div className="absolute inset-0 bg-gradient-to-br from-white/80 via-white/50 to-transparent backdrop-blur-lg" />
        <div className="absolute inset-0 bg-white/50 opacity-90 mix-blend-overlay rounded-[40px] shadow-[inset_0_0_30px_rgba(255,255,255,1)] pointer-events-none" />
        
        <div className="relative z-10 flex justify-between items-center mb-6">
          <h2 className="text-3xl font-black text-black tracking-tight flex items-center gap-3 drop-shadow-sm">
            <Camera size={32} className="text-blue-600" />
            掃描收據 📸
          </h2>
          <StatusPill tone={busy ? 'warning' : 'ok'} icon={busy ? <RefreshCw size={14} className="spin text-slate-800" /> : <CheckCircle2 size={14} className="text-slate-800" />}>
            {busy || 'ready'}
          </StatusPill>
        </div>
        
        {/* MAIN SCAN MODES GRID */}
        <div className="relative z-10 grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6">
          {/* CAMERA HERO BUTTON - Large & Prominent */}
          <ShimmerButton
            type="button"
            disabled={occupied}
            className={`scan-hero-button col-span-1 sm:col-span-2 relative overflow-hidden p-5 min-h-[140px] rounded-[28px] bg-gradient-to-r from-blue-600 via-indigo-600 to-indigo-700 text-white shadow-xl hover:shadow-2xl hover:scale-[1.01] active:scale-98 transition-all cursor-pointer whitespace-normal ${busy === 'ocr' ? 'opacity-50 cursor-not-allowed' : ''}`}
            onClick={triggerCamera}
            background="linear-gradient(110deg,#2563eb,#4f46e5,#312e81)"
            borderRadius="28px"
            shimmerDuration="3.8s"
          >
            <div className="absolute inset-0 bg-white/10 opacity-30 pointer-events-none" />
            <div className="scan-hero-copy scan-card-copy flex flex-col gap-1 items-center text-center relative z-10 min-w-0">
              <strong className="text-xl sm:text-2xl font-black tracking-tight leading-tight mt-0.5">相機</strong>
              <span className="text-[10px] font-bold uppercase tracking-widest text-blue-200">Camera</span>
            </div>
            <div className="scan-banana-visual scan-function-art scan-function-art--camera" style={scanSuiteStyle} aria-hidden="true">
            </div>
          </ShimmerButton>

          {/* GALLERY SECONDARY BUTTON - Medium & Elegant */}
          <button
            type="button"
            disabled={occupied}
            className={`scan-secondary-button col-span-1 flex flex-col items-center justify-center gap-3 p-5 min-h-[140px] rounded-[28px] bg-white/70 backdrop-blur-xl border border-white/90 shadow-lg hover:bg-white/90 hover:scale-[1.01] active:scale-98 transition-all cursor-pointer ${busy === 'ocr' ? 'opacity-50 cursor-not-allowed' : ''}`}
            onClick={triggerGallery}
          >
            <span className="scan-function-art scan-function-art--gallery" style={scanSuiteStyle} aria-hidden="true" />
            <div className="scan-card-copy flex flex-col items-center">
              <strong className="text-base font-black text-slate-800">相簿</strong>
              <span className="text-[11px] text-slate-400 font-medium mt-0.5">Gallery</span>
            </div>
          </button>
        </div>

        {/* OTHER UTILITY MODES GRID */}
        <div className="relative z-10 grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6">
          <button 
            type="button"
            onClick={onManual} disabled={!writable}
            aria-label="手動"
            className="scan-utility-button flex flex-row items-center gap-3 p-3 rounded-2xl bg-white/60 backdrop-blur-xl border border-white/80 shadow-sm hover:bg-white/80 active:scale-95 transition-all cursor-pointer"
          >
            <span className="scan-function-art scan-function-art--manual" style={scanSuiteStyle} aria-hidden="true" />
            <div className="scan-card-copy scan-utility-copy flex flex-col items-start text-left">
              <strong className="text-xs font-black text-slate-800">手動記帳</strong>
              <span className="text-[9px] text-slate-400 font-bold uppercase mt-0.5">Manual Entry</span>
            </div>
          </button>

          <button 
            type="button"
            onClick={() => setMode('voice')}
            aria-label="語音" disabled={!writable}
            className={`scan-utility-button flex flex-row items-center gap-3 p-3 rounded-2xl bg-white/60 backdrop-blur-xl border border-white/80 shadow-sm hover:bg-white/80 active:scale-95 transition-all cursor-pointer ${mode === 'voice' ? 'ring-2 ring-blue-500 bg-white/80' : ''}`}
          >
            <span className="scan-function-art scan-function-art--voice" style={scanSuiteStyle} aria-hidden="true" />
            <div className="scan-card-copy scan-utility-copy flex flex-col items-start text-left">
              <strong className="text-xs font-black text-slate-800">語音</strong>
              <span className="text-[9px] text-slate-400 font-bold uppercase mt-0.5">Voice</span>
            </div>
          </button>

          <button 
            type="button"
            onClick={() => setMode('email')}
            aria-label="Email" disabled={!writable}
            className={`scan-utility-button flex flex-row items-center gap-3 p-3 rounded-2xl bg-white/60 backdrop-blur-xl border border-white/80 shadow-sm hover:bg-white/80 active:scale-95 transition-all cursor-pointer ${mode === 'email' ? 'ring-2 ring-blue-500 bg-white/80' : ''}`}
          >
            <span className="scan-function-art scan-function-art--email" style={scanSuiteStyle} aria-hidden="true" />
            <div className="scan-card-copy scan-utility-copy flex flex-col items-start text-left">
              <strong className="text-xs font-black text-slate-800">Email</strong>
              <span className="text-[9px] text-slate-400 font-bold uppercase mt-0.5">Email</span>
            </div>
          </button>

          <button 
            type="button"
            onClick={() => setMode('currency')}
            aria-label="匯率"
            className={`scan-utility-button flex flex-row items-center gap-3 p-3 rounded-2xl bg-white/60 backdrop-blur-xl border border-white/80 shadow-sm hover:bg-white/80 active:scale-95 transition-all cursor-pointer ${mode === 'currency' ? 'ring-2 ring-blue-500 bg-white/80' : ''}`}
          >
            <span className="scan-function-art scan-function-art--currency" style={scanSuiteStyle} aria-hidden="true" />
            <div className="scan-card-copy scan-utility-copy flex flex-col items-start text-left">
              <strong className="text-xs font-black text-slate-800">匯率</strong>
              <span className="text-[9px] text-slate-400 font-bold uppercase mt-0.5">Exchange Rate</span>
            </div>
          </button>
        </div>

        {/* Embedded Workspaces */}
        <div className="scan-workspace relative z-10 w-full overflow-hidden transition-all duration-300">
          {batch.length > 0 && <ReviewBatch<Receipt> rows={batch} stored={state.receipts} trip={trip}
            currencies={SUPPORTED_CURRENCIES} people={people} categories={CATEGORIES}
            change={setBatch} save={onImport} status={status} notice={setStatus}
            covered={covered} title="Batch Confirm"
          />}
          {writable ? <QuickLines day={today} primary={primary} personId={people[0]?.id || ''} tripId={trip.id}
            disabled={occupied} onReview={rows => {
              if (isCurrentTrip()) { setStatus(''); setBatch(rows); }
            }} /> : <p className="rb-privacy" role="status">呢個旅程只供檢視，唔可以新增開支或傳送收據。</p>}

          {mode === 'scan' && (lastScanFile || lastDraft) && (
            <div className="scan-retry-panel p-4 bg-white/50 rounded-2xl border border-white/70 shadow-sm">
              <div className="flex gap-2 flex-wrap mb-2">
                <ActionRippleButton className="secondary bg-white text-black" type="button" disabled={!lastScanFile || occupied} onClick={() => handleImage(lastScanFile || undefined)}>
                  <RefreshCw size={16} /> 重試上一張
                </ActionRippleButton>
                <ActionRippleButton className="secondary bg-white text-black" type="button" disabled={!lastDraft || occupied} onClick={reopenDraft}>
                  <Repeat2 size={16} /> 重開上次草稿
                </ActionRippleButton>
              </div>
              <div className="text-xs text-slate-600 flex flex-col gap-1">
                <span>Last scan: {lastScanFile ? lastScanFile.name : '未有'}</span>
                <span>Last draft: {lastDraft ? lastDraft.store || '未命名' : '未有'}</span>
              </div>
            </div>
          )}

          {mode === 'voice' && (
            <div className="p-4 bg-white/50 rounded-2xl border border-white/70 shadow-sm flex flex-col gap-3">
              <div className="flex gap-2">
                <button className="secondary bg-white text-black flex-1 font-bold" type="button" onClick={startSpeech} disabled={isListening || occupied}><Mic size={18} /> 開始聽</button>
                <StatefulActionButton className="primary flex-1 font-bold shadow-md" type="button" disabled={!voiceText.trim() || occupied || isListening} onClick={handleVoiceParse}>解析</StatefulActionButton>
              </div>
              <textarea className="bg-white/80 border-white/60 rounded-xl p-3 text-black font-medium" value={voiceText} onChange={(e) => setVoiceText(e.target.value)} rows={3} placeholder="例：喺全家買飯糰同飲品 580 yen，用 Suica" />
            </div>
          )}

          {mode === 'email' && (
            <div className="p-4 bg-white/50 rounded-2xl border border-white/70 shadow-sm flex flex-col gap-3">
              <div className="flex gap-2">
                <button className="secondary bg-white text-black flex-1 font-bold" type="button" disabled={occupied} onClick={handlePullPending}>
                  <RefreshCw size={18} className={busy === 'notion' ? 'spin' : ''} /> 即時同步
                </button>
              </div>
              <p className="muted">不讀取共享信箱。解析前請刪去唔需要嘅個人資料。</p>
              <textarea className="bg-white/80 border-white/60 rounded-xl p-3 text-black font-medium" value={emailText} onChange={(e) => setEmailText(e.target.value)} rows={4} placeholder="貼 booking confirmation / email 文字" />
              <div className="flex gap-2">
                <StatefulActionButton className="primary flex-1 font-bold shadow-md" type="button" disabled={!emailText.trim() || occupied} onClick={handleEmailParse}>
                  解析文字
                </StatefulActionButton>
                <button className={`secondary bg-white text-black button-like scan-picker-label flex-1 text-center font-bold shadow-sm ${busy === 'email-image' ? 'opacity-50' : ''}`} type="button" disabled={occupied} onClick={() => emailImageRef.current?.click()}>
                  揀 email 截圖
                </button>
              </div>
            </div>
          )}

          {mode === 'currency' && (
            <div className="p-4 bg-white/50 rounded-2xl border border-white/70 shadow-sm flex flex-col gap-4">
              <div className="flex items-center gap-2">
                <select className="bg-white rounded-lg p-2 font-bold text-black border border-white/60" value={from} onChange={(e) => setFrom(e.target.value)}>
                  {SUPPORTED_CURRENCIES.map((code) => <option key={code} value={code}>{code}</option>)}
                </select>
                <input className="flex-1 bg-white rounded-lg p-2 font-bold text-black border border-white/60 text-right" type="text" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
                <button className="icon-btn bg-white hover:bg-slate-100 p-2 rounded-lg" type="button" onClick={() => { setFrom(to); setTo(from); }}><Repeat2 size={18} /></button>
                <select className="bg-white rounded-lg p-2 font-bold text-black border border-white/60" value={to} onChange={(e) => setTo(e.target.value)}>
                  {SUPPORTED_CURRENCIES.map((code) => <option key={code} value={code}>{code}</option>)}
                </select>
              </div>
              <div className="text-center font-black text-2xl text-slate-900 bg-white/40 p-3 rounded-xl border border-white/50">
                {Number(amount) || 0} {from} = <span className="text-blue-600">{converted == null ? '需要更新匯率' : converted.toLocaleString(undefined, { maximumFractionDigits: 2 })} {to}</span>
              </div>
              <div className="flex justify-between items-center gap-2">
                <span className="text-xs font-bold text-slate-600 bg-white/60 px-3 py-1.5 rounded-full">1 HKD = {rate.toFixed(2)} JPY</span>
                <button className="secondary bg-white text-black font-bold px-4 py-1.5 rounded-full" type="button" disabled={busy === 'fx'} onClick={handleFxRefresh}>
                  <RefreshCw size={14} className={busy === 'fx' ? 'spin' : ''} /> 更新
                </button>
              </div>
            </div>
          )}
        </div>
      </GlassCard>
      </Reveal>

      {!batch.length && status && <Toast tone={/失敗|未能|error/i.test(status) ? 'warning' : 'info'}>{status}</Toast>}
      </div>
    </section>
  );
}
