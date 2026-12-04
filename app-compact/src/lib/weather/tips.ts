import type { WeatherReport } from './types';

export type WeatherTipId = 'snow' | 'rain' | 'cold' | 'heat' | 'wind' | 'swing' | 'uv';
export interface WeatherTip { id: WeatherTipId; text: string }

const finite = (value: number | undefined): value is number => typeof value === 'number' && Number.isFinite(value);
const top = (values: Array<number | undefined>) => { const list = values.filter(finite); return list.length ? Math.max(...list) : undefined; };
const low = (values: Array<number | undefined>) => { const list = values.filter(finite); return list.length ? Math.min(...list) : undefined; };
const SNOW = new Set([71, 73, 75, 77, 85, 86]);
const WET = new Set([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, 95, 96, 99]);

/** Packing and pacing hints derived only from the forecast shown on screen; most urgent first. */
export function weatherTips(report: Pick<WeatherReport, 'hourly' | 'daily' | 'observation'>, limit = 4): WeatherTip[] {
  const { hourly, daily, observation } = report;
  const max = top([daily?.max, observation?.temp, ...hourly.map((hour) => hour.temp)]);
  const min = low([daily?.min, observation?.temp, ...hourly.map((hour) => hour.temp)]);
  const chill = low([min, ...hourly.map((hour) => hour.feelsLike)]);
  const rain = top([daily?.rain, ...hourly.map((hour) => hour.rain)]);
  const gust = top(hourly.map((hour) => hour.windGust ?? hour.windSpeed));
  const uv = top(hourly.map((hour) => hour.uvIndex));
  const codes = [daily?.code, observation?.code, ...hourly.map((hour) => hour.code)].filter(finite);
  const tips: WeatherTip[] = [];
  if (codes.some((code) => SNOW.has(code))) tips.push({ id: 'snow', text: '有機會落雪：著防滑鞋，交通預留多啲時間。' });
  if (finite(rain) && rain >= 60) tips.push({ id: 'rain', text: `降雨機率高（最高 ${Math.round(rain)}%）：帶遮，預備室內後備行程。` });
  else if ((finite(rain) && rain >= 30) || codes.some((code) => WET.has(code))) tips.push({ id: 'rain', text: finite(rain) ? `可能有雨（最高 ${Math.round(rain)}%）：袋把摺遮。` : '預報有雨：袋把摺遮。' });
  if (finite(chill) && chill <= 0) tips.push({ id: 'cold', text: `最冷約 ${Math.round(chill)}°（計埋體感）：手套、頸巾、暖包要帶齊。` });
  else if (finite(chill) && chill <= 8) tips.push({ id: 'cold', text: `最冷約 ${Math.round(chill)}°（計埋體感）：帶件保暖外套。` });
  if (finite(max) && max >= 32) tips.push({ id: 'heat', text: `高達 ${Math.round(max)}°：多補水，避開正午曬。` });
  if (finite(gust) && gust >= 40) tips.push({ id: 'wind', text: `風速可達 ${Math.round(gust)} km/h：纜車、渡輪或會暫停。` });
  if (finite(max) && finite(min) && max - min >= 10) tips.push({ id: 'swing', text: `日夜溫差約 ${Math.round(max - min)}°：洋蔥式穿搭，方便加減衫。` });
  if (finite(uv) && uv >= 6) tips.push({ id: 'uv', text: `紫外線指數 ${Math.round(uv)}：塗防曬、戴帽。` });
  return tips.slice(0, limit);
}
