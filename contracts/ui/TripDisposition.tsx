import { useLayoutEffect, useState } from 'react';
import { checklistStorageKey } from '../device-keys';
import type { Impact, TripLibrary } from '../trip-lifecycle';
import { TripFlow } from './TripFlow';
import './trip-disposition.css';

type Props = {
  state: TripLibrary;
  id: string;
  info?: Impact;
  scope: string;
  blocked: boolean;
  discard: (before: Impact, confirmation: string) => void;
};

type LocalPrompt = Impact & { key: string; raw: string | null; checks: number };

export function TripDisposition({ state, id, info, scope, blocked, discard }: Props) {
  const [prompt, setPrompt] = useState<LocalPrompt | null>(null);
  const [removal, setRemoval] = useState<LocalPrompt | null>(null);
  const [warning, setWarning] = useState('');
  function prepare(before: Impact) {
    try {
      const key = checklistStorageKey(scope, before.id);
      const raw = localStorage.getItem(key);
      const items: unknown = raw == null ? [] : JSON.parse(raw).items;
      if (!Array.isArray(items)) throw new Error();
      setPrompt({ ...before, key, raw, checks: items.length });
      setWarning('');
    } catch { setWarning('無法核對本機清單。為免遺失資料，暫時未能刪除。'); }
  }
  function finish(before: LocalPrompt, typed: string) {
    try {
      if (before.key !== checklistStorageKey(scope, id) || localStorage.getItem(before.key) !== before.raw) throw new Error();
      setRemoval(before);
      discard(before, typed);
    } catch { setWarning('清單有變或無法讀取。請再核對。'); }
    setPrompt(null);
  }
  useLayoutEffect(() => {
    if (!removal) return;
    setRemoval(null);
    if (!state.deletedTripIds?.includes(removal.id) || state.trips?.some(t => t.id === removal.id)) {
      setWarning('旅程資料有變，未有刪除。請再核對。');
      return;
    }
    // Only after the exact ledger transition commits. Never remove a newer
    // packing list, a similarly named trip, or another user's storage.
    if (removal.raw === null) return;
    try {
      if (localStorage.getItem(removal.key) !== removal.raw) throw new Error();
      localStorage.removeItem(removal.key);
      if (localStorage.getItem(removal.key) !== null) throw new Error();
    } catch { setWarning('旅程已移除，但未能清除呢份本機清單。'); }
  }, [state, removal]);
  if (!info && !prompt && !warning) return null;
  return <div className="trip-disposition">
    {warning && <p role="alert">{warning}</p>}
    {info && (info.reason ? <p>{info.reason}</p> : <>
      <p>想之後再睇？將旅程狀態改為「已封存」再儲存，開支同分帳都會保留。</p>
      <button type="button" className="td-remove" disabled={blocked} onClick={() => prepare(info)}>
        刪除本機旅程
      </button>
    </>)}
    {prompt && <LocalDiscard before={prompt} stale={blocked || info?.signature !== prompt.signature}
      dismiss={() => setPrompt(null)} onConfirm={value => finish(prompt, value)} />}
  </div>;
}

function LocalDiscard({ before, stale, dismiss, onConfirm }: { before: LocalPrompt; stale: boolean; dismiss: () => void; onConfirm: (name: string) => void }) {
  const [typed, setTyped] = useState('');
  const matched = typed.trim() && before.name.trim() === typed.trim();
  return <TripFlow title="刪除本機旅程" eyebrow="無法復原" className="trip-discard" onDismiss={dismiss}
    actions={<><button type="button" onClick={dismiss}>取消</button>
      <button type="button" className="td-final" disabled={stale || !matched} onClick={() => onConfirm(typed)}>確認刪除本機旅程</button></>}>
    <p className="td-label"><strong>{before.name}</strong><span>{before.count} 筆紀錄 · {before.checks} 項本機清單</span></p>
    <p>會移除呢個旅程嘅行程、開支、分帳、清單同未送出嘅變更。唔會向雲端發出刪除要求。</p>
    <p>想保留副本，請先取消，切換到呢個旅程再匯出備份同清單。</p>
    {stale ? <p role="alert">旅程內容或同步狀態有變。請取消再核對。</p> :
      <label>輸入「{before.name}」確認
        <input value={typed} autoComplete="off" autoCapitalize="none" spellCheck={false}
          onChange={event => setTyped(event.target.value)} />
        {typed && !matched && <small role="status">請輸入完整旅程名。</small>}
      </label>}
  </TripFlow>;
}

export function ConfirmArchive({ name, archive, count, cancel, confirm, stale }: {
  name: string; archive: boolean; count: number; cancel: () => void; confirm: () => void; stale: boolean;
}) {
  const action = archive ? '封存' : '還原';
  return <TripFlow title={action + '已連結旅程'} eyebrow="可以還原" className="trip-discard" onDismiss={cancel}
    actions={<><button type="button" onClick={cancel}>取消</button>
      <button type="button" className="tf-primary" disabled={stale} onClick={confirm}>確認{action}並儲存</button></>}>
    <p className="td-label"><strong>{name}</strong><span>{count} 筆紀錄</span></p>
    <p>{archive ? '會從進行中嘅旅程收起。你可以喺旅程管理器重新開啟。' : '呢個旅程會重新出現喺進行中清單。'}</p>
    <p>同步後其他成員都會見到變更。行程、開支同分帳會保留，唔會發出刪除要求。</p>
    {stale && <p role="alert">旅程有變，請取消再核對。</p>}
  </TripFlow>;
}
