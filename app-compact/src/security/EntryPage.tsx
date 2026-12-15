import type { ReactNode } from 'react';
import { Plane } from 'lucide-react';
import { JourneyMark, useCoverArt } from '../components/journey/JourneyCover';
import { useTripTheme } from '../theme/tripTheme';

export function EntryPage({ label, title, hint, children }: { label: string; title: string; hint?: string; children?: ReactNode }) {
  const { theme } = useTripTheme();
  const art = useCoverArt();
  return <main className="lock-screen entry-screen">
    <section className="entry-sheet compact-login-panel" aria-label={label}>
      <figure className="entry-cover" aria-label={theme.selectorLabel}>
        <div className="entry-print" aria-hidden="true"><span className="entry-landscape"><img src={art.src} alt="" style={{ objectPosition: art.position }} /></span><span className="entry-seal"><Plane /></span></div>
        <figcaption>{theme.selectorLabel}</figcaption>
      </figure>
      <div className="entry-content">
        <div className="compact-login-brand"><span className="compact-login-brand-mark"><JourneyMark /></span>Travel Ledger</div>
        <div className="compact-login-head" role={children ? undefined : 'status'}>
          <h1>{title}</h1>{hint && <p>{hint}</p>}
        </div>
        {children}
      </div>
    </section>
  </main>;
}
