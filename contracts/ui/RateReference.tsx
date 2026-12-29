import { loadCurrencySnapshot, marketSource, pairSnapshot, usableSnapshot, type CurrencySnapshot, type RateState } from '../market-rates';
import { settingsFixedRate } from '../rate-mode';
import './rate-reference.css';

const dateTime = (time: number) => new Date(time).toLocaleString('zh-HK', { dateStyle: 'medium', timeStyle: 'short' });

/** Reference links never fetch or change the user's confirmed accounting rate. */
export function RateReference({ state, currency, other, fixed = state.rateMode === 'fixed', snapshot }: {
  state: RateState;
  other?: string;
  currency: string;
  fixed?: boolean;
  snapshot?: CurrencySnapshot | null;
}) {
  const cached = snapshot === undefined ? loadCurrencySnapshot() : snapshot;
  const entry = state.rateTable?.[currency];
  // Settings describes its committed rate, not a different calculator-only refresh.
  const quotedPair = other ? pairSnapshot(state, cached, currency, other) : null;
  const missingLocks = fixed && state.rateMode === 'fixed'
    ? [...new Set([currency, other])].filter(code => code && !settingsFixedRate(state, code))
    : [];
  const matchesEntry = cached?.fetchedAt === entry?.fetchedAt && cached?.rates[currency] === entry?.perHkd;
  const reference = other ? quotedPair : (snapshot !== undefined || matchesEntry) ? cached : null;
  const rawRetrievedAt = reference?.fetchedAt ?? (!other && !fixed && entry?.source !== 'manual' ? entry?.fetchedAt : undefined);
  const retrievedAt = typeof rawRetrievedAt === 'number' && rawRetrievedAt > 0 && Number.isFinite(new Date(rawRetrievedAt).getTime()) ? rawRetrievedAt : undefined;
  const stale = reference ? !usableSnapshot(reference) : !retrievedAt || Date.now() - retrievedAt >= 3_600_000 || retrievedAt > Date.now();
  return (
    <div className="rate-reference">
      {fixed ? <p>{missingLocks.length
        ? `固定模式 · ${missingLocks.join('、')} 未設定手動匯率；換算只供估算。`
        : '手動匯率已鎖定。'}</p> : <>
        <p><a href={marketSource} target="_blank" rel="noopener noreferrer">Rates By Exchange Rate API</a> · 每日參考匯率，非即時成交價</p>
        {other && !quotedPair && currency !== other && <p>未有完整最新報價，換算暫用記帳或離線參考匯率。</p>}
        <p>{reference?.updatedAt ? <>資料發布：<time dateTime={new Date(reference.updatedAt).toISOString()}>{dateTime(reference.updatedAt)}</time></> : '資料發布時間未提供。'}
          {stale && <strong className="rate-reference-stale"> 尚未取得最新資料</strong>}</p>
      </>}
      <details>
        <summary>匯率來源與比價參考</summary>
        {!fixed && <p>{retrievedAt ? <>本機取得：<time dateTime={new Date(retrievedAt).toISOString()}>{dateTime(retrievedAt)}</time>{stale ? '（舊資料，請更新）' : ''}</> : '請更新匯率或設定固定匯率。'}</p>}
        <p>匯率只供參考，實際扣款以帳單為準。</p>
        <ul>
          <li><a href="https://www.visa.co.uk/support/consumer/travel-support/exchange-rate-calculator.html" target="_blank" rel="noopener noreferrer">Visa 官方換算器</a><span>信用卡參考匯率</span></li>
          <li><a href="https://www.mastercard.com/gb/en/personal/get-support/currency-exchange-rate-converter.html" target="_blank" rel="noopener noreferrer">Mastercard 官方換算器</a><span>可按日期、銀行費用比對</span></li>
          <li><a href="https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html" target="_blank" rel="noopener noreferrer">歐洲央行參考匯率</a><span>以 EUR 為基準，並非扣款價</span></li>
        </ul>
        <p>連結會在新分頁開啟。新匯率只適用於新紀錄。</p>
      </details>
    </div>
  );
}
