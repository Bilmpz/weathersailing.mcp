import { haversineKm } from "../geo.js";
import { HOUR, MINUTE, SourceError, isObject, type JsonFetcher } from "../http.js";

/** DMI's tide-gauge observations (DMI's and the Coastal Authority's stations). Open data, no key. */
export const OCEAN_BASE = "https://opendataapi.dmi.dk/v2/oceanObs/collections";
const SOURCE = "DMI vandstand";

/** Sea-level series in order of preference, with the reference level each is measured against. */
export const SEA_LEVEL_PARAMETERS: Record<string, string> = {
  sealev_dvr: "DVR90",
  sealev_ln: "lokalt nul",
  sea_reg: "målerens nulpunkt",
};

export interface Station {
  id: string;
  name: string;
  owner: string | null;
  lat: number;
  lon: number;
  parameters: string[];
}

export interface Observation {
  time: string;
  value: number;
}

function features(payload: unknown, what: string): Record<string, unknown>[] {
  if (!isObject(payload) || !Array.isArray(payload.features)) throw new SourceError(SOURCE, `uventet svar (${what})`);
  return payload.features.filter(isObject);
}

/** Reads the station list. A station appears once per period it has existed in; the last entry wins. */
export function parseStations(payload: unknown): Station[] {
  const byId = new Map<string, Station>();
  for (const feature of features(payload, "stationer")) {
    const properties = isObject(feature.properties) ? feature.properties : {};
    const coordinates = isObject(feature.geometry) ? feature.geometry.coordinates : null;
    const id = typeof properties.stationId === "string" || typeof properties.stationId === "number" ? String(properties.stationId) : null;
    if (!id || !Array.isArray(coordinates) || typeof coordinates[0] !== "number" || typeof coordinates[1] !== "number") continue;
    if (typeof properties.status === "string" && properties.status.toLowerCase() !== "active") continue;
    byId.set(id, {
      id,
      name: typeof properties.name === "string" ? properties.name : id,
      owner: typeof properties.owner === "string" ? properties.owner : null,
      lon: coordinates[0],
      lat: coordinates[1],
      parameters: Array.isArray(properties.parameterId) ? properties.parameterId.filter((p): p is string => typeof p === "string") : [],
    });
  }
  return [...byId.values()];
}

export async function listStations(http: JsonFetcher): Promise<Station[]> {
  return parseStations(await http(`${OCEAN_BASE}/station/items?status=Active&limit=1000`, SOURCE, 24 * HOUR));
}

/** Which sea-level series to ask a station for. Stations that do not list their parameters get the standard one. */
export function seaLevelParameter(station: Station): string | null {
  const names = Object.keys(SEA_LEVEL_PARAMETERS);
  if (station.parameters.length === 0) return names[0] ?? null;
  return names.find((name) => station.parameters.includes(name)) ?? null;
}

export function nearestStations(stations: Station[], lat: number, lon: number, count: number): Array<Station & { distanceKm: number }> {
  return stations
    .filter((station) => seaLevelParameter(station) !== null)
    .map((station) => ({ ...station, distanceKm: haversineKm(lat, lon, station.lat, station.lon) }))
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, count);
}

export function parseObservations(payload: unknown): Observation[] {
  const observations: Observation[] = [];
  for (const feature of features(payload, "observationer")) {
    const properties = isObject(feature.properties) ? feature.properties : {};
    const time = typeof properties.observed === "string" ? new Date(properties.observed) : null;
    if (!time || Number.isNaN(time.getTime()) || typeof properties.value !== "number" || !Number.isFinite(properties.value)) continue;
    observations.push({ time: time.toISOString(), value: properties.value });
  }
  return observations.sort((a, b) => a.time.localeCompare(b.time));
}

/** The last 24 hours of one series from one station, oldest first. */
export async function latestDay(stationId: string, parameterId: string, http: JsonFetcher): Promise<Observation[]> {
  const url = `${OCEAN_BASE}/observation/items?stationId=${encodeURIComponent(stationId)}&parameterId=${parameterId}&period=latest-day&limit=1000`;
  return parseObservations(await http(url, SOURCE, 5 * MINUTE));
}

export interface StationReading {
  station: Station & { distanceKm: number };
  /** Reference level of the values, e.g. "DVR90". */
  reference: string;
  latest: Observation | null;
  /** Change in cm over roughly the last three hours; null if there is no reading that far back. */
  change3hCm: number | null;
  min24h: Observation | null;
  max24h: Observation | null;
  waterTempC: number | null;
  error: string | null;
}

export function summarise(observations: Observation[]): Pick<StationReading, "latest" | "change3hCm" | "min24h" | "max24h"> {
  const latest = observations[observations.length - 1] ?? null;
  if (!latest) return { latest: null, change3hCm: null, min24h: null, max24h: null };
  const target = Date.parse(latest.time) - 3 * HOUR;
  const earlier = observations.filter((o) => Math.abs(Date.parse(o.time) - target) <= 30 * MINUTE).sort(
    (a, b) => Math.abs(Date.parse(a.time) - target) - Math.abs(Date.parse(b.time) - target),
  )[0];
  return {
    latest,
    change3hCm: earlier ? latest.value - earlier.value : null,
    min24h: observations.reduce((low, o) => (o.value < low.value ? o : low), latest),
    max24h: observations.reduce((high, o) => (o.value > high.value ? o : high), latest),
  };
}

/** Measured sea level at the tide gauges nearest to a position. */
export async function readingsNear(lat: number, lon: number, count: number, http: JsonFetcher): Promise<StationReading[]> {
  const stations = nearestStations(await listStations(http), lat, lon, count);
  return Promise.all(
    stations.map(async (station): Promise<StationReading> => {
      const parameter = seaLevelParameter(station) ?? "sealev_dvr";
      const reference = SEA_LEVEL_PARAMETERS[parameter] ?? parameter;
      try {
        const [levels, temperatures] = await Promise.all([
          latestDay(station.id, parameter, http),
          station.parameters.includes("tw") ? latestDay(station.id, "tw", http).catch(() => []) : Promise.resolve([]),
        ]);
        return { station, reference, ...summarise(levels), waterTempC: temperatures[temperatures.length - 1]?.value ?? null, error: null };
      } catch (error) {
        return { station, reference, latest: null, change3hCm: null, min24h: null, max24h: null, waterTempC: null, error: error instanceof Error ? error.message : String(error) };
      }
    }),
  );
}
