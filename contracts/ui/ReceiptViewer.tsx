import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { Receipt } from '../ledger-types';
import { FIT, MAX_ZOOM, safePhotoUrl, type Size } from '../receipt-view';
import { extensionFor, hasPrivatePhoto } from '../private-photo';
import { PhotoAccess } from './PhotoSession';
import { merchantName } from '../settlement';
import { useModalOpenClass } from './useModalOpenClass';
import { usePhotoGestures } from './usePhotoGestures';
import './receipt-viewer.css';

const shapes = {
  close: 'M6 6l12 12M18 6 6 18',
  plus: 'M5 12h14M12 5v14',
  minus: 'M5 12h14',
  turn: 'M20 10a8 8 0 1 0-1 8M20 4v6h-6',
  width: 'M3 5v14M21 5v14M6 12h12M9 9l-3 3 3 3M15 9l3 3-3 3',
  photo: 'M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM3 17l6-6 5 5 2-2 5 5M16 8h.5v.5H16Z',
  receipt: 'M5 3l3 2 4-2 4 2 3-2v18l-3-2-4 2-4-2-3 2ZM9 9h6m-6 4h4',
};

function SymbolIcon({ name }: { name: keyof typeof shapes }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor"
    strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d={shapes[name]} /></svg>;
}

function identity(r: Receipt) {
  return JSON.stringify([r.id, r.tripId, r.ownerId, r.sourceId, r.supabaseId]);
}

// Hold the identity, not a detached copy of a private photo. A removed or
// no-longer-visible row disappears even on the first render after a refresh.
export function usePhotoSelection(rows: Receipt[]) {
  const [selected, setSelected] = useState<{ id: string; identity: string } | null>(null);
  const matches = selected ? rows.filter(r => r.id === selected.id && identity(r) === selected.identity) : [];
  const viewPhoto = matches.length === 1 && !matches[0].deletedAt ? matches[0] : null;
  useEffect(() => { if (selected && !viewPhoto) setSelected(null); }, [selected, viewPhoto]);
  const setViewPhoto = (r: Receipt | null) => setSelected(r ? { id: r.id, identity: identity(r) } : null);
  return { viewPhoto, setViewPhoto };
}

// No third-party image requests just from scrolling a list or opening an
// editor. Only a deliberate view opens the remote image.
export function ReceiptThumbnail({ receipt }: { receipt: Receipt }) {
  const local = safePhotoUrl(receipt.photoThumb) || safePhotoUrl(receipt.photoUrl);
  const [failed, setFailed] = useState('');
  if (!local.startsWith('data:') || failed === local) return <SymbolIcon name="photo" />;
  return <img src={local} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer"
    onError={() => setFailed(local)} />;
}

function PhotoContent({ primary, backup, receipt, children }: {
  primary: string; backup: string; receipt: Receipt; children: ReactNode;
}) {
  const read = useContext(PhotoAccess);
  const [lease, setLease] = useState('');
  const [status, setStatus] = useState<'main' | 'backup' | 'error'>(primary ? 'main' : 'error');
  const [attempt, setAttempt] = useState(0);
  const [image, setImage] = useState<Size | null>(null);
  const { surface, handlers, view, frame, canReadWidth, rotate, zoom, reset, fitWidth, onKeyDown } = usePhotoGestures(image);
  const failed = status === 'error';
  const source = status === 'backup' ? backup : primary === 'private' ? lease : primary;
  const loading = !failed && !image;
  const timeout = useRef(0);
  const failedLoad = () => {
    window.clearTimeout(timeout.current);
    setImage(null);
    setStatus(status === 'main' && backup && primary !== backup ? 'backup' : 'error');
  };
  useEffect(() => {
    if (!loading) return;
    timeout.current = window.setTimeout(failedLoad, 18_000);
    return () => window.clearTimeout(timeout.current);
  }, [loading, status, attempt]);
  useEffect(() => {
    if (primary !== 'private' || status !== 'main') return;
    const controller = new AbortController();
    const { signal } = controller;
    let url = '';
    async function open() {
      if (!read) throw new Error('Sign-in required');
      const bytes = await read(receipt, signal);
      signal.throwIfAborted();
      const format = extensionFor(bytes);
      const type = format === 'jpg' ? 'image/jpeg' : 'image/' + format;
      url = URL.createObjectURL(new Blob([bytes], { type }));
      setLease(url);
    }
    void open().catch(() => { if (!signal.aborted) failedLoad(); });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [attempt, status, primary, read]);
  const retry = () => {
    setLease('');
    reset();
    setImage(null);
    setStatus('main');
    setAttempt(n => n + 1);
  };
  // A rotation can remove the active width control. A retry can replace
  // its button too. Keep keyboard events in the viewer in both cases.
  useLayoutEffect(() => {
    const root = surface.current?.closest('dialog[open]');
    if (root && !root.contains(document.activeElement)) root.querySelector('button')?.focus({ preventScroll: true });
  }, [surface, canReadWidth, status, image]);
  const percent = Math.round(view.scale * 100);
  return (
    <div className="rv-layout" onKeyDown={onKeyDown}>
      {children}
      {status === 'backup' && (
        <div className="rv-notice">
          <span role="status">原圖未能載入，現用裝置副本</span>
          <button type="button" onClick={retry}>重試原圖</button>
        </div>
      )}
      <div ref={surface} className="rv-surface" data-zoomed={view.scale > 1} data-failed={failed} {...handlers}>
        {!failed && source && <img key={attempt + status} alt="Receipt" draggable={false} decoding="async" referrerPolicy="no-referrer"
          src={source} onError={failedLoad}
          onLoad={event => {
            const { naturalWidth: width, naturalHeight: height } = event.currentTarget;
            window.clearTimeout(timeout.current);
            if (width && height) setImage({ width, height });
            else failedLoad();
          }}
          style={image && frame ? {
            width: image.width * frame.ratio * view.scale, height: image.height * frame.ratio * view.scale,
            transform: 'translate(-50%, -50%) translate(' + view.x + 'px,' + view.y + 'px) rotate(' + view.turns * 90 + 'deg)',
          } : { visibility: 'hidden' }} />}
        {loading && <span className="rv-status" role="status">載入相片中…</span>}
        {failed && <div className="rv-failure">
          <SymbolIcon name="photo" />
          <strong role="status">{primary ? '未能載入收據相片' : '未有可顯示的相片'}</strong>
          <p>{primary === 'private' ? '請檢查網絡和旅程權限，然後重新同步。' : /^https:/i.test(primary)
            ? '請檢查網絡。相片連結如已失效，請同步後再試。'
            : '相片可能不完整或格式不支援。請嘗試重新加入相片。'}</p>
          {primary && <button onClick={retry} type="button">重試</button>}
        </div>}
      </div>
      {image && <div className="rv-bar">
        <div className="rv-controls" role="group" aria-label="相片工具">
          <button type="button" aria-label="縮小" aria-keyshortcuts="-" aria-disabled={view.scale <= FIT.scale}
            onClick={() => zoom(1 / 1.5)}><SymbolIcon name="minus" /></button>
          <button type="button" className="rv-reset" aria-label={'顯示全張，重設方向，目前 ' + percent + '%'}
            aria-keyshortcuts="0" title="顯示全張 (0)" onClick={reset}>
            <span aria-live="polite" aria-atomic="true">{percent}%</span><small>重設</small>
          </button>
          <button type="button" aria-label="放大" aria-keyshortcuts="+" aria-disabled={view.scale >= MAX_ZOOM}
            onClick={() => zoom(1.5)}><SymbolIcon name="plus" /></button>
          <button type="button" aria-label="順時針旋轉 90 度" aria-keyshortcuts="R" title="旋轉 (R)"
            onClick={rotate}><SymbolIcon name="turn" /></button>
          {canReadWidth && <button type="button" className="rv-read" aria-label="按闊度閱讀，由頂開始"
            onClick={fitWidth}><SymbolIcon name="width" />滿寬</button>}
        </div>
        <span className="rv-hint" aria-hidden="true">
          {view.scale > 1 ? '拖移查看細節 · 輕觸兩下還原' : '輕觸兩下或用兩指縮放'}
        </span>
      </div>}
    </div>
  );
}

export function ReceiptViewer({ receipt, onClose }: { receipt: Receipt; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const description = useId();
  const id = identity(receipt);
  const read = useContext(PhotoAccess);
  const local = safePhotoUrl(receipt.photoThumb);
  const backup = local.startsWith('data:') ? local : '';
  const primary = hasPrivatePhoto(receipt) ? 'private' : safePhotoUrl(receipt.photoUrl) || local;
  const path = receipt.supabasePhotoPath;
  // Reset the entire image subtree *during* the render that changes source.
  // No frame with an old photo and a new title, no URLs as React keys.
  const [source, setSource] = useState({ id, primary, backup, path, read, revision: 0 });
  if (source.id !== id || source.path !== path || source.read !== read || source.primary !== primary || source.backup !== backup) {
    setSource({ id, primary, backup, path, read, revision: source.revision + 1 });
  }

  useModalOpenClass(true);
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  function handleKeys(event: KeyboardEvent<HTMLDialogElement>) {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key === 'Tab') {
      const targets = event.currentTarget.querySelectorAll('button');
      const first = targets[0], last = targets[targets.length - 1];
      if (document.activeElement === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus({ preventScroll: true });
      }
    }
  }
  return (
    <dialog ref={dialog} className="receipt-viewer" aria-labelledby={title} aria-describedby={description}
      onKeyDown={handleKeys} onClick={event => event.stopPropagation()}
      onCancel={event => { event.preventDefault(); onClose(); }}>
      <PhotoContent key={source.revision} receipt={receipt} primary={primary} backup={backup}>
        <div className="rv-heading">
          <SymbolIcon name="receipt" />
          <div>
            <span id={title}>收據相片{receipt.date ? ' · ' + receipt.date : ''}</span>
            <strong dir="auto">{merchantName(receipt.store) || '未命名收據'}</strong>
          </div>
          <button type="button" aria-label="關閉相片" onClick={onClose}><SymbolIcon name="close" /></button>
        </div>
        <span id={description} className="rv-description">加減鍵縮放，方向鍵移動，R 旋轉，0 重設，Esc 關閉。</span>
      </PhotoContent>
    </dialog>
  );
}
