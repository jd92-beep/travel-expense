import { sharePercents } from '../ledger-money';
import { useId, useState, type Dispatch, type SetStateAction } from 'react';
import { buildParty, includeInvite, editPercent, percentList, resizeParty, type GuidePerson, type Invite } from '../trip-guide';

type Setter<T> = Dispatch<SetStateAction<T>>;

export function GuidePartyFields({ people, onChange, weights }: {
  people: GuidePerson[]; onChange: Setter<GuidePerson[]>; weights: boolean;
}) {
  const percentages = percentList(people);
  const count = people.length;
  const change = (i: number, patch: Partial<GuidePerson>) => {
    onChange(prev => prev.map((p, index) => index === i ? { ...p, ...patch } : p));
  };
  return <details>
    <summary><span>旅伴與分帳比例</span><small>{count} 人</small></summary>
    <div className="guide-options">
      <p>{weights ? '按份數分帳。輸入 0 代表唔參與分帳。' : '預設均分，最後一人會自動補足至 100%。'}</p>
      <div className="tf-row guide-stepper">
        <button type="button" aria-label="減少人數" disabled={count === 1} onClick={() => onChange(resizeParty(people, count - 1))}>−</button>
        {weights ? <input aria-label="人數" type="number" min="1" max="8" value={count}
          onChange={e => onChange(resizeParty(people, Number(e.target.value)))} /> : <output aria-label="人數">{count}</output>}
        <button type="button" aria-label="增加人數" disabled={count === 8} onClick={() => onChange(resizeParty(people, count + 1))}>＋</button>
        <button type="button" className="tf-text" onClick={() => onChange(people.map(person => ({ ...person, ratio: '1' })))}>平均分帳</button>
      </div>
      {people.map((p, i) => <div className="guide-person" key={i}>
        <label>{!i ? '你嘅顯示名稱' : '旅伴 ' + (i + 1) + ' 名稱'}
          <input type="text" maxLength={48} value={p.name} onChange={e => change(i, { name: e.target.value })} /></label>
        <label>{weights ? '份數' : '分帳 %'}
          <input type="number" aria-label={'旅伴 ' + (i + 1) + (weights ? ' 份數' : ' 分帳 %')} max={weights ? 100000 : 100}
            step={weights ? 'any' : '1'} min="0" inputMode={weights ? 'decimal' : 'numeric'} readOnly={!weights && i === count - 1}
            value={weights ? p.ratio : percentages[i]}
            onChange={e => weights ? change(i, { ratio: e.target.value }) : onChange(editPercent(people, i, e.target.value))} />
        </label>
      </div>)}
    </div>
  </details>;
}

export function GuideInvites({ list, onChange, email, setEmail }: {
  list: Invite[]; onChange: Setter<Invite[]>; email: string; setEmail: Setter<string>;
}) {
  const hint = useId();
  const [name, setName] = useState('');
  const [role, setRole] = useState<Invite['role']>('editor');
  const [person, includePerson] = useState(false);
  const [error, setError] = useState('');

  function add() {
    const clean = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+(\.[^\s@]+)+$/.test(clean) || clean.length > 254) {
      setError('請輸入有效 email 才能加入共享邀請。'); return;
    }
    if (list.length >= 8 && !list.some(draft => draft.email === clean)) {
      setError('一次可建立 8 個邀請，稍後可到設定再加。'); return;
    }
    const invite = { email: clean, displayName: name.trim() || undefined, role, createAccountingPerson: person };
    onChange(prev => [...prev.filter(item => item.email !== clean), invite]);
    setEmail(''); setName(''); setError(''); setRole('editor'); includePerson(false);
  }

  return <details>
    <summary><span>分享呢個旅程</span><small>{list.length ? list.length + ' 個邀請' : '選填'}</small></summary>
    <div className="guide-options">
      <p id={hint}>建立旅程後，到「設定 → 旅程共享」複製連結發畀旅伴。唔會自動寄出電郵。</p>
      {list.map(invite => <div className="guide-invite" key={invite.email}>
        <div><b>{invite.displayName || invite.email}</b>
          <small>{invite.displayName ? invite.email + ' · ' : ''}{invite.role === 'viewer' ? '只讀' : '可編輯'}{invite.createAccountingPerson ? ' · 參與分帳' : ''}</small>
        </div>
        <button type="button" aria-label={'移除 ' + invite.email} onClick={() => onChange(prev => prev.filter(item => item !== invite))}>移除</button>
      </div>)}
      <label>Email
        <input type="email" value={email} autoComplete="off" autoCapitalize="none" spellCheck="false" maxLength={254}
          onChange={e => { setEmail(e.target.value); setError(''); }} aria-describedby={hint}
          placeholder="friend@example.com" onKeyDown={e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); add(); }
          }} />
      </label>
      <label>顯示名稱（選填）<input value={name} maxLength={48} onChange={e => setName(e.target.value)} /></label>
      <label>邀請角色
        <select value={role} onChange={e => setRole(e.target.value as Invite['role'])}>
          <option value="viewer">只讀 · 查看收支</option>
          <option value="editor">可編輯 · 一齊記帳</option>
        </select>
      </label>
      <label className="guide-check"><input type="checkbox" checked={person} onChange={e => includePerson(e.target.checked)} />同時加入分帳名單</label>
      {person && <p>如無填顯示名稱，會用 Email 嘅 @ 前部分。新旅伴會獲分配平均份數，同名旅伴唔會重複加入。</p>}
      {error && <p role="alert">{error}</p>}
      <button type="button" onClick={add}>加入邀請</button>
    </div>
  </details>;
}

export function GuidePartyPreview({ people, invites }: { people: GuidePerson[]; invites: Invite[] }) {
  const party = invites.reduce((prev, row, i) => includeInvite(prev, row, 'preview_' + i), buildParty(people));
  const weights = sharePercents(party.persons.map(p => p.id), party.shareRatios);
  return <div className="tf-summary" role="status">
    <b>加入邀請對象後 · {party.persons.length} 人分帳</b>
    {party.persons.map((person, i) => <span className="guide-percent" key={person.id}>
      <span>{person.name}</span><strong>{weights[i]}%</strong>
    </span>)}
  </div>;
}
