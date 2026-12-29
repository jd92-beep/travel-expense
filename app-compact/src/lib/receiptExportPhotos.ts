import type { Session } from '@supabase/supabase-js';
import { safePhotoUrl } from './domain';
import { isReceiptPhotoExpected } from './receiptHealth';
import { readReceiptPhoto } from './supabase';
import { extensionFor, hasPendingAttachment, hasPrivatePhoto, readImage } from '../../../contracts/private-photo';
import type { ExportPhoto } from './tripExport';
import type { Receipt } from './types';

export async function loadReceiptExportPhoto(session: Session | null, receipt: Receipt, signal: AbortSignal): Promise<ExportPhoto | null> {
  signal.throwIfAborted();
  const controller = new AbortController();
  const onAbort = () => controller.abort(signal.reason);
  signal.addEventListener('abort', onAbort, { once: true });
  const timeout = setTimeout(() => controller.abort(new Error('Receipt photo timeout')), 20_000);
  try {
    // An offline replacement (or removal) must never export the previous
    // picture while waiting for the cloud write.
    const localChange = hasPendingAttachment(receipt);
    if (session && receipt.supabaseId && !localChange) {
      try {
        const bytes = await readReceiptPhoto(session, receipt, controller.signal);
        return { bytes, extension: extensionFor(bytes), source: 'cloud' };
      } catch { signal.throwIfAborted(); }
    }
    const remote = safePhotoUrl(receipt.photoUrl);
    // Never reuse a signed link when fresh access was denied.
    if (remote && !hasPrivatePhoto(receipt) && !localChange) {
      try {
        const bytes = await readImage(remote, controller.signal);
        return { bytes, extension: extensionFor(bytes), source: 'remote' };
      } catch { signal.throwIfAborted(); }
    }
    // Cached compressed photo remains usable offline; mark it honestly in the manifest/report.
    const thumb = safePhotoUrl(receipt.photoThumb);
    if (thumb.startsWith('data:')) {
      const bytes = await readImage(thumb, signal);
      return { bytes, extension: extensionFor(bytes), source: 'thumbnail' };
    }
    if (receipt.photoUrl || receipt.photoThumb || receipt.supabasePhotoPath || isReceiptPhotoExpected(receipt)) throw new Error('Receipt image unavailable');
    return null;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', onAbort);
  }
}
