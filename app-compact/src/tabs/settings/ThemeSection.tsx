import { useEffect, type CSSProperties } from 'react';
import { Sparkles } from 'lucide-react';
import { AccordionCard } from '../../components/AccordionCard';
import { activeTrip } from '../../domain/trip/normalize';
import type { ThemePreference } from '../../lib/types';
import { JourneyCover } from '../../components/journey/JourneyCover';
import { useTripTheme, THEME_OPTIONS, TRIP_THEMES, type ThemeDefinition } from '../../theme/tripTheme';
import { type SettingsContext } from './shared';

// Latin-only subset (`text=`) so the style previews show each face without pulling CJK files.
const PREVIEW_FONTS = 'https://fonts.googleapis.com/css2?family=Caveat:wght@700&family=Fredoka:wght@600&family=Baloo+2:wght@800&family=Cherry+Bomb+One&family=Chakra+Petch:wght@700&family=DotGothic16&family=Chiron+Sung+HK:wght@900&family=Gowun+Batang:wght@700&text=Aa%24123&display=swap';

type Option = (typeof THEME_OPTIONS)[number];

function definitionFor(option: Option): ThemeDefinition | null {
  return option.value === 'auto' ? null : TRIP_THEMES[option.value as keyof typeof TRIP_THEMES];
}

// Mounts with the open accordion, not every visit to Settings.
function ThemePreviewFonts() {
  useEffect(() => {
    if (document.querySelector('link[data-style-preview-fonts]')) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = PREVIEW_FONTS;
    link.dataset.stylePreviewFonts = '';
    document.head.appendChild(link);
  }, []);
  return null;
}

export function ThemeSection({ ctx }: { ctx: SettingsContext }) {
  const { state, updateState } = ctx;
  const { animateArt, artLimited, toggleArt } = useTripTheme();
  const themePreference: ThemePreference = state.themePreference;
  const regionOptions = THEME_OPTIONS.filter((option) => !definitionFor(option)?.kit);
  const styleOptions = THEME_OPTIONS.filter((option) => definitionFor(option)?.kit);


  const renderOption = (option: Option) => {
    const definition = definitionFor(option);
    const kit = definition?.kit;
    return (
      <label className={kit ? 'theme-option theme-option--style' : 'theme-option'} key={option.value}>
        <input
          type="radio"
          name="app-theme"
          value={option.value}
          checked={themePreference === option.value}
          onChange={() => updateState({ themePreference: option.value })}
        />
        <span className="theme-option-copy">
          <span>{option.label}</span>
          {definition && <span className="theme-option-scheme">{definition.scheme === 'dark' ? '深色' : '淺色'}</span>}
          {definition ? <small>{definition.region.motif}</small> : <small>跟目的地自動換色</small>}
          {kit && definition ? (
            <span
              className="theme-style-preview"
              data-preview-style={kit.style}
              aria-hidden="true"
              style={{
                '--pv-canvas': definition.colors.canvas,
                '--pv-card': definition.colors.card,
                '--pv-text': definition.colors.text,
                '--pv-accent': definition.colors.accent,
                '--pv-on-accent': definition.colors.onAccent,
                '--pv-alt': definition.chart[1],
              } as CSSProperties}
            >
              <b>Aa</b>
              <i>$123</i>
            </span>
          ) : definition ? (
            <span className="theme-option-swatches" aria-hidden="true">
              <i style={{ background: definition.colors.canvas }} />
              <i style={{ background: definition.colors.accent }} />
              <i style={{ background: definition.chart[0] }} />
              <i style={{ background: definition.chart[1] }} />
            </span>
          ) : null}
        </span>
      </label>
    );
  };

  return (
    <>
    <AccordionCard id="settings-theme" eyebrow="外觀" title="外觀主題" icon={<Sparkles />} defaultOpen={false} meta={<span className="pill">{THEME_OPTIONS.find((o) => o.value === themePreference)?.label || '自動'}</span>}>
      <ThemePreviewFonts />
      <JourneyCover trip={activeTrip(state)} className="theme-art-preview" />
      <div className="theme-art-controls">
        <p className="muted">選「自動」會按目的地套用主題。</p>
        {artLimited ? <small>裝置設定已停用動畫</small> :
          <button type="button" className="secondary" onClick={toggleArt}>{animateArt ? '暫停主題動畫' : '播放主題動畫'}</button>}
      </div>
      <div className="theme-selector-group">
        <h4 id="theme-group-region">旅程地區</h4>
        <div className="theme-selector" role="radiogroup" aria-labelledby="theme-group-region">
          {regionOptions.map(renderOption)}
        </div>
      </div>
      <div className="theme-selector-group">
        <h4 id="theme-group-style">風格主題</h4>
        <div className="theme-selector theme-selector--style" role="radiogroup" aria-labelledby="theme-group-style">
          {styleOptions.map(renderOption)}
        </div>
      </div>
    </AccordionCard>
    </>
  );
}
