import { useRef, useState } from 'react';
import { batchDraft, type Capture, type ReviewRow } from '../receipt-batch';

type Args<R extends Capture> = {
  tripId: string;
  primary: (day: string) => string;
  personId: string;
  occupied: boolean;
  current: (id?: string) => boolean;
  busy: (key: string) => void;
  notify: (text: string) => void;
  draft: (row: R) => void;
  review: (rows: ReviewRow<R>[]) => void;
  scan: (file: File, show: (thumb: string) => void) => Promise<R>;
  parse: (text: string, source: string) => Promise<R[]>;
  blank: () => R;
  quota: (error: unknown) => boolean;
  message: (error: unknown) => string;
};

// Both clients use the same serial pipeline. Requests already sent may finish
// off-tab, but each new call and returned row must belong to this trip visit.
export function useReceiptCapture<R extends Capture>(args: Args<R>) {
  const { current, busy, notify, tripId, personId, primary, draft, review, scan, parse, blank, quota, message } = args;
  const [lastScanFile, setLastScanFile] = useState<File | null>(null);
  const [reading, setReading] = useState<{ preview: string; phase: 'prepare' | 'read' } | null>(null);
  const inFlight = useRef(false);
  function begin(key: string) {
    if (inFlight.current || args.occupied || !current()) return false;
    inFlight.current = true;
    busy(key);
    return true;
  }
  function finish() {
    inFlight.current = false;
    if (current()) busy('');
  }
  function openBatch(rows: R[]) {
    if (!current()) return;
    review(rows.map(r => batchDraft({ ...r, personId: r.personId || personId }, tripId, primary(r.date))));
  }

  async function handleImage(file?: File) {
    if (!file) { notify('未收到圖片，請揀相簿或手動記帳。'); return; }
    if (!begin('ocr')) return;
    setLastScanFile(file);
    notify('讀取收據圖片…');
    setReading({ preview: '', phase: 'prepare' });
    let thumb: string | undefined;
    try {
      const row = await scan(file, value => {
        thumb = value;
        if (current()) setReading({ preview: 'data:image/jpeg;base64,' + value, phase: 'read' });
      });
      if (!current()) return;
      draft({ ...row, tripId, tripLinkSource: 'explicit' });
      notify('OCR 完成，請確認欄位。');
    } catch (error) {
      if (!current()) return;
      // Neither a private filename nor a provider error belongs in the ledger.
      draft({ ...blank(), source: 'react-ocr-manual', photoThumb: thumb });
      notify('未能自動辨識，請手動補資料。' + message(error));
    } finally {
      setReading(null);
      finish();
    }
  }

  async function handleText(kind: 'voice' | 'email', text: string, clear: () => void) {
    if (!text.trim() || !begin(kind)) return;
    try {
      const rows = await parse(text, 'react-' + kind);
      if (!current()) return;
      if (!rows.length) { notify('解析不到任何收據。'); return; }
      if (kind === 'voice' && rows.length === 1) draft({ ...rows[0], tripId, tripLinkSource: 'explicit' });
      else openBatch(rows);
      clear();
      notify('已解析 ' + rows.length + ' 筆，請核對後保存。');
    } catch (error) {
      if (current()) notify((kind === 'voice' ? '語音' : 'Email') + ' 解析失敗：' + message(error));
    } finally {
      finish();
    }
  }

  async function handleEmailImages(files: File[]) {
    if (!files.length || !begin('email-image')) return;
    const rows: R[] = [];
    let stopped = false;
    try {
      for (const file of files) {
        if (!current()) return;
        let thumb: string | undefined;
        notify('正在讀取第 ' + (rows.length + 1) + ' / ' + files.length + ' 張截圖…');
        try {
          const row = await scan(file, value => { thumb = value; });
          rows.push({ ...row, source: 'react-email-image' });
        } catch (error) {
          rows.push({ ...blank(), note: 'OCR 未完成', source: 'react-email-image', photoThumb: thumb });
          if (quota(error)) { stopped = true; break; }
        }
      }
      if (!current()) return;
      openBatch(rows);
      notify(stopped
        ? '已達用量或速率上限，尚有 ' + (files.length - rows.length) + ' 張未處理，請稍後再試。'
        : '已處理 ' + rows.length + ' 張截圖，請核對後保存。');
    } finally {
      finish();
    }
  }
  return { handleImage, handleText, handleEmailImages, lastScanFile, reading };
}
