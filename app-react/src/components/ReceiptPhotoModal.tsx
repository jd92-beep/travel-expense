import { createPortal } from 'react-dom';
import type { Receipt } from '../lib/types';
import { ReceiptViewer } from '../../../contracts/ui/ReceiptViewer';

export { ReceiptThumbnail, usePhotoSelection } from '../../../contracts/ui/ReceiptViewer';

export function ReceiptPhotoModal(props: { receipt: Receipt; onClose: () => void }) {
  return createPortal(<ReceiptViewer {...props} />, document.body);
}
