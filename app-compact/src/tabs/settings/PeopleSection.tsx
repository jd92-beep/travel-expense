import { moneyText, newMemberWeight } from '../../../../contracts/ledger-money';
import { refersToPerson } from '../../../../contracts/settlement';
import { Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { AccordionCard } from '../../components/AccordionCard';
import { AvatarBadge } from '../../components/AvatarBadge';
import { scopedReceiptsForTrip } from '../../domain/trip/normalize';
import { currencyPrefix } from '../../lib/currency';
import { computeSettlements, getResolvedTripCurrency, sharePercents } from '../../lib/domain';
import type { Person } from '../../lib/types';
import { COLORS, type SettingsContext } from './shared';
import { clampFinite } from './backup';

export function PeopleSection({ ctx }: { ctx: SettingsContext }) {
  const { state, updateState, setStatus, persons, currentTrip } = ctx;
  const readOnlyParty = currentTrip.sharing?.role === 'viewer' || currentTrip.sharing?.role === 'editor';
  const settlement = useMemo(
    () => computeSettlements(state),
    [state],
  );
  const tripPrefix = currencyPrefix(getResolvedTripCurrency(state, currentTrip));
  const shareRatios = useMemo(() => state.shareRatios || {}, [state.shareRatios]);
  const personSharePercents = useMemo(
    () => sharePercents(persons.map((person) => person.id), shareRatios),
    [persons, shareRatios],
  );
  const [newPersonName, setNewPersonName] = useState('');

  function updatePerson(id: string, patch: Partial<Person>) {
    updateState({ persons: persons.map((p) => (p.id === id ? { ...p, ...patch } : p)) });
  }

  function addPerson() {
    const name = newPersonName.trim();
    if (!name) {
      setStatus('請先輸入旅伴名字');
      return;
    }
    const next: Person = {
      id: `p_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 6)}`,
      name,
      emoji: '旅',
      color: COLORS[persons.length % COLORS.length],
    };
    // Match addInvitePersonToSplit: default the new person to the mean of the current ratios
    // so existing custom percentages keep their proportions (a flat 1 would normalize to ~1%
    // once the other entries are percentages).
    const ratios = state.shareRatios || {};
    const existing = persons.map((person) => Number(ratios[person.id]) || 0);
    const avg = newMemberWeight(existing);
    const nextPersons = [...persons, next];
    const nextRatios = { ...ratios, [next.id]: avg };
    const tripId = currentTrip.id || state.activeTripId;
    updateState({
      persons: nextPersons,
      shareRatios: nextRatios,
      peopleByTripId: { ...(state.peopleByTripId || {}), ...(tripId ? { [tripId]: nextPersons } : {}) },
      shareRatiosByTripId: { ...(state.shareRatiosByTripId || {}), ...(tripId ? { [tripId]: nextRatios } : {}) },
    });
    setNewPersonName('');
    setStatus(`已新增旅伴：${next.name}`);
  }

  function removePerson(id: string) {
    if (persons.length <= 1) {
      setStatus('最少要保留一位旅伴');
      return;
    }
    const used = scopedReceiptsForTrip(state, currentTrip).some(r => refersToPerson(r, id, persons[0]?.id));
    if (used) {
      setStatus('這位旅伴仍有付款、分攤或代付紀錄。請先更改相關紀錄，避免轉錯帳。');
      return;
    }
    if (!window.confirm('移除旅伴「' + persons.find(p => p.id === id)?.name + '」？未指定分攤的共同開支會按新比例重算。')) return;
    const shareRatios = { ...state.shareRatios };
    delete shareRatios[id];
    const nextPersons = persons.filter(p => p.id !== id);
    updateState({
      persons: nextPersons, shareRatios,
      peopleByTripId: { ...state.peopleByTripId, [currentTrip.id]: nextPersons },
      shareRatiosByTripId: { ...state.shareRatiosByTripId, [currentTrip.id]: shareRatios },
    });
    setStatus('已移除旅伴。');
  }

  function resetShareRatios() {
    const ids = persons.map((person) => person.id);
    // Percentages are a rounded display, not weights: three equal people are not 34:33:33.
    const nextRatios = Object.fromEntries(ids.map(id => [id, 1]));
    const tripId = currentTrip.id || state.activeTripId;
    updateState({
      shareRatios: nextRatios,
      shareRatiosByTripId: { ...(state.shareRatiosByTripId || {}), ...(tripId ? { [tripId]: nextRatios } : {}) },
    });
    setStatus('已重設為均分比例');
  }

  // Percentage sharing: the user edits each person's % except the LAST, whose share is auto-derived
  // as 100 − Σ(others). Always persists a complete N-person vector summing to 100, so the settlement
  // engine never sees a missing entry.
  function setPersonPercent(index: number, rawValue: number) {
    const ids = persons.map((person) => person.id);
    const lastIdx = ids.length - 1;
    if (index === lastIdx || lastIdx < 1) return;
    const next = sharePercents(ids, shareRatios);
    next[index] = Math.max(0, Math.min(100, Math.round(Number(rawValue) || 0)));
    let sumOthers = next.reduce((acc, v, idx) => (idx === lastIdx ? acc : acc + v), 0);
    if (sumOthers > 100) {
      next[index] = Math.max(0, next[index] - (sumOthers - 100));
      sumOthers = next.reduce((acc, v, idx) => (idx === lastIdx ? acc : acc + v), 0);
    }
    next[lastIdx] = Math.max(0, 100 - sumOthers);
    const nextRatios = Object.fromEntries(ids.map((id, idx) => [id, next[idx]]));
    const tripId = currentTrip.id || state.activeTripId;
    updateState({
      shareRatios: nextRatios,
      shareRatiosByTripId: { ...(state.shareRatiosByTripId || {}), ...(tripId ? { [tripId]: nextRatios } : {}) },
    });
  }

  return (
    <>
    <AccordionCard id="settings-people" title="旅伴 / 分帳比例" defaultOpen={false} meta={<span className="pill">{persons.length} 人</span>}>
      {readOnlyParty && <p className="muted">只有旅程擁有人及管理員可以編輯旅伴和分帳比例。</p>}
      <fieldset disabled={readOnlyParty} style={{ minWidth: 0, border: 0, padding: 0, margin: 0 }}>
      <p className="muted">預設精確均分，顯示百分比已取整。更改比例會重算旅程內所有未指定分攤的共同開支。</p>
      {(() => {
        const pcts = personSharePercents;
        const lastIdx = persons.length - 1;
        return persons.map((p, idx) => (
          <div className="person-edit" key={p.id}>
            <AvatarBadge person={p} />
            <input value={p.name} onChange={(e) => updatePerson(p.id, { name: e.target.value })} aria-label={`${p.name} name`} />
            <input type="color" value={p.color} onChange={(e) => updatePerson(p.id, { color: e.target.value })} aria-label={`${p.name} color`} />
            <span className="person-share-field">
              <input
                type="number"
                min={0}
                max={100}
                value={pcts[idx] ?? 0}
                readOnly={idx === lastIdx}
                onChange={(e) => setPersonPercent(idx, clampFinite(e.target.value, 0, 0, 100))}
                aria-label={`${p.name} share percent`}
                title={idx === lastIdx ? (lastIdx >= 1 ? '最後一位自動計算' : '得一位旅伴，自動 100%') : undefined}
              />
              <small>%</small>
            </span>
            <button className="icon-btn" type="button" onClick={() => removePerson(p.id)} aria-label={`remove ${p.name}`}><Trash2 size={16} /></button>
          </div>
        ));
      })()}
      <div className="person-add">
        <input value={newPersonName} onChange={(e) => setNewPersonName(e.target.value)} placeholder="旅伴名字" />
        <button className="primary" type="button" onClick={addPerson}><Plus size={18} /> 新增</button>
      </div>
      </fieldset>
      <div className="mini-list">
        <span>比例總和：{personSharePercents.reduce((a, b) => a + b, 0)}% · Shared {tripPrefix}{moneyText(settlement.sharedTotal, settlement.currency)}</span>
        {settlement.transfers.map((t) => <span key={`${t.from.id}-${t.to.id}`}>{t.from.name} → {t.to.name} {tripPrefix}{moneyText(t.amount, settlement.currency)}</span>)}
        {settlement.problems.length > 0 && <span role="status">有 {settlement.problems.length} 項資料待核對，請到統計查看。暫不建議轉帳。</span>}
        {!settlement.problems.length && !settlement.transfers.length && <span>暫時唔需要互相轉帳</span>}
        {!settlement.problems.length && settlement.balances.map((b) => <span key={b.id}>{b.name}: 已付 shared {tripPrefix}{moneyText(b.paidShared, settlement.currency)} · 應付 {tripPrefix}{moneyText(b.shouldPayShared, settlement.currency)}</span>)}
        {settlement.crossPrivate.map((item) => <span key={item.id + '-' + item.payer.id}>私人代付：{item.payer.name} 幫 {item.beneficiary.name} 付 {tripPrefix}{moneyText(item.amount, settlement.currency)} · {item.store}</span>)}
      </div>
      <div className="action-row wrap">
        <button className="secondary" type="button" disabled={readOnlyParty} onClick={resetShareRatios}>重設為均分</button>
      </div>
    </AccordionCard>
    </>
  );
}
