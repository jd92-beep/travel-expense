import { chartRange } from '../ledger-budget';
import { moneyText } from '../ledger-money';

type Props = {
  trend: Array<[string, number]>;
  currency: string;
  daily: number;
  hkdByDay: Map<string, number>;
};

// Draw the daily reference inside every plot column, not relative to a
// container that also holds date labels and padding. Avoid motion, especially
// on long trips where a stagger can take minutes to finish.
export function ExpensePace({ trend, currency, daily, hkdByDay }: Props) {
  const { peak, zero, line, bar } = chartRange(trend, daily);
  const cash = (value: number) => (currency === 'JPY' ? '¥' : currency === 'HKD' ? 'HK$ ' : currency + ' ') + moneyText(value, currency);
  const overDays = daily > 0 ? trend.filter(([, value]) => value > daily).length : 0;
  return <div className="budget-pace" aria-label="每日開支走勢">
    <div className="budget-pace-summary">
      <span><b>{daily > 0 ? overDays : '—'}</b><small>超支日</small></span>
      <span><b>{daily > 0 ? cash(daily) : '—'}</b><small>每日預算線</small></span>
      <span><b>{peak?.[0] || '—'}</b><small>最高支出日</small></span>
    </div>
    <div className="budget-pace-chart ledger-pace" role="group" aria-label="每日淨支出" tabIndex={0}>
      {trend.map(([date, amount]) => {
        const range = bar(amount);
        const over = daily > 0 && amount > daily;
        const hkd = hkdByDay.get(date);
        const title = date + ': ' + cash(amount) + (currency !== 'HKD' && hkd != null ? ' / HK$ ' + moneyText(hkd, 'HKD') : '');
        return <div className={'budget-pace-day ' + (over ? 'over' : amount < 0 ? 'refund' : 'ok')} key={date}
          title={title} aria-label={title} role="img">
          <span className="budget-pace-bar">
            <i style={{ bottom: range.bottom + '%', height: range.height + '%' }} />
            <span className="ledger-zero" style={{ bottom: zero + '%' }} />
            {daily > 0 && <span className="ledger-line" style={{ bottom: line + '%' }} />}
          </span>
          <small>{date.slice(5).replace('-', '/')}</small>
        </div>;
      })}
    </div>
    {peak && <div className={'ledger-peak' + (daily > 0 && peak[1] > daily ? ' is-over' : '')}>
      <span>最高支出日 · {peak[0]}</span>
      <strong>{cash(peak[1])}</strong>
    </div>}
  </div>;
}
