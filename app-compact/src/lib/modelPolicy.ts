// The persisted value "auto" predates multi-model routing. Its public
// meaning is the one default model. Never turn an existing selection into
// consent to send the input to other models or to spend on a fallback.
export const DEFAULT_CHOICE = 'auto';
export const AUTOMATIC_ROUTE = 'automatic-v1';
export type CompactTask = 'scan' | 'email' | 'voice' | 'trip-update';

export const imageRoute = [
  'openrouter/meta/muse-spark-1.3-contributor',
  'openrouter/xiaomi/mimo-v2.6-flash',
] as const;
export const textRoute = [
  'openrouter/nvidia/nemotron-3-super-120b-a12b:free',
  'openrouter/cohere/north-mini-code:free',
  'openrouter/apodex/apodex-1.1-mini:free',
  'openrouter/qwen/qwen3.7-flash',
] as const;

export function routeFor(task: CompactTask) {
  return task === 'scan' ? imageRoute : textRoute;
}

export function automaticNotice(id?: string, image = false) {
  if (id !== AUTOMATIC_ROUTE) return '';
  return image ? '自動轉模型：圖片可能依次交畀 Muse Spark Contributor 同 MiMo，兩款均可能收費。請先遮蓋私人資料。'
    : '自動轉模型：文字可能依次交畀最多四款模型，最後一款收費。';
}

export function isExplicitModel(id?: string) {
  return !!id && id !== DEFAULT_CHOICE && id !== AUTOMATIC_ROUTE;
}
