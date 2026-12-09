import { useEffect, useId, useRef, useState } from 'react';
import { googleReceiptPlaceMatch } from '../lib/credentialBroker';
import type { AppState } from '../lib/types';
import './receipt-place-match.css';

function mapsSearch(merchant: string, locality: string, placeId?: string) {
  const url = new URL('https://www.google.com/maps/search/');
  url.searchParams.set('api', '1');
  url.searchParams.set('query', [merchant, locality].filter(Boolean).join(', '));
  if (placeId) url.searchParams.set('query_place_id', placeId);
  return url.href;
}

export function ReceiptPlaceMatch({state, accountId, merchant}: {
  state: Pick<AppState, 'credentialBrokerUrl'>; accountId: string; merchant: string;
}) {
  const panelId = useId();
  const request = useRef<AbortController | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [locality, setLocality] = useState('');
  const [pending, setPending] = useState(false);
  const [placeId, setPlaceId] = useState('');
  const [message, setMessage] = useState('');
  useEffect(() => () => request.current?.abort(), []);

  const clearResult = () => {
    request.current?.abort();
    request.current = null;
    setPending(false);
    setPlaceId('');
    setMessage('');
  };
  const publicLocality = locality.trim();
  const hasMerchant = merchant.length >= 2 && merchant.length <= 100;
  const queryReady = hasMerchant && publicLocality.length >= 2 && !/[@\p{C}]|https?:\/\//iu.test(merchant + publicLocality);
  async function find() {
    if (!queryReady || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setMessage('');
    setPlaceId('');
    try {
      const match = await googleReceiptPlaceMatch(state, accountId, {merchant, locality: publicLocality}, controller.signal);
      if (controller.signal.aborted) return;
      if (match) setPlaceId(match);
      else setMessage('未搵到可靠配對。');
    } catch (error) {
      if (controller.signal.aborted) return;
      const status = (error as {status?: number})?.status;
      setMessage(status === 401 || status === 403 ? '請重新登入後再核對。'
        : status === 429 ? '今日 Google Maps 查詢已達上限。'
        : '暫時未能核對，請用手動搜尋。');
    } finally {
      if (!controller.signal.aborted && request.current === controller) {
        setPending(false);
        request.current = null;
      }
    }
  }

  return (
    <div className="receipt-place-match">
      <button type="button" className="receipt-place-match__toggle" aria-controls={panelId} aria-expanded={expanded}
        onClick={() => {
          if (expanded) { clearResult(); setLocality(''); }
          setExpanded(!expanded);
        }}>
        用 <span translate="no">Google Maps</span> 核對店舖
      </button>
      {expanded && (
        <div id={panelId} className="receipt-place-match__panel">
          <p>撳「送去 Google Maps 核對」只會將下面嘅公開店名同地點送畀 Google，唔會送收據相、金額或你影相嘅位置。</p>
          <p><strong>店名：</strong>{merchant || '請先填上面嘅店名。'}</p>
          <label>城市或店舖公開地址
            <input value={locality} maxLength={160} autoComplete="off" placeholder="例如：尖沙咀，香港"
              onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault(); }}
              onChange={event => { clearResult(); setLocality(event.target.value); }} />
          </label>
          {!hasMerchant && merchant && <small>店名請填 2 至 100 個字。</small>}
          <button type="button" disabled={pending || !queryReady} onClick={() => void find()}>
            {pending ? '核對緊…' : '送去 Google Maps 核對'}
          </button>
          <div role="status" aria-live="polite">
            {message && <p>{message}</p>}
            {placeId && (
              <div className="receipt-place-match__result">
                <p>有一個建議配對，請開地圖確認係咪同一間分店。</p>
                <a href={mapsSearch(merchant, publicLocality, placeId)} target="_blank" rel="noopener noreferrer" translate="no">喺 Google Maps 查看建議地點</a>
                <div>資料來源：<span translate="no">Google Maps</span></div>
              </div>
            )}
          </div>
          {queryReady && <a href={mapsSearch(merchant, publicLocality)} target="_blank" rel="noopener noreferrer">喺 <span translate="no">Google Maps</span> 手動搜尋</a>}
        </div>
      )}
    </div>
  );
}
