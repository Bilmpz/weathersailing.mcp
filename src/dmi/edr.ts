import { haversineKm } from "../geo.js";
import { MINUTE, SourceError, isObject, type JsonFetcher } from "../http.js";
import { inRange } from "../units.js";

/** DMI's forecast API (HARMONIE weather, WAM waves, DKSS sea level and currents). Open data, no key. */
export const EDR_BASE = "https://opendataapi.dmi.dk/v1/forecastedr/collections";
const SOURCE = "DMI prognose";
const FORECAST_TTL = 10 * MINUTE;
const REJECTED = [400, 404, 422];

export interface Step {
  /** ISO 8601 time the values are valid for. */
  time: string;
  values: Record<string, number | null>;
}

export interface Series {
  collection: string;
  /** The model grid point the values belong to. */
  lat: number;
  lon: number;
  /** Distance from the requested position to that grid point. */
  offsetKm: number;
  steps: Step[];
}

/** Parameter names each collection has accepted, so a rejected name is only tried once per run. */
const accepted = new Map<string, string[]>();

/**
 * URL for a position query. No time filter is sent: the answer is the whole latest model run for one
 * grid point, which is small, and the same URL can then be reused from memory by every tool.
 */
export function positionUrl(collection: string, lat: number, lon: number, parameters: string[]): string {
  const query = [
    `coords=${encodeURIComponent(`POINT(${lon.toFixed(4)} ${lat.toFixed(4)})`)}`,
    "crs=crs84",
    `parameter-name=${parameters.join(",")}`,
    "f=GeoJSON",
  ];
  return `${EDR_BASE}/${collection}/position?${query.join("&")}`;
}

/** Reads a GeoJSON position answer: one feature per time step, parameter values as properties. */
export function parseSeries(collection: string, lat: number, lon: number, payload: unknown): Series {
  const features = isObject(payload) && Array.isArray(payload.features) ? payload.features : null;
  if (!features) throw new SourceError(SOURCE, `uventet svar fra ${collection}`);

  let gridLat = lat;
  let gridLon = lon;
  const steps: Step[] = [];
  for (const feature of features) {
    if (!isObject(feature) || !isObject(feature.properties)) continue;
    const { step, ...rest } = feature.properties;
    const time = typeof step === "string" ? new Date(step) : null;
    if (!time || Number.isNaN(time.getTime())) continue;

    const coordinates = isObject(feature.geometry) ? feature.geometry.coordinates : null;
    if (Array.isArray(coordinates) && typeof coordinates[0] === "number" && typeof coordinates[1] === "number") {
      gridLon = coordinates[0];
      gridLat = coordinates[1];
    }
    const values: Record<string, number | null> = {};
    for (const [name, value] of Object.entries(rest)) {
      values[name] = typeof value === "number" && Number.isFinite(value) ? value : null;
    }
    steps.push({ time: time.toISOString(), values });
  }
  steps.sort((a, b) => a.time.localeCompare(b.time));
  return { collection, lat: gridLat, lon: gridLon, offsetKm: haversineKm(lat, lon, gridLat, gridLon), steps };
}

function merge(parts: Series[]): Series {
  const first = parts[0];
  if (!first) throw new SourceError(SOURCE, "intet svar at flette");
  const byTime = new Map<string, Step>();
  for (const part of parts) {
    for (const step of part.steps) {
      const existing = byTime.get(step.time);
      if (existing) Object.assign(existing.values, step.values);
      else byTime.set(step.time, { time: step.time, values: { ...step.values } });
    }
  }
  return { ...first, steps: [...byTime.values()].sort((a, b) => a.time.localeCompare(b.time)) };
}

const isRejection = (error: unknown): error is SourceError =>
  error instanceof SourceError && error.status !== undefined && REJECTED.includes(error.status);

/**
 * Forecast for one position from one collection. If DMI rejects the request, the parameters are
 * tried one by one, so a renamed or removed parameter costs that value and not the whole answer.
 */
export async function positionQuery(
  collection: string,
  lat: number,
  lon: number,
  parameters: string[],
  http: JsonFetcher,
): Promise<Series> {
  const wanted = accepted.get(collection)?.filter((name) => parameters.includes(name)) ?? parameters;
  const ask = async (names: string[]): Promise<Series> =>
    parseSeries(collection, lat, lon, await http(positionUrl(collection, lat, lon, names), SOURCE, FORECAST_TTL));

  try {
    return await ask(wanted);
  } catch (error) {
    if (!isRejection(error) || wanted.length < 2) throw error;
    const parts: Series[] = [];
    const good: string[] = [];
    for (const name of wanted) {
      try {
        parts.push(await ask([name]));
        good.push(name);
      } catch (inner) {
        if (!isRejection(inner)) throw inner;
      }
    }
    if (parts.length === 0) throw error;
    accepted.set(collection, good);
    return merge(parts);
  }
}

export interface Usable {
  series: Series | null;
  /** Why earlier collections in the list were passed over. */
  notes: string[];
}

export interface Candidate {
  collection: string;
  /** How far out to look for open water when the grid point nearest the position is on land. */
  searchKm: number;
}

const KM_PER_DEGREE_LAT = 111.195;

/** Four positions `km` north, east, south and west of a point. */
export function ringAround(lat: number, lon: number, km: number): { lat: number; lon: number }[] {
  const dLat = km / KM_PER_DEGREE_LAT;
  const dLon = km / (KM_PER_DEGREE_LAT * Math.cos((lat * Math.PI) / 180));
  return [
    { lat: lat + dLat, lon },
    { lat, lon: lon + dLon },
    { lat: lat - dLat, lon },
    { lat, lon: lon - dLon },
  ];
}

/**
 * Finds sea-model values for a position. The candidates are tried in order (finest grid first).
 * A harbour or beach often maps to a grid point on land, where the models only hold fill values;
 * then the four points `searchKm` away are asked, and the closest one at sea is used. The answer
 * says how far its grid point is from the position that was asked for.
 */
export async function firstUsable(
  candidates: Candidate[],
  lat: number,
  lon: number,
  parameters: string[],
  mustHave: { name: string; min: number; max: number },
  maxOffsetKm: number,
  http: JsonFetcher,
): Promise<Usable> {
  const notes: string[] = [];
  const atSea = (series: Series): boolean => series.steps.some((step) => inRange(step.values[mustHave.name], mustHave.min, mustHave.max) !== null);
  const fromAskedPosition = (series: Series): Series => ({ ...series, offsetKm: haversineKm(lat, lon, series.lat, series.lon) });

  for (const { collection, searchKm } of candidates) {
    try {
      const exact = fromAskedPosition(await positionQuery(collection, lat, lon, parameters, http));
      if (atSea(exact)) {
        if (exact.offsetKm <= maxOffsetKm) return { series: exact, notes };
        notes.push(`${collection}: nærmeste modelpunkt ligger ${Math.round(exact.offsetKm)} km væk`);
        continue;
      }
      const around = await Promise.allSettled(ringAround(lat, lon, searchKm).map((point) => positionQuery(collection, point.lat, point.lon, parameters, http)));
      const nearest = around
        .flatMap((result) => (result.status === "fulfilled" ? [fromAskedPosition(result.value)] : []))
        .filter((series) => atSea(series) && series.offsetKm <= maxOffsetKm)
        .sort((a, b) => a.offsetKm - b.offsetKm)[0];
      if (nearest) return { series: nearest, notes };
      notes.push(`${collection}: ingen værdier inden for ${searchKm} km`);
    } catch (error) {
      notes.push(error instanceof Error ? `${collection}: ${error.message}` : `${collection}: fejl`);
    }
  }
  return { series: null, notes };
}

/** Clears the remembered parameter names. Only used by tests. */
export function resetAcceptedParameters(): void {
  accepted.clear();
}
