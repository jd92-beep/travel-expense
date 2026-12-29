import { withTimeout } from '../ledger-request';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { inviteFromHash, invitedTrip, LEGACY_INVITE, PENDING_INVITE, rejectedInvite, restoredInvite } from '../trip-invitation';
import type { Handoff } from '../trip-invitation';
import { useModalOpenClass } from './useModalOpenClass';
import './trip-invitation.css';

type Pending = Handoff & { key: number; finishedFor?: string };
type Response = { cloudId: string } | { failure: string };

function save(value: Handoff | null) {
  try {
    if (value?.token) sessionStorage.setItem(PENDING_INVITE, JSON.stringify({ token: value.token, expires: value.expires }));
    else sessionStorage.removeItem(PENDING_INVITE);
  } catch { /* In-memory confirmation still works if web storage is disabled. */ }
}

// Own the hand-off outside the per-account UI. A redirect can replace the
// whole document, but a token must never become part of a ledger or backup.
export function useInviteInbox(enabled: boolean, account?: string) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [ready, setReady] = useState(!enabled);
  const serial = useRef(0);
  const show = (value: Handoff | null) => {
    save(value);
    const key = ++serial.current;
    setPending(value ? { ...value, key } : null);
  };
  useLayoutEffect(() => {
    if (!enabled) return;
    const receive = (event?: Event) => {
      const link = inviteFromHash(window.location.hash, Date.now());
      if (!link) {
        // A popstate listener can already have consumed this hash.
        if (event instanceof HashChangeEvent && inviteFromHash(new URL(event.newURL, window.location.href).hash, Date.now())) {
          event.stopImmediatePropagation();
        }
        return false;
      }
      event?.stopImmediatePropagation();
      try {
        window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
      } catch { /* sandboxed history */ }
      show(link);
      return true;
    };
    let legacy: string | null = null;
    let record: string | null = null;
    try {
      legacy = localStorage.getItem(LEGACY_INVITE);
      if (legacy !== null) localStorage.removeItem(LEGACY_INVITE);
    } catch { /* do not require localStorage to log in */ }
    try { record = sessionStorage.getItem(PENDING_INVITE); } catch { /* optional */ }
    if (!receive()) {
      const previous = restoredInvite(record, legacy, Date.now());
      if (previous) show(previous);
      else save(null);
    }
    setReady(true);
    window.addEventListener('hashchange', receive, true);
    window.addEventListener('popstate', receive, true);
    return () => {
      window.removeEventListener('hashchange', receive, true);
      window.removeEventListener('popstate', receive, true);
    };
  }, [enabled]);

  useLayoutEffect(() => {
    if (pending?.finishedFor && account !== pending.finishedFor) show(null);
  }, [pending, account]);
  const current = !!pending && serial.current === pending.key && !pending.finishedFor;
  const forget = () => {
    if (pending && pending.key === serial.current) {
      save(null);
      setPending({ ...pending, token: '', finishedFor: account });
    }
  };
  const dismiss = () => { if (pending?.key === serial.current) show(null); };
  useEffect(() => {
    if (!pending?.token) return;
    const expire = () => {
      if (pending.key === serial.current && Date.now() >= pending.expires) show(null);
    };
    const timer = window.setTimeout(expire, Math.max(0, pending.expires - Date.now()));
    document.addEventListener('visibilitychange', expire);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', expire);
    };
  }, [pending]);

  const notice = current && <div className="invitation-note">
    <span role="status">{pending?.token ? '用受邀電郵登入，再確認係咪加入旅程。' : '邀請唔完整，請重新開啟原本連結。'}</span>
    <button type="button" onClick={dismiss}>略過邀請</button>
  </div>;
  return { pending, ready, notice, dismiss, forget };
}

type Trip = { id: string; name: string; supabaseId?: string; archived?: boolean };
type Inbox = ReturnType<typeof useInviteInbox>;

type Props = {
  inbox: Inbox; email?: string; trips?: Trip[]; editing: boolean;
  accept: (token: string) => Promise<{ tripId: string }>; pull: () => Promise<unknown>; open: (id: string) => void;
};

// Key by account and pending.key in the host. One explicit submission makes
// exactly one membership change. Refreshing accepted data never replays it.
export function TripInvitation({ inbox, email, trips, editing, accept, pull, open }: Props) {
  const [result, setResult] = useState<Response>();
  const [busy, setBusy] = useState<'accept' | 'pull'>();
  const [problem, setProblem] = useState('');
  const locked = useRef(false);
  const alive = useRef(true);
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const pending = inbox.pending;
  const joined = result && 'cloudId' in result ? result.cloudId : '';
  const trip = invitedTrip(trips, joined);
  const failure = result && 'failure' in result ? result.failure : '';
  useModalOpenClass(true);

  useLayoutEffect(() => {
    const node = dialog.current;
    alive.current = true;
    if (node?.showModal) node.showModal();
    else node?.setAttribute('open', '');
    return () => {
      alive.current = false;
      node?.close?.();
    };
  }, []);

  async function run() {
    if (locked.current || !pending || (!joined && !pending.token) || failure || trip || !email) return;
    if (!joined && Date.now() >= pending.expires) {
      inbox.forget();
      setResult({ failure: '請重新開啟原本邀請連結。' });
      return;
    }
    locked.current = true;
    setProblem('');
    try {
      if (!joined) {
        setBusy('accept');
        try {
          const response = await withTimeout(accept(pending.token));
          if (!alive.current) return;
          inbox.forget();
          if (!response.tripId) {
            setResult({ failure: '未能確認旅程，請先同步旅程列表。' });
            return;
          }
          setResult({ cloudId: response.tripId });
        } catch (error) {
          if (!alive.current) return;
          const rejected = rejectedInvite(error);
          if (rejected.terminal) {
            inbox.forget();
            setResult({ failure: rejected.text });
          } else setProblem(rejected.text);
          return;
        }
      }
      setBusy('pull');
      try { await withTimeout(pull()); } catch { /* refresh is separate from accepting */ }
    } finally {
      locked.current = false;
      if (alive.current) setBusy(undefined);
    }
  }

  const blocked = !!busy && !joined;
  const dismiss = () => { if (!blocked) inbox.dismiss(); };
  return <dialog className="trip-invitation" aria-labelledby={title} ref={dialog}
    onCancel={event => { event.preventDefault(); dismiss(); }}
    onKeyDown={event => {
      // Don't also dismiss a guide or draft that was open behind this link.
      if (event.key === 'Escape') { event.stopPropagation(); event.preventDefault(); dismiss(); }
      if (event.key === 'Tab') event.stopPropagation();
    }}
    onClick={event => { if (event.target === event.currentTarget) dismiss(); }}>
    <div className="invitation-body">
      <p className="invitation-brand">旅程共享</p>
      <h2 id={title}>{joined ? '已加入旅程' : '旅程邀請'}</h2>
      <div role="status">
        {joined ? trip
          ? <><strong>{trip.name}</strong><p>{editing ? '請先完成手上編輯，之後可以喺旅程列表開啟。' : '已同步，可以開啟呢個旅程。'}</p></>
          : <p>{busy ? '正在同步旅程…' : '旅程未出現。可以重新同步，唔使再接受邀請。'}</p>
          : failure ? <p>{failure}</p>
          : !pending?.token ? <p>邀請唔完整，請重新開啟原本連結。</p>
          : !email ? <p>呢個帳號冇已確認嘅電郵。請用受邀電郵登入。</p>
          : <><p>用以下帳號加入共享旅程？</p><strong>{email}</strong>
            <p>只接受認識嘅人發出嘅邀請。加入後，旅伴可以見到你喺呢個旅程分享嘅開支。</p></>}
      </div>
      {problem && <p role="alert">{problem}</p>}
      <div className="invitation-actions">
        <button type="button" disabled={blocked} onClick={dismiss}>{joined || failure || !pending?.token ? '關閉' : '暫不加入'}</button>
        {trip && !editing ? <button className="invite-action" type="button" onClick={() => { open(trip.id); inbox.dismiss(); }}>開啟旅程</button>
          : !trip && !failure && (joined || pending?.token) && email &&
          <button className="invite-action" type="button" disabled={!!busy} onClick={() => void run()}>
            {busy === 'accept' ? '加入中…' : busy === 'pull' ? '同步中…' : joined ? '重新同步' : '確認加入'}
          </button>}
      </div>
    </div>
  </dialog>;
}
