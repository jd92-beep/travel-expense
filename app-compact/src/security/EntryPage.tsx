import type { ReactNode } from 'react';
import { Plane } from 'lucide-react';
import { JourneyMark, themeCoverArt } from '../components/journey/JourneyCover';
import { useTripTheme } from '../theme/tripTheme';
import lake from '../assets/journey/japan-lake.webp';
import ridge from '../assets/journey/alpine-lake.webp';
import village from '../assets/journey/lakeside-town.webp';
import plane from '../assets/journey/postcard-takeoff.webp';
import alpine from '../assets/journey/southern-alps.webp';
import packing from '../assets/journey/postcard-packing.webp';

export function EntryPage({ label, title, hint, children }: { label: string; title: string; hint?: string; children?: ReactNode }) {
  const { theme } = useTripTheme();
  const art = themeCoverArt(theme.id);
  const picture = art?.src || (() => {
    switch (theme.art) {
      case 'washi': case 'seigaiha-print': return lake;
      case 'cloud-puff': case 'polka-sticker': case 'toy-room': case 'pocket_planner': return packing;
      case 'rail-timetable': case 'terrace': case 'hanji': case 'hanok-lattice': return village;
      case 'alpine_postcard': return alpine;
      case 'field-atlas': case 'aurora-bands': case 'notebook-ruled': return ridge;
      default: return plane;
    }
  })();
  return <main className="lock-screen entry-screen">
    <section className="entry-sheet compact-login-panel" aria-label={label}>
      <figure className="entry-cover" aria-label={theme.selectorLabel}>
        <div className="entry-print" aria-hidden="true"><img src={picture} alt="" style={art?.position ? { objectPosition: art.position } : undefined} /><span className="entry-seal"><Plane /></span></div>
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
