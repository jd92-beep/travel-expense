import type { ReactNode } from 'react';
import { useEffect, useId, useRef, useState } from 'react';
import { Check, Palette, X } from 'lucide-react';
import { JourneyMark, useCoverArt } from '../components/journey/JourneyCover';
import { TRIP_THEMES, useTripTheme } from '../theme/tripTheme';
import type { AppThemeKey } from '../lib/types';

// Vite resolves asset URLs at build time; the browser fetches only the active theme hero.
const loginHeroes = import.meta.glob<string>('../assets/login/*.webp', {
  eager: true,
  import: 'default',
  query: '?url',
});

const allThemes = Object.values(TRIP_THEMES);
const regionThemes = allThemes.filter((item) => !item.kit);
const styleThemes = allThemes.filter((item) => !!item.kit);

export function EntryPage({ label, title, hint, children }: { label: string; title: string; hint?: string; children?: ReactNode }) {
  const { theme, setPreviewTheme } = useTripTheme();
  const art = useCoverArt();
  const [pickerOpen, setPickerOpen] = useState(false);
  const pickerId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);

  const loginHero = loginHeroes[`../assets/login/${theme.id}.webp`];
  const heroSrc = loginHero || art.src;

  useEffect(() => {
    if (!pickerOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPickerOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!pickerRef.current?.contains(target) && !triggerRef.current?.contains(target)) {
        setPickerOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [pickerOpen]);

  const chooseTheme = (id: AppThemeKey) => {
    setPreviewTheme(id);
    setPickerOpen(false);
    triggerRef.current?.focus();
  };

  const renderGroup = (heading: string, items: typeof allThemes) => (
    <div className="entry-theme-group">
      <p className="entry-theme-group-title">{heading}</p>
      <div className="entry-theme-grid">
        {items.map((item) => {
          const selected = theme.id === item.id;
          return (
            <button
              key={item.id}
              type="button"
              className={`entry-theme-chip${selected ? ' is-selected' : ''}`}
              aria-pressed={selected}
              onClick={() => chooseTheme(item.id)}
            >
              <span className="entry-theme-swatches" aria-hidden="true">
                <i style={{ background: item.colors.canvas }} />
                <i style={{ background: item.colors.accent }} />
                <i style={{ background: item.chart[0] }} />
              </span>
              <span className="entry-theme-name">{item.selectorLabel}</span>
              {selected && <Check size={13} aria-hidden="true" />}
            </button>
          );
        })}
      </div>
    </div>
  );

  return (
    <main className="lock-screen entry-screen">
      <section className="entry-sheet compact-login-panel" aria-label={label}>
        <figure
          className="entry-hero entry-cover"
          aria-label={theme.selectorLabel}
          data-hero-source={loginHero ? 'nano3' : 'cover'}
        >
          <img
            key={heroSrc}
            className="entry-hero-img"
            src={heroSrc}
            alt=""
            decoding="async"
            style={{ objectPosition: loginHero ? '50% 45%' : art.position }}
          />
          <div className="entry-hero-scrim" aria-hidden="true" />
          <div className="entry-hero-bar">
            <div className="entry-hero-meta">
              <figcaption>{theme.selectorLabel}</figcaption>
              <span className="entry-hero-motif">{theme.region.motif}</span>
            </div>
            <button
              ref={triggerRef}
              type="button"
              className="entry-theme-trigger"
              aria-expanded={pickerOpen}
              aria-controls={pickerId}
              aria-label="切換登入頁主題"
              onClick={() => setPickerOpen((open) => !open)}
            >
              <Palette size={15} aria-hidden="true" />
              <span>主題</span>
            </button>
          </div>
          {pickerOpen && (
            <div
              id={pickerId}
              ref={pickerRef}
              className="entry-theme-picker"
              role="region"
              aria-label="預覽外觀主題"
            >
              <div className="entry-theme-picker-head">
                <strong>預覽主題</strong>
                <button
                  type="button"
                  className="entry-theme-close"
                  aria-label="關閉主題預覽"
                  onClick={() => { setPickerOpen(false); triggerRef.current?.focus(); }}
                >
                  <X size={15} aria-hidden="true" />
                </button>
              </div>
              <div className="entry-theme-picker-body">
                {renderGroup('旅程地區', regionThemes)}
                {renderGroup('風格主題', styleThemes)}
              </div>
            </div>
          )}
        </figure>
        <div className="entry-content">
          <div className="compact-login-brand">
            <span className="compact-login-brand-mark"><JourneyMark /></span>
            <span>Travel Ledger</span>
          </div>
          <div className="compact-login-head" role={children ? undefined : 'status'}>
            <h1>{title}</h1>
            {hint && <p>{hint}</p>}
          </div>
          {children}
        </div>
      </section>
    </main>
  );
}
