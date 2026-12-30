import { selectScopedPages } from './ledger-pages';

type Identity = { id: string; owner_id: string; trip_id: string; deleted_at?: string | null };
type PhotoRow = { receipt_id: string; owner_id: string; storage_path: string; storage_bucket: string };
type Page<T> = PromiseLike<{ data: T[] | null; error: { message?: string; code?: string } | null; count?: number | null }>;
export const PHOTO_COLUMNS = 'receipt_id,owner_id,storage_path,storage_bucket';
export const RECEIPTS_WITH_PHOTOS = `*,receipt_photos(${PHOTO_COLUMNS})` as const;

export function verifiedPhotoPath(raw: unknown, id: string, owner?: string): string | null {
  const row = raw as Partial<PhotoRow> | null;
  if (!row || row.receipt_id !== id || row.storage_bucket !== 'receipt-photos'
    || typeof row.owner_id !== 'string' || !row.owner_id || (owner && owner !== row.owner_id)) return null;
  const path = row.storage_path;
  if (typeof path !== 'string' || path.length > 512 || !path.startsWith(row.owner_id + '/')
    || !path.split('/').every(segment => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(segment))) return null;
  return path;
}

function missingRelation(error: unknown) {
  const code = (error as { code?: unknown })?.code;
  return code === 'PGRST200' || code === 'PGRST201' || code === 'PGRST205' || code === '42P01' || code === '42703';
}

// One left embedding per ledger page, including records without an image.
// A schema-cache miss may use the old bounded lookup. Never interpret an
// unavailable, malformed or ambiguous relationship as proof of deletion.
export async function pullReceiptRows<R extends Identity>(
  tripIds: string[],
  fetchRows: (withPhotos: boolean, ids: string[], from: number, to: number) => Page<R & { receipt_photos?: unknown }>,
  fetchPhotos: (ids: string[], from: number, to: number) => Page<PhotoRow>,
) {
  type Row = R & { receipt_photos?: unknown };
  const pull = (embedded: boolean) => selectScopedPages<Row>(tripIds, 'receipts',
    (ids, from, to) => fetchRows(embedded, ids, from, to), { identity: row => row.id });
  const rows = await pull(true).catch(error => {
    if (!missingRelation(error)) throw error;
    return pull(false);
  });
  const trips = new Set(tripIds);
  const active = rows.filter(row => !row.deleted_at && trips.has(row.trip_id));
  const photos = new Map<string, string>();
  let available = true;
  const record = (receipt: Row, raw: unknown) => {
    const path = verifiedPhotoPath(raw, receipt.id, receipt.owner_id);
    if (!path || !receipt.owner_id) available = false;
    else photos.set(receipt.id, path);
  };

  if (active.some(row => Object.prototype.hasOwnProperty.call(row, 'receipt_photos'))) {
    for (const receipt of active) {
      const raw = receipt.receipt_photos;
      if (raw === null) continue;
      if (!Array.isArray(raw)) record(receipt, raw);
      else if (raw.length === 1) record(receipt, raw[0]);
      else if (raw.length > 1) available = false;
    }
  } else if (active.length) {
    const owners = new Map(active.map(row => [row.id, row]));
    const result = await selectScopedPages<PhotoRow>([...owners.keys()], 'receipt_photos',
      fetchPhotos, { identity: row => row.receipt_id }).catch(error => {
      if (!missingRelation(error)) throw error;
      available = false;
      return [];
    });
    for (const row of result) {
      const receipt = owners.get(row.receipt_id);
      if (receipt) record(receipt, row);
      else available = false;
    }
  }
  return { rows, photos, available };
}
