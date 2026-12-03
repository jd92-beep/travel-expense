import { useRef, useState } from 'react';
import { generateTripPostcard, hasPersonalKey, redactedError } from '../../lib/credentialBroker';
import { usePersonalAiSession } from '../../security/usePersonalAiSession';

export function TripPostcard({tripId, date, credentialBrokerUrl}: {tripId?: string; date: string; credentialBrokerUrl?: string}) {
  const session = usePersonalAiSession();
  const [image,setImage] = useState('');
  const [message,setMessage] = useState('');
  const [busy,setBusy] = useState(false);
  const pending = useRef(false);
  const hint = !session ? '用 Google 登入後可生成旅程明信片。' : !hasPersonalKey(session,'openrouter') ? '請先喺設定儲存個人 OpenRouter 金鑰。' : !tripId ? '請先同步行程。' : '';
  return <details className="trip-postcard"><summary>旅程明信片</summary>
    <p>{hint || '用呢一日已同步嘅地點畫一張 1K 明信片。每張約 US$0.009，由你嘅 OpenRouter 帳戶支付。'}</p>
    <button type="button" className="secondary" disabled={!!hint || busy} onClick={async () => {
      if (!tripId || pending.current || hint) return;
      pending.current = true; setBusy(true); setMessage('');
      try { const result = await generateTripPostcard({credentialBrokerUrl},tripId,date); setImage(result.image); }
      catch (error) { setMessage(redactedError(error)); }
      finally { pending.current = false; setBusy(false); }
    }}>{busy ? '正在繪製…' : '付費生成一張'}</button>
    {message && <p role="alert">{message}</p>}
    {image && <img src={image} alt={date + ' 行程明信片'} />}
  </details>;
}
