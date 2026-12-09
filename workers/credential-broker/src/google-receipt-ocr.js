export const OCR_MONTH_LIMIT = 200;
const MAX_B64 = 3_333_336;
const jpeg = '/9j/';
const png = 'iVBORw0KGgo';

export function receiptImage(value) {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 1) return null;
  const image = value.image;
  if (typeof image !== 'string' || image.length < 12 || image.length > MAX_B64
    || image.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image)
    || !(image.startsWith(jpeg) || image.startsWith(png))) return null;
  return image;
}

export function receiptBridgeUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && /^[a-z0-9-]+(?:\.[a-z0-9-]+)?\.run\.app$/.test(url.hostname)
      && !url.username && !url.password && !url.port && !url.search && !url.hash
      && url.pathname === '/receipt-ocr') return url.href;
  } catch {}
  return null;
}

// Kept in a single Durable Object per billing month, not in eventually consistent KV.
export async function reserveReceiptOcr(storage, imageHash) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(imageHash)) return { status: 400 };
  return storage.transaction(async (txn) => {
    const key = 'receipt-ocr-month';
    const hashes = (await txn.get(key)) ?? [];
    if (!Array.isArray(hashes) || hashes.length > OCR_MONTH_LIMIT) return { status: 503 };
    if (hashes.includes(imageHash)) return { status: 409 };
    if (hashes.length >= OCR_MONTH_LIMIT) return { status: 429 };
    await txn.put(key, [...hashes, imageHash]);
    return { status: 200, remaining: OCR_MONTH_LIMIT - hashes.length - 1 };
  });
}
