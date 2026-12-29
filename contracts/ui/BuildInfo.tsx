import { LedgerLab } from './LedgerLab';
import './review-lab.css';

export function BuildInfo({ build, review }: {
  build: string;
  review: { allowed: boolean; opened: boolean; taps: number; toggle: () => void };
}) {
  if (!review.allowed) return <span className="build-info">版本 {build}</span>;
  return <button type="button" className="secondary build-info" onClick={review.toggle}
    aria-expanded={review.opened} aria-controls={review.opened ? 'maintainer-tools' : undefined}>
    版本 {build}{review.opened ? ' · 關閉診斷' : review.taps ? ' · ' + review.taps + '/5' : ''}
  </button>;
}

export function ReviewLab() {
  return <section id="maintainer-tools" className="card review-lab">
    <h3>本機診斷</h3>
    <LedgerLab />
  </section>;
}
