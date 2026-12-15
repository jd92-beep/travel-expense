import { useTripTheme } from '../../theme/tripTheme';
import type { AppThemeKey, TripProfile } from '../../lib/types';

// Vite resolves asset URLs at build time. Only the selected image is requested.
const images = import.meta.glob<string>(['../../assets/journey/*.webp', '../../assets/journey/motion/*.{webp,gif}'], {
  eager: true, import: 'default', query: '?url',
});

function scene(name: string, alt: string, position = '50% 50%') {
  const base = '../../assets/journey/';
  const still = images[base + name + '.webp'] ?? images[base + 'motion/' + name + '.webp'];
  return { still, gif: images[base + 'motion/' + name + '.gif'], alt, position };
}

const scenes = {
  japan_washi: scene('japan-lake', '湖畔列車與富士山', '45% 44%'),
  korea_editorial: scene('seoul', '南山首爾塔與漢江', '45% 40%'),
  taiwan_nightmarket: scene('taiwan', '台北夜市與紅燈籠'),
  europe_rail: scene('rail', '阿爾卑斯山下的鐵路月台', '50% 100%'),
  global_journal: scene('alpine-lake', '高山湖泊與沿岸公路', '48% 35%'),
  tokyo_neon: scene('cover-neon', '雨夜霓虹小巷與東京塔', '78% 50%'),
  tropical_candy: scene('lagoon', '珊瑚色水上屋與熱帶潟湖', '50% 80%'),
  uk_london: scene('london', '大笨鐘與倫敦塔橋', '50% 100%'),
  nordic_aurora: scene('aurora', '極光下的峽灣與小木屋', '50% 32%'),
  mexico_fiesta: scene('cover-mexico', '彩色剪紙旗與墨西哥街道', '72% 50%'),
  india_holi: scene('holi', '齋浦爾風之宮與彩粉'),
  brazil_carnival: scene('rio', '里約熱內盧海灣的煙花', '47% 25%'),
  egypt_nile: scene('cover-egypt', '尼羅河帆船與金字塔', '58% 50%'),
  china_shanshui: scene('cover-shanshui', '水墨群山、涼亭與小舟', '72% 50%'),
  sketch_notebook: scene('notebook', '筆記本上的巴黎鐵塔', '50% 32%'),
  marshmallow_cloud: scene('cloud', '彩虹與雲上城堡', '35% 45%'),
  kids_blocks: scene('blocks', '彩色積木小鎮與拱橋', '50% 28%'),
  kawaii_sticker: scene('sticker', '草莓與小兔貼紙'),
  cyberpunk_hud: scene('cyber', '霓虹城市與發光公路', '50% 67%'),
  pixel_quest: scene('pixel', '像素城堡與月夜平台'),
  japan_ukiyoe: scene('cover-ukiyoe', '浮世繪海浪、富士山與鳥居', '62% 50%'),
  korea_dancheong: scene('dancheong', '秋楓與丹青樓閣'),
  night_ledger: scene('ledger', '月下維港與金色倒影', '50% 80%'),
  harbor_blueprint: scene('blueprint', '海港吊橋設計圖', '50% 78%'),
  sunset_terrace: scene('sunset', '地中海露台與夕陽', '63% 48%'),
  pocket_planner: scene('pocket-town', '摩天輪與小汽車', '50% 85%'),
  alpine_postcard: scene('southern-alps', '南島雪山下的觀光巴士', '50% 88%'),
} satisfies Record<AppThemeKey, ReturnType<typeof scene>>;
const road = scene('alpine-road', '南島山間公路上的巴士', '50% 90%');
const town = scene('lakeside-town', '南島湖畔小鎮', '50% 95%');

export function useCoverArt(trip?: TripProfile, plannerDay?: number) {
  const { theme, source, animateArt } = useTripTheme();
  let art = scenes[theme.id];
  if (theme.id === 'alpine_postcard' && plannerDay !== undefined) {
    art = plannerDay % 2 === 0 ? road : town;
  } else if (source === 'auto' && theme.id === 'global_journal' && trip) {
    // Older trips may have destination hints but no resolved regional theme.
    const country = trip.intelligence?.countryCode;
    if (country === 'MX') art = scenes.mexico_fiesta;
    else if (country === 'EG') art = scenes.egypt_nile;
    else if (country === 'CN') art = scenes.china_shanshui;
    else if (country === 'JP' || /日本|名古屋|京都|大阪|東京|北海道|japan|nagoya|kyoto|tokyo/i.test(`${trip.name} ${trip.destinationSummary}`)) art = scenes.japan_washi;
  }
  return { ...art, src: animateArt ? art.gif : art.still, night: theme.scheme === 'dark' };
}

export function JourneyCover({ trip, className = '', day = 1 }: { trip?: TripProfile; className?: string; day?: number }) {
  const art = useCoverArt(trip, className === 'journey-planner-cover' ? day : undefined);
  return <figure className={`journey-cover ${className}`}>
    <img key={art.src} src={art.src} alt={art.alt} width={720} height={240} decoding="async"
      loading={className === 'journey-planner-cover' ? 'lazy' : 'eager'}
      data-night-art={art.night || undefined} style={{ objectPosition: art.position }}
      ref={img => { if (img?.complete) img.classList.add('is-loaded'); }}
      onLoad={event => event.currentTarget.classList.add('is-loaded')}
      onError={event => { if (event.currentTarget.getAttribute('src') !== art.still) event.currentTarget.src = art.still; }} />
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
