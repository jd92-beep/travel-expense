import { useRef, useState } from 'react';
import { allocationDraft, allocationRemainder, chooseMethod, resolveAllocation, type AllocationMember, type AllocationMethod } from '../ledger-allocation';
import { moneyText } from '../ledger-money';
import type { SettlementLine } from '../settlement';
import './entry.css';

type Input = {
  initial?: SettlementLine | null;
  people: AllocationMember[];
  ratios: Record<string, number>;
  total: number | null;
  currency: string;
  payer: string;
  beneficiaryId?: string;
  mode: 'shared' | 'private';
  readOnly: boolean;
};

// ReceiptEditor is keyed by receipt ID. Keep transient strings independent of
// numeric receipt snapshots until a complete, valid form is submitted.
export function useAllocation(input: Input) {
  const { initial, people, ratios, total, currency, payer, beneficiaryId, mode } = input;
  const [draft, setDraft] = useState(() => allocationDraft(initial, people));
  const ref = useRef<HTMLDetailsElement>(null);
  const result = resolveAllocation(draft, people, ratios, mode, payer, total, currency, beneficiaryId);
  const showProblem = () => {
    if (!result.error) return false;
    const details = ref.current;
    if (details) {
      details.open = true;
      const alert = details.querySelector<HTMLElement>('[role="alert"]');
      alert?.focus({ preventScroll: true });
      alert?.scrollIntoView({ block: 'center' });
    }
    return true;
  };
  return { input, draft, setDraft, result, ref, showProblem };
}

const methods = {
  group: '跟旅程比例', equal: '指定旅伴均分', shares: '按份數', percent: '按百分比',
  exact: '指定金額', adjustment: '先加額外金額，再均分餘額', itemized: '保留原有品項分攤',
};

export function AllocationFields({ allocation }: { allocation: ReturnType<typeof useAllocation> }) {
  const { draft, setDraft, result, ref, input } = allocation;
  const { people, mode, total, currency, readOnly } = input;
  const { method, multiple, selected, paid, shares } = draft;
  const [expanded, setExpanded] = useState(method !== 'group' || multiple || !!draft.unsupported);
  const custom = mode === 'shared' && method !== 'group';
  if (people.length < 2 && !custom && !multiple && !result.error) return null;
  const unit = method === 'shares' ? '份' : method === 'percent' ? '%' : currency;
  const ids = people.map(p => p.id);
  const editShare = (id: string, text: string) => setDraft(prev => ({
    ...prev, originalSplits: undefined, shares: { ...prev.shares, [id]: text },
  }));
  const editPaid = (id: string, text: string) => setDraft(prev => ({
    ...prev, originalPayers: undefined, paid: { ...prev.paid, [id]: text },
  }));
  function togglePerson(id: string) {
    setDraft(prev => ({
      ...prev, originalSplits: undefined,
      selected: prev.selected.includes(id) ? prev.selected.filter(personId => id !== personId) : [...prev.selected, id],
      shares: { ...prev.shares, [id]: prev.shares[id] ?? (method === 'shares' ? '1' : '') },
    }));
  }
  const toggleMethod = (value: string) => {
    setDraft(prev => chooseMethod(prev, value as AllocationMethod, people));
  };
  const label = [custom && methods[method], multiple && '多人付款'].filter(Boolean).join(' · ');
  return (
    <details className="entry-allocation" ref={ref} open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>自訂分攤及多人付款{label && <small>{label}</small>}</summary>
      <fieldset disabled={readOnly} className="entry-allocation-fields">
        {mode === 'shared' ? <>
          <label>分攤方法
            <select aria-label="分攤方法" value={method} onChange={e => toggleMethod(e.target.value)}>
              {Object.entries(methods).filter(([id]) => id !== 'itemized' || method === 'itemized').map(([id, title]) =>
                <option key={id} value={id}>{title}</option>)}
            </select>
          </label>
          {method === 'group' && <small>按旅程設定的比例分攤。只想部分旅伴參與？選「指定旅伴均分」。</small>}
          {custom && people.map(p => {
            const checked = selected.includes(p.id);
            const value = result.preview?.[p.id];
            const canFill = checked && (method === 'exact' || method === 'percent');
            return (
              <div className={'entry-allocation-row' + (canFill && !readOnly ? ' has-fill' : '')} key={p.id}>
                <div className="entry-allocation-party">
                  <label className="entry-party">
                    <input type="checkbox" aria-label={'分攤者：' + p.name} checked={checked}
                      disabled={method === 'itemized'} onChange={() => togglePerson(p.id)} />
                    <span>{p.name}</span>
                  </label>
                  {checked && value != null && <small>{currency} {moneyText(value, currency)}</small>}
                </div>
                {checked && method !== 'equal' && method !== 'itemized' &&
                  <input inputMode="decimal" autoComplete="off" aria-label={p.name + ' 分攤 ' + unit}
                    placeholder={unit} value={shares[p.id] ?? ''} onChange={e => editShare(p.id, e.target.value)} />}
                {canFill && !readOnly && <button type="button" className="entry-fill" aria-label={'補足分攤：' + p.name}
                  onClick={() => editShare(p.id, allocationRemainder(shares, p.id, selected, method === 'percent' ? 100 : total || 0, method === 'percent' ? '%' : currency))}>
                  補餘額
                </button>}
              </div>
            );
          })}
          {custom && <small>只適用於此筆，按收據幣種 {currency} 計算。{method === 'percent' && '百分比合計須為 100%。'}</small>}
        </> : method !== 'group' && <p>改為私人或代付後，儲存時會移除此筆的共同分攤。</p>}
        <label className="entry-party">
          <input type="checkbox" aria-label="多人付款" checked={multiple}
            onChange={() => setDraft(prev => ({ ...prev, multiple: !prev.multiple, originalPayers: undefined }))} />
          多人付款
        </label>
        {multiple && <>
          <small>按實際付款金額填寫，未付款的旅伴留空。合計須為 {currency} {moneyText(total || 0, currency)}。</small>
          {people.map(p => (
            <div className={'entry-allocation-row' + (readOnly ? '' : ' has-fill')} key={p.id}>
              <label htmlFor={'paid-' + p.id}>{p.name}</label>
              <input id={'paid-' + p.id} inputMode="decimal" autoComplete="off" aria-label={p.name + ' 已付 ' + currency}
                placeholder="0" value={paid[p.id] || ''} onChange={e => editPaid(p.id, e.target.value)} />
              {!readOnly && <button type="button" className="entry-fill" aria-label={'補足付款：' + p.name}
                onClick={() => editPaid(p.id, allocationRemainder(paid, p.id, ids, total || 0, currency))}>補餘額</button>}
            </div>
          ))}
        </>}
        {(custom || multiple || result.error) && !readOnly &&
          <button type="button" className="secondary" onClick={() => setDraft(allocationDraft(null, people))}>重設此筆分帳</button>}
      </fieldset>
      {result.error && <p role="alert" tabIndex={-1}>{result.error}</p>}
    </details>
  );
}
