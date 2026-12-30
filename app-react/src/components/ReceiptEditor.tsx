import { TravelNow } from '../../../contracts/ui/TravelNow';
import { isReceiptConflict } from '../../../contracts/ledger-conflict';
import { activeTrip } from '../domain/trip/normalize';
import { privateEligible as canBePrivateReceipt } from '../../../contracts/repayment';
import { perHkdForCurrency, receiptHkd } from '../../../contracts/ledger-currency';
import { useModalAccessibility } from '../../../contracts/ui/useModalAccessibility';
import { useModalOpenClass } from '../../../contracts/ui/useModalOpenClass';
import { AllocationFields, useAllocation } from '../../../contracts/ui/AllocationFields';
import { PaymentEditor } from '../../../contracts/ui/PaymentEditor';
import { isAwaiting, isRepayment, merchantName } from '../../../contracts/settlement';
import { receiptEditable } from '../../../contracts/repayment';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CATEGORIES, PAYMENTS } from '../lib/constants';
import { SUPPORTED_CURRENCIES } from '../lib/currency';
import { getPersons, receiptTimeZone, todayForReceipts } from '../lib/domain';
import { changePhoto, hasCloudPhoto, resolvePhotoChange } from '../../../contracts/photo-change';
import { PhotoChangeNotice } from '../../../contracts/ui/PhotoChangeNotice';
import { prepareAttachment } from '../../../contracts/receipt-image';
import type { AppState, CategoryId, PaymentId, Receipt, SplitMode } from '../lib/types';
import { ReceiptPhotoModal, ReceiptThumbnail } from './ReceiptPhotoModal';

const newId = () => `manual_${Date.now()}_${Math.random().toString(16).slice(2)}`;
const MAX_RECEIPT_AMOUNT = 1_000_000_000;

function validAmount(value: string): number | null {
  const raw = value.trim();
  // Accept complete decimal amounts and conventional thousands grouping, never a numeric prefix.
  if (!/^(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?|\.\d+)$/.test(raw)) return null;
  const amount = Number(raw.replace(/,/g, ''));
  if (!Number.isFinite(amount) || amount < 0 || amount > MAX_RECEIPT_AMOUNT) return null;
  return amount;
}

type EditorProps = {
  state: AppState;
  receipt?: Receipt | null;
  captureIssue?: string;
  onCancel: () => void;
  currentUserId?: string;
  onSave: (receipt: Receipt) => void;
  onDelete?: (receipt: Receipt) => void;
  onAddToItinerary?: (receipt: Receipt) => void;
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
  onCancel,
  readOnly,
  conflicted,
  onSave,
  onDelete,
  onAddToItinerary,
}: EditorProps & { readOnly: boolean; conflicted?: boolean }) {
  const persons = useMemo(() => getPersons(state), [state]);
  const first = persons[0] || { id: '', name: '' };
  const reviewing = isAwaiting(receipt);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState('');
  const photoRevision = useRef(0);
  const photoRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);
  const [viewPhoto, setViewPhoto] = useState<false | 'draft' | 'cloud'>(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [draft, setDraft] = useState<Receipt>(() => receipt ? {
    ...receipt, store: reviewing ? merchantName(receipt.store) : receipt.store,
  } : {
    id: newId(),
    tripId: activeTrip(state).id,
    tripLinkSource: 'explicit',
    store: '',
    total: 0,
    date: todayForReceipts(state),
    category: 'food',
    payment: 'cash',
    personId: first?.id || '',
    splitMode: 'shared',
    createdAt: Date.now(),
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const [totalInput, setTotalInput] = useState(() => receipt?.total == null ? '' : String(receipt.total));
  const [originalInput, setOriginalInput] = useState<string | null>(null);
  const editorRef = useModalAccessibility(!showDeleteConfirm, onCancel);
  const deleteRef = useModalAccessibility(showDeleteConfirm, () => setShowDeleteConfirm(false));
  useModalOpenClass(true);
  const parsedTotal = validAmount(totalInput);
  const scanned = draft.source?.startsWith('react-ocr');
  const needsCurrency = scanned && !draft.currency && !draft.originalCurrency;
  const editCurrencyCode = draft.currency || draft.originalCurrency || state.tripCurrency;
  const currencyChanged = editCurrencyCode !== (receipt?.currency || receipt?.originalCurrency || state.tripCurrency);
  const originalDiffers = !!receipt && (receipt.originalCurrency !== receipt.currency
    || (receipt.originalAmount != null && receipt.originalAmount !== receipt.total));
  const originalText = originalInput ?? (originalDiffers && !currencyChanged && receipt?.originalAmount != null
    ? String(receipt.originalAmount) : totalInput);
  const effectivePayerId = draft.personId || first?.id || '';
  const allocation = useAllocation({
    initial: receipt, people: persons, ratios: state.shareRatios, total: parsedTotal, currency: editCurrencyCode,
    payer: effectivePayerId, beneficiaryId: draft.beneficiaryId, mode: draft.splitMode || 'shared', readOnly,
  });
  const privacyEligible = !allocation.draft.multiple && canBePrivateReceipt({ splitMode: draft.splitMode || 'shared', beneficiaryId: draft.beneficiaryId, personId: effectivePayerId });

  const set = <K extends keyof Receipt>(key: K, value: Receipt[K]) => setDraft((d) => ({ ...d, [key]: value }));

  async function attachPhoto(file?: File) {
    if (!file || readOnly || photoBusy) return;
    const revision = ++photoRevision.current;
    setPhotoBusy(true);
    setPhotoError('');
    try {
      const compressed = await prepareAttachment(file);
      if (!mountedRef.current || revision !== photoRevision.current) return;
      setDraft(d => changePhoto(d, compressed));
    } catch {
      if (mountedRef.current && revision === photoRevision.current) setPhotoError('加相失敗，請揀 24 MB 以內嘅 JPG 或 PNG。');
    } finally {
      if (mountedRef.current && revision === photoRevision.current) {
        setPhotoBusy(false);
        if (photoRef.current) photoRef.current.value = '';
      }
    }
  }


  return (
    <div ref={editorRef} className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="receipt-editor-title">
      <form
        className="modal sheet sticky-ledger-sheet"
        onKeyDown={event => {
          // Enter in a field is not consent to post a pending receipt.
          if (reviewing && event.key === 'Enter' && !event.nativeEvent.isComposing && event.target instanceof HTMLInputElement) {
            event.preventDefault();
          }
        }}
        onSubmit={(event) => {
          event.preventDefault();
          if (needsCurrency) return;
          const total = parsedTotal;
          if (readOnly || photoBusy || draft._photoChange?.conflict || (reviewing && !merchantName(draft.store))) return;
          const originalAmount = validAmount(originalText);
          if (total == null || originalAmount == null) {
            alert(`金額必須係 0 至 ${MAX_RECEIPT_AMOUNT.toLocaleString()} 之間嘅有效數字`);
            return;
          }
          if (!draft.date) { alert('請提供日期。'); return; }
          const rate = !currencyChanged && draft.exchangeRate && draft.exchangeRate > 0
            ? draft.exchangeRate : perHkdForCurrency(state, editCurrencyCode);
          if (allocation.showProblem()) return;
          if (receipt?.visibility === 'private' && (!privacyEligible || draft.visibility !== 'private')
            && !window.confirm('這筆原本只有你看得到。儲存後會改為全團可見，確定繼續？')) return;
          onSave({
            ...draft,
            ...allocation.result.fields,
            tripId: draft.tripId || activeTrip(state).id,
            tripLinkSource: draft.tripLinkSource || 'explicit',
            exchangeRate: rate,
            exchangeRatePinned: currencyChanged ? undefined : draft.exchangeRatePinned,
            hkdAmount: !currencyChanged && total === receipt?.total ? receipt?.hkdAmount
              : editCurrencyCode === 'HKD' ? total : receiptHkd(total, rate),
            visibility: privacyEligible && draft.visibility === 'private' ? 'private' : undefined,
            store: reviewing ? merchantName(draft.store) : draft.store.trim() || '未命名',
            total,
            originalAmount,
            originalCurrency: draft.originalCurrency || draft.currency || state.tripCurrency,
            currency: draft.currency || draft.originalCurrency || state.tripCurrency,
            beneficiaryId: draft.splitMode === 'private' ? allocation.result.fields.beneficiaryId || draft.beneficiaryId : undefined,
            splitMode: draft.splitMode || 'shared',
          });
        }}
      >
        <div className="modal-head">
          <h2 id="receipt-editor-title">{reviewing ? '核對郵件收據' : receipt ? '編輯紀錄' : '手動記一筆'}</h2>
          <button type="button" className="icon-btn" aria-label="關閉記帳視窗" onClick={onCancel}>×</button>
        </div>

        {readOnly && !conflicted && <p className="muted" role="status">只可檢視：僅建立者可編輯或刪除此紀錄。</p>}
        <div className="expense-editor-scroll">
        {conflicted && <p className="receipt-review-note field-hint" role="status">本機同雲端版本唔一致。請關閉視窗，喺紀錄頁比較兩個版本後再修改。</p>}
        {reviewing && <p className="receipt-review-note field-hint" role="status">
          {readOnly ? '呢筆收據尚未入帳。' : '尚未入帳。請核對店名、日期、金額、貨幣同付款人；確認後先計入開支。'}
        </p>}
        {scanned && !state.receipts.some(r => r.id === draft.id) && !captureIssue &&
          <p className="receipt-review-note field-hint" role="status">
            {needsCurrency ? '請選擇原單貨幣，唔會自動套用行程貨幣。' : '請核對收據，儲存後先入帳。'}
          </p>}
        {captureIssue && <p className="muted field-hint" role="status">{captureIssue}</p>}
        <fieldset disabled={readOnly} className="expense-editor-fields">
        <label>店名 / 項目
          <input value={draft.store} required={reviewing} onChange={(e) => set('store', e.target.value)} data-modal-initial-focus />
        </label>
        <div className="form-grid">
          <label>日期
            <input type="date" value={draft.date} onChange={(e) => set('date', e.target.value)} />
          </label>
          <label>時間
            <input type="time" value={draft.time || ''} onChange={(e) => set('time', e.target.value)} />
          </label>
        </div>
        {!readOnly && <TravelNow zone={receiptTimeZone(state)} onChoose={(day, time) => {
          set('date', day);
          set('time', time);
        }} />}
        <div className="form-grid">
          <label>金額
            <input aria-label="金額" type="text" inputMode="decimal" value={totalInput} onChange={e => setTotalInput(e.target.value)} />
          </label>
          <label>原貨幣
            <select aria-label="貨幣" required value={needsCurrency ? '' : editCurrencyCode} onChange={(e) => {
              set('originalCurrency', e.target.value);
              set('currency', e.target.value);
            }}>
              {needsCurrency && <option disabled value="">請選擇</option>}
              {SUPPORTED_CURRENCIES.map((code) => <option key={code} value={code}>{code}</option>)}
            </select>
          </label>
        </div>
        <div className="form-grid">
          <label>原金額
            <input type="text" inputMode="decimal" value={originalText} onChange={e => setOriginalInput(e.target.value)} />
          </label>
          <label>Booking Ref
            <input value={draft.bookingRef || ''} onChange={(e) => set('bookingRef', e.target.value)} placeholder="KNR358047 / booking id" />
          </label>
        </div>
        <div className="form-grid">
          <label>類別
            <select value={draft.category} onChange={(e) => set('category', e.target.value as CategoryId)}>
              {CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
          <label>支付
            <select value={draft.payment} onChange={(e) => set('payment', e.target.value as PaymentId)}>
              <option value="">未提供付款方式</option>
              {PAYMENTS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
        </div>
        <div className="form-grid">
          <label>付款人
            <select aria-label="付款人" value={draft.personId || first?.id || ''} disabled={readOnly || allocation.draft.multiple}
              onChange={e => set('personId', e.target.value)}>
              {effectivePayerId && !persons.some(p => p.id === effectivePayerId) && <option value={effectivePayerId}>請重新選擇</option>}
              {persons.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label>分帳
            <select aria-label="分帳" disabled={readOnly} value={draft.splitMode || 'shared'} onChange={(e) => set('splitMode', e.target.value as SplitMode)}>
              <option value="shared">共同分帳</option>
              <option value="private">私人 / 代付</option>
            </select>
          </label>
        </div>
        {allocation.draft.multiple && <small className="muted field-hint">以「多人付款」明細為準。</small>}
        {draft.splitMode === 'private' && (
          <label>受惠人
            <select aria-label="受惠人" value={draft.beneficiaryId || draft.personId || first?.id || ''} onChange={(e) => set('beneficiaryId', e.target.value)}>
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
          <input value={draft.address || ''} onChange={(e) => set('address', e.target.value)} placeholder="例：名古屋市中村区名駅4-6-25" />
        </label>
        <label>品項
          <textarea value={draft.itemsText || ''} onChange={(e) => set('itemsText', e.target.value)} rows={3} />
        </label>
        <label>備註
          <textarea value={draft.note || ''} onChange={(e) => set('note', e.target.value)} rows={3} />
        </label>
        </fieldset>
        <input disabled={readOnly} ref={photoRef} hidden type="file" accept="image/*" onChange={(e) => attachPhoto(e.target.files?.[0])} />
        {photoError && <p role="alert">{photoError}</p>}
        {photoBusy && <p role="status">整理收據相片中…</p>}
        {!readOnly && !photoBusy && <PhotoChangeNotice draft={draft} original={receipt} onChange={setDraft} onInspect={() => setViewPhoto('cloud')} />}
        <div className="photo-tools">
          {(draft.photoThumb || draft.photoUrl || draft.supabasePhotoPath) && (
            <button className="photo-thumb" type="button" aria-label="查看收據相片" aria-haspopup="dialog" onClick={() => setViewPhoto('draft')}>
              <ReceiptThumbnail receipt={draft} />
            </button>
          )}
          {!readOnly && <button type="button" className="secondary" disabled={photoBusy} onClick={() => photoRef.current?.click()}>加入 / 更換收據相</button>}
          {!readOnly && (draft.photoThumb || draft.photoUrl || draft.supabasePhotoPath || onAddToItinerary) && (
            <div className="photo-secondary-actions">
              {(draft.photoThumb || draft.photoUrl || draft.supabasePhotoPath) && <button type="button" className="danger"
                disabled={photoBusy} onClick={() => setDraft(d => changePhoto(d))}>
                {hasCloudPhoto(draft) ? '移除相片' : '刪除相片'}
              </button>}
              {!reviewing && onAddToItinerary && <button type="button" className="secondary" onClick={() => {
                const total = parsedTotal;
                if (total == null) {
                  alert(`金額必須係 0 至 ${MAX_RECEIPT_AMOUNT.toLocaleString()} 之間嘅有效數字`);
                  return;
                }
                onAddToItinerary({ ...draft, store: draft.store.trim() || '未命名', total });
              }}>加入行程</button>}
            </div>
          )}
        </div>

        </div>
        <div className="modal-actions receipt-editor-actions">
          <div className="receipt-delete-slot">
            {receipt && onDelete && !readOnly ? <button type="button" className="danger" onClick={() => setShowDeleteConfirm(true)}>刪除</button> : null}
          </div>
          <div className="receipt-final-actions">
            {!readOnly && <button type="submit" disabled={needsCurrency || photoBusy || !!draft._photoChange?.conflict || (reviewing && !merchantName(draft.store))} className="primary">{reviewing ? '確認入帳' : '儲存'}</button>}
            <button type="button" className="secondary" onClick={onCancel}>取消</button>
          </div>
        </div>
      </form>
      {showDeleteConfirm && receipt && onDelete && (
        <div
          className="modal-backdrop receipt-delete-confirm-backdrop"
          ref={deleteRef} role="alertdialog"
          aria-modal="true"
          aria-labelledby="receipt-delete-confirm-title"
          aria-describedby="receipt-delete-confirm-description"
        >
          <div className="modal receipt-delete-confirm">
            <div className="modal-head">
              <h2 id="receipt-delete-confirm-title">確認刪除紀錄</h2>
            </div>
            <p id="receipt-delete-confirm-description" className="muted">
              你即將刪除「{receipt.store || '未命名'}」。確認後會移除呢筆消費紀錄；按取消會返回編輯畫面。
            </p>
            <div className="modal-actions receipt-delete-confirm-actions">
              <button type="button" className="secondary" onClick={() => setShowDeleteConfirm(false)}>取消</button>
              <button type="button" className="danger" onClick={() => {
                setShowDeleteConfirm(false);
                onDelete(receipt);
              }}>確認刪除</button>
            </div>
          </div>
        </div>
      )}
      {viewPhoto && (
        <ReceiptPhotoModal receipt={viewPhoto === 'cloud' ? resolvePhotoChange(draft, 'cloud') : draft} onClose={() => setViewPhoto(false)} />
      )}
    </div>
  );
}
