import { useId, useState } from 'react';
import { budgetEntry, budgetRateKey } from '../ledger-budget';
import { convertAmount } from '../ledger-currency';
import { moneyText } from '../ledger-money';
import { amountEntry } from '../repayment';

type Props = {
  text: string; onChange: (value: string) => void; original: number; originalCurrency: string; currency: string;
  state: Parameters<typeof convertAmount>[3];
};

export function BudgetFields({ text, onChange, original, originalCurrency, state, currency }: Props) {
  const message = useId();
  const [home, setHome] = useState<{ text: string; quote: string } | null>(null);
  const key = budgetRateKey(state, currency, 'HKD');
  const value = amountEntry(text, currency);
  const converted = value == null ? NaN : convertAmount(value, currency, 'HKD', state);
  const originalQuote = convertAmount(original, originalCurrency, currency, state);
  const changed = originalCurrency !== currency;
  const validQuote = Number.isFinite(convertAmount(1, currency, 'HKD', state));
  const input = home?.quote === key ? home.text : Number.isFinite(converted) ? String(converted) : '';
  function setHKD(typed: string) {
    setHome({ text: typed, quote: key });
    // The canonical draft is always denominated in the selected trip currency.
    // Keep an invalid edit invalid, not a silent zero or the last good number.
    const result = budgetEntry(typed, state, currency, 'HKD', changed ? 0 : original);
    onChange(result.value == null ? '' : String(result.value));
  }
  return <>
    <label>預算 (目的地貨幣) · {currency}
      <input type="text" inputMode="decimal" maxLength={24} value={text}
        onChange={e => { setHome(null); onChange(e.target.value); }}
        aria-invalid={value === null} aria-describedby={message} />
    </label>
    {currency !== 'HKD' && <label>預算 (HKD)
      <input type="text" inputMode="decimal" maxLength={24} value={input} disabled={!validQuote}
        onChange={e => setHKD(e.target.value)} onBlur={() => { if (value != null) setHome(null); }}
        aria-invalid={value == null && !!home} aria-describedby={message}
        placeholder={validQuote ? '' : '未有匯率'} />
    </label>}
    <div id={message} style={{ gridColumn: '1/-1', fontSize: 14, lineHeight: 1.5 }} role="status">
      {value == null ? '請輸入正確的金額。輸入 0 可移除預算。'
        : value === 0 ? '未設定預算。現有開支不受影響。'
        : '儲存金額：' + currency + ' ' + moneyText(value, currency)}
      {changed && original > 0 && <p>已更改幣種，金額數字不會自動換算。
        {Number.isFinite(originalQuote) && originalQuote > 0 && originalQuote <= 1_000_000_000 &&
          <button type="button" className="secondary" onClick={() => { setHome(null); onChange(String(originalQuote)); }}>
            換算原預算為 {currency} {moneyText(originalQuote, currency)}
          </button>}
      </p>}
    </div>
  </>;
}
