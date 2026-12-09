import { ArrowUpRight, Camera, ChevronDown, Cloud, ImagePlus, ScanText, ShieldCheck } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { fileToBase64 } from '../lib/ai';
import { googleReceiptOcr } from '../lib/credentialBroker';
import { googleOcrDraft } from '../lib/googleReceiptOcr';
import type { AppState, Receipt } from '../lib/types';
import { useTripTheme } from '../theme/tripTheme';
import { OcrThemeDecoration, ocrThemeStyle } from './ocrThemeDecoration';
import '../styles/google-receipt-ocr.css';

const maxSize = 2_500_000;
const maxSourceSize = 24_000_000;
const acceptedType = /^(image\/jpeg|image\/png)$/;

async function prepareImage(file: File): Promise<File> {
  if (file.size > maxSourceSize) throw new Error('Source image too large');
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  try {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas unavailable');
    // Re-rasterize even small inputs: never forward original EXIF/GPS or text chunks.
    if (file.size <= maxSize && bitmap.width <= 2600 && bitmap.height <= 2600) {
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      context.drawImage(bitmap, 0, 0);
      const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (png && png.size <= maxSize) return new File([png], 'receipt.png', { type: 'image/png' });
    }
    for (const [edge, quality] of [[2600, 0.88], [2200, 0.8], [1600, 0.72]]) {
      const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const jpeg = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (jpeg && jpeg.type === 'image/jpeg' && jpeg.size <= maxSize) {
        return new File([jpeg], 'receipt.jpg', { type: jpeg.type });
      }
    }
    throw new Error('Image could not fit');
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}
export function GoogleReceiptOcr({ state, tripId, accountId, onDraft }: {
  state: AppState;
  tripId: string;
  accountId: string;
  onDraft: (receipt: Receipt) => void;
}) {
  const theme = useTripTheme().theme.id;
  const [file, setFile] = useState<File | null>(null);
  const [compressed, setCompressed] = useState(false);
  const selectionRef = useRef(0);
  const [preview, setPreview] = useState('');
  const cameraRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [text, setText] = useState('');
  const requestRef = useRef<AbortController | null>(null);
  useEffect(() => () => {
    selectionRef.current++;
    const request = requestRef.current;
    requestRef.current = null;
    request?.abort();
  }, []);

  useEffect(() => {
    if (!file) {
      setPreview('');
      return;
    }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  async function selectImage(input: HTMLInputElement) {
    const selected = input.files?.[0];
    input.value = '';
    if (!selected) return;
    const selection = ++selectionRef.current;
    setFile(null);
    setCompressed(false);
    setText('');
    setStatus('');
    if (!acceptedType.test(selected.type) || selected.size < 1) {
      setStatus('請揀 JPG 或 PNG；暫時未支援 HEIC。');
      return;
    }
    if (selected.size > maxSize) setStatus('正喺裝置縮細張相，未有上傳…');
    try {
      const ready = await prepareImage(selected);
      if (selection !== selectionRef.current) return;
      setCompressed(selected.size > maxSize);
      setFile(ready);
      setStatus('');
    } catch {
      if (selection === selectionRef.current) setStatus('未能處理呢張相。請用相簿縮細、裁剪或另存 JPG，再試一次。');
    }
  }

  async function recognize() {
    if (!file || requestRef.current) return;
    if (!acceptedType.test(file.type) || file.size < 1 || file.size > maxSize) {
      setStatus('請揀一張 2.5 MB 以內嘅 JPG 或 PNG。');
      return;
    }
    const request = new AbortController();
    requestRef.current = request;
    const timeout = setTimeout(() => request.abort(), 25_000);
    setBusy(true); setStatus('Google OCR 讀緊收據…'); setText('');
    try {
      const { base64 } = await fileToBase64(file);
      const result = await googleReceiptOcr(state, accountId, base64, request.signal);
      if (request.signal.aborted) return;
      setText(result.text);
      setStatus(result.text.trim()
        ? '讀取完成，今月剩 ' + result.remaining + ' 次。'
        : '讀唔到文字，可以手動記帳。今月剩 ' + result.remaining + ' 次。');
    } catch (error) {
      if (!request.signal.aborted) {
        const code = (error as { status?: number }).status;
        setStatus(code === 429 ? '今月 Google OCR 用量已滿，仲可以手動記帳。'
          : code === 409 ? '今月已送過呢張相，唔會重複扣用量。'
          : code === 403 ? '呢個帳戶未開通 Google OCR。'
          : code === 401 ? '請重新登入先用 Google OCR。'
          : 'Google OCR 暫時未能使用，冇自動重試或轉用其他模型。');
      }
    } finally {
      clearTimeout(timeout);
      if (requestRef.current === request) {
        requestRef.current = null;
        setBusy(false);
        if (request.signal.aborted) setStatus('查詢逾時，冇自動重試。');
      }
    }
  }

  return (
    <details className="google-ocr-card" data-ocr-theme={theme} style={ocrThemeStyle(theme)}>
      <summary aria-label="Google Cloud Vision">
        <OcrThemeDecoration theme={theme} />
        <span className="google-ocr-card__icon"><ScanText size={22} aria-hidden="true" /></span>
        <span className="google-ocr-card__heading">
          <strong>Google Cloud Vision</strong>
          <small>由收據相擷取文字同金額</small>
        </span>
        <span className="google-ocr-card__badge">試用</span>
        <ChevronDown className="google-ocr-card__chevron" size={18} aria-hidden="true" />
      </summary>
      <div className="google-ocr-card__body">
        <div className="google-ocr-card__intro">
          <strong>加入收據相</strong>
          <small>單張 JPG 或 PNG · 先喺裝置移除相片附加資料</small>
        </div>
        <div className="google-ocr-card__sources">
          <button type="button" className="google-ocr-card__source" disabled={busy} onClick={() => cameraRef.current?.click()}>
            <OcrThemeDecoration theme={theme} side="camera" />
            <Camera size={23} aria-hidden="true" />
            <span>即時影相</span>
            <ArrowUpRight className="google-ocr-card__source-arrow" size={15} aria-hidden="true" />
          </button>
          <button type="button" className="google-ocr-card__source" disabled={busy} onClick={() => galleryRef.current?.click()}>
            <OcrThemeDecoration theme={theme} side="gallery" />
            <ImagePlus size={23} aria-hidden="true" />
            <span>從相簿選擇</span>
            <ArrowUpRight className="google-ocr-card__source-arrow" size={15} aria-hidden="true" />
          </button>
          <input hidden ref={cameraRef} aria-label="Google OCR 相機" type="file" accept="image/jpeg,image/png" capture="environment" disabled={busy} onChange={(event) => void selectImage(event.currentTarget)} />
          <input hidden ref={galleryRef} aria-label="Google OCR 相簿" type="file" accept="image/jpeg,image/png" disabled={busy} onChange={(event) => void selectImage(event.currentTarget)} />
        </div>
        {file && preview && (
          <div className="google-ocr-card__preview">
            <img src={preview} alt="收據相預覽" />
            <span><strong>{compressed ? '已喺裝置縮細' : '已揀收據相'}</strong><small>{file.name}</small></span>
          </div>
        )}
        <p className="google-ocr-card__privacy">
          <ShieldCheck size={17} aria-hidden="true" />
          <span>揀相同預覽唔會上傳。相片會先重新製作，移除 GPS 等附加資料；撳「送去 Google 讀取」先會傳送相片內容。</span>
        </p>
        <button className="google-ocr-card__send" type="button" disabled={!file || busy || !!text} onClick={() => void recognize()}>
          <Cloud size={18} aria-hidden="true" />{busy ? 'Google 讀取中…' : '送去 Google 讀取'}
        </button>
        <p className="google-ocr-card__status" role="status">{status}</p>
        {text.trim() && (
          <div className="google-ocr-card__result">
            <details><summary>睇 OCR 原文</summary><pre>{text}</pre></details>
            <button className="google-ocr-card__review primary" type="button" onClick={() => onDraft(googleOcrDraft(text, state, tripId))}>開啟確認表</button>
          </div>
        )}
      </div>
    </details>
  );
}
