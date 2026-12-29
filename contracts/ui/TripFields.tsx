import { useId } from 'react';
import { calendarEntry, lastDay, localDate, MAX_TRIP_DAYS, tripBudgetEntry } from '../trip-draft';
import { dailyAverage } from '../ledger-budget';
import { currencyDigits } from '../ledger-money';

export type Dates = { startDate: string; endDate: string };
export function newDates() {
  const startDate = localDate();
  return { startDate, endDate: lastDay(startDate, 7) };
}

const usualDays = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 21, 30, 45, 60];
export function TripDates({ value, onChange }: { value: Dates; onChange: (dates: Dates) => void }) {
  const id = useId();
  const { startDate, endDate } = value;
  const { count, error } = calendarEntry(startDate, endDate);
  const days = !error ? count : 0;
  const options = !days || usualDays.includes(days) ? usualDays : [...usualDays, days].sort((a, b) => a - b);
  function setDays(n: number) {
    const start = startDate || localDate();
    onChange({ startDate: start, endDate: lastDay(start, n) });
  }
  return <>
    <label>出發日期
      <input type="date" value={startDate} required onChange={e => {
        const start = e.target.value;
        onChange({ startDate: start, endDate: start ? lastDay(start, days || 7) : endDate });
      }} />
    </label>
    <div className="tf-field">
      <label htmlFor={id}>旅程日數</label>
      <div className="tf-row">
        <button type="button" className="tf-square" aria-label="減少旅程日數" disabled={days <= 1} onClick={() => setDays(days - 1)}>−</button>
        <select id={id} aria-label="選擇旅程日數" value={days} onChange={e => setDays(Number(e.target.value))}>
          {!days && <option value={0} disabled>選擇日數</option>}
          {options.map(n => <option value={n} key={n}>{n} 天</option>)}
        </select>
        <button type="button" className="tf-square" aria-label="增加旅程日數" disabled={!days || days >= MAX_TRIP_DAYS} onClick={() => setDays(days + 1)}>＋</button>
      </div>
    </div>
    <label>回程日期
      <input type="date" value={endDate} required aria-invalid={!!error} min={startDate || undefined}
        onChange={e => onChange({ ...value, endDate: e.target.value })} />
    </label>
    {error ? <p role="alert">{error}</p>
      : <div className="tf-summary" role="status"><b>{days} 天{days > 1 ? ' ' + (days - 1) + ' 夜' : ' · 即日來回'}</b>
        <span>已計出發同回程當日。更改出發日期會保留日數。</span></div>}
  </>;
}

const names: Record<string, string> = {
  HKD: '港幣', JPY: '日圓', TWD: '新台幣', KRW: '韓元', USD: '美元', CNY: '人民幣', GBP: '英鎊', EUR: '歐元',
  AUD: '澳元', CAD: '加拿大元', CHF: '瑞士法郎', SGD: '新加坡元', THB: '泰銖', MYR: '馬幣', PHP: '菲律賓披索',
  VND: '越南盾', NZD: '紐西蘭元', CZK: '捷克克朗', DKK: '丹麥克朗', NOK: '挪威克朗', SEK: '瑞典克朗',
  PLN: '波蘭茲羅提', HUF: '匈牙利福林', RON: '羅馬尼亞列伊', TRY: '土耳其里拉', ISK: '冰島克朗', AED: '阿聯酋迪拉姆',
  SAR: '沙特里亞爾', ILS: '以色列新謝克爾', INR: '印度盧比', IDR: '印尼盾', EGP: '埃及鎊',
};
export function TripFunds({ currency, currencies, setCurrency, budget, setBudget, days, suggestion }: {
  currency: string; currencies: readonly string[]; setCurrency: (v: string) => void;
  budget: string; setBudget: (v: string) => void; days: number; suggestion?: string;
}) {
  const { amount, error } = tripBudgetEntry(budget, currency);
  const id = useId();
  return <>
    <label>主結算幣種
      <select aria-label="主結算幣種" value={currency} onChange={e => setCurrency(e.target.value)}>
        {Array.from(new Set([...currencies, currency])).map(code =>
          <option key={code} value={code}>{code}{names[code] ? ' · ' + names[code] : ''}</option>)}
      </select>
    </label>
    <label>旅程總預算 · {currency}
      <input type="text" inputMode={currencyDigits(currency) ? 'decimal' : 'numeric'} placeholder="留空可稍後設定"
        autoComplete="off" value={budget} onChange={e => setBudget(e.target.value)}
        aria-invalid={!!error} aria-describedby={id} />
    </label>
    <div id={id}>
      {error ? <p role="alert">{error}</p> : amount && days > 0 ?
        <div className="tf-summary" role="status"><strong>每日約 {currency} {dailyAverage(amount, days, currency).toLocaleString('zh-HK', { maximumFractionDigits: currencyDigits(currency) })}</strong>
          <span>按 {days} 天平均。轉換幣種只會更改單位，唔會兌換金額。</span></div> :
        <p>{suggestion === currency ? '已按目的地建議幣種。' : ''}預算可以稍後喺主頁設定。</p>}
    </div>
  </>;
}
