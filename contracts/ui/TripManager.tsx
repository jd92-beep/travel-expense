import { useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { currencyOfTrip, tripEditKey } from '../trip-currency';
import { calendarEntry, currencySuggestion, localDate, tripBudgetEntry } from '../trip-draft';
import { canArchive, tripDisposition, type TripLibrary, type Impact } from '../trip-lifecycle';
import { editError, tripForm, type ManagerTrip, type TripEdit, type TripForm } from '../trip-management';
import { BudgetFields } from './BudgetFields';
import { ConfirmArchive, TripDisposition } from './TripDisposition';
import './trip-manager.css';

type NewTrip = { name: string; destinationSummary: string; startDate: string; endDate: string; budget: number; currency: string };
type Props = {
  state: TripLibrary & Parameters<typeof BudgetFields>[0]['state'];
  scope: string; trips: ManagerTrip[]; current: ManagerTrip; currencies: readonly string[];
  select: (id: string) => void;
  create: (data: NewTrip) => void;
  edit: (change: TripEdit) => void;
  discard: (info: Impact, typed: string) => void;
  itinerary?: ReactNode; guide?: ReactNode; expanded?: boolean;
};

function Currency({ codes, value, onChange }: { codes: readonly string[]; value: string; onChange: (code: string) => void }) {
  return <label>目的地貨幣
    <select value={value} onChange={e => onChange(e.target.value)}>
      {Array.from(new Set([...codes, value])).map(code => <option key={code}>{code}</option>)}
    </select>
  </label>;
}

function NewTripPanel({ create, currencies, guide, locked }: Pick<Props, 'create' | 'currencies' | 'guide'> & { locked: boolean }) {
  const empty = { name: '', destination: '', currency: '', budget: '', start: '', end: '' };
  const [draft, setDraft] = useState(empty);
  const [open, setOpen] = useState(false);
  const startDate = draft.start || localDate();
  const endDate = draft.end || startDate;
  const currency = draft.currency || currencySuggestion(draft.destination || draft.name) || 'JPY';
  const budget = tripBudgetEntry(draft.budget, currency);
  const calendar = calendarEntry(startDate, endDate);
  const disabled = !!(locked || !draft.name.trim() || calendar.error || budget.error);
  function submit() {
    if (disabled || budget.amount == null) return;
    create({ name: draft.name.trim(), destinationSummary: draft.destination.trim() || draft.name.trim(),
      currency, budget: budget.amount, startDate, endDate });
    setDraft(empty);
    setOpen(false);
  }
  return <div className={'settings-trip-panel settings-trip-panel--collapsible' + (open ? ' open' : '')}>
    <PanelToggle open={open} change={setOpen} id="new" title="建立新旅程" eyebrow="New trip" />
    {open && <div id="settings-trip-new-panel" className="settings-trip-panel-body">
      {guide}
      <div className="form-grid">
        <label>新旅程名<input placeholder="例如：首爾 2026" value={draft.name}
          onChange={e => setDraft({ ...draft, name: e.target.value })} /></label>
        <label>目的地摘要<input placeholder="例如：首爾、釜山" value={draft.destination}
          onChange={e => setDraft({ ...draft, destination: e.target.value })} /></label>
      </div>
      <div className="form-grid">
        <label>開始日期<input type="date" value={draft.start} onChange={e => setDraft({ ...draft, start: e.target.value })} /></label>
        <label>結束日期<input type="date" value={draft.end} min={draft.start || undefined}
          onChange={e => setDraft({ ...draft, end: e.target.value })} /></label>
      </div>
      <p role="status">{calendar.error || (startDate + ' 至 ' + endDate + ' · ' + calendar.count + ' 天')}</p>
      <div className="form-grid">
        <label>預算 · {currency}<input value={draft.budget} inputMode="decimal" maxLength={24}
          aria-invalid={!!budget.error} placeholder="選填，稍後可設定"
          onChange={e => setDraft({ ...draft, budget: e.target.value, currency })} /></label>
        <Currency codes={currencies} value={currency} onChange={currency => setDraft({ ...draft, currency })} />
      </div>
      {budget.error && <p role="alert">{budget.error}</p>}
      {locked && <p role="status">請先儲存或放棄旅程修改。</p>}
      <button type="button" className="primary" disabled={disabled} onClick={submit}>建立並切換</button>
    </div>}
  </div>;
}

function PanelToggle({ id, title, eyebrow, label, open, change }: {
  id: string; title: string; eyebrow: string; label?: string; open: boolean; change: (v: boolean) => void;
}) {
  return <button className="settings-trip-panel-toggle" type="button" aria-expanded={open}
    aria-controls={'settings-trip-' + id + '-panel'} onClick={() => change(!open)}>
    <span className="tm-title"><span className="eyebrow">{eyebrow}</span><strong>{title}</strong></span>
    {label && <span className="pill">{label}</span>}
    <svg className="settings-trip-panel-chevron" aria-hidden="true" width="19" height="19" viewBox="0 0 24 24">
      <path d="M5 9l7 7 7-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  </button>;
}

export function TripManager({ state, scope, trips, current, currencies, create, select, edit, discard, itinerary, guide, expanded }: Props) {
  const [choice, setChoice] = useState<{ active: string; target: string }>();
  const [draft, setDraft] = useState<TripForm>();
  const [open, setOpen] = useState(!!expanded);
  const [confirmation, setConfirmation] = useState<Impact>();
  const [saving, setSaving] = useState<TripForm>();
  const [notice, setNotice] = useState('');
  const chosen = choice?.active === current.id ? choice.target : current.id;
  const selected = trips.find(t => t.id === (draft?.id || chosen));
  const target = selected || current;
  const dirty = !!selected && !!draft;
  const form = dirty ? draft : tripForm(target);
  const error = editError(state, target, form);
  const stale = form.base !== tripEditKey(target);
  const readonly = target.sharing?.role === 'viewer';
  const info = useMemo(() => tripDisposition(state, target.id), [state, target.id]);
  const active = target.id === current.id;
  function update(change: Partial<TripForm>) {
    setNotice('');
    setDraft({ ...form, ...change });
  }
  function save() {
    if (error || !dirty || !info || saving) return;
    if (info.linked && !!target.archived !== form.archived && !confirmation) {
      setConfirmation(info);
      return;
    }
    if (confirmation && confirmation.signature !== info.signature) return;
    setSaving(form);
    edit({ form, now: Date.now(), confirmation });
    setConfirmation(undefined);
  }
  // Never announce success before the functional state transition. A delayed
  // pull may have invalidated the base, or the last other trip may be gone.
  useLayoutEffect(() => {
    if (draft && !selected) {
      setDraft(undefined);
      setConfirmation(undefined);
      setNotice('所選旅程已不可用。');
    }
    if (!saving) return;
    setSaving(undefined);
    const saved = trips.find(t => t.id === saving.id);
    if (!saved || tripEditKey(saved) === saving.base || !!saved.archived !== saving.archived ||
      saved.name !== saving.name.trim() || saved.startDate !== saving.start || saved.endDate !== saving.end) {
      setNotice('旅程已變更，未有套用修改。請重新核對。');
      return;
    }
    setDraft(undefined);
    setNotice('已更新「' + saved.name + '」，等候同步。');
  }, [trips, draft, saving, selected]);
  return <div className="settings-trip-manager tm-library">
    <div className="settings-trip-panel settings-trip-panel--active">
      <div className="tm-current">
        <span className="tm-title"><span className="eyebrow">而家用緊</span><strong>{current.name}</strong></span>
        <span className="pill">{currencyOfTrip(current)}</span>
      </div>
      <label>選擇旅程
        <select value={target.id} disabled={dirty} onChange={e => {
          setNotice('');
          setChoice({ active: current.id, target: e.target.value });
        }}>
          {trips.map(t => <option key={t.id} value={t.id}>
            {t.id === current.id ? '[使用中] ' : t.archived ? '[已封存] ' : ''}
            {t.name} ({t.startDate || '未設定日期'})
          </option>)}
        </select>
      </label>
      {!active && <div className="tm-target">
        <p>管理緊「{target.name}」 · {currencyOfTrip(target)} · {info?.count ?? 0} 筆紀錄</p>
        {target.archived ? <p>已封存。喺旅程資料改為「進行中」並儲存，再切換旅程。</p> :
          <button className="secondary" type="button" disabled={dirty} onClick={() => { setNotice(''); select(target.id); }}>切換至此旅程</button>}
      </div>}
      {dirty && <p role="status">尚有修改，請先儲存或放棄修改再切換。</p>}
      {notice && <p role="status">{notice}</p>}
    </div>
    <NewTripPanel create={data => { setNotice(''); create(data); }} currencies={currencies} guide={guide} locked={dirty} />
    <div className={'settings-trip-panel settings-trip-panel--edit settings-trip-panel--collapsible' + (open ? ' open' : '')}>
      <PanelToggle id="edit" open={open} change={setOpen} title="旅程資料" eyebrow="Edit selected trip"
        label={dirty ? '未儲存' : target.archived ? '已封存' : '進行中'} />
      {open && <div id="settings-trip-edit-panel" className="settings-trip-panel-body">
        <p className="tm-selected"><strong>{target.name}</strong> · 第 {target.version} 版 · {info?.count ?? 0} 筆紀錄</p>
        {error && <p role="status">{error}</p>}
        <fieldset disabled={readonly} className="tm-fields">
          <div className="form-grid">
            <label>旅程名<input value={form.name} onChange={e => update({ name: e.target.value })} /></label>
            <label>目的地摘要<input value={form.destination} onChange={e => update({ destination: e.target.value })} /></label>
          </div>
          <div className="form-grid">
            <label>開始日期<input type="date" value={form.start} onChange={e => update({ start: e.target.value })} /></label>
            <label>結束日期<input type="date" value={form.end} min={form.start || undefined} onChange={e => update({ end: e.target.value })} /></label>
          </div>
          <div className="form-grid">
            <BudgetFields key={form.base + form.currency} state={state} currency={form.currency}
              originalCurrency={currencyOfTrip(target)} original={target.budget || 0}
              text={form.budget} onChange={budget => update({ budget })} />
          </div>
          <div className="form-grid">
            <Currency codes={currencies} value={form.currency} onChange={currency => update({ currency })} />
            <label>旅程狀態
              <select disabled={!canArchive(target)} value={form.archived ? 'archived' : 'active'}
                onChange={e => update({ archived: e.target.value === 'archived' })}>
                <option value="active">進行中</option><option value="archived">已封存</option>
              </select>
            </label>
          </div>
        </fieldset>
        <div className="tm-save">
          {dirty && <button type="button" className="secondary" onClick={() => { setDraft(undefined); setNotice(''); }}>
            {stale ? '載入最新版本' : '放棄修改'}
          </button>}
          <button type="button" className="primary" disabled={readonly || !!error || !dirty || !!saving}
            onClick={save}>儲存旅程修改</button>
        </div>
        {active && !dirty && !readonly && itinerary}
        <TripDisposition info={info} state={state} scope={scope} id={target.id} blocked={dirty || readonly} discard={discard} />
        {confirmation && <ConfirmArchive name={confirmation.name} archive={form.archived} count={confirmation.count}
          cancel={() => setConfirmation(undefined)} confirm={save} stale={!!error || confirmation.signature !== info?.signature} />}
      </div>}
    </div>
  </div>;
}
