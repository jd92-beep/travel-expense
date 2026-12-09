import type { CSSProperties } from 'react';
import type { AppThemeKey } from '../lib/types';

// Each treatment takes its geometry from the corresponding app theme. Receipt icons
// and labels stay unchanged; the vectors are decorative, never interaction targets.
type Border = 'solid' | 'dashed' | 'dotted' | 'double';
type Treatment = readonly [outer: string, action: string, border: Border, ink: 'accent' | 'chart-1' | 'chart-2' | 'chart-3', path: string];

const TREATMENTS = {
  japan_washi: ['19px 10px 19px 10px','15px 7px 15px 7px','solid','accent','M46 28c-12-13 4-19 7-9 8-8 19 2 7 10 12 4 6 17-4 12-2 10-16 7-13-3-10 6-17-6-6-10z M52 28v8m-4-4h8 M18 43c13-8 15-15 14-26'],
  korea_editorial: ['6px 18px 6px 18px','6px 16px 6px 16px','solid','chart-1','M17 10h48M17 17h48M17 24h30M17 31h30M17 38h30 M55 24h10v14H55z M20 7v34m42-34v34'],
  taiwan_nightmarket: ['20px','16px 16px 12px 12px','solid','accent','M11 10h59m-43 0v5m24-5v5 M20 17h14m-14 20h14m-7 0v7 M27 17c-17 0-17 20 0 20s17-20 0-20zm0 0c-7 0-7 20 0 20s7-20 0-20z M46 17h10m-10 16h10m-5 0v6m0-22c-13 0-13 16 0 16s13-16 0-16z'],
  europe_rail: ['10px','7px 12px 7px 12px','dashed','accent','M11 11h57v8c-8 0-8 12 0 12v8H11v-8c8 0 8-12 0-12z M47 12v5m0 3v5m0 3v5m0 3v3 M24 21h14m-14 7h14'],
  global_journal: ['15px 22px 12px 15px','12px 3px 12px 12px','dashed','chart-1','M18 10h45l8 8v22H18z M63 10v8h8 M28 34c17 0-5-19 13-19 13 0 0 17 16 17 M26 34h4m25-2h4 M9 15h12m-12 8h12m-12 8h12'],
  tokyo_neon: ['5px 20px 5px 20px','5px 17px 5px 17px','solid','chart-1','M7 43V22h12v21 M23 43V12h11v31m5 0V24h13v19m6 0V8h14v35 M33 5h16m-8 0v13m-4 0h8 M10 29h6m12-10h4m28-5h8m-8 7h8m-8 7h8 M6 43h69'],
  tropical_candy: ['24px 14px 24px 14px','19px 9px 19px 19px','dotted','chart-2','M9 24l17-5-3 15z M26 19c2-11 13-15 23-8s9 19-1 25-21 3-25-2 M49 11l18-1-7 15z M31 25c11 0 5-10-1-5m26 15 7 5m-41 0-4 6m47-15 6 2'],
  uk_london: ['7px 18px 18px 7px','6px 12px 12px 6px','double','chart-1','M11 16h54v21H11z M20 16V9h35v7m-34 21v4m34-4v4 M16 22h15v7H16zm20 0h15v7H36zm20 0h5v15h-5z M64 27h5 M32 16v-6'],
  nordic_aurora: ['22px 20px 9px 9px','17px 17px 7px 7px','solid','chart-1','M5 25c14-11 18 6 33-2s22-17 37-12 M6 20c13-9 19 8 34-1s19-17 35-13 M5 44l14-15 10 10 12-17 12 15 10-8 13 15z'],
  mexico_fiesta: ['16px 16px 25px 25px','8px 8px 19px 19px','dotted','chart-3','M6 10q34 11 67 0 M11 12v17l7-4 7 4V15m5 1v17l7-4 7 4V16m5 0v13l7-4 7 4V13 M14 19l4 3 4-3m11 4 4 3 4-3m11-4 4 3 4-3'],
  india_holi: ['22px 22px 14px 14px','21px 13px 13px 21px','solid','chart-2','M41 9c7 0 6 10 10 11s12-4 14 2-7 8-7 13 5 8 0 11-7-4-13-4-10 6-14 3 1-9-3-13-12-1-14-6 9-8 13-7 2-10 8-10z M10 9h4m-2-2v4m57 26h5m-2-3v7 M49 4l3-3m20 19 5-2'],
  egypt_nile: ['14px 14px 5px 5px','10px 10px 4px 4px','double','chart-3','M8 36L26 10l17 26 M29 36l16-20 13 20 M23 15l8 11-5 10 M7 40c10-5 20 5 30 0s20 5 34 0 M53 17q15 1 19-7m-9-3v19l-8-4 8-15z'],
  china_shanshui: ['24px 7px 19px 6px','17px 5px 14px 5px','solid','chart-1','M3 38q12-7 22-27 9 15 20 24 M24 15l-6 18m11-14 9 13 M39 36Q50 22 54 16q6 11 14 17 M6 43q13-5 29-1t38-2 M55 33h13m-11 0v4m8-4v4 M67 10q5-3 9 0'],
  brazil_carnival: ['24px 24px 10px 24px','18px 20px 8px 19px','solid','chart-3','M13 26q8-13 22-6l6 5 6-5q13-7 22 6-4 19-21 7l-7-5-7 5q-17 12-21-7z M24 26h6m23 0h6 M18 14l-4-6m12 5V6m38 8 5-7m-14 4 2-7 M8 36l-5 5m70-4 4 3'],
  sketch_notebook: ['7px 14px 6px 11px','5px 12px 6px 9px','dashed','chart-1','M16 10l47-1 1 30-51 1z M20 19l37-2m-38 9 36-2m-36 9 31-2 M8 16l11-1m-11 8 11-1m-12 9 11-1 M58 35l9-21 5 2-10 21-5 4z'],
  marshmallow_cloud: ['29px','24px','solid','chart-1','M17 35a7 7 0 0 1-2-14 10 10 0 0 1 17-7 12 12 0 0 1 21 2 9 9 0 0 1 7 7 6 6 0 0 1-1 12z M12 10h6m-3-3v6m53 23h6m-3-3v6 M26 40h28'],
  kids_blocks: ['12px 5px 12px 5px','10px 3px 10px 3px','double','chart-3','M8 32h20v12H8zm22-14h20v26H30zm22-11h20v37H52z M13 32v-4h10v4m12-14v-4h10v4M57 7V3h10v4 M12 38h4m19-9h10m12-11h10'],
  kawaii_sticker: ['26px 15px 25px 15px','21px 11px 21px 11px','dotted','accent','M12 26c0-10 11-11 16-3 5-8 16-7 16 3 0 7-16 16-16 16s-16-9-16-16z M56 10l3 7 7 1-5 5 1 7-6-4-6 4 1-7-5-5 7-1z M67 35h8m-4-4v8 M8 14h6m-3-3v6'],
  cyberpunk_hud: ['2px 19px 2px 19px','2px 14px 2px 14px','solid','chart-1','M8 16V9h16m37 0h10v10m0 14v8H56m-36 0H8v-8 M17 25h9l4-7 5 15 7-20 5 13h15 M53 9h1m-47 9v2m22 21h6'],
  pixel_quest: ['3px','2px','double','accent','M9 35h5v-9h5v-8h7v8h6v-12h7V7h8v8h7v12h8v-9h6v9h5v13H9z M20 30h5v5h-5zm18-10h5v5h-5zm18 12h5v5h-5z'],
  japan_ukiyoe: ['25px 6px 25px 6px','19px 5px 17px 5px','solid','chart-1','M6 38c12 3 11-16 23-23s19 7 11 11c-4 2-6-1-3-4 0 10 16 7 21 2M6 43c8 1 10-10 20-11s13 9 24 7m-2-22 9-8 9 8m-13-4 3 2 3-2 M49 42c11 1 18-5 25-5'],
  korea_dancheong: ['18px 6px 18px 6px','14px 4px 14px 4px','double','chart-1','M8 13h64M11 9h58M9 35h62 M15 16q7 12 14 0 7 12 14 0 7 12 14 0 7 12 13 0 M15 32q7-12 14 0 7-12 14 0 7-12 14 0 7-12 13 0 M28 24h1m14 0h1m14 0h1'],
  night_ledger: ['5px','5px','solid','chart-3','M14 9h53v33H14z M22 9v33m26-33v33 M14 18h53m-53 8h53m-53 8h53 M29 14h13m12 0h7m-8 17h8m-32 8h9'],
  harbor_blueprint: ['4px 12px 4px 12px','4px 10px 4px 10px','dashed','chart-1','M11 11h58v29H11z M7 16h66M7 34h66 M19 7v36m42-36v36 M25 30l11-13h8l12 13z M31 30v5m18-5v5m-9-18v13 M7 11l4 4m54 21 4 4'],
  sunset_terrace: ['26px 26px 9px 9px','21px 21px 7px 7px','solid','chart-2','M12 30a17 17 0 1 1 34 0 M7 30h68m-65 6h60m-56 6h52 M51 30V15m-5 4c3-6 8-5 10 0m-6-5c0-6 2-9 5-11 M63 29v-8l6-5 5 5v8'],
  pocket_planner: ['14px 21px 6px 13px','12px 18px 6px 12px','dashed','chart-2','M11 11h59v32H11z M11 19h59M22 7v8m35-8v8 M18 26h7v7h-7z M20 29l2 2 4-5m5 1h28m-28 5h23 M21 39h39'],
  alpine_postcard: ['7px 7px 17px 17px','6px 6px 15px 15px','double','chart-1','M7 39l17-26 11 15 12-21 20 32z M20 20l4 4 5-3m13-6 5 5 6-3 M7 44h64 M58 8h12v13H58z M62 11h5m-5 4h3'],
} satisfies Record<AppThemeKey, Treatment>;

export function ocrThemeStyle(theme: AppThemeKey): CSSProperties {
  const [outer, action, border, ink] = TREATMENTS[theme];
  return {
    '--ocr-outer-radius': outer, '--ocr-action-radius': action,
    '--ocr-edge': border, '--ocr-motif-ink': 'var(--theme-' + ink + ')',
    '--ocr-edge-width': border === 'double' ? '3px' : '1px',
  } as CSSProperties;
}

export function OcrThemeDecoration({ theme, side = 'header' }: { theme: AppThemeKey; side?: 'header' | 'camera' | 'gallery' }) {
  return <svg aria-hidden="true" focusable="false" className={'google-ocr-motif google-ocr-motif--' + side}
    viewBox="0 0 80 48" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <path d={TREATMENTS[theme][4]} />
  </svg>;
}
