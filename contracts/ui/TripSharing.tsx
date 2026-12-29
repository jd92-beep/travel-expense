import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { withTimeout } from '../ledger-request';
import { opaqueId } from '../trip-draft';
import type { Invite } from '../trip-guide';
import type { Invitation } from '../guide-delivery';
import {
  canChangeMember, canCopyInvite, canManage, changeMembership, inviteActive, isDraft,
  pendingOnTrip, removeInvitation, roleLabels, sharingError, sharingOf, storeInvitation,
  type Member, type Role, type ShareLedger, type ShareTrip,
} from '../trip-sharing';
import './trip-sharing.css';

type Access = Exclude<Role, 'owner'>;
type SharingApi = {
  account: string;
  email: string;
  create: (draft: Invite) => Promise<Invitation>;
  revoke: (id: string) => Promise<void>;
  role: (id: string, role: Access) => Promise<void>;
  remove: (id: string) => Promise<void>;
  leave: () => Promise<void>;
  link: (token: string) => string;
};

type Props<S> = {
  trip: ShareTrip; state: S; setState: Dispatch<SetStateAction<S>>; busy: boolean;
  api?: SharingApi; refresh?: () => Promise<void>; push?: () => Promise<void>;
};

export function TripSharing<S extends ShareLedger>(props: Props<S>) {
  const { trip, api, state } = props;
  if (!state.trips?.some(t => t.id === trip.id)) return <p>請先建立旅程，再邀請旅伴。</p>;
  if (!api) return <p>使用雲端帳戶登入後，就可以邀請旅伴同管理成員。</p>;
  // Switching trips, losing authority or signing out discards private form
  // fields and success messages, even when Settings itself stays mounted.
  return <SharingPanel {...props} api={api}
    key={[api.account, trip.id, trip.supabaseId, sharingOf(trip).role].join(':')} />;
}

function SharingPanel<S extends ShareLedger>({ state, trip, api, setState, busy, refresh, push }: Props<S> & { api: SharingApi }) {
  const [email, setEmail] = useState('');
  const [displayName, setName] = useState('');
  const [role, setRole] = useState<Invite['role']>('viewer');
  const [include, setInclude] = useState(false);
  const [pending, setPending] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [now, setNow] = useState(Date.now);
  const lock = useRef(false);
  const note = useRef<HTMLParagraphElement>(null);
  const sharing = sharingOf(trip);
  const manage = canManage(sharing.role);
  const rows = manage ? sharing.invites?.filter(i => i.status === 'pending') || [] : [];
  const members = sharing.members?.filter(m => m.status === 'active') || [];
  const waiting = state.syncQueue?.some(item => item.type === 'trip' && item.entityId === trip.id && item.status === 'syncing');
  const partyChange = state.syncQueue?.find(item => item.payload?.party && item.payload.tripId === trip.id && item.status !== 'synced');
  const disabled = busy || !!pending || !!waiting || partyChange?.status === 'syncing';
  const writable = manage && !!trip.supabaseId && !trip.archived;
  const expires = rows.reduce((at, row) => inviteActive(row, now) ? Math.min(at, Date.parse(row.expiresAt)) : at, Infinity);

  useEffect(() => {
    if (!Number.isFinite(expires)) return;
    const tick = () => setNow(Date.now());
    const timer = setTimeout(tick, Math.min(2_147_000_000, Math.max(0, expires - Date.now() + 10)));
    document.addEventListener('visibilitychange', tick);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', tick); };
  }, [expires, now]);
  useEffect(() => {
    if (error || message) note.current?.scrollIntoView({ block: 'nearest' });
  }, [error, message]);

  async function perform(label: string, action: () => Promise<string>) {
    if (lock.current || busy) return;
    lock.current = true;
    setPending(label); setError(''); setMessage('');
    try {
      setMessage(await action());
    } catch (cause) {
      setError(sharingError(cause));
    } finally {
      lock.current = false;
      setPending('');
    }
  }

  function invite(previous?: Invitation) {
    if (!writable || disabled) return;
    const draft: Invite = previous
      ? { email: previous.email, role: previous.role, displayName: previous.displayName }
      : { email: email.trim().toLowerCase(), displayName: displayName.trim() || undefined, role, createAccountingPerson: include };
    if (!/^[^\s@]+@[^\s@]+(\.[^\s@]+)+$/.test(draft.email) || draft.email.length > 254) {
      setError('請輸入有效嘅旅伴電郵。'); return;
    }
    if (draft.email === api.email.trim().toLowerCase()) { setError('唔可以邀請自己。請輸入旅伴電郵。'); return; }
    if (!previous && rows.some(row => row.email.toLowerCase() === draft.email)) {
      setError('呢位旅伴已有邀請，請喺名單複製或重建連結。'); return;
    }
    if (previous && !isDraft(previous) &&
      !window.confirm('為 ' + draft.email + ' 重建「' + trip.name + '」嘅邀請連結？舊連結會即時失效。')) return;
    void perform('建立連結', async () => {
      const personId = 'p_invite_' + opaqueId();
      const created = await withTimeout(api.create(draft));
      const at = Date.now();
      if (created.email !== draft.email || created.role !== draft.role || !canCopyInvite(created, at)) throw new Error('Unexpected invitation');
      setState(prev => storeInvitation(prev, trip, draft, created, personId, at, previous));
      if (!previous) { setEmail(''); setName(''); setInclude(false); setRole('viewer'); }
      return '已建立連結，請複製畀旅伴。未有寄出電郵。';
    });
  }

  function copy(row: Invitation) {
    if (!writable || !canCopyInvite(row, Date.now()) || !row.token) { setError('連結已失效，請先重新整理。'); return; }
    const link = api.link(row.token);
    void perform('複製連結', async () => {
      try {
        await navigator.clipboard.writeText(link);
        return '已複製邀請連結，請只交畀受邀旅伴。';
      } catch {
        // Manual copy only on an explicit gesture; never put a capability in
        // the DOM, a global toast, an error payload or durable storage.
        window.prompt('未能使用剪貼簿，請手動複製邀請連結', link);
        return '';
      }
    });
  }

  function revoke(row: Invitation) {
    if (!manage || disabled || (!isDraft(row) && !writable)) return;
    const label = isDraft(row) ? '移除邀請草稿' : '撤回邀請';
    if (!window.confirm(label + '：' + row.email + '？' + (isDraft(row) ? '只移除本機草稿。' : '舊連結會失效。') + '唔會移除分帳紀錄。')) return;
    void perform(label, async () => {
      if (!isDraft(row)) await withTimeout(api.revoke(row.id));
      const at = Date.now();
      setState(prev => removeInvitation(prev, trip, row, at));
      return isDraft(row) ? '已移除本機草稿。' : '已撤回邀請。';
    });
  }

  function change(member: Member, label: string, next: Access | null) {
    if (!writable || disabled || !canChangeMember(sharing, member, api.account) || next === member.role) return;
    const consequence = next ? '權限改為「' + roleLabels[next] + '」' +
      (next === 'admin' ? '，可以管理邀請、成員同分帳名單' : '') : '從旅程移除，對方會失去存取權，已同步紀錄會保留';
    if (!window.confirm('「' + trip.name + '」：將 ' + label + ' ' + consequence + '？')) return;
    void perform(next ? '更改權限' : '移除成員', async () => {
      await withTimeout(next ? api.role(member.userId, next) : api.remove(member.userId));
      setState(prev => changeMembership(prev, trip, api.account, member, next));
      return next ? '已更改成員權限。' : '已移除成員，分帳紀錄仍然保留。';
    });
  }

  function leave() {
    if (disabled || !trip.supabaseId || sharing.role === 'owner') return;
    const count = pendingOnTrip(state, trip.id);
    const warning = count ? '注意：有 ' + count + ' 項本機紀錄或變更未確認同步，退出後會失去。建議先取消並備份。\n' : '';
    if (!window.confirm(warning + '退出「' + trip.name + '」？本機副本會移除，已同步嘅雲端紀錄會保留。')) return;
    void perform('退出旅程', async () => { await api.leave(); return ''; });
  }

  return <div className="share-ledger" aria-label="管理旅程共享" role="region" aria-busy={!!pending}>
    <div className="sl-current">
      <div><b>{trip.name}</b><span>你嘅權限 · {roleLabels[sharing.role]}</span></div>
      {refresh && <button type="button" disabled={disabled} onClick={() => void perform('重新整理', async () => {
        await refresh(); return '';
      })}>重新整理</button>}
    </div>
    {!manage && <p>只有擁有者同管理員可以邀請旅伴同更改權限。</p>}
    {trip.archived && <p>旅程已封存，請先還原旅程再管理成員。</p>}
    {!trip.supabaseId && <div className="sl-card">
      <p>呢個旅程仍未同步到雲端，同步後先可以建立連結。</p>
      {push && <button disabled={disabled} type="button" onClick={() => void perform('同步中', async () => {
        await push(); return '';
      })}>同步全部待辦變更</button>}
    </div>}
    {writable && <div className="sl-inviter">
      <h3>邀請旅伴</h3>
      <p>連結限受邀電郵使用，有效期 14 日。請自行轉交，系統唔會寄電郵。</p>
      <label>旅伴電郵<input value={email} onChange={e => { setEmail(e.target.value); setError(''); }}
        type="email" spellCheck="false" autoComplete="off" autoCapitalize="none" inputMode="email" maxLength={254}
        placeholder="friend@example.com" disabled={disabled} /></label>
      <div className="sl-fields">
        <label>顯示名稱（選填）<input value={displayName} onChange={e => setName(e.target.value)}
          placeholder="例如：阿晴" maxLength={48} disabled={disabled} /></label>
        <label>權限<select value={role} onChange={e => setRole(e.target.value as Invite['role'])} disabled={disabled}>
          <option value="viewer">只讀</option><option value="editor">可編輯</option>
        </select></label>
      </div>
      <label className="sl-check"><input type="checkbox" checked={include} onChange={e => setInclude(e.target.checked)} disabled={disabled} />
        同時加入分帳名單</label>
      {include && <p>用顯示名稱或電郵 @ 前部分加入，預設平均份數；現有同名旅伴唔會重複加入。</p>}
      <button type="button" className="sl-primary" disabled={disabled || !email.trim()} onClick={() => invite()}>建立邀請連結</button>
    </div>}
    {(error || message || pending || waiting) && <p ref={note} className="sl-note" role={error ? 'alert' : 'status'}>
      {error || pending || message || '旅程同步中…'}</p>}
    {partyChange && <div className="sl-card">
      {partyChange.status === 'error' || partyChange.status === 'failed'
        ? <p role="alert">分帳名單仍未同步。請到同步中心檢查，唔會影響已建立嘅邀請。</p>
        : <><p>分帳名單已喺本機更新，仍待同步。旅伴要等同步後先睇到變更。</p>
          {push && !state.autoSync && <button type="button" disabled={disabled} onClick={() =>
            void perform('同步中', async () => { await push(); return ''; })}>同步全部待辦變更</button>}</>}
    </div>}
    {manage && rows.length > 0 && <section>
      <h3>邀請名單 · {rows.length}</h3>
      {rows.map(row => {
        const active = inviteActive(row, now);
        const action = isDraft(row) ? '建立連結' : '重建連結';
        return <div key={row.id} className="sl-card">
          <div className="sl-info">
            <b>{row.displayName || row.email}</b>
            {row.displayName && <span>{row.email}</span>}
            <span>{roleLabels[row.role]} · {isDraft(row) ? '本機草稿，未確認建立' : active
              ? '待接受 · ' + new Date(row.expiresAt).toLocaleDateString('zh-HK') + ' 到期' : '已過期或失效'}</span>
          </div>
          <div className="sl-buttons">
            {canCopyInvite(row, now) && writable && <button type="button" disabled={disabled} aria-label={'複製連結 ' + row.email}
              onClick={() => copy(row)}>複製連結</button>}
            {writable && <button type="button" disabled={disabled} aria-label={action + ' ' + row.email}
              onClick={() => invite(row)}>{action}</button>}
            <button className="sl-danger" type="button" disabled={disabled || (!writable && !isDraft(row))}
              aria-label={(isDraft(row) ? '移除草稿 ' : '撤回邀請 ') + row.email} onClick={() => revoke(row)}>{isDraft(row) ? '移除草稿' : '撤回'}</button>
          </div>
        </div>;
      })}
    </section>}
    <section>
      <h3>旅程成員 · {sharing.memberCount}</h3>
      {members.map((member, i) => {
        const self = member.userId === api.account;
        const label = self ? '你' : member.email ||
          (member.displayName && !['You','Trip owner','Trip member'].includes(member.displayName)
            ? member.displayName : member.role === 'owner' ? '旅程擁有者' : '旅伴 ' + (i + 1));
        const editable = writable && canChangeMember(sharing, member, api.account);
        return <div className="sl-member" key={member.userId}>
          <b>{label}</b>
          {editable ? <div className="sl-buttons">
            <select value={member.role} aria-label={label + ' 的權限'} disabled={disabled}
              onChange={e => change(member, label, e.target.value as Access)}>
              <option value="admin">管理員</option><option value="editor">可編輯</option><option value="viewer">只讀</option>
            </select>
            <button className="sl-danger" type="button" disabled={disabled} onClick={() => change(member, label, null)}
              aria-label={'移除成員 ' + label}>移除</button>
          </div> : <span>{roleLabels[member.role]}</span>}
        </div>;
      })}
      {!members.length && <p>{sharing.memberCount === 1 ? '暫時只有你。' : '重新整理可查看最新名單。'}</p>}
    </section>
    {trip.supabaseId && sharing.role !== 'owner' && <button type="button" className="sl-danger" onClick={leave} disabled={disabled}>退出旅程</button>}
    {sharing.backendHealth && sharing.backendHealth.status !== 'missing' && <small>Notion 鏡像 · {
      sharing.backendHealth.status === 'active' ? '已連接' : sharing.backendHealth.status === 'pending' ? '等待連接'
        : sharing.backendHealth.status === 'disabled' ? '已停用' : '連接有問題'
    }</small>}
  </div>;
}
