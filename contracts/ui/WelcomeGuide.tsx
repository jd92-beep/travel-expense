import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { buildParty, resizeParty, type GuideResult, type Invite, type Preferences, type NewTripInput } from '../trip-guide';
import { calendarEntry, currencySuggestion, tripBudgetEntry } from '../trip-draft';
import { TripFlow } from './TripFlow';
import { TripDates, newDates, TripFunds } from './TripFields';
import { GuideInvites, GuidePartyFields, GuidePartyPreview } from './GuidePartyFields';
import './welcome.css';

type EditableTrip = {
  name: string; startDate: string; endDate: string; destinationSummary: string;
  budget?: number; currencies: string[]; intelligence?: { primaryCurrency?: string };
  itinerary: { date: string; spots: { name: string }[]; lodging?: { name?: string } }[];
};
type Analysis<T> = { trip: T; summary?: string; changes?: string[]; warnings?: string[] };
interface GuideProps<T> {
  icon: ReactNode;
  existing: boolean;
  authenticated: boolean;
  weights?: boolean;
  aiNotice?: string;
  currencies: readonly string[];
  analyze: (text: string, current: () => boolean) => Promise<Analysis<T>>;
  create: (input: NewTripInput<T>) => T;
  describe?: (trip: T) => ReactNode;
  onSave: (result: GuideResult<T>) => void;
  onDismiss: () => void;
}

export function WelcomeGuide<T extends EditableTrip>({ icon, existing, authenticated, weights = false, aiNotice, currencies, analyze, create, describe, onSave, onDismiss }: GuideProps<T>) {
  const [initialExisting] = useState(existing);
  const [ai, setAi] = useState(initialExisting);
  const [text, setText] = useState('');
  const [analysis, setAnalysis] = useState<Analysis<T>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [place, setPlace] = useState('');
  const [dates, setDates] = useState(newDates);
  const [picked, setPicked] = useState('');
  const [budget, setBudget] = useState('');
  const [reviewName, setReviewName] = useState('');
  const [aiFunds, setAiFunds] = useState({ currency: '', budget: '' });
  const [people, setPeople] = useState(() => resizeParty([], 1));
  const [prefs, setPrefs] = useState<Preferences>({ tripStyle: 'balanced', weatherPreference: 'balanced', homeCity: '' });
  const [invites, setInvites] = useState<Invite[]>([]);
  const [email, setEmail] = useState('');
  const generation = useRef(0);
  const saving = useRef(false);
  const dirty = useRef(false);
  const problem = useRef<HTMLParagraphElement>(null);
  const draft = ai ? analysis?.trip : undefined;
  const suggestion = currencySuggestion(place);
  const currency = draft ? aiFunds.currency : picked || (suggestion && currencies.includes(suggestion) ? suggestion : 'HKD');
  const chosenDates = draft || dates;
  const calendar = calendarEntry(chosenDates.startDate, chosenDates.endDate);
  const money = tripBudgetEntry(draft ? aiFunds.budget : budget, currency);
  const needsAnalysis = ai && !draft;
  const unavailable = needsAnalysis ? !text.trim() : draft ? !reviewName.trim() : !name.trim();

  useLayoutEffect(() => () => { generation.current++; }, []);
  useLayoutEffect(() => {
    if (error) problem.current?.scrollIntoView({ block: 'center' });
  }, [error]);
  function dismiss() {
    if ((!initialExisting || dirty.current || busy || invites.length) && !window.confirm('離開建立流程？未儲存嘅資料會丟失。可到設定再開指南。')) return;
    generation.current++;
    onDismiss();
  }
  async function parse() {
    if (!text.trim() || busy) return;
    const current = ++generation.current;
    setBusy(true);
    setError('');
    try {
      const result = await analyze(text, () => current === generation.current);
      if (current !== generation.current) return;
      const trip = result.trip;
      const seen = new Set(trip.itinerary.map(day => day.date));
      if (!trip.itinerary.some(day => day.lodging?.name?.trim() ||
        day.spots?.some(spot => spot.name?.trim() && !/^Spot \d+$/i.test(spot.name)))
        || seen.size < trip.itinerary.length || trip.itinerary.some(day => day.date < trip.startDate || day.date > trip.endDate)
        || calendarEntry(trip.startDate, trip.endDate).error) {
        setError('未能辨認完整行程，原文已保留。請核對日期同地點。');
        return;
      }
      const detected = trip.intelligence?.primaryCurrency || trip.currencies.find(code => code !== 'HKD') || 'HKD';
      if (!/^[A-Z]{3}$/.test(detected)) {
        setError('未能辨認幣種。原文已保留，請核對貨幣代碼。');
        return;
      }
      setAiFunds({ currency: detected, budget: trip.budget ? String(trip.budget) : '' });
      setReviewName(trip.name || trip.destinationSummary || '新旅程');
      setAnalysis(result);
    } catch (cause) {
      if (current !== generation.current) return;
      const message = String((cause as { message?: string })?.message || '');
      const limit = Number((cause as { status?: number })?.status) === 429 || /429|quota|daily limit|rate.?limit|限額|配額/i.test(message);
      setError(limit ? 'AI 用量已達上限，已停止分析。可改用手動輸入。'
        : '暫時未能整理行程，原文已保留。請核對日期同地點，或改用手動輸入。');
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }
  function submit() {
    if (unavailable || saving.current || busy) return;
    if (needsAnalysis) { void parse(); return; }
    if (calendar.error) { setError(calendar.error); return; }
    if (money.amount === null) { setError(money.error); return; }
    if (email.trim()) { setError('有未加入嘅邀請。請撳「加入邀請」或清空 Email。'); return; }
    if (people.some(p => !p.ratio || !Number.isFinite(Number(p.ratio)) || Number(p.ratio) < 0 || Number(p.ratio) > 100000) ||
      !people.some(p => Number(p.ratio) > 0)) { setError('請核對分帳比例，至少一人嘅份數要大過零。'); return; }
    const party = buildParty(people);
    if (new Set(party.persons.map(p => p.name.toLowerCase())).size !== people.length) {
      setError('旅伴名稱有重複。請改用唔同名稱，方便分帳。'); return;
    }
    saving.current = true;
    try {
      const trip = create({
        name: draft ? reviewName.trim() : name.trim(), destinationSummary: draft?.destinationSummary || place.trim() || name.trim(),
        startDate: chosenDates.startDate, endDate: chosenDates.endDate, currency, budget: money.amount,
        ...prefs, homeCity: prefs.homeCity.trim() || '香港', suggested: draft,
      });
      onSave({ trip, ...party, sharingInvites: invites });
    } catch {
      saving.current = false;
      setError('未能建立旅程。資料已保留，請再試。');
    }
  }
  function changeMode(next: boolean) {
    generation.current++;
    setAi(next);
    setBusy(false);
    setError('');
  }
  const summary = chosenDates.startDate + ' – ' + chosenDates.endDate + ' · ' + calendar.count + ' 天';
  return <TripFlow className="welcome-guide-modal" icon={icon} title={initialExisting ? '建立另一個旅程' : '開始第一個旅程'}
    eyebrow={initialExisting ? 'Travel Ledger' : '歡迎使用 Travel Ledger'} closeLabel="關閉歡迎指南"
    stepKey={draft ? 'review' : ai ? 'ai' : 'manual'} onDismiss={dismiss}
    actions={<>
      <button type="button" onClick={dismiss} aria-label={initialExisting ? '取消' : '跳過，直接入 App'}>{initialExisting ? '取消' : '稍後設定'}</button>
      <button className="tf-primary" type="button" onClick={submit} disabled={busy || unavailable}
        aria-label={busy ? '分析中' : needsAnalysis ? '開始 AI 智能解析' : draft ? '確認建立新旅程' : '建立並進入 App'}>
        {busy ? '分析中…' : needsAnalysis ? '開始 AI 智能解析' : draft ? '確認建立新旅程' : '建立旅程'}
      </button>
    </>}>
    <div className="guide-modes" role="group" aria-label="建立方式">
      <button type="button" aria-pressed={!ai} aria-label="手動輸入旅行細節" onClick={() => changeMode(false)}>手動輸入</button>
      <button type="button" aria-pressed={ai} aria-label="貼上行程 · AI 分析" onClick={() => changeMode(true)}>貼上行程 · AI</button>
    </div>
    <div className="guide-stack" onChange={() => { dirty.current = true; setError(''); }}
      onClick={e => { if ((e.target as HTMLElement).closest('button')) dirty.current = true; }}>
      {needsAnalysis ? <>
        <label>行程及預訂原文
          <textarea rows={5} maxLength={28000} value={text} disabled={busy} onChange={e => setText(e.target.value)}
            placeholder="例如：5 月 20 日出發，名古屋 6 日，預算 10 萬日圓。" />
        </label>
        <p>只會喺你撳「開始 AI 智能解析」後傳送原文。請先刪除證件、付款資料同預訂編號。確認後先會建立旅程。{aiNotice}</p>
      </> : draft ? <>
        <div className="tf-summary" role="status">
          <strong>{draft.name} · {draft.destinationSummary}</strong><span>{summary}</span>
          <span>{draft.itinerary.reduce((sum, day) => sum + day.spots.length, 0)} 個行程地點</span>
          {describe?.(draft)}
          {analysis?.summary && <span>{analysis.summary}</span>}
          {!!analysis?.changes?.length && <ul>{analysis.changes.map((item, i) => <li key={i}>{item}</li>)}</ul>}
          {!!analysis?.warnings?.length && <span>有 {analysis.warnings.length} 項資料需要核對，請展開檢查行程。</span>}
          <button type="button" onClick={() => { setAnalysis(undefined); setError(''); }}>修改原文</button>
        </div>
        <details>
          <summary><span>檢查每日行程</span><small>{draft.itinerary.length} 天有資料</small></summary>
          <div className="guide-options">{draft.itinerary.map(day => <div key={day.date} className="tf-summary">
            <b>{day.date}</b>
            {day.lodging?.name && <span>住宿：{day.lodging.name}</span>}
            {!!day.spots.length && <span>{day.spots.map(s => s.name).join(' → ')}</span>}
          </div>)}</div>
        </details>
        <label>旅行名稱<input value={reviewName} type="text" autoComplete="off" maxLength={130}
          onChange={e => setReviewName(e.target.value)} /></label>
      </> : <>
        <label>旅行名稱<input type="text" value={name} required autoComplete="off" maxLength={130}
          placeholder="例如：首爾週末遊" onChange={e => setName(e.target.value)} /></label>
        <label>目的地國家/城市（選填）<input type="text" value={place} autoComplete="off" maxLength={180}
          placeholder="用嚟建議幣種同天氣" onChange={e => setPlace(e.target.value)} /></label>
        <details>
          <summary><span>旅程日期</span><small>{calendar.error ? '請核對' : summary}</small></summary>
          <div className="guide-options"><TripDates value={dates} onChange={setDates} /></div>
        </details>
      </>}
      {!needsAnalysis && <div className="guide-funds"><TripFunds currency={currency} currencies={currencies} days={calendar.count}
        budget={draft ? aiFunds.budget : budget} suggestion={suggestion}
        setBudget={value => {
          if (draft) setAiFunds({ ...aiFunds, budget: value });
          else { setBudget(value); if (value.trim()) setPicked(currency); }
        }} setCurrency={value => draft ? setAiFunds({ ...aiFunds, currency: value }) : setPicked(value)} /></div>}
      <GuidePartyFields people={people} onChange={setPeople} weights={weights} />
      <details>
        <summary><span>旅行偏好</span><small>風格、天氣</small></summary>
        <div className="guide-options" aria-label="First-run personalization" role="group">
          <label>旅行風格<select value={prefs.tripStyle} onChange={e => setPrefs({ ...prefs, tripStyle: e.target.value as Preferences['tripStyle'] })}>
            <option value="balanced">平衡</option><option value="food">美食</option><option value="shopping">購物</option>
            <option value="culture">文化</option><option value="nature">自然</option><option value="family">家庭</option><option value="business">商務</option>
          </select></label>
          <label>居住城市<input aria-label="Home city" value={prefs.homeCity} maxLength={80} placeholder="香港" onChange={e => setPrefs({ ...prefs, homeCity: e.target.value })} /></label>
          <label>天氣偏好<select value={prefs.weatherPreference} onChange={e => setPrefs({ ...prefs, weatherPreference: e.target.value as Preferences['weatherPreference'] })}>
            <option value="balanced">全部提醒</option><option value="rain">雨天優先</option><option value="heat">體感炎熱</option>
            <option value="cold">低溫保暖</option><option value="wind">大風交通</option><option value="uv">防曬</option>
          </select></label>
        </div>
      </details>
      {authenticated && <GuideInvites list={invites} onChange={setInvites} email={email} setEmail={setEmail} />}
      {invites.some(row => row.createAccountingPerson) && <GuidePartyPreview people={people} invites={invites} />}
      <p>{invites.length ? '建立時會為 ' + invites.length + ' 位旅伴產生邀請連結。' : '預設私人旅程。你可以稍後再邀請旅伴。'}</p>
      {error && <p ref={problem} role="alert">{error}</p>}
    </div>
  </TripFlow>;
}
