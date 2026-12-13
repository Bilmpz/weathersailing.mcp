import { firstUsable, positionQuery, type Series } from "./dmi/edr.js";
import { bearingTowards } from "./geo.js";
import { HOUR, type JsonFetcher } from "./http.js";
import { inRange, msToKnots } from "./units.js";

const WEATHER_COLLECTION = "harmonie_dini_sf";
const WEATHER_PARAMETERS = [
  "wind-speed-10m",
  "wind-dir-10m",
  "gust-wind-speed-10m",
  "temperature-2m",
  "pressure-sealevel",
  "visibility",
  "total-precipitation",
];
/** Finest grid first; `searchKm` is a few grid cells of that model. */
const WAVE_COLLECTIONS = [
  { collection: "wam_dw", searchKm: 2.5 },
  { collection: "wam_nsb", searchKm: 6 },
];
const WAVE_PARAMETERS = ["significant-wave-height", "mean-wave-dir", "mean-wave-period", "significant-totalswell-height"];
const OCEAN_COLLECTIONS = [
  { collection: "dkss_idw", searchKm: 2.5 },
  { collection: "dkss_nsbs", searchKm: 6 },
];
const OCEAN_PARAMETERS = ["sea-mean-deviation", "current-u", "current-v", "water-temperature"];
/** A sea-model grid point further away than this says little about the requested position. */
const MAX_SEA_OFFSET_KM = 15;

export const MAX_HOURS = 60;

export interface HourRow {
  /** ISO 8601, on the hour. */
  time: string;
  windMs: number | null;
  /** Direction the wind blows from. */
  windDir: number | null;
  gustMs: number | null;
  tempC: number | null;
  pressureHpa: number | null;
  visibilityM: number | null;
  /** Precipitation during the hour up to `time`. */
  precipMm: number | null;
  waveM: number | null;
  /** Direction the waves come from. */
  waveDir: number | null;
  wavePeriodS: number | null;
  swellM: number | null;
  currentKn: number | null;
  /** Direction the current runs towards. */
  currentDir: number | null;
  /** Sea level relative to mean sea level, from the storm-surge model. */
  seaLevelCm: number | null;
  waterTempC: number | null;
}

export interface SourceInfo {
  collection: string;
  offsetKm: number;
}

export interface MarineForecast {
  lat: number;
  lon: number;
  rows: HourRow[];
  sources: { weather: SourceInfo | null; waves: SourceInfo | null; ocean: SourceInfo | null };
  /** Things the reader should know, e.g. a source that could not be reached. */
  notes: string[];
}

const hourKey = (iso: string): string | null => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) || date.getUTCMinutes() !== 0 ? null : date.toISOString().slice(0, 13);
};

function byHour(series: Series | null): Map<string, Record<string, number | null>> {
  const map = new Map<string, Record<string, number | null>>();
  for (const step of series?.steps ?? []) {
    const key = hourKey(step.time);
    if (key) map.set(key, step.values);
  }
  return map;
}

const kelvinToC = (value: number | null | undefined): number | null => {
  const kelvin = inRange(value, 180, 340);
  return kelvin === null ? inRange(value, -60, 60) : kelvin - 273.15;
};

/**
 * Hourly precipitation. DMI reports a total that grows through the model run, so the amount for an
 * hour is the difference from the hour before. Should the series ever not be a running total
 * (it goes down somewhere), each value is taken as that hour's amount instead.
 */
export function hourlyPrecipitation(series: Series | null): Map<string, number> {
  const totals: { key: string; total: number | null }[] = [];
  for (const step of series?.steps ?? []) {
    const key = hourKey(step.time);
    if (key) totals.push({ key, total: inRange(step.values["total-precipitation"], 0, 5000) });
  }
  const known = totals.map((entry) => entry.total).filter((total): total is number => total !== null);
  const accumulating = known.every((total, i) => i === 0 || total >= (known[i - 1] ?? 0) - 0.05);

  const result = new Map<string, number>();
  let previous: number | null = null;
  for (const { key, total } of totals) {
    if (total !== null) {
      if (!accumulating) result.set(key, total);
      else if (previous !== null) result.set(key, Math.max(0, total - previous));
    }
    previous = total;
  }
  return result;
}

const info = (series: Series | null): SourceInfo | null => (series ? { collection: series.collection, offsetKm: series.offsetKm } : null);

/** Hour-by-hour wind, waves, current and sea level for one position, from DMI's models. */
export async function marineForecast(lat: number, lon: number, hours: number, http: JsonFetcher, now: Date = new Date()): Promise<MarineForecast> {
  const span = Math.min(MAX_HOURS, Math.max(1, Math.round(hours)));
  const notes: string[] = [];

  const [weatherResult, waves, ocean] = await Promise.all([
    positionQuery(WEATHER_COLLECTION, lat, lon, WEATHER_PARAMETERS, http).then(
      (series) => ({ series, error: null }),
      (error: unknown) => ({ series: null, error }),
    ),
    firstUsable(WAVE_COLLECTIONS, lat, lon, WAVE_PARAMETERS, { name: "significant-wave-height", min: 0, max: 30 }, MAX_SEA_OFFSET_KM, http),
    firstUsable(OCEAN_COLLECTIONS, lat, lon, OCEAN_PARAMETERS, { name: "sea-mean-deviation", min: -5, max: 6 }, MAX_SEA_OFFSET_KM, http),
  ]);
  const weather = weatherResult.series;

  if (!weather) notes.push(`Vinddata mangler: ${weatherResult.error instanceof Error ? weatherResult.error.message : "ukendt fejl"}`);
  if (!waves.series) notes.push(`Bølgedata mangler (${waves.notes.join("; ") || "ingen dækning"}).`);
  if (!ocean.series) notes.push(`Strøm og vandstand mangler (${ocean.notes.join("; ") || "ingen dækning"}).`);
  if (!weather && !waves.series && !ocean.series) throw new Error(`Ingen af DMI's prognoser kunne hentes. ${notes.join(" ")}`);

  const weatherByHour = byHour(weather);
  const wavesByHour = byHour(waves.series);
  const oceanByHour = byHour(ocean.series);
  const precipitation = hourlyPrecipitation(weather);

  const start = Math.floor(now.getTime() / HOUR) * HOUR;
  const rows: HourRow[] = [];
  for (let i = 0; i <= span; i++) {
    const time = new Date(start + i * HOUR).toISOString();
    const key = time.slice(0, 13);
    const w = weatherByHour.get(key);
    const s = wavesByHour.get(key);
    const o = oceanByHour.get(key);
    if (!w && !s && !o) continue;

    const u = inRange(o?.["current-u"], -5, 5);
    const v = inRange(o?.["current-v"], -5, 5);
    const pressure = inRange(w?.["pressure-sealevel"], 85_000, 110_000);
    const seaLevel = inRange(o?.["sea-mean-deviation"], -5, 6);
    rows.push({
      time,
      windMs: inRange(w?.["wind-speed-10m"], 0, 90),
      windDir: inRange(w?.["wind-dir-10m"], 0, 360),
      gustMs: inRange(w?.["gust-wind-speed-10m"], 0, 120),
      tempC: kelvinToC(w?.["temperature-2m"]),
      pressureHpa: pressure === null ? inRange(w?.["pressure-sealevel"], 850, 1100) : pressure / 100,
      visibilityM: inRange(w?.visibility, 0, 200_000),
      precipMm: precipitation.get(key) ?? null,
      waveM: inRange(s?.["significant-wave-height"], 0, 30),
      waveDir: inRange(s?.["mean-wave-dir"], 0, 360),
      wavePeriodS: inRange(s?.["mean-wave-period"], 0, 40),
      swellM: inRange(s?.["significant-totalswell-height"], 0, 30),
      currentKn: u !== null && v !== null ? msToKnots(Math.hypot(u, v)) : null,
      currentDir: u !== null && v !== null && Math.hypot(u, v) > 0.01 ? bearingTowards(u, v) : null,
      seaLevelCm: seaLevel === null ? null : seaLevel * 100,
      waterTempC: kelvinToC(o?.["water-temperature"]),
    });
  }
  if (rows.length === 0) notes.push("Prognoserne dækker ikke det ønskede tidsrum.");
  return { lat, lon, rows, sources: { weather: info(weather), waves: info(waves.series), ocean: info(ocean.series) }, notes };
}

export interface Limits {
  maxWindMs: number;
  maxGustMs: number;
  maxWaveM: number;
  minVisibilityM: number;
}

/** Cautious defaults for a small keelboat or motorboat on a day trip. */
export const DEFAULT_LIMITS: Limits = { maxWindMs: 10, maxGustMs: 14, maxWaveM: 1, minVisibilityM: 2000 };

export interface Assessed {
  row: HourRow;
  ok: boolean;
  /** Why the hour is outside the limits. Empty when `ok`. */
  reasons: string[];
}

/** Checks each hour against the limits. An hour without wind data never counts as fine. */
export function assess(rows: HourRow[], limits: Limits): Assessed[] {
  return rows.map((row) => {
    const reasons: string[] = [];
    if (row.windMs === null) reasons.push("vind ukendt");
    else if (row.windMs > limits.maxWindMs) reasons.push("vind");
    if (row.gustMs !== null && row.gustMs > limits.maxGustMs) reasons.push("vindstød");
    if (row.waveM !== null && row.waveM > limits.maxWaveM) reasons.push("bølger");
    if (row.visibilityM !== null && row.visibilityM < limits.minVisibilityM) reasons.push("sigt");
    return { row, ok: reasons.length === 0, reasons };
  });
}

export interface Window {
  from: string;
  to: string;
  hours: number;
  maxWindMs: number | null;
  maxGustMs: number | null;
  maxWaveM: number | null;
}

const maxOf = (values: (number | null)[]): number | null => {
  const present = values.filter((value): value is number => value !== null);
  return present.length > 0 ? Math.max(...present) : null;
};

/** Unbroken stretches where every hour is inside the limits, at least `minHours` long. */
export function findWindows(assessed: Assessed[], minHours: number): Window[] {
  const windows: Window[] = [];
  let run: HourRow[] = [];
  const close = (): void => {
    const first = run[0];
    const last = run[run.length - 1];
    if (first && last && run.length - 1 >= minHours) {
      windows.push({
        from: first.time,
        to: last.time,
        hours: run.length - 1,
        maxWindMs: maxOf(run.map((r) => r.windMs)),
        maxGustMs: maxOf(run.map((r) => r.gustMs)),
        maxWaveM: maxOf(run.map((r) => r.waveM)),
      });
    }
    run = [];
  };
  for (const hour of assessed) {
    const previous = run[run.length - 1];
    const adjacent = previous !== undefined && Date.parse(hour.row.time) - Date.parse(previous.time) === HOUR;
    if (!hour.ok || (previous !== undefined && !adjacent)) close();
    if (hour.ok) run.push(hour.row);
  }
  close();
  return windows;
}
