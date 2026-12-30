import type { Receipt } from './ledger-types';
import { withTimeout } from './ledger-request';
import { extensionFor } from './private-photo';
import { verifiedPhotoPath, PHOTO_COLUMNS } from './photo-index';
import { isTransientSyncErrorMessage } from './ledger-recovery';
import { needsPhotoWrite } from './photo-change';

export const PHOTO_BINDING_COLUMNS = PHOTO_COLUMNS + ',id,updated_at';
const bucket = 'receipt-photos';
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
type Result = PromiseLike<{ data: unknown; error: unknown; status?: number }>;
type Binding = { id: string; updated_at: string; storage_path: string };
type PhotoFields = {
  receipt_id: string; owner_id: string; storage_bucket: string; storage_path: string;
  mime_type: string; file_size: number; width: null; height: null;
};
type Writer = {
  owner: string;
  active: () => boolean;
  lookup: (id: string, signal: AbortSignal) => Result;
  upload: (path: string, bytes: Uint8Array<ArrayBuffer>, mime: string) => Result;
  commit: (id: string, before: Binding | null, payload: PhotoFields | null, signal: AbortSignal) => Result;
};

export type PhotoResult = { receipt: Receipt; error?: string; retryable?: boolean };
class AttachmentError extends Error {}

function decode(thumb: string) {
  const encoded = thumb.slice(thumb.indexOf(',') + 1);
  if (encoded.length > 8_000_000) throw new AttachmentError('相片太大，請重新選擇相片。');
  if (!encoded) throw new AttachmentError('相片內容空白，請重新選擇相片。');
  try {
    const binary = atob(encoded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const ext = extensionFor(bytes);
    if (!['jpg', 'png', 'webp'].includes(ext)) throw new Error();
    return { bytes, ext, mime: ext === 'jpg' ? 'image/jpeg' : 'image/' + ext };
  } catch {
    throw new AttachmentError('未能讀取相片，請重新選擇 JPG、PNG 或 WebP。');
  }
}

function binding(rows: unknown, id: string, owner: string): Binding | null {
  if (Array.isArray(rows) && !rows.length) return null;
  const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
  if (!verifiedPhotoPath(row, id, owner) || typeof row.id !== 'string' || !uuid.test(row.id)
    || typeof row.updated_at !== 'string' || !Number.isFinite(Date.parse(row.updated_at))) {
    throw new AttachmentError('未能確認雲端相片資料，未有覆蓋相片。');
  }
  return row;
}

function fail(error: unknown): { error: string; retryable: boolean } {
  if (error instanceof AttachmentError) return { error: error.message, retryable: false };
  const e = error as { message?: string; code?: string; status?: number; statusCode?: string };
  const code = [e?.code, e?.status, e?.statusCode, e?.message].join(' ');
  if (/\b429\b|quota|daily.?limit|rate.?limit/i.test(code)) {
    return { error: '相片同步已達服務上限，請稍後手動重試。', retryable: false };
  }
  if (/\b(?:401|403|42501)\b|permission denied/i.test(code)) {
    return { error: '未有權限更改雲端相片，請檢查帳戶。', retryable: false };
  }
  if (isTransientSyncErrorMessage(code)) {
    return { error: '網絡暫時中斷，收據已儲存，相片尚待同步。', retryable: true };
  }
  return { error: '收據已儲存，未能確認相片同步，請檢查後重試。', retryable: false };
}

// Object bytes and the receipt link are two independent writes. Never overwrite
// a path from the client. Upload to a fresh name, then compare-and-swap the
// exact observed metadata row. An unlinked object is not a physical erasure.
export async function writeReceiptPhoto(writer: Writer, receipt: Receipt): Promise<PhotoResult> {
  if (!needsPhotoWrite(receipt)) return { receipt };
  const { owner, active } = writer;
  const id = receipt.supabaseId || '';
  const action: NonNullable<Receipt['_photoChange']> = { ...(receipt._photoChange || {
    kind: 'replace', expected: receipt.supabasePhotoPath || null,
  }) };
  const controller = new AbortController();
  const ensureCurrent = () => {
    if (!active()) throw new DOMException('Cancelled', 'AbortError');
  };
  const run = async (request: Result) => {
    const { data, error, status } = await withTimeout(request);
    ensureCurrent();
    if (error) {
      const e = error as { code?: string; status?: number; statusCode?: string; message?: string };
      throw { status: status || e.status, code: e.code, statusCode: e.statusCode, message: e.message };
    }
    return data;
  };
  const success = (path?: string): PhotoResult => ({
    receipt: {
      ...receipt, _photoChange: undefined, _photoSyncAttempts: 0, _photoSyncedToSupabase: path ? true : undefined,
      photoThumb: path ? receipt.photoThumb : undefined, photoUrl: undefined, supabasePhotoPath: path,
    },
  });
  const conflict = (current: string | null): never => {
    action.conflict = { current };
    throw new AttachmentError('雲端相片已改動，請打開收據選擇要保留嘅版本。');
  };
  try {
    ensureCurrent();
    if (!uuid.test(id) || !uuid.test(owner) || receipt.ownerId !== owner) throw new AttachmentError('只可更改自己嘅收據相片。');
    if (action.conflict) return conflict(action.conflict.current);
    if ((action.kind !== 'replace' && action.kind !== 'unlink') || (action.kind === 'unlink' && receipt.photoThumb)) {
      throw new AttachmentError('相片改動未能確認，請重新選擇。');
    }
    const file = action.kind === 'replace' ? decode(receipt.photoThumb || '') : null;
    const lookup = async () => binding(await run(writer.lookup(id, controller.signal)), id, owner);
    const before = await lookup();
    const current = before?.storage_path ?? null;
    if (!file && !before) return success();
    let payload: PhotoFields | null = null;
    if (file) {
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', file.bytes));
      const digest = Array.from(hash, n => n.toString(16).padStart(2, '0')).join('');
      const prefix = owner + '/' + id + '-';
      const suffix = '-' + digest + '.' + file.ext;
      const matches = (path: string) => path.startsWith(prefix) && path.endsWith(suffix)
        && uuid.test(path.slice(prefix.length, -suffix.length));
      // Recover a completed mutation after losing its response, even if
      // the application stopped before the acknowledgement was persisted.
      if (current && matches(current)) return success(current);
      if (current !== action.expected) return conflict(current);
      if (!action.uploaded || !matches(action.uploaded)) {
        ensureCurrent();
        const path = prefix + crypto.randomUUID() + suffix;
        const upload = await run(writer.upload(path, file.bytes, file.mime)) as { path?: string; fullPath?: string } | null;
        if (upload?.path !== path || upload.fullPath !== bucket + '/' + path) {
          throw new AttachmentError('未能確認相片上載位置，未有更改收據連結。');
        }
        action.uploaded = path;
      }
      payload = {
        receipt_id: id, owner_id: owner, storage_bucket: bucket, storage_path: action.uploaded,
        mime_type: file.mime, file_size: file.bytes.byteLength, width: null, height: null,
      };
    } else if (current !== action.expected) return conflict(current);
    ensureCurrent();
    let confirmed: Binding | null;
    try {
      confirmed = binding(await run(writer.commit(id, before, payload, controller.signal)), id, owner);
    } catch (error) {
      // A racing INSERT cannot be allowed to become an unconditional UPDATE.
      if ((error as { code?: string })?.code !== '23505') throw error;
      confirmed = null;
    }
    if (!confirmed) {
      const observed = (await lookup())?.storage_path ?? null;
      if (observed === (payload?.storage_path ?? null)) return success(observed || undefined);
      if (observed !== current) return conflict(observed);
      throw new AttachmentError('未能確認相片改動，請核對權限後重試。');
    }
    if ((before && confirmed.id !== before.id) || confirmed.storage_path !== (payload?.storage_path ?? current)) {
      throw new AttachmentError('雲端相片回應不一致，請重新同步。');
    }
    return success(payload?.storage_path);
  } catch (error) {
    ensureCurrent();
    return {
      receipt: { ...receipt, _photoChange: action, _photoSyncedToSupabase: false,
        _photoSyncAttempts: Number(receipt._photoSyncAttempts || 0) + 1 },
      ...fail(error),
    };
  } finally {
    controller.abort();
  }
}
