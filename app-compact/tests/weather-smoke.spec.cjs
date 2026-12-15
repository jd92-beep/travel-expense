const { test, expect } = require('@playwright/test');
const { openTab, expectCurrentTab } = require('./helpers/journey-navigation.cjs');

const APP_ORIGIN = process.env.COMPACT_TEST_ORIGIN || 'http://localhost:8903';
const TODAY = '2026-10-03';
const TOMORROW = '2026-10-04';
const NOW = '2026-10-03T02:30:00Z';

test.use({ viewport: { width: 390, height: 844 } });

function day(region = '香港', country = 'HK', timezone = 'Asia/Hong_Kong', date = TODAY, spots = []) {
  return { day: 1, date, region, country, timezone, spots };
}

function trip(id, name, itinerary) {
  return {
    id, name, destinationSummary: itinerary.map((entry) => entry.region).join(' / '),
    startDate: itinerary[0].date, endDate: itinerary.at(-1).date,
    homeCurrency: 'HKD', currencies: ['HKD'], timezones: [...new Set(itinerary.map((entry) => entry.timezone))],
    version: 1, active: true, archived: false, budget: 10000, itinerary,
    createdAt: 1, updatedAt: 1, sourceId: `trip_${id}`,
  };
}

async function seed(page, itinerary = [day()], options = {}) {
  await page.clock.setFixedTime(new Date(NOW));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const trips = options.trips || [trip('weather_test', 'Weather Test', itinerary)];
  const active = trips.find((item) => item.id === options.activeTripId) || trips[0];
  const state = {
    schemaVersion: 4, lastTab: 'weather', autoSync: false, receipts: [],
    activeTripId: active.id, trips, tripName: active.name,
    tripDateRange: { start: active.startDate, end: active.endDate },
    tripCurrency: 'HKD', customItinerary: active.itinerary,
    ...options.state,
  };
  await page.addInitScript((payload) => {
    window.__disable_supabase_configured = true;
    Object.defineProperty(window, 'indexedDB', { value: undefined, configurable: true });
    if (sessionStorage.getItem('weather-smoke-seeded')) return;
    sessionStorage.setItem('weather-smoke-seeded', '1');
    localStorage.clear();
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ ok: true, exp: Date.now() + 31_536_000_000 }));
    localStorage.setItem('boss-japan-tracker', JSON.stringify(payload));
  }, state);
  // Unmocked requests fail locally, including any accidental account or backend call.
  await page.route('**/*', (route) => new URL(route.request().url()).origin === APP_ORIGIN
    ? route.continue() : route.fulfill({ status: 503, json: { error: 'No fixture for external request' } }));
}

async function openWeather(page) {
  await page.goto(`${APP_ORIGIN}/travel-expense/compact/#weather`);
  await expect(page.getByRole('heading', { name: '旅程氣象站' })).toBeVisible();
}

function modelFixture({ dates = [TODAY, TOMORROW], timezone = 'Asia/Hong_Kong', temp = 19, hours = [8, 13, 18] } = {}) {
  const time = dates.flatMap((date) => hours.map((hour) => `${date}T${String(hour).padStart(2, '0')}:00`));
  return {
    timezone,
    hourly: {
      time,
      temperature_2m: time.map((_, index) => temp + index),
      apparent_temperature: time.map((_, index) => index % hours.length === 0 ? null : temp + index - 2),
      weather_code: time.map(() => 2),
      precipitation_probability: time.map((_, index) => index % hours.length === 0 ? null : 42),
      precipitation: time.map(() => null),
      relative_humidity_2m: time.map(() => 62),
      wind_speed_10m: time.map(() => 13),
      wind_direction_10m: time.map(() => 240),
      wind_gusts_10m: time.map(() => null),
      cloud_cover: time.map(() => 35),
      uv_index: time.map(() => 2),
    },
    daily: { time: dates, temperature_2m_min: dates.map(() => 16), temperature_2m_max: dates.map(() => 24), weather_code: dates.map(() => 2),
      sunrise: dates.map(date => date + 'T06:13'), sunset: dates.map(date => date + 'T18:46') },
  };
}

async function routeModel(page, payload = modelFixture()) {
  const calls = [];
  await page.route('https://api.open-meteo.com/**', async (route) => {
    calls.push(route.request());
    const data = typeof payload === 'function' ? payload(new URL(route.request().url()), calls.length) : payload;
    if (!data) return route.fulfill({ status: 503, json: { error: 'Model unavailable' } });
    return route.fulfill({ json: data });
  });
  return calls;
}

async function routeHko(page, { temperature = 28, unavailable = () => false } = {}) {
  const calls = [];
  await page.route('https://data.weather.gov.hk/**', async (route) => {
    calls.push(route.request());
    if (unavailable()) return route.abort('internetdisconnected');
    const current = new URL(route.request().url()).searchParams.get('dataType') === 'rhrread';
    await route.fulfill({ json: current ? {
      updateTime: `${TODAY}T10:00:00+08:00`, icon: [50],
      temperature: { recordTime: `${TODAY}T10:00:00+08:00`, data: [{ place: '香港天文台', value: temperature }, { place: '打鼓嶺', value: 99 }] },
      humidity: { data: [{ place: '香港天文台', value: 81 }] },
    } : {
      updateTime: `${TODAY}T08:00:00+08:00`,
      weatherForecast: [TODAY, TOMORROW].map((date) => ({ forecastDate: date.replaceAll('-', ''), forecastMintemp: { value: 23 }, forecastMaxtemp: { value: 31 }, ForecastIcon: 52, forecastWeather: '部分時間有陽光。', forecastWind: '吹東風 3 至 4 級。', PSR: '高' })),
    } });
  });
  return calls;
}

async function routeJma(page, { observations = true, unavailable = () => false } = {}) {
  const calls = [];
  await page.route('https://www.jma.go.jp/bosai/**', async (route) => {
    const url = route.request().url();
    calls.push(url);
    if (unavailable()) return route.abort('internetdisconnected');
    if (url.includes('/forecast/')) {
      const nagano = url.endsWith('/200000.json');
      const areaCode = nagano ? '200010' : '230010';
      const station = nagano ? '48156' : '51106';
      return route.fulfill({ json: [{ reportDatetime: `${TODAY}T05:00:00+09:00`, timeSeries: [
        { timeDefines: [TODAY, TOMORROW].map((date) => `${date}T00:00:00+09:00`), areas: [
          { area: { code: 'unrelated' }, weatherCodes: ['300', '300'], weathers: ['WRONG REGION', 'WRONG REGION'] },
          { area: { code: areaCode }, weatherCodes: ['101', '101'], weathers: [nagano ? '長野は晴れ' : '名古屋は晴れ', nagano ? '長野はくもり' : '名古屋はくもり'], winds: ['北の風', '東の風'] },
        ] },
        { timeDefines: [TODAY, TOMORROW].map((date) => `${date}T00:00:00+09:00`), areas: [
          { area: { code: 'wrong-station' }, tempsMin: ['-30', '-30'], tempsMax: ['59', '59'] },
          { area: { code: station }, tempsMin: ['13', '14'], tempsMax: ['25', '26'] },
        ] },
      ] }] });
    }
    if (!observations) return route.fulfill({ status: 503, json: {} });
    if (url.endsWith('/amedastable.json')) return route.fulfill({ json: {
      '51106': { lat: [35, 10.8], lon: [136, 54.6], kjName: '名古屋測站' },
      '48156': { lat: [36, 39], lon: [138, 11.4], kjName: '長野測站' },
    } });
    if (url.endsWith('/latest_time.txt')) return route.fulfill({ contentType: 'text/plain', body: `${TODAY}T11:00:00+09:00` });
    return route.fulfill({ json: {
      '51106': { temp: [27, 0], humidity: [68, 0], wind: [3, 0], windDirection: [4, 0] },
      '48156': { temp: [17, 0], humidity: [77, 0], wind: [4, 0], windDirection: [8, 0] },
    } });
  });
  return calls;
}

test('HKO daily and observation retain their sources while real model hours remain separate and accessible', async ({ page }) => {
  await seed(page);
  await routeHko(page);
  await routeModel(page);
  await openWeather(page);
  await expect(page.locator('.wx-temperature')).toHaveText('28°');
  await expect(page.locator('.wx-temperature-range')).toContainText('最低 23°');
  await expect(page.locator('.wx-temperature-range')).toContainText('最高 31°');
  await expect(page.locator('.wx-sunlight time')).toHaveText(['06:13', '18:46']);
  await expect(page.locator('.wx-provenance')).toContainText('日出、日落時間來自 Open-Meteo');
  await expect(page.getByRole('region', { name: '每日氣象摘要' })).toContainText('顯著降雨概率：高');
  await expect(page.locator('.wx-bulletin').getByRole('link', { name: /香港天文台 HKO/ })).toHaveAttribute('href', 'https://www.hko.gov.hk/tc/');
  await expect(page.locator('.wx-forecast-credit')).toContainText('Open-Meteo');
  await expect(page.locator('.wx-hours time')).toHaveText(['08:00', '13:00', '18:00']);
  // Opening the tab lands on the hour in progress (10:30 local → the 13:00 slot is the next one).
  await expect(page.getByRole('button', { name: /^13:00 預報/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('img', { name: /所選日期逐時溫度走勢/ })).toBeVisible();
  const morning = page.getByRole('button', { name: /^08:00 預報/ });
  await morning.focus();
  await page.keyboard.press('Enter');
  await expect(morning).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.wx-hour-detail')).toContainText('08:00');
  await expect(page.locator('.wx-metrics > div').filter({ hasText: '降雨機率' }).locator('dd')).toHaveText('—');
  await expect(page.locator('.wx-extra-readings')).toContainText('雨量 —');
  await expect(page.locator('.wx-temperature')).toHaveText('28°');
  await page.setViewportSize({ width: 320, height: 740 });
  await page.getByRole('button', { name: /^18:00 預報/ }).click();
  await expect(page.locator('.wx-detail-title time')).toHaveText('18:00');
  const layout = await page.locator('.wx-station').evaluate((station) => ({
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    shortButtons: [...station.querySelectorAll('button')].filter((button) => button.getBoundingClientRect().height < 44).map((button) => button.textContent),
  }));
  expect(layout).toEqual({ overflow: 0, shortButtons: [] });
  // Hero colours come from the trip theme; the place name must stay readable on the tinted card.
  const heroContrast = await page.locator('#wx-place-heading').evaluate((node) => {
    // color-mix() reports `color(srgb r g b)` with 0–1 channels; rgb() uses 0–255.
    const rgb = (value) => {
      const channels = (value.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
      return value.startsWith('color(') ? channels.map((c) => c * 255) : channels;
    };
    const lum = ([r, g, b]) => [r, g, b].map((c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const text = lum(rgb(getComputedStyle(node).color));
    const surface = lum(rgb(getComputedStyle(node.closest('.wx-overview')).backgroundColor));
    return (Math.max(text, surface) + 0.05) / (Math.min(text, surface) + 0.05);
  });
  expect(heroContrast).toBeGreaterThanOrEqual(4.5);
  expect(await page.locator('.journey-topbar').evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  if (process.env.COMPACT_CAPTURE_DIR) {
    const path = require('node:path');
    require('node:fs').mkdirSync(process.env.COMPACT_CAPTURE_DIR, { recursive: true });
    for (const [size, width, height] of [['mobile', 390, 844], ['desktop', 1280, 900]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: path.join(process.env.COMPACT_CAPTURE_DIR, 'weather-' + size + '.png'), fullPage: true });
      const overview = page.locator('.wx-overview');
      await overview.evaluate(node => node.scrollIntoView({ block: 'center' }));
      await overview.screenshot({ path: path.join(process.env.COMPACT_CAPTURE_DIR, 'weather-daylight-' + size + '.png') });
    }
  }
});

test('Japan place and date selections use the matching JMA office and nearest real station', async ({ page }) => {
  const itinerary = [day('名古屋 → 長野', 'JP', 'Asia/Tokyo'), { ...day('長野', 'JP', 'Asia/Tokyo', TOMORROW), day: 2 }];
  await seed(page, itinerary);
  const jmaCalls = await routeJma(page);
  const modelCalls = await routeModel(page, modelFixture({ timezone: 'Asia/Tokyo' }));
  await openWeather(page);
  await expect(page.locator('.wx-temperature')).toHaveText('27°');
  await expect(page.locator('.wx-bulletin')).toContainText('名古屋は晴れ');
  await expect(page.locator('.wx-overview-foot')).toContainText('名古屋測站');
  await expect(page.locator('.wx-forecast-credit')).toContainText('JMA 模型 · Open-Meteo');
  await page.getByRole('group', { name: '選擇預報地點' }).getByRole('button', { name: '長野' }).click();
  await expect(page.locator('#wx-place-heading')).toHaveText('長野');
  await expect(page.locator('.wx-temperature')).toHaveText('17°');
  await expect(page.locator('.wx-bulletin')).toContainText('長野は晴れ');
  await expect(page.locator('.wx-overview-foot')).toContainText('長野測站');
  await expect(page.locator('.wx-temperature-range')).toContainText('最高 25°');
  await expect(page.locator('.wx-station')).not.toContainText('WRONG REGION');
  await page.getByRole('button', { name: `Day 2 ${TOMORROW}` }).click();
  await expect(page.locator('.wx-bulletin')).toContainText('長野はくもり');
  await expect(page.locator('.wx-reading-label')).toHaveText('所選時段預報');
  await expect(page.locator('.wx-hours time').first()).toHaveAttribute('datetime', `${TOMORROW}T08:00`);
  expect(jmaCalls.some((url) => url.endsWith('/230000.json'))).toBe(true);
  expect(jmaCalls.some((url) => url.endsWith('/200000.json'))).toBe(true);
  // JMA model owns the hourly forecast; the only other model request is the general trip outlook (rain % and days 11–16).
  const models = modelCalls.map((request) => new URL(request.url()).searchParams.get('models'));
  expect(models).toContain('jma_seamless');
  expect(models.every((model) => model === 'jma_seamless' || model === null)).toBe(true);
});

test('JMA model hours borrow only rain probability from the general model, with attribution', async ({ page }) => {
  await seed(page, [day('名古屋', 'JP', 'Asia/Tokyo')]);
  await routeJma(page, { observations: false });
  await routeModel(page, (url) => {
    const data = modelFixture({ timezone: 'Asia/Tokyo' });
    if (url.searchParams.has('models')) data.hourly.precipitation_probability = data.hourly.time.map(() => null);
    else data.hourly.temperature_2m = data.hourly.time.map(() => -40);
    return data;
  });
  await openWeather(page);
  await expect(page.locator('.wx-forecast-credit')).toContainText('JMA 模型 · Open-Meteo');
  await expect(page.getByRole('button', { name: /^13:00 預報/ })).toContainText('42%');
  await expect(page.locator('.wx-hours')).not.toContainText('-40');
  await expect(page.locator('.wx-provenance')).toContainText('降雨機率來自 Open-Meteo 綜合模型');
});

test('JMA daily-only bulletin never invents hourly temperatures or rain percentages', async ({ page }) => {
  await seed(page, [day('名古屋', 'JP', 'Asia/Tokyo')]);
  await routeJma(page, { observations: false });
  await routeModel(page, null);
  await openWeather(page);
  await expect(page.locator('.wx-bulletin')).toContainText('名古屋は晴れ');
  await expect(page.locator('.wx-temperature-range')).toContainText('最高 25°');
  await expect(page.locator('.wx-temperature')).toHaveText('—°');
  await expect(page.locator('.wx-forecast')).toContainText('未有逐時預報');
  await expect(page.locator('.wx-hour')).toHaveCount(0);
  await expect(page.locator('.wx-trend')).toHaveCount(0);
  await expect(page.locator('.wx-station')).not.toContainText('0%');
});

test('US keeps native NWS hours, Fahrenheit conversion and destination-local dates', async ({ page }) => {
  const localDate = '2026-10-02';
  await seed(page, [day('San Francisco', 'US', 'America/Los_Angeles', localDate, [{ time: '09:00', name: 'San Francisco', lat: 37.7749, lon: -122.4194 }])]);
  const modelCalls = await routeModel(page);
  await page.route('https://api.weather.gov/points/**', (route) => route.fulfill({ json: { properties: { forecastHourly: 'https://api.weather.gov/gridpoints/MTR/85,105/forecast/hourly', timeZone: 'America/Los_Angeles' } } }));
  await page.route('https://api.weather.gov/gridpoints/**', (route) => route.fulfill({ json: { properties: {
    updateTime: `${localDate}T18:00:00-07:00`,
    periods: [18, 19, 20].map((hour, index) => ({ startTime: `${localDate}T${hour}:00:00-07:00`, temperature: [68, 71.6, 77][index], temperatureUnit: 'F', shortForecast: 'Sunny', probabilityOfPrecipitation: { value: index === 0 ? null : 10 }, relativeHumidity: { value: 64 }, windSpeed: '8 mph' })),
  } } }));
  await openWeather(page);
  await expect(page.locator('.wx-hours time')).toHaveText(['18:00', '19:00', '20:00']);
  await expect(page.locator('.wx-hours strong')).toHaveText(['20°', '22°', '25°']);
  await expect(page.locator('.wx-forecast-credit')).toContainText('美國 NWS');
  await expect(page.locator('.wx-sunlight time')).toHaveText([/^07:0\d$/, /^18:[45]\d$/]);
  await expect(page.locator('.wx-sunlight')).toContainText('本機估算');
  await expect(page.locator('.wx-zone')).toContainText('America/Los_Angeles');
  await expect(page.locator('.wx-hours time').first()).toHaveAttribute('datetime', `${localDate}T18:00`);
  await expect(page.locator('.wx-reading-label')).toHaveText('所選時段預報');
  await page.getByRole('button', { name: /^18:00 預報/ }).click();
  await expect(page.locator('.wx-metrics > div').filter({ hasText: '降雨機率' }).locator('dd')).toHaveText('—');
  await expect(page.locator('.wx-metrics > div').filter({ hasText: '風速' }).locator('dd')).toHaveText('13 km/h');
  expect(modelCalls).toHaveLength(0);
});

test('the two 1 AM forecasts across a daylight-saving rollback are independent and the live hour is selected', async ({ page }) => {
  const date = '2026-11-01';
  await seed(page, [day('New York', 'US', 'America/New_York', date, [{ time: '09:00', name: 'New York', lat: 40.71, lon: -74 }])]);
  await page.clock.setFixedTime(new Date(date + 'T06:20:00Z'));
  await page.route('https://api.weather.gov/points/**', route => route.fulfill({ json: { properties: {
    forecastHourly: 'https://api.weather.gov/gridpoints/OKX/1,1/forecast/hourly', timeZone: 'America/New_York',
  } } }));
  await page.route('https://api.weather.gov/gridpoints/**', route => route.fulfill({ json: { properties: {
    periods: ['-04:00', '-05:00'].map((offset, index) => ({
      startTime: date + 'T01:00:00' + offset, temperature: 20 - index, temperatureUnit: 'C', shortForecast: 'Clear',
    })),
  } } }));
  await openWeather(page);
  await expect(page.locator('.wx-hour[aria-pressed="true"]')).toHaveCount(1);
  await expect(page.locator('.wx-temperature')).toHaveText('19°');
  await page.locator('.wx-hour').first().click();
  await expect(page.locator('.wx-temperature')).toHaveText('20°');
  await expect(page.locator('.wx-hour[aria-pressed="true"]')).toHaveCount(1);
});

test('Singapore observation and current two-hour notice do not become invented model hours', async ({ page }) => {
  await seed(page, [day('新加坡', 'SG', 'Asia/Singapore')]);
  await routeModel(page, modelFixture({ timezone: 'Asia/Singapore' }));
  await page.route('https://api-open.data.gov.sg/**', (route) => route.fulfill({ json: route.request().url().endsWith('air-temperature') ? {
    data: { stations: [{ id: 'S1', name: 'City station', location: { latitude: 1.292, longitude: 103.844 } }], readings: [{ timestamp: `${TODAY}T10:00:00+08:00`, data: [{ stationId: 'S1', value: 30 }] }] },
  } : {
    data: { area_metadata: [{ name: 'City', label_location: { latitude: 1.292, longitude: 103.844 } }], items: [{ valid_period: { start: `${TODAY}T10:00:00+08:00`, end: `${TODAY}T12:00:00+08:00` }, forecasts: [{ area: 'City', forecast: 'Cloudy' }] }] },
  } }));
  await openWeather(page);
  await expect(page.locator('.wx-temperature')).toHaveText('30°');
  await expect(page.locator('.wx-overview-foot')).toContainText('新加坡 NEA / MSS');
  await expect(page.locator('.wx-provenance')).toContainText('NEA City 兩小時預報 10:00–12:00：Cloudy');
  await expect(page.locator('.wx-hours time')).toHaveText(['08:00', '13:00', '18:00']);
  await expect(page.locator('.wx-forecast-credit')).toContainText('Open-Meteo');
});

test('Canada uses native MSC hours and a dated nearby station observation', async ({ page }) => {
  const localDate = '2026-10-02';
  await seed(page, [day('Vancouver', 'CA', 'America/Vancouver', localDate, [{ time: '09:00', name: 'Vancouver', lat: 49.28, lon: -123.12 }])]);
  const modelCalls = await routeModel(page);
  await page.route('https://api.weather.gc.ca/**', (route) => route.fulfill({ json: { features: [{ geometry: { coordinates: [-123.12, 49.28] }, properties: {
    name: { en: 'Vancouver' }, currentConditions: { timestamp: { en: `${localDate}T19:00:00-07:00` }, temperature: { value: { en: 14 } }, station: { value: { en: 'Vancouver Harbour' } }, condition: { en: 'Cloudy' } },
    hourlyForecastGroup: { timestamp: { en: `${localDate}T18:00:00-07:00` }, hourlyForecasts: [19, 20].map((hour) => ({ timestamp: `${localDate}T${hour}:00:00-07:00`, temperature: { value: { en: hour - 4 } }, condition: { en: 'Cloudy' }, lop: { value: { en: 40 } } })) },
  } }] } }));
  await openWeather(page);
  await expect(page.locator('.wx-temperature')).toHaveText('14°');
  await expect(page.locator('.wx-overview-foot')).toContainText('Vancouver Harbour');
  await expect(page.locator('.wx-sunlight')).toContainText('本機估算');
  await expect(page.locator('.wx-hours time')).toHaveText(['19:00', '20:00']);
  await expect(page.locator('.wx-forecast-credit')).toContainText('加拿大 ECCC / MSC');
  expect(modelCalls).toHaveLength(0);
});

test('offline refresh retains saved official and model provenance with a stale-data notice', async ({ page, context }) => {
  await seed(page, [day('名古屋', 'JP', 'Asia/Tokyo')]);
  let offline = false;
  await routeJma(page, { unavailable: () => offline });
  await routeModel(page, () => offline ? null : modelFixture({ timezone: 'Asia/Tokyo' }));
  await openWeather(page);
  await expect(page.locator('.wx-temperature')).toHaveText('27°');
  const before = await page.evaluate(() => Object.fromEntries(Object.entries(localStorage).filter(([key]) => key.startsWith('wx_compact_v5:'))));
  expect(Object.keys(before)).toHaveLength(1);
  await page.reload();
  await expect(page.locator('.wx-overview-top')).toContainText('已儲存資料');
  offline = true;
  await context.setOffline(true);
  await page.getByRole('button', { name: '重新整理天氣' }).click();
  await expect(page.locator('.wx-overview-top')).toContainText('上次資料 · 更新失敗');
  await expect(page.locator('.wx-bulletin')).toContainText('日本氣象廳 JMA');
  await expect(page.locator('.wx-forecast-credit')).toContainText('JMA 模型 · Open-Meteo');
  await expect(page.locator('.wx-provenance')).toContainText('更新失敗，顯示上次資料');
  await expect(page.locator('.wx-temperature')).toHaveText('27°');
  const after = await page.evaluate(() => Object.fromEntries(Object.entries(localStorage).filter(([key]) => key.startsWith('wx_compact_v5:'))));
  expect(after).toEqual(before);
});

test('returning to a long-open weather view refreshes only expired data', async ({page}) => {
  await seed(page);
  const calls = await routeHko(page);
  await routeModel(page);
  await openWeather(page);
  await expect(page.locator('.wx-overview')).toBeVisible();
  const resume = async minutes => {
    await page.clock.setFixedTime(new Date(Date.parse(NOW) + minutes * 60000));
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  };
  await resume(10);
  expect(calls).toHaveLength(2);
  await resume(21);
  await expect.poll(() => calls.length).toBe(4);
  await expect(page.locator('.wx-overview-top')).toContainText('資料已更新');
});

test('explicit refresh bypasses report and HTTP caches', async ({ page }) => {
  await seed(page, [day('台北', 'TW', 'Asia/Taipei')]);
  const requests = await routeModel(page, (_url, count) => modelFixture({ timezone: 'Asia/Taipei', temp: count === 1 ? 19 : 29 }));
  await openWeather(page);
  await expect(page.locator('.wx-hours strong').first()).toHaveText('19°');
  expect(requests).toHaveLength(1);
  await page.getByRole('button', { name: '重新整理天氣' }).click();
  await expect(page.locator('.wx-hours strong').first()).toHaveText('29°');
  expect(requests).toHaveLength(2);
});

test('past and beyond-range dates show actionable bounds without fetching substitute forecasts', async ({ page }) => {
  const itinerary = [day('台北', 'TW', 'Asia/Taipei', '2026-10-02'), { ...day('台北', 'TW', 'Asia/Taipei', '2026-10-20'), day: 2 }];
  await seed(page, itinerary);
  const calls = await routeModel(page, modelFixture({ timezone: 'Asia/Taipei' }));
  await openWeather(page);
  await expect(page.locator('.wx-hours')).toBeVisible();
  await page.getByRole('button', { name: 'Day 1 2026-10-02' }).click();
  await expect(page.getByRole('status')).toContainText('此日期已過');
  await expect(page.locator('.wx-hours')).toHaveCount(0);
  await page.getByRole('button', { name: 'Day 19 2026-10-20' }).click();
  await expect(page.getByRole('status')).toContainText('尚未進入預報範圍');
  expect(calls).toHaveLength(1);
  await page.getByRole('button', { name: '查看目的地今日天氣' }).click();
  await expect(page.locator('.wx-hours')).toBeVisible();
  expect(calls).toHaveLength(1);
});

test('switching trips never displays the previous trip report or legacy itinerary', async ({ page }) => {
  const hongKong = trip('weather_hk', 'Hong Kong trip', [day()]);
  const nagoya = trip('weather_jp', 'Nagoya trip', [day('名古屋', 'JP', 'Asia/Tokyo')]);
  await seed(page, [], { trips: [hongKong, nagoya] });
  await routeHko(page);
  await routeJma(page);
  await routeModel(page, (url) => modelFixture({ timezone: url.searchParams.get('timezone') }));
  await openWeather(page);
  await expect(page.locator('#wx-place-heading')).toHaveText('香港');
  await expect(page.locator('.wx-temperature')).toHaveText('28°');
  await page.getByRole('button', { name: '紀錄', exact: true }).click();
  await page.getByRole('button', { name: '切換旅程 (Switch Trip)', exact: true }).click();
  await page.getByRole('button', { name: /Nagoya trip.*名古屋/ }).click();
  await openTab(page, '天氣');
  await expect(page.locator('#wx-place-heading')).toHaveText('名古屋');
  await expect(page.locator('.wx-temperature')).toHaveText('27°');
  await expect(page.locator('.wx-station')).not.toContainText('香港天文台');
  await expect(page.getByRole('group', { name: '選擇預報地點' })).not.toContainText('香港');
});

test('city geocoding rejects a same-name result from a different country', async ({ page }) => {
  await seed(page, [{ ...day('Springfield', 'CA', 'America/Toronto'), city: 'Springfield' }]);
  const modelCalls = await routeModel(page);
  const lookups = [];
  await page.route('https://geocoding-api.open-meteo.com/**', (route) => {
    lookups.push(new URL(route.request().url()));
    return route.fulfill({ json: { results: [{ name: 'Springfield', latitude: 39.8, longitude: -89.6, country_code: 'US', country: 'United States', timezone: 'America/Chicago' }] } });
  });
  await openWeather(page);
  await expect(page.getByRole('heading', { name: '未能確認「Springfield」的位置' })).toBeVisible();
  expect(lookups).toHaveLength(1);
  expect(lookups[0].searchParams.get('countryCode')).toBe('CA');
  expect(modelCalls).toHaveLength(0);
  await expect(page.locator('.wx-temperature')).toHaveCount(0);
});

test('a regional model without the selected date falls back with honest attribution', async ({ page }) => {
  await seed(page, [day('首爾', 'KR', 'Asia/Seoul')]);
  const calls = await routeModel(page, (url) => modelFixture({ timezone: 'Asia/Seoul', dates: url.searchParams.has('models') ? ['2026-10-02'] : [TODAY] }));
  await openWeather(page);
  await expect(page.locator('.wx-hours')).toBeVisible();
  await expect(page.locator('.wx-forecast-credit').getByRole('link')).toHaveText('Open-Meteo（新分頁）');
  await expect(page.locator('.wx-provenance')).toContainText('KMA 模型 暫無此日期的可用預報');
  expect(calls.map((request) => new URL(request.url()).searchParams.get('models'))).toEqual(['kma_seamless', null]);
});

test('a rate limit stops the model chain and does not trigger an automatic trip outlook or broker call', async ({ page }) => {
  await seed(page, [day('首爾', 'KR', 'Asia/Seoul')]);
  let calls = 0;
  await page.route('https://api.open-meteo.com/**', route => {
    calls++;
    return route.fulfill({ status: 429, json: {} });
  });
  await openWeather(page);
  await expect(page.locator('.wx-state')).toContainText('已達查詢上限');
  expect(calls).toBe(1);
});

test('a partial HKO rate limit keeps valid observations but stops secondary lookups', async ({ page }) => {
  await seed(page, [day('香港', 'HK', 'Asia/Hong_Kong'), day('首爾', 'KR', 'Asia/Seoul', TOMORROW)]);
  const calls = await routeModel(page);
  await routeHko(page);
  await page.route('https://data.weather.gov.hk/**', route =>
    route.request().url().includes('dataType=fnd') ? route.fulfill({status:429,json:{}}) : route.fallback());
  await openWeather(page);
  await expect(page.locator('.wx-overview-top')).toContainText('部分資料受限');
  await expect(page.locator('.wx-provenance')).toContainText('已達查詢上限');
  await expect(page.locator('.wx-overview-foot')).toContainText('香港天文台');
  expect(calls).toHaveLength(1);
});

test('limited supplementary rain data preserves regional hours without an outlook retry', async ({ page }) => {
  await seed(page, [day('首爾', 'KR', 'Asia/Seoul')]);
  const calls = [];
  await page.route('https://api.open-meteo.com/**', route => {
    const model = new URL(route.request().url()).searchParams.get('models');
    calls.push(model);
    if (!model) return route.fulfill({ status: 429, json: {} });
    const data = modelFixture({ timezone: 'Asia/Seoul' });
    delete data.hourly.precipitation_probability;
    return route.fulfill({ json: data });
  });
  await openWeather(page);
  await expect(page.locator('.wx-overview-top')).toContainText('部分資料受限');
  await expect(page.locator('.wx-forecast-credit')).toContainText('KMA 模型');
  await expect(page.locator('.wx-provenance')).toContainText('已達查詢上限');
  await expect(page.getByRole('button', { name: /^13:00 預報/ })).toContainText('—');
  expect(calls).toEqual(['kma_seamless', null]);
});

test('city-only trips support Chinese countries, geocode retry, per-place dates and valid daylight only', async ({ page }) => {
  const laDate = '2026-10-02';
  await seed(page, [
    { ...day('洛杉磯', '美國', 'America/Los_Angeles', laDate), city: '洛杉磯' },
    { ...day('開羅', '埃及', 'Africa/Cairo'), city: '開羅', day: 2 },
  ]);
  const lookups = [];
  await page.route('https://geocoding-api.open-meteo.com/**', route => {
    const code = new URL(route.request().url()).searchParams.get('countryCode');
    lookups.push(code);
    const city = code === 'EG'
      ? { name: 'Cairo', latitude: 30.04, longitude: 31.23, timezone: 'Africa/Cairo' }
      : { name: 'Los Angeles', latitude: 34.05, longitude: -118.25, timezone: 'America/Los_Angeles' };
    return route.fulfill({ json: { results: lookups.length < 3 ? [] : [{ ...city, country_code: code }] } });
  });
  await routeModel(page, url => {
    expect(url.searchParams.get('daily')).toContain('sunrise,sunset');
    const data = modelFixture({ dates: [laDate, TODAY], timezone: url.searchParams.get('timezone') });
    data.daily.sunrise[0] = TODAY + 'T06:20'; // wrong date: hide rather than manufacture an event
    return data;
  });
  await openWeather(page);
  await expect(page.locator('.wx-state')).toContainText('未能確認「洛杉磯」');
  await page.getByRole('button', { name: '重新查詢地點' }).click();
  await expect(page.locator('#wx-place-heading')).toHaveText('洛杉磯');
  await expect(page.locator('.wx-date-today')).toContainText('10/02');
  await expect(page.locator('.wx-sunlight')).toHaveCount(0);
  await page.locator('.wx-places').getByRole('button', { name: '開羅' }).click();
  await expect(page.locator('#wx-place-heading')).toHaveText('開羅');
  await expect(page.locator('.wx-date-today')).toContainText('10/03');
  await expect(page.locator('.wx-sunlight time')).toHaveText(['06:13', '18:46']);
  expect(lookups.sort()).toEqual(['EG', 'EG', 'US', 'US']);
});

test('current location requests permission only on click, shows accuracy and country, and keeps coordinates out of storage', async ({ page, context }) => {
  const latitude = 22.278391234;
  const longitude = 114.178991234;
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude, longitude, accuracy: 25 });
  await seed(page, [day('名古屋', 'JP', 'Asia/Tokyo')]);
  await page.addInitScript(() => {
    window.__weatherLocationRequests = 0;
    const getPosition = navigator.geolocation.getCurrentPosition.bind(navigator.geolocation);
    navigator.geolocation.getCurrentPosition = (...args) => {
      window.__weatherLocationRequests += 1;
      return getPosition(...args);
    };
  });
  await routeJma(page);
  await routeHko(page);
  const modelCalls = await routeModel(page, (url) => modelFixture({ timezone: url.searchParams.get('timezone') }));
  const reverseCalls = [];
  await page.route('https://api.bigdatacloud.net/**', (route) => {
    reverseCalls.push(new URL(route.request().url()));
    return route.fulfill({ json: { lookupSource: 'coordinates', city: 'Wan Chai', countryCode: 'HK', countryName: 'Hong Kong', localityInfo: { informative: [{ name: 'Asia/Hong_Kong', description: 'time zone' }] } } });
  });
  await openWeather(page);
  await expect(page.locator('#wx-place-heading')).toHaveText('名古屋');
  expect(await page.evaluate(() => window.__weatherLocationRequests)).toBe(0);
  expect(reverseCalls).toHaveLength(0);
  await page.getByRole('button', { name: '使用目前位置' }).click();
  await expect(page.locator('#wx-place-heading')).toHaveText('當前位置 · Wan Chai');
  await expect(page.locator('.wx-location-message[role="status"]')).toContainText('定位精度約 ±25 m · HK');
  await expect(page.locator('.wx-zone')).toContainText('Asia/Hong_Kong');
  await expect(page.locator('.wx-overview-foot')).toContainText('香港天文台 HKO');
  expect(await page.evaluate(() => window.__weatherLocationRequests)).toBe(1);
  expect(reverseCalls).toHaveLength(1);
  expect(reverseCalls[0].searchParams.get('latitude')).toBe(String(latitude));
  expect(reverseCalls[0].searchParams.get('longitude')).toBe(String(longitude));
  expect(modelCalls.some((request) => new URL(request.url()).searchParams.get('latitude') === String(latitude))).toBe(true);
  const storage = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }));
  expect(storage).not.toContain(String(latitude));
  expect(storage).not.toContain(String(longitude));
  expect(storage).not.toContain('device-location');
});

test('choosing another day dismisses a pending location request', async ({ page }) => {
  await seed(page, [day(), { ...day('香港', 'HK', 'Asia/Hong_Kong', TOMORROW), day: 2 }]);
  await routeHko(page);
  await routeModel(page);
  await page.addInitScript(() => {
    navigator.geolocation.getCurrentPosition = (_success, failure) => { window.denyLocation = failure; };
  });
  await openWeather(page);
  await page.getByRole('button', { name: '使用目前位置' }).click();
  const tomorrow = page.getByRole('button', { name: `Day 2 ${TOMORROW}` });
  await tomorrow.click();
  await page.evaluate(() => window.denyLocation({code: 1, message: 'Permission denied'}));
  await expect(tomorrow).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: '使用目前位置' })).toBeEnabled();
  await expect(page.locator('.wx-location-message[role="alert"]')).toHaveCount(0);
});

test('denied location permission explains recovery and preserves the selected destination', async ({ page }) => {
  await seed(page);
  await routeHko(page);
  await routeModel(page);
  await page.addInitScript(() => {
    window.__weatherLocationRequests = 0;
    navigator.geolocation.getCurrentPosition = (_success, failure) => {
      window.__weatherLocationRequests += 1;
      failure({ code: 1, message: 'Permission denied' });
    };
  });
  const reverseCalls = [];
  await page.route('https://api.bigdatacloud.net/**', (route) => {
    reverseCalls.push(route.request().url());
    return route.fulfill({ json: {} });
  });
  await openWeather(page);
  await expect(page.locator('.wx-temperature')).toHaveText('28°');
  expect(await page.evaluate(() => window.__weatherLocationRequests)).toBe(0);
  await page.getByRole('button', { name: '使用目前位置' }).click();
  await expect(page.getByRole('alert')).toContainText('定位權限已被拒絕');
  await expect(page.getByRole('alert')).toContainText('瀏覽器網站設定');
  await expect(page.locator('#wx-place-heading')).toHaveText('香港');
  await expect(page.locator('.wx-temperature')).toHaveText('28°');
  await expect(page.getByRole('button', { name: '使用目前位置' })).toBeEnabled();
  expect(reverseCalls).toHaveLength(0);
});

for (const viewport of [{ width: 344, height: 844 }, { width: 1280, height: 900 }]) {
  test(`redesigned surfaces fit every theme at ${viewport.width}px`, async ({ page }, info) => {
    test.setTimeout(300_000);
    const assetErrors = new Set();
    page.on('response', response => {
      const type = response.request().resourceType();
      const url = new URL(response.url());
      if (url.origin !== new URL(APP_ORIGIN).origin || !['image', 'media', 'font'].includes(type)) return;
      if (response.status() >= 400 || response.headers()['content-type']?.includes('text/html')) {
        assetErrors.add(url.pathname);
      }
    });
    const fs = require('node:fs');
    const output = info.outputPath('screens');
    fs.mkdirSync(output, { recursive: true });
    await page.setViewportSize(viewport);
    const visualTrip = { ...trip('weather_test', 'Weather Test', [day()]), currencies: ['HKD', 'JPY'] };
    await seed(page, [day()], { trips: [visualTrip], state: { tripCurrency: 'JPY', rate: 20, rateMode: 'fixed' } });
    await routeHko(page);
    await routeModel(page, modelFixture({ hours: Array.from({ length: 24 }, (_, hour) => hour) }));
    await openWeather(page);
    async function openThemePanel() {
      await openTab(page, '設定');
      const toggle = page.locator('[aria-controls="settings-theme-panel"]');
      if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
    }
    await openThemePanel();
    const themes = await page.locator('input[name="app-theme"]:not([value="auto"])').evaluateAll(inputs => inputs.map(input => input.value));
    expect(themes).toHaveLength(27);
    const nav = page.getByLabel('主要分頁');
    async function capture(theme, surface) {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${theme}/${surface} overflow`).toBe(true);
      const dialog = page.getByRole('dialog');
      if (await dialog.count()) {
        const box = await dialog.locator('.modal').boundingBox();
        expect(box.x, `${theme}/${surface} left`).toBeGreaterThanOrEqual(-1);
        expect(box.x + box.width, `${theme}/${surface} right`).toBeLessThanOrEqual(viewport.width + 1);
      }
      await page.screenshot({ path: `${output}/${viewport.width}-${theme}-${surface}.png`, animations: 'disabled' });
      expect([...assetErrors], `${theme}/${surface} local assets`).toEqual([]);
    }
    for (const theme of themes) {
      await openThemePanel();
      await page.locator(`input[name="app-theme"][value="${theme}"]`).check();
      await expect(page.locator('html')).toHaveAttribute('data-app-theme', theme);
      await page.locator('.settings-command').scrollIntoViewIfNeeded();
      await capture(theme, 'settings');
      const aiToggle = page.locator('[aria-controls="settings-ai-models-panel"]');
      if (await aiToggle.getAttribute('aria-expanded') !== 'true') await aiToggle.click();
      await page.locator('.ai-model-field').first().scrollIntoViewIfNeeded();
      await capture(theme, 'ai');
      await nav.getByRole('button', { name: '記帳', exact: true }).click();
      await expect(page.getByRole('button', { name: /貨幣計數機/ })).toBeVisible();
      await capture(theme, 'scan');
      await page.getByRole('button', { name: '匯率 Exchange Rate', exact: true }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await capture(theme, 'rates');
      await page.getByRole('dialog').getByRole('button', { name: '關閉', exact: true }).click();
      await page.getByRole('button', { name: /貨幣計數機/ }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await capture(theme, 'calculator');
      await page.getByRole('dialog').getByRole('button', { name: '關閉', exact: true }).click();
      await page.getByRole('button', { name: '手動', exact: true }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.getByRole('dialog').getByRole('combobox', { name: '貨幣', exact: true }).selectOption('JPY');
      await page.getByRole('tab', { name: '鎖定匯率', exact: true }).click();
      await capture(theme, 'editor');
      await page.getByRole('dialog').getByRole('button', { name: '關閉記帳視窗', exact: true }).click();
      await nav.getByRole('button', { name: '主頁', exact: true }).click();
      await expect(page.locator('.today-verdict')).toBeVisible();
      await page.locator('.washi-today-stats-card').scrollIntoViewIfNeeded();
      await capture(theme, 'home');
      await openTab(page, '天氣');
      await expect(page.locator('.wx-temperature')).toHaveText('28°');
      await expect(page.locator('.wx-hour[aria-pressed="true"]')).toContainText('10:00');
      await capture(theme, 'weather');
    }
  });
}
