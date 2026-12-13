import { SourceError, type JsonFetcher } from "../src/http.js";

export const NOW = new Date("2026-12-13T10:20:00Z");
export const POSITION = { lat: 56.03, lon: 12.63 };

/** A GeoJSON answer shaped like DMI's forecast API: one feature per time step. */
export function edrPayload(lon: number, lat: number, steps: Record<string, unknown>[]): unknown {
  return {
    type: "FeatureCollection",
    features: steps.map((properties) => ({ type: "Feature", geometry: { type: "Point", coordinates: [lon, lat] }, properties })),
  };
}

const at = (hour: number): string => new Date(Date.parse("2026-12-13T09:00:00Z") + hour * 3_600_000).toISOString();

/** Four hours of weather: 09 to 12 UTC. Wind rises, a shower passes between 10 and 11. */
export const WEATHER = edrPayload(12.64, 56.03, [
  { step: at(0), "wind-speed-10m": 6, "wind-dir-10m": 225, "gust-wind-speed-10m": 9, "temperature-2m": 279.15, "pressure-sealevel": 101_250, visibility: 25_000, "total-precipitation": 1.0 },
  { step: at(1), "wind-speed-10m": 8, "wind-dir-10m": 230, "gust-wind-speed-10m": 12, "temperature-2m": 279.65, "pressure-sealevel": 101_100, visibility: 18_000, "total-precipitation": 1.0 },
  { step: at(2), "wind-speed-10m": 11, "wind-dir-10m": 240, "gust-wind-speed-10m": 16, "temperature-2m": 280.15, "pressure-sealevel": 100_900, visibility: 4_000, "total-precipitation": 2.4 },
  { step: at(3), "wind-speed-10m": 9, "wind-dir-10m": 250, "gust-wind-speed-10m": 13, "temperature-2m": 280.15, "pressure-sealevel": 100_800, visibility: 12_000, "total-precipitation": 2.4 },
]);

export const WAVES = edrPayload(12.65, 56.04, [
  { step: at(1), "significant-wave-height": 0.6, "mean-wave-dir": 220, "mean-wave-period": 3.2, "significant-totalswell-height": 0.1 },
  { step: at(2), "significant-wave-height": 1.2, "mean-wave-dir": 230, "mean-wave-period": 3.8, "significant-totalswell-height": 0.1 },
  { step: at(3), "significant-wave-height": 0.9, "mean-wave-dir": 240, "mean-wave-period": 3.5, "significant-totalswell-height": 0.1 },
]);

export const OCEAN = edrPayload(12.63, 56.03, [
  { step: at(1), "sea-mean-deviation": 0.12, "current-u": 0, "current-v": 0.5, "water-temperature": 6.5 },
  { step: "2026-12-13T10:30:00Z", "sea-mean-deviation": 0.99, "current-u": 9, "current-v": 9, "water-temperature": 6.5 },
  { step: at(2), "sea-mean-deviation": 0.25, "current-u": -0.3, "current-v": 0, "water-temperature": 6.4 },
  { step: at(3), "sea-mean-deviation": -0.08, "current-u": 0, "current-v": 0, "water-temperature": 6.4 },
]);

/** What the models return for a position on land: fill values instead of numbers. */
export const NO_SEA = edrPayload(12.63, 56.03, [
  { step: at(1), "significant-wave-height": 9999, "sea-mean-deviation": null },
  { step: at(2), "significant-wave-height": 1e20, "sea-mean-deviation": "NaN" },
]);

export type Routes = Record<string, unknown | ((url: string) => unknown)>;

/** A fetcher that answers from the first route whose key occurs in the URL, and records what was asked. */
export function fakeHttp(routes: Routes): JsonFetcher & { calls: string[] } {
  const calls: string[] = [];
  const fetcher: JsonFetcher = async (url, source) => {
    calls.push(url);
    for (const [fragment, answer] of Object.entries(routes)) {
      if (!url.includes(fragment)) continue;
      const value = typeof answer === "function" ? (answer as (url: string) => unknown)(url) : answer;
      if (value instanceof Error) throw value;
      return value;
    }
    throw new SourceError(source, "svarede HTTP 404", 404);
  };
  return Object.assign(fetcher, { calls });
}

export const rejected = (status = 400): SourceError => new SourceError("DMI prognose", `svarede HTTP ${status}`, status);

const station = (stationId: string, name: string, coordinates: [number, number], extra: Record<string, unknown> = {}) => ({
  type: "Feature",
  geometry: { type: "Point", coordinates },
  properties: { stationId, name, owner: "DMI", status: "Active", parameterId: ["sealev_dvr", "sealev_ln", "tw"], ...extra },
});

export const STATIONS = {
  type: "FeatureCollection",
  features: [
    station("30017", "Hornbæk Havn", [12.4571, 56.0934]),
    station("30336", "Københavns Havn", [12.5984, 55.7046], { parameterId: ["sealev_ln"] }),
    station("30017", "Hornbæk", [12.4571, 56.0934], { validTo: null }),
    station("99999", "Nedlagt", [12.6, 56.0], { status: "Inactive" }),
    station("88888", "Kun temperatur", [12.62, 56.03], { parameterId: ["tw"] }),
    { type: "Feature", geometry: null, properties: { stationId: "77777" } },
  ],
};

const observation = (observed: string, value: number) => ({ type: "Feature", properties: { observed, value, stationId: "30017", parameterId: "sealev_dvr" } });

export const LEVELS = {
  type: "FeatureCollection",
  features: [
    observation("2026-12-13T10:00:00Z", 12),
    observation("2026-12-12T22:00:00Z", -8),
    observation("2026-12-13T07:10:00Z", 5),
    observation("2026-12-13T03:00:00Z", 21),
    { type: "Feature", properties: { observed: "2026-12-13T09:00:00Z", value: null } },
  ],
};

export const MESSAGE = {
  id: "0f1e2d3c",
  shortId: "NW-061-26",
  mainType: "NW",
  type: "LOCAL_WARNING",
  publishDateFrom: "2026-12-10T08:30:00.000+0000",
  areas: [{ descs: [{ lang: "da", name: "Sundet" }], parent: { descs: [{ lang: "da", name: "Danmark" }] } }],
  descs: [{ lang: "en", title: "Light unlit" }, { lang: "da", title: "Sundet. Helsingør. Fyr slukket" }],
  parts: [
    {
      type: "DETAILS",
      descs: [{ lang: "da", subject: "Fyr slukket", details: "<p>Fyret p&aring; molen er slukket.<br>Position 56&deg; 02,0'N</p><p>Vis agtp&aring;givenhed &amp; hold afstand.</p>" }],
      geometry: { type: "FeatureCollection", features: [{ type: "Feature", geometry: { type: "Point", coordinates: [12.62, 56.04] } }] },
    },
  ],
};

export const CABLE = {
  shortId: "NM-775-26",
  mainType: "NM",
  type: "TEMPORARY_NOTICE",
  publishDateFrom: 1765350000000,
  descs: [{ lang: "da", title: "Kabelarbejde" }],
  parts: [{ descs: [{ lang: "da", details: "Arbejde langs kabeltracé." }], geometry: { type: "LineString", coordinates: [[12.0, 56.1], [13.2, 56.1]] } }],
};

export const AREA = { ...CABLE, shortId: "NM-776-26", parts: [{ descs: [{ lang: "da", details: "Skydeøvelse." }], geometry: { type: "Polygon", coordinates: [[[12.5, 55.9], [12.8, 55.9], [12.8, 56.2], [12.5, 56.2], [12.5, 55.9]]] } }] };
export const GENERAL = { id: "abc", mainType: "NM", descs: [{ lang: "da", title: "Rettelser til søkort" }], parts: [] };
export const FAR = { ...CABLE, shortId: "NM-001-26", parts: [{ descs: [{ lang: "da", details: "Langt væk." }], geometry: { type: "Point", coordinates: [8.4, 55.5] } }] };

/** A whole model run starting at `startMs`: steady south-westerly that freshens for a few hours. */
export function syntheticRun(startMs: number, hours = 66): { weather: unknown; waves: unknown; ocean: unknown } {
  const steps = Array.from({ length: hours }, (_, i) => ({ i, step: new Date(startMs + i * 3_600_000).toISOString() }));
  const rough = (i: number): boolean => i >= 10 && i < 16;
  return {
    weather: edrPayload(12.64, 56.03, steps.map(({ i, step }) => ({ step, "wind-speed-10m": rough(i) ? 13 : 6, "wind-dir-10m": 225, "gust-wind-speed-10m": rough(i) ? 18 : 9, "temperature-2m": 279.15, "pressure-sealevel": 101_300, visibility: 20_000, "total-precipitation": i * 0.1 }))),
    waves: edrPayload(12.65, 56.04, steps.map(({ i, step }) => ({ step, "significant-wave-height": rough(i) ? 1.4 : 0.5, "mean-wave-dir": 220, "mean-wave-period": 3, "significant-totalswell-height": 0.1 }))),
    ocean: edrPayload(12.63, 56.03, steps.map(({ i, step }) => ({ step, "sea-mean-deviation": 0.1 + 0.01 * (i % 12), "current-u": 0, "current-v": 0.4, "water-temperature": 6.5 }))),
  };
}
