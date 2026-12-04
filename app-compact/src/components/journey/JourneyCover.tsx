import { useEffect, useRef } from 'react';
import { useTripTheme } from '../../theme/tripTheme';
import southernAlps from '../../assets/journey/southern-alps.webp';
import alpineRoad from '../../assets/journey/alpine-road.webp';
import lakesideTown from '../../assets/journey/lakeside-town.webp';
import japanLake from '../../assets/journey/japan-lake.webp';
import alpineLake from '../../assets/journey/alpine-lake.webp';
import ukiyoe from '../../assets/journey/cover-ukiyoe.webp';
import mexico from '../../assets/journey/cover-mexico.webp';
import egypt from '../../assets/journey/cover-egypt.webp';
import shanshui from '../../assets/journey/cover-shanshui.webp';
import neon from '../../assets/journey/cover-neon.webp';
import type { AppThemeKey, TripProfile } from '../../lib/types';

type CoverArt = { src: string; alt: string; position?: string; night?: boolean };
const ART = {
  ukiyoe: { src: ukiyoe, alt: '浮世繪海浪、富士山與鳥居，旅行主題插畫' },
  mexico: { src: mexico, alt: '彩色剪紙旗、粉彩街道與教堂鐘樓，旅行主題插畫', position: '72% 50%' },
  egypt: { src: egypt, alt: '尼羅河帆船、金字塔與棕櫚，旅行主題插畫', position: '58% 50%' },
  shanshui: { src: shanshui, alt: '山水水墨：雲霧群山、涼亭與小舟，旅行主題插畫', position: '72% 50%' },
  neon: { src: neon, alt: '雨夜霓虹小巷與東京塔，旅行主題插畫', position: '78% 50%', night: true },
} satisfies Record<string, CoverArt>;
// Theme art wins; otherwise the destination picks a matching scene.
const THEME_ART: Partial<Record<AppThemeKey, CoverArt>> = {
  japan_ukiyoe: ART.ukiyoe, mexico_fiesta: ART.mexico, egypt_nile: ART.egypt, china_shanshui: ART.shanshui,
  tokyo_neon: ART.neon, cyberpunk_hud: ART.neon,
};
const COUNTRY_ART: Record<string, CoverArt> = { MX: ART.mexico, EG: ART.egypt, CN: ART.shanshui };
export const themeCoverArt = (theme: AppThemeKey): CoverArt | undefined => THEME_ART[theme];

export function JourneyCover({ trip, className = '', day = 1 }: { trip?: TripProfile; className?: string; day?: number }) {
  const themeId = useTripTheme().theme.id;
  const postcard = themeId === 'alpine_postcard';
  const dayCover = day % 2 === 0 ? alpineRoad : lakesideTown;
  const japan = trip?.intelligence?.countryCode === 'JP'
    || /日本|名古屋|京都|大阪|東京|北海道|japan|nagoya|kyoto|tokyo/i.test(`${trip?.name} ${trip?.destinationSummary}`);
  const art: CoverArt = THEME_ART[themeId] || COUNTRY_ART[trip?.intelligence?.countryCode || '']
    || (japan ? { src: japanLake, alt: '湖畔列車與群山，旅行主題插畫' } : { src: alpineLake, alt: '高山湖泊與沿岸公路，旅行主題插畫' });
  const figure = useRef<HTMLElement>(null);
  const reveal = (img: HTMLImageElement | null) => img?.classList.add('is-loaded');
  // A cached image can finish before React attaches onLoad; reveal it after paint.
  useEffect(() => { const img = figure.current?.querySelector('img'); if (img?.complete) reveal(img); });
  return <figure ref={figure} className={`journey-cover ${className}`}>
    {postcard ? <img src={className === 'journey-planner-cover' ? dayCover : southernAlps} alt="南島風景主題插畫" width={690} height={235} decoding="async" onLoad={event => reveal(event.currentTarget)} /> :
    <img key={art.src} src={art.src} alt={art.alt} width={2172} height={724} decoding="async" fetchPriority="high" data-night-art={art.night || undefined} style={art.position ? { objectPosition: art.position } : undefined} onLoad={event => reveal(event.currentTarget)} />}
  </figure>;
}

export function JourneyMark({ className = '' }: { className?: string }) {
  return <svg className={className} viewBox="0 0 40 40" aria-hidden="true" fill="none">
    <rect width="40" height="40" rx="12" fill="currentColor" />
    <path d="m7 28 10-16 7 10 4-6 6 12H7Z" fill="var(--journey-on-accent, white)" />
    <path d="m17 12 4 6-4-2-3 2 3-6Z" fill="currentColor" />
    <path d="M19 28c-5 4-2 5 3 5" stroke="var(--journey-on-accent, white)" strokeWidth="2" strokeLinecap="round" />
    <circle cx="29" cy="10" r="3" fill="var(--journey-on-accent, white)" />
  </svg>;
}
