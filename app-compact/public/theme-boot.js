// First-paint theme bootstrap. External on purpose: production CSP is
// script-src 'self' (no 'unsafe-inline'), so an inline copy in index.html is blocked.
(() => {
  const key = 'boss-japan-tracker:theme:v1';
  const themes = [
    'japan_washi', 'korea_editorial', 'taiwan_nightmarket', 'europe_rail', 'global_journal',
    'tokyo_neon', 'tropical_candy', 'uk_london', 'nordic_aurora', 'mexico_fiesta',
    'india_holi', 'brazil_carnival', 'egypt_nile', 'china_shanshui',
  ];
  // Style themes also switch component shapes via data-app-style (styles/style-themes.css).
  const styleThemes = [
    'sketch_notebook', 'marshmallow_cloud', 'kids_blocks', 'kawaii_sticker', 'cyberpunk_hud', 'pixel_quest',
    'japan_ukiyoe', 'korea_dancheong', 'night_ledger', 'harbor_blueprint', 'sunset_terrace', 'pocket_planner', 'alpine_postcard',
  ];
  const darkThemes = new Set(['taiwan_nightmarket', 'tokyo_neon', 'nordic_aurora', 'brazil_carnival', 'cyberpunk_hud', 'pixel_quest', 'night_ledger']);
  const colors = {
    japan_washi: '#f7f2ea',
    korea_editorial: '#f7f4f0',
    taiwan_nightmarket: '#111827',
    europe_rail: '#eef1ec',
    global_journal: '#f1f0e9',
    tokyo_neon: '#0b0416',
    tropical_candy: '#fff0f8',
    uk_london: '#e8eef7',
    nordic_aurora: '#0a1a2e',
    mexico_fiesta: '#ffe8d6',
    india_holi: '#fff3e6',
    brazil_carnival: '#06281e',
    egypt_nile: '#f6ebd6',
    china_shanshui: '#f4f1ea',
    sketch_notebook: '#faf7ee',
    marshmallow_cloud: '#fff4f8',
    kids_blocks: '#fff6db',
    kawaii_sticker: '#ffeff5',
    cyberpunk_hud: '#07070c',
    pixel_quest: '#141432',
    japan_ukiyoe: '#1f3a5f',
    korea_dancheong: '#f6f1e6',
    night_ledger: '#0e1823',
    harbor_blueprint: '#edf4f8',
    pocket_planner: '#fcf9f4',
    alpine_postcard: '#f7fafa',
    sunset_terrace: '#f8ede2',
  };
  let theme = 'japan_washi';
  try {
    const hint = localStorage.getItem(key);
    if (themes.includes(hint) || styleThemes.includes(hint)) theme = hint;
  } catch { /* storage can be unavailable during private browsing */ }
  const root = document.documentElement;
  const isDark = darkThemes.has(theme);
  root.dataset.appTheme = theme;
  if (styleThemes.includes(theme)) root.dataset.appStyle = theme;
  root.dataset.themeSource = 'auto';
  root.dataset.colorScheme = isDark ? 'dark' : 'light';
  root.classList.toggle('dark', isDark);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', colors[theme]);
  // Non-blocking webfont stylesheet starts as media="print" (CSP blocks inline onload).
  for (const link of document.querySelectorAll('link[data-fonts]')) {
    link.media = 'all';
  }
})();
