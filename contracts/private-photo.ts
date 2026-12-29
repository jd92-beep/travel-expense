import type { Receipt } from './ledger-types';
import { isSignedStorageUrl } from './ledger-snapshot';
import { safePhotoUrl } from './receipt-view';

const MAX_PHOTO_BYTES = 6_000_000;

export function extensionFor(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)) return 'png';
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.slice(start, end));
  if (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a') return 'gif';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp';
  if (ascii(4, 8) === 'ftyp' && /^(heic|heix|hevc|hevx|mif1|msf1)$/.test(ascii(8, 12))) return 'heic';
  throw new Error('Invalid receipt image');
}

export async function readImage(url: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const response = await fetch(url, { signal, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' });
  if (!response.ok) throw new Error('Receipt image unavailable');
  if (Number(response.headers.get('content-length')) > MAX_PHOTO_BYTES) {
    await response.body?.cancel();
    throw new Error('Receipt image too large');
  }
  if (!response.body) throw new Error('Receipt image empty');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      size += value.length;
      if (size > MAX_PHOTO_BYTES) throw new Error('Receipt image too large');
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  if (!size) throw new Error('Receipt image empty');
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  extensionFor(bytes); // Verify bytes, rather than trusting a MIME label or URL extension.
  return bytes;
}

async function abortable<T>(promise: PromiseLike<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let onAbort: () => void = () => undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
      }),
    ]);
  } finally { signal.removeEventListener('abort', onAbort); }
}


export function hasPendingAttachment(receipt: Receipt) {
  return receipt._photoSyncedToSupabase === false && !receipt.supabasePhotoPath && !receipt.photoUrl;
}

export function hasPrivatePhoto(receipt: Receipt) {
  return !!receipt.supabasePhotoPath || isSignedStorageUrl(receipt.photoUrl);
}

// A persisted path, or a bearer URL from an earlier sync, is never sufficient
// authority to retrieve a file. Renew via the initiating session and check
// the metadata belongs to this exact row before requesting a short lease.
type Gateway = {
  origin: string;
  lookup: (id: string, signal: AbortSignal) => PromiseLike<{ data: unknown; error: unknown }>;
  sign: (path: string, seconds: number) => PromiseLike<{ data: { signedUrl: string } | null; error: unknown }>;
};

export async function readPrivatePhoto(gateway: Gateway, receipt: Receipt, signal: AbortSignal) {
  signal.throwIfAborted();
  const id = receipt.supabaseId;
  if (!id || receipt.deletedAt || hasPendingAttachment(receipt)) throw new Error('No current photo reference');
  const response = await abortable(gateway.lookup(id, signal), signal);
  signal.throwIfAborted();
  const row = response.data as Record<string, unknown> | null;
  if (response.error || !row || row.receipt_id !== id || row.storage_bucket !== 'receipt-photos'
    || typeof row.owner_id !== 'string' || !row.owner_id || (receipt.ownerId && receipt.ownerId !== row.owner_id)) {
    throw new Error('Photo metadata unavailable');
  }
  const path = row.storage_path;
  if (typeof path !== 'string' || path.length > 512 || !path.startsWith(row.owner_id + '/')
    || !path.split('/').every(segment => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(segment))
    || (receipt.supabasePhotoPath && path !== receipt.supabasePhotoPath)) {
    throw new Error('Photo reference changed');
  }
  const signed = await abortable(gateway.sign(path, 60), signal);
  signal.throwIfAborted();
  const source = safePhotoUrl(signed.data?.signedUrl);
  if (!source || signed.error) throw new Error('Photo lease unavailable');
  const url = new URL(source);
  if (url.origin !== gateway.origin || url.pathname !== '/storage/v1/object/sign/receipt-photos/' + path
    || !url.searchParams.get('token')) throw new Error('Invalid photo lease');
  return readImage(url.href, signal);
}

export type PhotoReader = (receipt: Receipt, signal: AbortSignal) => ReturnType<typeof readPrivatePhoto>;
