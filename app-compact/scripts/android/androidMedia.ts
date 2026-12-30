/** Native-only adapters. Keep the existing browser actions synchronous on the web. */
export function nativeAndroid() {
  const cap = typeof window !== 'undefined'
    ? (window as Window & { Capacitor?: { getPlatform?: () => string; isNativePlatform?: () => boolean } }).Capacitor
    : undefined;
  return cap?.getPlatform?.() === 'android' && cap.isNativePlatform?.() === true;
}

export async function pickReceiptPhoto(source: 'camera' | 'gallery', current: () => boolean) {
  const { Camera, CameraSource, CameraResultType } = await import('@capacitor/camera');
  if (!current()) return;
  const photos = source === 'gallery'
    ? (await Camera.pickImages({ quality: 100, width: 2016, height: 2016, limit: 10 })).photos
    : [await Camera.getPhoto({
        source: CameraSource.Camera,
        quality: 92, width: 2016, height: 2016, allowEditing: false,
        correctOrientation: true, saveToGallery: false, resultType: CameraResultType.Uri,
      })];
  if (!current()) return;
  if (photos.length > 10) throw new Error('Too many images');
  const files: File[] = [];
  for (const photo of photos) {
    if (!current()) return;
    files.push(await localPhoto(photo.webPath));
  }
  return files;
}

async function localPhoto(webPath?: string) {
  // Never fetch a remote link or persist a pending photo across accounts.
  if (!webPath) throw new Error('Missing photo');
  const url = new URL(webPath, location.href);
  if (url.origin !== location.origin || !/^\/_capacitor_(?:file|content)_\//.test(url.pathname)) {
    throw new Error('Invalid local photo');
  }
  const response = await fetch(url, { redirect: 'error', cache: 'no-store' });
  if (!response.ok) throw new Error('Cannot read photo');
  const blob = await response.blob();
  const mime = blob.type.startsWith('image/') ? blob.type : 'image/jpeg';
  return new File([blob], 'receipt.jpg', { type: mime });
}

let sharing = false;
export function shareAndroidFile(filename: string, blob: Blob) {
  // Repeated taps must not replace a file while its share sheet is still open.
  if (sharing) return;
  sharing = true;
  void writeAndShare(filename, blob).catch(error => {
    if (!/cancel|dismiss/i.test(error?.message || '')) window.alert('未能分享檔案，請檢查可用空間後再試。');
  }).finally(() => { sharing = false; });
}

async function writeAndShare(filename: string, blob: Blob) {
  const [{ Filesystem, Directory }, { Share }] = await Promise.all([
    import('@capacitor/filesystem'), import('@capacitor/share'),
  ]);
  const safe = filename.replace(/[/\\:*?"<>|\x00-\x1f]+/g, '-').trim().replace(/^\.+/, '') || 'export';
  const directory = Directory.Cache;
  const path = 'ledger-exports/' + safe;
  // Clear only our own previous export, not the current URI while a recipient reads it.
  await Filesystem.rmdir({ path: 'ledger-exports', directory, recursive: true }).catch(() => {});
  // ZIPs can include 100 MB of photos. Bound each bridge payload; no UTF-8 conversion.
  const step = 512 * 1024;
  let uri = '';
  for (let offset = 0; offset < blob.size; offset += step) {
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error);
      reader.onload = () => resolve(String(reader.result).split(',')[1]);
      reader.readAsDataURL(blob.slice(offset, offset + step));
    });
    if (!offset) ({ uri } = await Filesystem.writeFile({ directory, path, data, recursive: true }));
    else await Filesystem.appendFile({ directory, path, data });
  }
  if (!uri) throw new Error('Empty export');
  await Share.share({ title: safe, files: [uri] });
}
