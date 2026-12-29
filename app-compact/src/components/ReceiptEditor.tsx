import { TravelNow } from '../../../contracts/ui/TravelNow';
import { isReceiptConflict } from '../../../contracts/ledger-conflict';
import { AllocationFields, useAllocation } from '../../../contracts/ui/AllocationFields';
import { PaymentEditor } from '../../../contracts/ui/PaymentEditor';
import { isAwaiting, isRepayment, merchantName } from '../../../contracts/settlement';
import { receiptEditable } from '../../../contracts/repayment';
import { useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { CATEGORIES, PAYMENTS } from '../lib/constants';
import { parseItemsText, serializeLineItems } from '../lib/receiptItems';
import { currencyPrefix, formatReceiptAmount, perHkdForCurrency, receiptHkd, receiptForeign, SUPPORTED_CURRENCIES } from '../lib/currency';
import { canBePrivateReceipt, getItinerary, getPersons, receiptCurrencyForDate, safePhotoUrl, receiptTimeZone, todayForReceipts } from '../lib/domain';
import { activeTrip } from '../domain/trip/normalize';
import type { AppState, CategoryId, PaymentId, Receipt, ReceiptLineItem, SplitMode } from '../lib/types';
import { prepareAttachment } from '../../../contracts/receipt-image';
import { AmountCalculator, CalculatorButton } from './AmountCalculator';
import { ReceiptPhotoModal } from './ReceiptPhotoModal';
import { ReceiptPlaceMatch } from './ReceiptPlaceMatch';
import { SegmentedControl } from './ui';
import { formatRate, knownLiveRate, settingsFixedRate } from '../lib/rateMode';
import { useModalAccessibility } from '../lib/useModalAccessibility';
import { useModalOpenClass } from '../lib/useModalOpenClass';

const newId = () => `manual_${Date.now()}_${(typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : Math.random().toString(16).slice(2)}`;
const MAX_RECEIPT_AMOUNT = 1_000_000_000;

function validAmount(value: string): number | null {
  const raw = value.trim();
  // Accept complete decimal amounts and conventional thousands grouping, never a numeric prefix.
  if (!/^(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?|\.\d+)$/.test(raw)) return null;
  const amount = Number(raw.replace(/,/g, ''));
  if (!Number.isFinite(amount) || amount < 0 || amount > MAX_RECEIPT_AMOUNT) return null;
  return amount;
}

function hydratedLineItems(receipt: Receipt | null | undefined): ReceiptLineItem[] | undefined {
  if (!receipt) return undefined;
  if (receipt.lineItems?.length) return receipt.lineItems;
  if (!receipt.itemsText?.trim()) return undefined;
  const parsed = parseItemsText(receipt.itemsText);
  return parsed.length ? parsed : undefined;
}

// One combined line per item: `name␣␣␣¥1,018␣␣␣HK$49.51` (three-space separator, Boss spec).
// The full item name stays visible instead of being squeezed by separate amount inputs.
function formatItemLine(item: { desc: string; amount: number; qty?: number }, prefix: string, hkdOf: (n: number) => number): string {
  const qty = item.qty && item.qty > 1 ? ` x ${item.qty}` : '';
  const amountPart = item.amount ? `${prefix}${item.amount.toLocaleString()}` : prefix;
  const hkdPart = item.amount ? `HK$${hkdOf(item.amount).toLocaleString()}` : 'HK$';
  return `${item.desc}${qty}   ${amountPart}   ${hkdPart}`;
}

// Parse a combined line back. Segments split on 2+ spaces (forgiving). A segment containing
// "HK" is the HKD side; the other numeric segment is the destination amount. Whichever number
// the user actually changed drives the item amount (the other is recomputed).
function parseItemLine(
  text: string,
  prev: { desc: string; amount: number; qty?: number },
  prefix: string,
  hkdOf: (n: number) => number,
  fromHkd: (n: number) => number,
): { desc: string; amount: number; qty?: number } {
  const segments = String(text || '').split(/\s{2,}|\t/).map((seg) => seg.trim()).filter(Boolean);
  if (!segments.length) return { ...prev, desc: '' };
  let desc = segments[0];
  let qty: number | undefined;
  const qtyMatch = desc.match(/^(.*?)\s+[x×]\s*(\d+)$/);
  if (qtyMatch) {
    desc = qtyMatch[1].trim();
    qty = Number(qtyMatch[2]) || undefined;
  }
  let destAmount: number | null = null;
  let hkdAmount: number | null = null;
  for (const seg of segments.slice(1)) {
    const digits = seg.replace(/[^\d.]/g, '');
    if (!digits) continue;
    const value = Number(digits);
    if (!Number.isFinite(value) || value < 0) continue;
    if (/HK/i.test(seg) && prefix !== 'HK$') hkdAmount = value;
    else if (destAmount == null) destAmount = value;
    else if (hkdAmount == null) hkdAmount = value;
  }
  let amount = prev.amount;
  const destChanged = destAmount != null && destAmount !== prev.amount;
  const hkdChanged = hkdAmount != null && hkdAmount !== hkdOf(prev.amount);
  if (destChanged) amount = Math.min(destAmount as number, MAX_RECEIPT_AMOUNT);
  else if (hkdChanged) amount = Math.min(fromHkd(hkdAmount as number), MAX_RECEIPT_AMOUNT);
  else if (destAmount != null) amount = Math.min(destAmount, MAX_RECEIPT_AMOUNT);
  return { desc, amount, qty };
}

// Free-typing wrapper: keeps the raw text while focused, parses + reformats on blur so the
// caret never jumps mid-edit and both currencies re-derive from whichever number changed.
function ItemLineInput({ item, prefix, hkdOf, fromHkd, onCommit, placeholder, ariaLabel, disabled }: {
  item: { desc: string; amount: number; qty?: number };
  prefix: string;
  hkdOf: (n: number) => number;
  fromHkd: (n: number) => number;
  onCommit: (next: { desc: string; amount: number; qty?: number }) => void;
  placeholder?: string;
  ariaLabel: string;
  disabled?: boolean;
}) {
  const [raw, setRaw] = useState<string | null>(null);
  const isBlankNew = !item.desc && !item.amount;
  const display = raw ?? (isBlankNew ? '' : formatItemLine(item, prefix, hkdOf));
  return (
    <input
      className="receipt-item-line"
      value={display}
      placeholder={placeholder}
      aria-label={ariaLabel}
      disabled={disabled}
      onChange={(e) => setRaw(e.target.value)}
      onKeyDown={(event) => {
        // Enter submits without blurring; commit the visible item before the form reads it.
        if (event.key === 'Enter' && !event.nativeEvent.isComposing && raw != null) {
          flushSync(() => {
            onCommit(parseItemLine(raw, item, prefix, hkdOf, fromHkd));
            setRaw(null);
          });
        }
      }}
      onBlur={() => {
        if (raw != null) onCommit(parseItemLine(raw, item, prefix, hkdOf, fromHkd));
        setRaw(null);
      }}
    />
  );
}

type EditorProps = {
  state: AppState;
  receipt?: Receipt | null;
  captureIssue?: string;
  startInCalculator?: boolean;
  onCancel: () => void;
  onSave: (receipt: Receipt) => void;
  onDelete?: (receipt: Receipt) => void;
  onAddToItinerary?: (receipt: Receipt) => void;
  currentUserId?: string;
};

export function ReceiptEditor(props: EditorProps) {
  const { state, receipt, currentUserId, onCancel, onSave, onDelete } = props;
  const trip = activeTrip(state);
  const current = receipt && state.receipts.find(r => r.id === receipt.id);
  const conflicted = !!current && state.syncQueue?.some(q => q.entityId === current.id && isReceiptConflict(q));
  const readOnly = !!conflicted || !receiptEditable(receipt, trip, currentUserId) || !receiptEditable(current, trip, currentUserId);
  if (receipt && isRepayment(receipt)) {
    const currency = receipt.currency || receipt.originalCurrency || state.tripCurrency;
    const rate = receipt.exchangeRate && receipt.exchangeRate > 0 ? receipt.exchangeRate : perHkdForCurrency(state, currency);
    return <PaymentEditor receipt={receipt} people={getPersons(state)} currency={currency} rate={rate}
      readOnly={readOnly || !current} onCancel={onCancel} onSave={patch => onSave({ ...receipt, ...patch })}
      onDelete={onDelete && current ? () => onDelete(receipt) : undefined} />;
  }
  return <ExpenseEditor key={receipt?.id ?? 'new'} {...props} readOnly={readOnly} conflicted={conflicted} />;
}

function ExpenseEditor({
  state,
  receipt,
  captureIssue,
  startInCalculator = false,
  onCancel,
  onSave,
  onDelete,
  onAddToItinerary,
  readOnly,
  conflicted,
  currentUserId,
}: EditorProps & { readOnly: boolean; conflicted?: boolean }) {
  const persons = useMemo(() => getPersons(state), [state]);
  const first = persons[0] || { id: '', name: '' };
  const itinerary = useMemo(() => getItinerary(state), [state]);
  // Viewers on a shared trip are read-only — they can't save or delete receipts (RLS enforces
  // this server-side; this prevents a confusing failed write on the client).
  const viewerReadOnly = activeTrip(state).sharing?.role === 'viewer';
  const foreignOwned = readOnly && !viewerReadOnly && !conflicted;
  const ownerLabel = receipt?.createdByLabel && receipt.createdByLabel !== 'You'
    ? receipt.createdByLabel
    : '旅伴';
  const currencyForDate = (date?: string) => receiptCurrencyForDate(state, date, itinerary);
  const reviewing = isAwaiting(receipt);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState('');
  const photoRevision = useRef(0);
  const photoRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);
  const [viewPhoto, setViewPhoto] = useState<Receipt | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [calculatingFirst, setCalculatingFirst] = useState(startInCalculator && !readOnly);
  const editorRef = useModalAccessibility(!calculatingFirst && !viewPhoto && !showDeleteConfirm, onCancel);
  const deleteRef = useModalAccessibility(showDeleteConfirm, () => setShowDeleteConfirm(false));
  const dateRef = useRef<HTMLInputElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const rateRef = useRef<HTMLInputElement>(null);
  const [amountTouched, setAmountTouched] = useState(false);
  const [dateTouched, setDateTouched] = useState(false);
  const [rateTouched, setRateTouched] = useState(false);
  useModalOpenClass(true);
  const createDraft = (): Receipt => receipt ? {
    ...receipt,
    store: reviewing ? merchantName(receipt.store) : receipt.store,
    // New OCR/manual drafts belong to the trip where they were opened; legacy rows keep their fallback.
    ...(!receipt.tripId && !state.receipts.some((r) => r.id === receipt.id)
      ? { tripId: activeTrip(state).id, tripLinkSource: 'explicit' as const } : {}),
    lineItems: hydratedLineItems(receipt),
  } : {
    id: newId(),
    tripId: activeTrip(state).id,
    tripLinkSource: 'explicit',
    store: '',
    total: 0,
    date: todayForReceipts(state),
    currency: currencyForDate(todayForReceipts(state, itinerary)),
    originalCurrency: currencyForDate(todayForReceipts(state, itinerary)),
    category: 'food',
    payment: 'cash',
    personId: first?.id || '',
    splitMode: 'shared',
    createdAt: Date.now(),
  };
  const [draft, setDraft] = useState<Receipt>(createDraft);
  // Keep the typed amount intact until validation succeeds, including decimal separators.
  const [totalInput, setTotalInput] = useState<string>(() => (receipt?.total != null && Number.isFinite(receipt.total) ? String(receipt.total) : ''));
  const [rateInput, setRateInput] = useState(() => receipt?.exchangeRate != null ? String(receipt.exchangeRate) : '');
  const parsedTotal = validAmount(totalInput);
  const amountError = amountTouched && parsedTotal == null
    ? (totalInput.trim() ? `請輸入 0 至 ${MAX_RECEIPT_AMOUNT.toLocaleString('en-US')} 嘅有效金額，例如 2,480.50。` : '請輸入金額；零元紀錄請填 0。')
    : '';
  const dateError = dateTouched && !draft.date ? '請選擇記帳日期，再儲存。' : '';

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    photoRevision.current++;
    setPhotoError('');
    setPhotoBusy(false);
    setShowDeleteConfirm(false);
    const nextDraft = createDraft();
    setDraft(nextDraft);
    setTotalInput(receipt?.total != null && Number.isFinite(receipt.total) ? String(receipt.total) : '');
    setRateInput(receipt?.exchangeRate != null ? String(receipt.exchangeRate) : '');
    setAmountTouched(false);
    setDateTouched(false);
    setRateTouched(false);
    // Only reset when the receipt ID changes, not on every AppState update or object reference change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [receipt?.id]);

  const set = <K extends keyof Receipt>(key: K, value: Receipt[K]) => setDraft((d) => {
    if (key === 'date') {
      const prevDayCurrency = currencyForDate(d.date);
      const nextDayCurrency = currencyForDate(String(value || ''));
      // Follow the new day's currency (e.g. JP day → KR day) — but only when the user hasn't
      // manually diverged the currency from the previous day's. Never override a custom choice.
      if (!d.currency || d.currency === prevDayCurrency) {
        return { ...d, [key]: value, currency: nextDayCurrency, originalCurrency: nextDayCurrency,
          ...(nextDayCurrency !== d.currency ? { exchangeRate: undefined, exchangeRatePinned: undefined } : {}) };
      }
    }
    return { ...d, [key]: value };
  });
  // 品項 rows: structured lineItems are the source of truth; legacy free-text receipts whose
  // itemsText can't be parsed keep the old textarea instead.
  const itemRowsMode = draft.lineItems != null || !draft.itemsText?.trim();
  const [newItem, setNewItem] = useState<{ desc: string; amount: number; qty?: number }>({ desc: '', amount: 0 });
  const editPrefix = currencyPrefix(draft.currency || draft.originalCurrency || currencyForDate(draft.date));
  const editCurrencyCode = String(draft.currency || draft.originalCurrency || currencyForDate(draft.date) || 'JPY').toUpperCase();
  const currentPerHkd = perHkdForCurrency(state, editCurrencyCode);
  // Preserve the receipt's saved rate; only new/currency-changed records use today's setting.
  const savedCurrency = String(receipt?.currency || receipt?.originalCurrency || '').toUpperCase();
  const draftRate = Number(draft.exchangeRate);
  const validDraftRate = Number.isFinite(draftRate) && draftRate > 0 ? draftRate : 0;
  const savedPerHkd = editCurrencyCode === savedCurrency ? validDraftRate : 0;
  const parsedRate = validAmount(rateInput);
  const validPinnedRate = parsedRate != null && parsedRate > 0 && parsedRate <= 1_000_000 ? parsedRate : null;
  const unsafeConversion = validPinnedRate != null && parsedTotal != null && parsedTotal / validPinnedRate >= 1e12;
  const invalidPinnedRate = !!draft.exchangeRatePinned && editCurrencyCode !== 'HKD' && (validPinnedRate == null || unsafeConversion);
  const rateError = rateTouched && invalidPinnedRate
    ? unsafeConversion ? '折算金額超出可處理範圍，請檢查匯率。' : '請輸入大於 0、最多 1,000,000 嘅有效匯率。'
    : '';
  const pinnedPerHkd = draft.exchangeRatePinned ? validPinnedRate : 0;
  const editPerHkd = editCurrencyCode === 'HKD' ? 1 : pinnedPerHkd || savedPerHkd || currentPerHkd;
  const hkdOfItem = (amount: number) => receiptHkd(amount, editPerHkd);
  const fromHkdAmount = (hkdValue: number) => receiptForeign(hkdValue, editPerHkd);
  const pinRate = (rate: number, text = String(rate)) => {
    setRateInput(text);
    setRateTouched(false);
    setDraft(d => ({ ...d, exchangeRatePinned: true, exchangeRate: rate }));
  };
  const itemExchange = invalidPinnedRate ? undefined : {
    state,
    perHkd: editCurrencyCode === 'HKD' ? undefined : editPerHkd,
    historical: !!(draft.exchangeRatePinned || savedPerHkd),
  };
  const amountExchange = !itemExchange || editCurrencyCode === 'HKD' ? itemExchange : {
    ...itemExchange,
    onRate: (rate: number) => { if (rate !== editPerHkd) pinRate(rate); },
  };
  const effectivePayerId = draft.personId || first?.id || '';
  const allocation = useAllocation({
    initial: receipt, people: persons, ratios: state.shareRatios, total: parsedTotal, currency: editCurrencyCode,
    payer: effectivePayerId, beneficiaryId: draft.beneficiaryId, mode: draft.splitMode || 'shared', readOnly,
  });
  const privacyEligible = !allocation.draft.multiple && canBePrivateReceipt({ splitMode: draft.splitMode || 'shared', beneficiaryId: draft.beneficiaryId, personId: effectivePayerId });
  const validateDraft = (): number | null => {
    setDateTouched(true);
    setAmountTouched(true);
    setRateTouched(true);
    if (!draft.date) { dateRef.current?.focus(); return null; }
    if (parsedTotal == null) { amountRef.current?.focus(); return null; }
    if (invalidPinnedRate) { rateRef.current?.focus(); return null; }
    return parsedTotal;
  };
  const updateItem = (idx: number, patch: Partial<ReceiptLineItem>) => setDraft((d) => ({
    ...d,
    lineItems: (d.lineItems || []).map((item, i) => (i === idx ? { ...item, ...patch } : item)),
  }));
  const removeItem = (idx: number) => setDraft((d) => ({
    ...d,
    lineItems: (d.lineItems || []).filter((_, i) => i !== idx),
  }));
  const appendNewItem = () => {
    if (!newItem.desc.trim() && !newItem.amount) return;
    setDraft((d) => ({
      ...d,
      lineItems: [...(d.lineItems || []), { ...newItem, id: newId(), desc: newItem.desc.trim() || '未命名品項' }],
    }));
    setNewItem({ desc: '', amount: 0 });
  };

  async function attachPhoto(file?: File) {
    if (!file || readOnly || photoBusy) return;
    const revision = ++photoRevision.current;
    setPhotoBusy(true);
    setPhotoError('');
    try {
      const compressed = await prepareAttachment(file);
      if (!mountedRef.current || revision !== photoRevision.current) return;
      // Replacing the photo must clear BOTH cloud paths/synced flags (Supabase and Notion),
      // otherwise sync sees the old flags and skips the re-upload of the new image.
      setDraft((d) => ({
        ...d,
        photoThumb: compressed,
        photoUrl: '',
        _photoSyncedToSupabase: false,
        supabasePhotoPath: undefined,
        _photoSyncAttempts: 0,
        _photoSyncedToNotion: false,
        _photoBodyBlockAdded: false,
        notionFileUploadId: undefined,
      }));
    } catch {
      if (mountedRef.current && revision === photoRevision.current) setPhotoError('加相失敗，請揀 24 MB 以內嘅 JPG 或 PNG。');
    } finally {
      if (mountedRef.current && revision === photoRevision.current) {
        setPhotoBusy(false);
        if (photoRef.current) photoRef.current.value = '';
      }
    }
  }


  // Entering from Scan reserves this manual draft even if background OCR finishes.
  if (calculatingFirst && !readOnly) {
    return <AmountCalculator label="金額" currency={editCurrencyCode} exchange={amountExchange} onClose={onCancel}
      onApply={value => { setTotalInput(value); setCalculatingFirst(false); }} />;
  }

  return (
    <div ref={editorRef} className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="receipt-editor-title" onClick={onCancel}>
      <form
        className="modal sheet receipt-editor-sheet"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={event => {
          // Enter in a field is not consent to post a pending receipt.
          if (reviewing && event.key === 'Enter' && !event.nativeEvent.isComposing && event.target instanceof HTMLInputElement) {
            event.preventDefault();
          }
        }}
        onSubmit={(event) => {
          event.preventDefault();
          if (readOnly || photoBusy || (reviewing && !merchantName(draft.store))) return;
          const total = validateDraft();
          if (total == null) return;
          // A filled 加新品項 row the user never confirmed with ＋ still counts.
          const pendingNewItem = (newItem.desc.trim() || newItem.amount)
            ? [{ ...newItem, id: newId(), desc: newItem.desc.trim() || '未命名品項' }]
            : [];
          const finalLineItems = [...(draft.lineItems || []), ...pendingNewItem];
          const nextOriginalCurrency = draft.originalCurrency || draft.currency || currencyForDate(draft.date);
          const nextCurrency = draft.currency || draft.originalCurrency || currencyForDate(draft.date);
          const prevOriginalCurrency = receipt?.originalCurrency || receipt?.currency;
          const currencyChanged = !receipt
            || (nextCurrency !== (receipt.currency || prevOriginalCurrency))
            || (nextOriginalCurrency !== prevOriginalCurrency);
          // Preserve original-currency amounts / pinned-rate rows: only rewrite originalAmount
          // when the currency changed or the field is missing. A same-currency total correction
          // still mirrors the new total.
          const totalCorrected = !receipt || total !== Number(receipt.total);
          // 原金額 mirrors 金額 only when both currencies are the same. A foreign originalAmount
          // (or a pinned-rate row) must survive a total correction — it lives in a different
          // currency the 金額 field does not edit.
          const originalMirrorsTotal = nextOriginalCurrency === nextCurrency;
          const keepOriginalAmount = !!receipt
            && receipt.originalAmount != null
            && !currencyChanged
            && (!totalCorrected || !originalMirrorsTotal);
          if (allocation.showProblem()) return;
          if (receipt?.visibility === 'private' && (!privacyEligible || draft.visibility !== 'private')
            && !window.confirm('這筆原本只有你看得到。儲存後會改為全團可見，確定繼續？')) return;
          onSave({
            ...draft,
            ...allocation.result.fields,
            store: reviewing ? merchantName(draft.store) : draft.store.trim() || '未命名',
            total,
            originalAmount: keepOriginalAmount && receipt ? Number(receipt.originalAmount) : total,
            originalCurrency: nextOriginalCurrency,
            currency: nextCurrency,
            beneficiaryId: draft.splitMode === 'private' ? allocation.result.fields.beneficiaryId || draft.beneficiaryId : undefined,
            splitMode: draft.splitMode || 'shared',
            // 鎖定匯率：pinned 就 stamp 用户輸入嘅匯率；HKD 永遠 1:1 唔使 pin。
            // Existing receipts keep their saved rate until the user explicitly changes it.
            exchangeRate: editPerHkd,
            // Only an explicit monetary edit replaces the historical HKD snapshot.
            hkdAmount: totalCorrected || currencyChanged || editPerHkd !== Number(receipt?.exchangeRate)
              ? (editCurrencyCode === 'HKD' ? total : receiptHkd(total, editPerHkd))
              : receipt?.hkdAmount,
            exchangeRatePinned: draft.exchangeRatePinned && editCurrencyCode !== 'HKD' ? true : undefined,
            visibility: privacyEligible && draft.visibility === 'private' ? 'private' : undefined,
            // Photo replaced/deleted in this edit session must re-upload (or clear cloud path).
            ...(receipt?.photoThumb !== draft.photoThumb
              ? {
                _photoSyncedToSupabase: false,
                supabasePhotoPath: undefined,
                _photoSyncAttempts: 0,
                _photoSyncedToNotion: false,
                _photoBodyBlockAdded: false,
                notionFileUploadId: undefined,
              }
              : {}),
            lineItems: finalLineItems.length ? finalLineItems : undefined,
            itemsText: itemRowsMode
              ? (finalLineItems.length ? serializeLineItems(finalLineItems, editPrefix) : '')
              : draft.itemsText,
          });
        }}
      >
        <div className="modal-head">
          <h2 id="receipt-editor-title">{reviewing ? '核對郵件收據' : receipt ? (foreignOwned ? '旅伴紀錄' : '編輯紀錄') : '手動記一筆'}</h2>
          <button type="button" className="icon-btn" aria-label="關閉記帳視窗" onClick={onCancel}>×</button>
        </div>
        <div className="receipt-editor-fields">
        {conflicted && <p className="receipt-review-note field-hint" role="status">本機同雲端版本唔一致。請關閉視窗，喺紀錄頁比較兩個版本後再修改。</p>}
        {reviewing && <p className="receipt-review-note field-hint" role="status">
          {readOnly ? '呢筆收據尚未入帳。' : '尚未入帳。請核對店名、日期、金額、貨幣同付款人；確認後先計入開支。'}
        </p>}
        {captureIssue && <p className="muted field-hint" role="status">{captureIssue}</p>}
        {foreignOwned && (
          <p className="muted field-hint" style={{ margin: '0 0 8px' }}>👤 呢筆由 {ownerLabel} 記錄，全團可見，僅建立者可修改或刪除。</p>
        )}

        <label>店名 / 項目
          <input data-modal-initial-focus={startInCalculator && window.matchMedia('(pointer: coarse)').matches ? undefined : true} value={draft.store} required={reviewing} onChange={(e) => set('store', e.target.value)} disabled={readOnly} />
        </label>
        {import.meta.env.VITE_GOOGLE_MAPS_MCP === '1' && !readOnly && currentUserId && (
          <ReceiptPlaceMatch
            key={JSON.stringify([currentUserId, activeTrip(state).id, draft.id, draft.store])}
            state={state}
            accountId={currentUserId}
            merchant={draft.store.trim()}
          />
        )}
        <div className="receipt-money">
          <label htmlFor="receipt-total">金額</label>
          <div className="receipt-money-row">
            <select aria-label="貨幣" value={draft.currency || draft.originalCurrency || currencyForDate(draft.date)} disabled={readOnly} onChange={(e) => {
              setDraft((d) => ({ ...d, originalCurrency: e.target.value, currency: e.target.value, exchangeRate: undefined, exchangeRatePinned: undefined }));
            }}>
              {SUPPORTED_CURRENCIES.map((code) => <option key={code} value={code}>{code}</option>)}
            </select>
            <input id="receipt-total" ref={amountRef} aria-label="金額" type="text" inputMode="decimal" placeholder="0.00"
              value={totalInput} disabled={readOnly} aria-required="true" aria-invalid={!!amountError}
              aria-describedby={amountError ? 'receipt-amount-error' : undefined} data-long={totalInput.length > 9}
              onChange={e => setTotalInput(e.target.value)} onBlur={() => setAmountTouched(true)} />
            {!readOnly && <CalculatorButton label="金額" currency={editCurrencyCode} exchange={amountExchange} initial={totalInput} onApply={setTotalInput} />}
          </div>
          {amountError && <small id="receipt-amount-error" className="receipt-field-error" role="alert">{amountError}</small>}
        </div>
        {editCurrencyCode !== 'HKD' && (() => {
          // Show the rate used by this draft, including an existing receipt's historical rate.
          const appFixed = settingsFixedRate(state, editCurrencyCode);
          const liveRate = knownLiveRate(state, editCurrencyCode);
          const presets = [
            appFixed ? { key: 'settings', label: '設定固定匯率', rate: appFixed } : null,
            liveRate ? { key: 'live', label: '即時匯率', rate: liveRate } : null,
            editCurrencyCode === savedCurrency && receipt?.exchangeRate && Number(receipt.exchangeRate) > 0 ? { key: 'saved', label: '此單原有匯率', rate: Number(receipt.exchangeRate) } : null,
          ].filter((preset): preset is { key: string; label: string; rate: number } => !!preset)
            .filter((preset, index, list) => list.findIndex((other) => Math.abs(other.rate - preset.rate) < 1e-9) === index);
          const amountHkd = parsedTotal == null || invalidPinnedRate ? '—' : formatReceiptAmount(hkdOfItem(parsedTotal));
          const autoRateLabel = savedPerHkd > 0 ? '此單原有匯率' : appFixed ? '設定固定匯率' : liveRate === editPerHkd ? '最新參考' : '參考匯率';
          return (
            <div className="receipt-rate-pin">
              <div className="receipt-rate-head">
                <span>匯率（1 HKD = {editCurrencyCode}）</span>
                <SegmentedControl disabled={readOnly} ariaLabel="收據匯率" value={draft.exchangeRatePinned ? 'pinned' : 'auto'}
                  options={[{ value: 'auto', label: autoRateLabel }, { value: 'pinned', label: '鎖定匯率' }]}
                  onChange={(mode) => {
                    if (readOnly) return;
                    if (mode === 'pinned') pinRate(Number(draft.exchangeRate) > 0 ? Number(draft.exchangeRate) : currentPerHkd);
                    // Return to this receipt's original rate, or the setting for a new currency.
                    else setDraft((d) => ({ ...d, exchangeRatePinned: undefined, exchangeRate: editCurrencyCode === savedCurrency ? receipt?.exchangeRate : undefined }));
                  }} />
              </div>
              {draft.exchangeRatePinned ? (
                <div className="receipt-rate-locked">
                  <div className="receipt-rate-input">
                    <span>鎖定匯率</span>
                    <div className="calc-field-row">
                      <input ref={rateRef} aria-label={`鎖定匯率（1 HKD = ${editCurrencyCode}）`} type="text" inputMode="decimal" value={rateInput} disabled={readOnly} aria-required="true" aria-invalid={!!rateError} aria-describedby={rateError ? 'receipt-rate-error' : undefined} onBlur={() => setRateTouched(true)} onChange={(e) => {
                        setRateInput(e.target.value);
                        const val = validAmount(e.target.value);
                        set('exchangeRate', val != null && val > 0 && val <= 1_000_000 ? val : undefined);
                      }} />
                      {!readOnly && <CalculatorButton label="鎖定匯率" kind="rate" currency={editCurrencyCode} initial={rateInput} onApply={value => pinRate(Number(value), value)} />}
                    </div>
                    {rateError && <small id="receipt-rate-error" className="receipt-field-error" role="alert">{rateError}</small>}
                  </div>
                  {presets.length > 0 && (
                    <div className="receipt-rate-presets" role="group" aria-label="快速選擇匯率">
                      {presets.map((preset) => (
                        <button key={preset.key} type="button" disabled={readOnly}
                          aria-pressed={Math.abs(Number(draft.exchangeRate) - preset.rate) < 1e-9}
                          onClick={() => pinRate(preset.rate)}>
                          <small>{preset.label}</small><b>{formatRate(preset.rate)}</b>
                        </button>
                      ))}
                    </div>
                  )}
                  <small className="muted field-hint">匯率已鎖定 · 約 HK$ {amountHkd}</small>
                </div>
              ) : (
                <p className="receipt-rate-current">
                  <b>{formatRate(editPerHkd)}</b>
                  <span>{autoRateLabel} · 折合約 HK$ {amountHkd}</span>
                </p>
              )}
            </div>
          );
        })()}
        <div className="form-grid form-grid--pair receipt-when">
          <label>日期
            <input ref={dateRef} aria-label="日期" type="date" value={draft.date} aria-required="true" aria-invalid={!!dateError} aria-describedby={dateError ? 'receipt-date-error' : undefined} onChange={(e) => set('date', e.target.value)} disabled={readOnly} />
            {dateError && <small id="receipt-date-error" className="receipt-field-error" role="alert">{dateError}</small>}
          </label>
          <label>時間
            <input type="time" value={draft.time || ''} onChange={(e) => set('time', e.target.value)} disabled={readOnly} />
          </label>
        </div>
        {!readOnly && <TravelNow zone={receiptTimeZone(state, itinerary)} onChoose={(day, time) => {
          set('date', day);
          set('time', time);
        }} />}
        <div className="form-grid form-grid--pair">
          <label>類別
            <select value={draft.category} onChange={(e) => set('category', e.target.value as CategoryId)} disabled={readOnly}>
              {CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label>支付
            <select value={draft.payment} onChange={(e) => set('payment', e.target.value as PaymentId)} disabled={readOnly}>
              <option value="">未提供付款方式</option>
              {PAYMENTS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
        </div>
        <div className="form-grid form-grid--pair">
          <label>付款人
            <select aria-label="付款人" value={draft.personId || first?.id || ''} disabled={readOnly || allocation.draft.multiple}
              onChange={e => set('personId', e.target.value)}>
              {effectivePayerId && !persons.some(p => p.id === effectivePayerId) && <option value={effectivePayerId}>請重新選擇</option>}
              {persons.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label>分帳
            <select aria-label="分帳" value={draft.splitMode || 'shared'} onChange={(e) => set('splitMode', e.target.value as SplitMode)} disabled={readOnly}>
              <option value="shared">共同分帳</option>
              <option value="private">私人 / 代付</option>
            </select>
          </label>
        </div>
        {allocation.draft.multiple && <small className="muted field-hint">以「多人付款」明細為準。</small>}
        {draft.splitMode === 'private' && (
          <label>受惠人
            <select aria-label="受惠人" value={draft.beneficiaryId || draft.personId || first?.id || ''} onChange={(e) => set('beneficiaryId', e.target.value)} disabled={readOnly}>
              {persons.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
        )}
        <AllocationFields allocation={allocation} />
        <label>可見度
          {/* Locked to 全團可見 unless the record is personal (私人 split, no cross 代付) —
              a hidden record must never change another member's balance. */}
          <select
            aria-label="可見度"
            value={privacyEligible ? (draft.visibility || 'trip') : 'trip'}
            disabled={!privacyEligible || readOnly}
            onChange={(e) => set('visibility', e.target.value === 'private' ? 'private' : undefined)}
          >
            <option value="trip">全團可見</option>
            <option value="private">🔒 只有自己</option>
          </select>
          {!privacyEligible && <small className="muted field-hint">揀「私人」並取消代付，先可以隱藏呢筆</small>}
          {privacyEligible && draft.visibility === 'private' && <small className="muted field-hint">同步後只限自己查看，新內容唔會傳到 Notion。之前分享或備份嘅副本可能仍然保留。</small>}
        </label>
        <label>地址 / 地圖搜尋
          <input value={draft.address || ''} onChange={(e) => set('address', e.target.value)} placeholder="例：名古屋市中村区名駅4-6-25" disabled={readOnly} />
        </label>
        <label>訂位編號
          <input value={draft.bookingRef || ''} onChange={(e) => set('bookingRef', e.target.value)} placeholder="例如 KNR358047" disabled={readOnly} />
        </label>
        {itemRowsMode ? (
          <div className="receipt-items-editor">
            <span className="receipt-items-label">品項</span>
            {(draft.lineItems || []).map((item, idx) => (
              <div className="receipt-item-row" key={item.id || idx}>
                <ItemLineInput
                  item={item}
                  prefix={editPrefix}
                  hkdOf={hkdOfItem}
                  fromHkd={fromHkdAmount}
                  ariaLabel={`品項 ${idx + 1}`}
                  disabled={readOnly || invalidPinnedRate}
                  onCommit={(next) => updateItem(idx, next)}
                />
                {!readOnly && <CalculatorButton label={`品項 ${idx + 1}`} currency={editCurrencyCode} exchange={itemExchange} initial={String(item.amount)}
                  disabled={invalidPinnedRate} onApply={value => updateItem(idx, { amount: Number(value) })} />}
                <button type="button" className="icon-btn receipt-item-remove" aria-label={`刪除品項 ${idx + 1}`} disabled={readOnly} onClick={() => removeItem(idx)}>×</button>
              </div>
            ))}
            <div className="receipt-item-row receipt-item-row--new">
              <ItemLineInput
                item={newItem}
                prefix={editPrefix}
                hkdOf={hkdOfItem}
                fromHkd={fromHkdAmount}
                ariaLabel="新品項"
                placeholder={`加新品項…   ${editPrefix}金額   HK$`}
                disabled={readOnly || invalidPinnedRate}
                onCommit={setNewItem}
              />
              {!readOnly && <CalculatorButton label="新品項" currency={editCurrencyCode} exchange={itemExchange} initial={String(newItem.amount)}
                disabled={invalidPinnedRate} onApply={value => setNewItem(current => ({ ...current, amount: Number(value) }))} />}
              <button type="button" className="icon-btn receipt-item-add" aria-label="新增品項" disabled={readOnly || (!newItem.desc.trim() && !newItem.amount)} onClick={appendNewItem}>＋</button>
            </div>
          </div>
        ) : (
          <label>品項
            <textarea value={draft.itemsText || ''} onChange={(e) => set('itemsText', e.target.value)} rows={6} disabled={readOnly} />
          </label>
        )}
        <label>備註
          <textarea value={draft.note || ''} onChange={(e) => set('note', e.target.value)} rows={3} disabled={readOnly} />
        </label>
        <input ref={photoRef} hidden type="file" accept="image/*" onChange={(e) => attachPhoto(e.target.files?.[0])} />
        {photoError && <p role="alert">{photoError}</p>}
        {photoBusy && <p role="status">整理收據相片中…</p>}
        <div className="photo-tools">
          {(draft.photoThumb || draft.photoUrl) && (
            <button className="photo-thumb" type="button" onClick={() => setViewPhoto(draft)}>
              <img
                src={safePhotoUrl(draft.photoUrl, draft.photoThumb)}
                alt="收據相片"
                onError={(e) => {
                  const thumbSrc = safePhotoUrl(draft.photoThumb);
                  if (thumbSrc && e.currentTarget.src !== thumbSrc) {
                    e.currentTarget.src = thumbSrc;
                  }
                }}
              />
            </button>
          )}
          <div className="photo-tool-buttons">
            {(draft.photoThumb || draft.photoUrl) && !readOnly && <button type="button" className="danger" disabled={photoBusy} onClick={() => setDraft((d) => ({
              ...d,
              photoThumb: '',
              photoUrl: '',
              _photoSyncedToSupabase: false,
              supabasePhotoPath: undefined,
              _photoSyncAttempts: 0,
              _photoSyncedToNotion: false,
              _photoBodyBlockAdded: false,
              notionFileUploadId: undefined,
            }))}>刪除相片</button>}
            {!readOnly && <button type="button" className="secondary" disabled={photoBusy} onClick={() => photoRef.current?.click()}>加入 / 更換收據相</button>}
            {!reviewing && onAddToItinerary && !readOnly && <button type="button" disabled={photoBusy} className="secondary" onClick={() => {
              const total = validateDraft();
              if (total == null) return;
              onAddToItinerary({ ...draft, store: draft.store.trim() || '未命名', total });
            }}>加入行程</button>}
          </div>
        </div>
        </div>
        <div className="modal-actions receipt-editor-actions">
          {receipt && onDelete && !readOnly
            ? <div className="receipt-delete-slot"><button type="button" className="danger" onClick={() => setShowDeleteConfirm(true)}>刪除</button></div>
            : null}
          <div className="receipt-final-actions">
            {readOnly
              ? <span className="muted" style={{ fontSize: '12px', alignSelf: 'center' }}>{conflicted ? '版本衝突 · 只可檢視' : viewerReadOnly ? '只可檢視（Viewer 權限）' : `由 ${ownerLabel} 記錄 · 只有建立者可以修改或刪除`}</span>
              : <button type="submit" disabled={photoBusy || (reviewing && !merchantName(draft.store))} className="primary">{reviewing ? '確認入帳' : '儲存'}</button>}
            <button type="button" className="secondary" onClick={onCancel}>取消</button>
          </div>
        </div>
      </form>
      {showDeleteConfirm && receipt && onDelete && (
        <div
          ref={deleteRef}
          className="modal-backdrop receipt-delete-confirm-backdrop"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="receipt-delete-confirm-title"
          aria-describedby="receipt-delete-confirm-description"
          onClick={() => setShowDeleteConfirm(false)}
        >
          <div className="modal receipt-delete-confirm" onClick={(event) => event.stopPropagation()}>
            <div className="modal-head">
              <h2 id="receipt-delete-confirm-title">確認刪除紀錄</h2>
            </div>
            <p id="receipt-delete-confirm-description" className="muted">
              確定刪除「{receipt.store || '未命名'}」？
            </p>
            <div className="modal-actions receipt-delete-confirm-actions">
              <button type="button" className="secondary" autoFocus onClick={() => setShowDeleteConfirm(false)}>取消</button>
              <button type="button" className="danger" onClick={() => {
                setShowDeleteConfirm(false);
                onDelete(receipt);
              }}>確認刪除</button>
            </div>
          </div>
        </div>
      )}
      {viewPhoto && (
        <ReceiptPhotoModal receipt={viewPhoto} onClose={() => setViewPhoto(null)} />
      )}
    </div>
  );
}
