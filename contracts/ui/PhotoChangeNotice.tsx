import type { Receipt } from '../ledger-types';
import { hasCloudPhoto, resolvePhotoChange } from '../photo-change';
import './photo-change.css';

type Props = {
  draft: Receipt;
  original?: Receipt | null;
  onChange: (receipt: Receipt) => void;
  onInspect: () => void;
};

function undo(draft: Receipt, original?: Receipt | null): Receipt {
  return {
    ...draft,
    photoThumb: original?.photoThumb, photoUrl: original?.photoUrl,
    _photoChange: original?._photoChange, _photoSyncAttempts: original?._photoSyncAttempts,
    supabasePhotoPath: original?.supabasePhotoPath, _photoSyncedToSupabase: original?._photoSyncedToSupabase,
    notionFileUploadId: original?.notionFileUploadId, _photoSyncedToNotion: original?._photoSyncedToNotion,
    _photoBodyBlockAdded: original?._photoBodyBlockAdded,
  };
}

export function PhotoChangeNotice({ draft, original, onChange, onInspect }: Props) {
  const action = draft._photoChange;
  if (!action) return null;
  const removal = action.kind === 'unlink';
  if (action.conflict) {
    const attached = !!action.conflict.current;
    return (
      <section className="attachment-change" aria-label="選擇相片版本">
        <strong role="alert">{attached ? '另一部裝置已更新相片' : '雲端已移除相片'}</strong>
        <span>本機改動仍然保留。請揀一個版本，再儲存收據。</span>
        {attached && <button type="button" className="secondary" onClick={onInspect}>查看雲端相片</button>}
        <div>
          <button type="button" className="secondary" onClick={() => onChange(resolvePhotoChange(draft, 'cloud'))}>
            {attached ? '保留雲端相片' : '跟隨雲端移除'}
          </button>
          <button type="button" className={removal ? 'danger' : 'secondary'} onClick={() => onChange(resolvePhotoChange(draft, 'mine'))}>
            {removal ? '仍要移除' : '使用本機相片'}
          </button>
        </div>
      </section>
    );
  }
  const changed = action !== original?._photoChange;
  const linked = action.expected || (original && hasCloudPhoto(original));
  if (!linked && !draft.supabaseId && !draft._photoSyncAttempts && !original?._photoChange?.conflict) return null;
  return (
    <section className="attachment-change" aria-label="收據相片改動">
      <strong role="status">{changed
        ? removal ? '儲存後會移除相片連結' : '儲存後會更新收據相片'
        : '收據已儲存，相片尚待同步'}</strong>
      {(linked || removal) && <span>同步後會套用到其他裝置，唔會刪除儲存空間或 Notion 入面嘅舊檔。</span>}
      {changed && <button type="button" className="secondary" onClick={() => onChange(undo(draft, original))}>復原相片改動</button>}
    </section>
  );
}
