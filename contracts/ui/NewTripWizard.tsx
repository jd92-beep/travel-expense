import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { calendarEntry, currencySuggestion, tripBudgetEntry } from '../trip-draft';
import { TripFlow } from './TripFlow';
import { newDates, TripDates, TripFunds, type Dates } from './TripFields';

export type Idea = { id: string; label: string; detail: string; source: 'online' | 'fallback' };
export type NewTrip = Dates & {
  name: string; destinationSummary: string; currency: string; budget: number; details: string;
};
interface Planner<T> {
  aiNotice?: string;
  local: (place: string) => Idea[];
  search: (place: string, signal: AbortSignal) => Promise<Idea[]>;
  plan: (input: NewTrip, ideas: Idea[], current: () => boolean) => Promise<{ trip: T; notice?: string } | { error: string }>;
}
type WizardProps<T> = {
  currencies: readonly string[];
  initialCurrency: string;
  icon?: ReactNode;
  onDismiss: () => void;
  manual: (input: NewTrip) => T;
  onCreate: (trip: T, notice?: string) => void;
  planner?: Planner<T>;
};

const steps = ['旅程資料', '出發同回程', '幣種同預算', '確認旅程'];

export function NewTripWizard<T>({ initialCurrency, currencies, icon, onDismiss, onCreate, manual, planner }: WizardProps<T>) {
  const [step, setStep] = useState(1);
  const [name, setName] = useState('');
  const [destination, setDestination] = useState('');
  const [dates, setDates] = useState(newDates);
  const [budget, setBudget] = useState('');
  const [baseline] = useState(() => currencies.includes(initialCurrency) ? initialCurrency : 'HKD');
  const [picked, pick] = useState('');
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [error, setError] = useState('');
  const [lookup, setLookup] = useState<'idle' | 'loading' | 'done' | 'error'>('idle');
  const [online, setOnline] = useState<Idea[]>([]);
  const dirty = useRef(false);
  const generation = useRef(0);
  const active = useRef(false);
  const request = useRef<AbortController | null>(null);
  const id = useId();
  const place = destination.trim();
  const suggestion = currencySuggestion(place);
  const currency = picked || (suggestion && currencies.includes(suggestion) ? suggestion : baseline);
  const calendar = calendarEntry(dates.startDate, dates.endDate);
  const funds = tripBudgetEntry(budget, currency);
  const ideas = [...(planner?.local(place) || []), ...online]
    .filter((item, index, items) => items.findIndex(other => other.label === item.label) === index).slice(0, 5);
  const dateSummary = dates.startDate + ' – ' + dates.endDate + ' · ' + calendar.count + ' 天';
  const valid = !!name.trim() && !calendar.error && !funds.error;
  const summary = <div className="tf-summary">
    <strong>{name.trim() || '新旅程'}{place && name.trim() !== place ? ' · ' + place : ''}</strong>
    <span>{calendar.error || dateSummary}</span>
    <span>{currency} · {funds.amount ? '預算 ' + funds.amount.toLocaleString('zh-HK') : '未設預算'} · 預設私人</span>
  </div>;

  useLayoutEffect(() => () => {
    request.current?.abort();
    generation.current++;
  }, []);
  function close() {
    if (discard) { setDiscard(false); return; }
    if (dirty.current || active.current) {
      // A pending analysis must never commit after the user starts cancelling.
      generation.current++;
      active.current = false;
      setBusy(false);
      setDiscard(true);
    } else onDismiss();
  }
  async function search() {
    if (!planner || !place || lookup === 'loading') return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLookup('loading');
    const limit = window.setTimeout(() => {
      controller.abort();
      setLookup('error');
    }, 8_000);
    controller.signal.addEventListener('abort', () => window.clearTimeout(limit), { once: true });
    try {
      const list = await planner.search(place, controller.signal);
      if (controller.signal.aborted) return;
      setOnline(list);
      setLookup('done');
    } catch {
      if (!controller.signal.aborted) setLookup('error');
    } finally { window.clearTimeout(limit); }
  }
  const suggestions = ideas.length > 0 && <div className="tf-wrap">
    {ideas.map(idea => <button type="button" key={idea.id} aria-pressed={details.includes(idea.detail)}
      onClick={() => {
        dirty.current = true;
        // Appending one idea must never destroy notes the traveller typed.
        setDetails(prev => prev.includes(idea.detail) ? prev : [prev, idea.detail].filter(Boolean).join('\n'));
      }}>{idea.label}</button>)}
  </div>;
  async function finish(plan: boolean) {
    if (!valid || funds.amount === null || active.current) return;
    active.current = true;
    const run = ++generation.current;
    const input = { name: name.trim(), destinationSummary: place || name.trim(), currency, budget: funds.amount, ...dates, details: details.trim() };
    setError('');
    setBusy(true);
    try {
      const result = plan && planner ? await planner.plan(input, ideas, () => run === generation.current) : { trip: manual(input) };
      if (run !== generation.current) return;
      if ('error' in result) { setError(result.error); return; }
      onCreate(result.trip, result.notice);
    } catch {
      if (run === generation.current) setError('未能建立旅程，資料已保留。請核對內容再試。');
    } finally {
      if (run === generation.current) { active.current = false; setBusy(false); }
    }
  }
  function go(next: number) {
    setError('');
    setStep(next);
  }
  const actions = discard ? <>
    <button type="button" onClick={() => setDiscard(false)}>繼續填寫</button>
    <button type="button" className="tf-primary" onClick={onDismiss}>放棄草稿</button>
  </> : <>
    {step === 1
      ? <button type="button" disabled={!valid || busy} onClick={() => finish(false)}>直接建立</button>
      : <button type="button" disabled={busy} onClick={() => go(step - 1)}>上一步</button>}
    {step < 4 ? <button type="button" className="tf-primary"
      disabled={busy || (step === 1 ? !name.trim() : step === 2 ? !!calendar.error : !valid)}
      onClick={() => go(step + 1)}>下一步</button>
      : <button type="button" className="tf-primary" disabled={!valid || busy}
        onClick={() => finish(false)}>建立旅程</button>}
  </>;

  return <TripFlow title={discard ? '放棄未儲存嘅旅程？' : steps[step - 1]} eyebrow={<>
    <span>建立新旅程</span>{!discard && <span lang="en">Step {step} of 4</span>}
  </>} icon={icon} progress={discard ? undefined : step * 25}
    stepKey={discard ? 0 : step} actions={actions} onDismiss={close} closeLabel={discard ? '返回草稿' : '關閉建立新旅程'}>
    {discard ? <p>放棄後唔會建立旅程，已填寫嘅資料亦唔會保存。</p> : <>
      {step === 1 && <>
        <label>旅程名稱
          <input required value={name} maxLength={130} autoComplete="off" placeholder="例如：名古屋櫻花祭"
            onChange={e => { setName(e.target.value); dirty.current = true; }} />
        </label>
        <label>目的地（選填）
          <input value={destination} autoComplete="off" maxLength={180} placeholder="例如：濟州、首爾、名古屋、東京"
            onChange={e => {
              request.current?.abort(); request.current = null;
              setLookup('idle'); setOnline([]); setDestination(e.target.value); dirty.current = true;
            }} />
        </label>
        {summary}
        <small>直接建立會採用上面嘅日期同幣種。想更改，請撳「下一步」。</small>
        {planner && place.length >= 2 && <div className="tf-field">
          <div className="tf-wrap">
            <button type="button" disabled={lookup === 'loading'} onClick={search}>
              {lookup === 'loading' ? '搜尋中…' : '用 Wikivoyage 搜尋景點'}
            </button>
            <small>只會傳送目的地。</small>
          </div>
          <p role="status">{lookup === 'error' ? '暫時搵唔到網上建議，可以照常建立旅程。' :
            lookup === 'done' ? (online.length ? '網上景點建議' : '未有相符嘅網上建議。') :
              ideas.length ? '離線景點建議 · 點選加入備註' : ''}</p>
          {suggestions}
        </div>}
      </>}
      {step === 2 && <TripDates value={dates} onChange={value => { dirty.current = true; setDates(value); }} />}
      {step === 3 && <TripFunds budget={budget} setBudget={text => { setBudget(text); if (text.trim()) pick(currency); }}
        currency={currency} currencies={currencies} setCurrency={pick} days={calendar.count} suggestion={suggestion} />}
      {step === 4 && <>
        {summary}
        <label>行程備註（選填）
          <textarea rows={3} maxLength={22000} value={details} disabled={busy} placeholder="例如：第一日去海邊，第二日逛市場。"
            onChange={e => { setDetails(e.target.value); setError(''); }} />
          <small>直接建立會將備註保留喺第一日，唔會使用 AI。</small>
        </label>
        {error && <p role="alert">{error}</p>}
        {planner && <fieldset disabled={busy} aria-busy={busy}>
          <div className="tf-summary">
            <strong>想先排好行程？</strong>
            <p id={id}>AI 會用旅程資料、預算、備註同景點建議安排每日行程。請勿貼上私人證件或付款資料。{planner.aiNotice}</p>
            <button type="button" disabled={!valid || busy} aria-describedby={id} onClick={() => finish(true)}>
              {busy ? 'AI 正在安排行程…' : '用 AI 排行程並建立'}
            </button>
          </div>
          {suggestions && <div className="tf-field">
            <span>{place || '目的地'} 景點靈感</span>{suggestions}
          </div>}
        </fieldset>}
      </>}
    </>}
  </TripFlow>;
}
