import { useEffect, useId, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { AppState } from '../ledger-types';
import { notebookId, notebookSuffix, withNotebookConnection } from '../mirror-connection';
import { TripFlow } from './TripFlow';
import './notebook-connection.css';

type Status = { provider: 'notion'; status: string; databaseId?: string };
type Options<S> = {
  scope: string; state: S; setState: Dispatch<SetStateAction<S>>; shared: string;
  cloud: boolean; busy: boolean; compact: boolean;
  read: (state: S) => Promise<Status>;
  register: (state: S, token: string, database: string) => Promise<Status>;
  revoke: (state: S) => Promise<Status>;
};
type Action = 'check' | 'connect' | 'disconnect';

// Broker status is authoritative, but an older passive probe must not undo
// a user's newer action. Keep credentials out of Settings, app state and URLs.
export function useNotebookConnection<S extends AppState>(options: Options<S>) {
  const { scope, state, setState, shared, cloud, busy, compact, read, register, revoke } = options;
  const generation = useRef(0);
  const pending = useRef(false);
  const [working, setWorking] = useState<Action>();
  const [feedback, setFeedback] = useState<{ error: boolean; text: string }>();
  const connected = cloud && !!state.personalNotionConnected;
  async function request(action: Action, token = '', db = '', passive = false) {
    if (!cloud || pending.current || (!passive && busy)) return false;
    const id = ++generation.current;
    const target = notebookId(db, shared);
    if (action === 'connect' && (!target || !token.trim())) return false;
    if (!passive) {
      pending.current = true;
      setWorking(action);
      setFeedback(undefined);
    }
    try {
      const status = await (action === 'check' ? read(state) : action === 'connect'
        ? register(state, token.trim(), target) : revoke(state));
      if (generation.current !== id) return false;
      const dbId = status?.status === 'connected' ? notebookId(status.databaseId || '', shared) : '';
      if (status?.provider !== 'notion'
        || (!dbId && status.status !== 'disconnected' && status.status !== 'missing')
        || (action === 'connect' && dbId !== target) || (action === 'disconnect' && dbId)) {
        throw new Error('invalid connection response');
      }
      setState(prev => withNotebookConnection(prev, dbId));
      const text = action === 'disconnect' ? '已中斷連接。Notion 同雲端嘅紀錄都會保留。'
        : !dbId ? '未連接個人 Notion。'
        : action === 'check' ? '已確認連接。'
        : (compact ? '已連接 Notion。' : 'Personal Notion 已安全連接。')
          + (state.autoSync ? '新紀錄會隨同步備份。' : '自動同步已關閉，需要時可手動同步。');
      if (!passive) setFeedback({ error: false, text });
      return true;
    } catch (error) {
      if (generation.current !== id) return false;
      // Never display a server response, which could contain a pasted value.
      const reason = error instanceof Error ? error.message : '';
      const text = /登入狀態|401|403/i.test(reason) ? '登入已變更或授權不足。請確認帳戶後再試。'
        : /credential test failed|token missing/i.test(reason) ? '請核對整合金鑰，並在資料庫嘅「連線」加入呢個整合。'
        : '未能確認連線狀態。請檢查網絡，再按「檢查連線」。';
      if (!passive || connected) setFeedback({ error: true, text });
      return false;
    } finally {
      if (generation.current === id) {
        pending.current = false;
        setWorking(undefined);
      }
    }
  }

  useLayoutEffect(() => {
    pending.current = false;
    setWorking(undefined);
    setFeedback(undefined);
    return () => { generation.current += 1; };
  }, [scope, cloud]);
  useEffect(() => {
    if (!cloud) return;
    const start = generation.current;
    // A StrictMode unmount cancels the scheduled probe, not the next visit.
    const timer = setTimeout(() => {
      if (generation.current === start) void request('check', '', '', true);
    }, 0);
    return () => clearTimeout(timer);
    // Probe only on a new session, not on every change to ledger contents.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, cloud]);
  return { scope, compact, connected, shared, working, feedback, request, busy: busy || !!working,
    suffix: connected ? notebookSuffix(state.notionDb) : '' };
}

export function NotebookConnection({ model }: { model: ReturnType<typeof useNotebookConnection> }) {
  const { compact, connected, suffix, working, busy, feedback, request, shared } = model;
  const [database, setDatabase] = useState('');
  const [token, setToken] = useState('');
  const [change, setChange] = useState(false);
  const [confirm, setConfirm] = useState<'connect' | 'disconnect'>();
  const descriptionId = useId();
  const id = notebookId(database, shared);
  const invalid = !!database.trim() && !id;
  const valid = !!id && !!token.trim();
  const replacing = connected && (change || !!database || !!token);
  const form = !connected || replacing;

  function reset() {
    setChange(false);
    setToken('');
    setDatabase('');
    setConfirm(undefined);
  }
  async function save(action: 'connect' | 'disconnect') {
    if (busy) return;
    setConfirm(undefined);
    setToken('');
    if (await request(action, token, database)) reset();
  }
  return <div className="notebook-connection" aria-busy={!!working}>
    <div className="nb-heading">
      <h2>個人 Notion</h2>
      <span className={'pill' + (connected ? ' ok' : '')}>{connected ? '已連接 ' + suffix : '未連接'}</span>
    </div>
    {form && <>
      <ol>
        <li>到 <a href="https://www.notion.so/my-integrations" target="_blank" rel="noreferrer noopener">Notion 整合設定</a> 建立整合，複製金鑰。</li>
        <li>打開目標資料庫，按「⋯ → 連線」加入整合，再複製資料庫連結。</li>
      </ol>
      <label>資料庫網址或 ID
        <input aria-label={compact ? 'Notion database' : 'Personal Notion database ID'} value={database}
          placeholder="https://www.notion.so/…" autoComplete="off" inputMode="url" autoCapitalize="none" spellCheck={false}
          disabled={busy} onChange={event => setDatabase(event.target.value)}
          aria-invalid={invalid} aria-describedby={descriptionId} />
      </label>
      <small id={descriptionId} className={invalid ? 'nb-error' : ''} aria-live="polite">
        {invalid ? '請貼上個人資料庫連結或 32 位 ID，唔好用檢視 ID 或共用範本。'
          : id ? '將連接資料庫 ' + notebookSuffix(id) : '可以直接貼上 Notion 嘅分享連結。'}
      </small>
      <label>整合金鑰
        <input aria-label={compact ? 'Integration secret' : 'Personal Notion connector secret'} type="password"
          autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="貼上整合金鑰" value={token}
          disabled={busy} onChange={event => setToken(event.target.value)} />
      </label>
      <small>金鑰由伺服器加密保存，唔會存入旅程或備份檔。</small>
    </>}
    {!form && <p>會備份同步嘅開支。私人開支唔會傳到 Notion。</p>}
    <div className="nb-actions">
      {form ? <button type="button" className="primary" disabled={busy || !valid}
        onClick={() => connected ? setConfirm('connect') : void save('connect')}>
        {working === 'connect' ? '連接中…' : connected ? '確認更換' : compact ? '連接' : 'Connect Personal Notion'}
      </button> : <button type="button" className="secondary" disabled={busy} onClick={() => setChange(true)}>更換連線</button>}
      {replacing ? <button type="button" className="secondary" disabled={busy} onClick={reset}>取消</button>
        : <button type="button" className="secondary" disabled={busy} onClick={() => void request('check')}>
          {working === 'check' ? '檢查中…' : '檢查連線'}
        </button>}
    </div>
    {connected && !form && <button type="button" className="secondary nb-unlink" disabled={busy}
      aria-haspopup="dialog" onClick={() => setConfirm('disconnect')}>
      {working === 'disconnect' ? '中斷中…' : '中斷連接'}
    </button>}
    {feedback && <p className={feedback.error ? 'nb-error' : 'nb-message'} role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
    {confirm && connected && <TripFlow eyebrow={'個人 Notion · ' + suffix} locked={busy}
      title={confirm === 'connect' ? '更換 Notion 連線？' : '中斷 Notion 連接？'} onDismiss={() => setConfirm(undefined)}
      actions={<>
        <button type="button" className="secondary" disabled={busy} onClick={() => setConfirm(undefined)}>取消</button>
        <button type="button" className="tf-primary" disabled={busy || (confirm === 'connect' && !valid)}
          onClick={() => void save(confirm)}>{confirm === 'connect' ? '更換連線' : '確認中斷'}</button>
      </>}>
      <p>{confirm === 'connect' ? '之後同步嘅紀錄會改為備份到 ' + notebookSuffix(id) + '。舊資料庫嘅內容唔會搬走。'
        : '呢個帳戶會停止備份到 Notion。已存入 Notion、雲端同本機嘅紀錄都唔會刪除。'}</p>
    </TripFlow>}
  </div>;
}
