// The standard scanner, manual attachments and opt-in Google pilot share a
// decode. Only pixels leave this boundary: no EXIF/GPS, names or raw fallback.
export const OCR_MAX_BYTES = 2_500_000;
const MAX_SOURCE_BYTES = 24_000_000;
type Source = HTMLImageElement | ImageBitmap;

async function withPixels<T>(file: File, consume: (source: Source) => Promise<T>): Promise<T> {
  if (!file.size || file.size > MAX_SOURCE_BYTES) throw new Error('請選擇 24 MB 以內的收據相片。');
  if (file.type && !/^image\/(?:jpe?g|png|webp|heif|heic|avif|gif)$/i.test(file.type)) {
    throw new Error('不支援此圖片格式，請另存為 JPG 或 PNG。');
  }
  const bitmap = typeof createImageBitmap === 'function'
    ? await createImageBitmap(file).catch(() => null) : null;
  if (bitmap) {
    try { return await consume(bitmap); } finally { bitmap.close(); }
  }
  // Some WebKit versions can display a photo without decoding it as a bitmap.
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode().catch(() => { throw new Error('讀不到相片，請改用 JPG 或 PNG。'); });
    return await consume(image);
  } finally {
    URL.revokeObjectURL(url);
  }
}

type Encoding = { scale: number; type: 'image/png' | 'image/jpeg'; quality?: number };

async function encode(source: Source, attempts: Encoding[], maxBytes: number) {
  const canvas = document.createElement('canvas');
  try {
    let rendered = false;
    for (const { scale, type, quality } of attempts) {
      const width = Math.max(1, Math.round(source.width * scale));
      const height = Math.max(1, Math.round(source.height * scale));
      // A quality retry changes the encoder, not the pixels. Reuse the resized
      // surface instead of clearing, allocating and drawing a large image again.
      if (!rendered || canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('無法處理相片，請先裁剪再試。');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(source, 0, 0, width, height);
        rendered = true;
      }
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, quality));
      if (blob?.type === type && blob.size > 0 && blob.size <= maxBytes) return blob;
    }
  } finally {
    canvas.width = canvas.height = 0;
  }
}

async function ocrFile(source: Source, file: File, edge: number) {
  const longest = Math.max(source.width, source.height);
  const attempts: Encoding[] = [];
  if (file.type === 'image/png' && file.size <= OCR_MAX_BYTES && longest <= edge) {
    attempts.push({ scale: 1, type: 'image/png' });
  }
  // Small camera images have already been compressed. Preserve the strokes
  // of faint print, still re-encoding pixels to strip metadata and cap bytes.
  if (file.type === 'image/jpeg' && longest <= edge) {
    attempts.push({ scale: 1, type: 'image/jpeg', quality: 0.98 });
  }
  for (const [limit, quality] of [[edge, 0.88], [Math.min(edge, 2200), 0.80], [1600, 0.72]]) {
    attempts.push({ scale: Math.min(1, limit / longest), type: 'image/jpeg', quality });
  }
  const image = await encode(source, attempts, OCR_MAX_BYTES);
  if (!image) throw new Error('無法壓縮相片，請先裁剪再試。');
  return new File([image], image.type === 'image/png' ? 'receipt.png' : 'receipt.jpg', { type: image.type });
}

export async function imagePayload(file: Blob) {
  const base64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(new Error('讀取圖片失敗'));
    reader.readAsDataURL(file);
  });
  if (!base64) throw new Error('相片內容為空。');
  return { base64, mime: file.type };
}

async function thumbnail(source: Source, width: number) {
  const scale = Math.min(1, width / source.width, 2400 / source.height);
  const thumb = await encode(source, [0.7, 0.5, 0.35].map(quality => ({ scale, quality, type: 'image/jpeg' })), 1_000_000);
  if (thumb) return (await imagePayload(thumb)).base64;
  throw new Error('無法建立收據縮圖。');
}

export const prepareGoogleImage = (file: File) => withPixels(file, source => ocrFile(source, file, 2600));
export const prepareAttachment = (file: File) => withPixels(file, source => thumbnail(source, 800));

export function prepareScan(file: File, onPreview: (photoThumb: string) => void) {
  return withPixels(file, async source => {
    const photoThumb = await thumbnail(source, 480);
    onPreview(photoThumb);
    const image = await imagePayload(await ocrFile(source, file, 2016));
    return { image, photoThumb };
  });
}
