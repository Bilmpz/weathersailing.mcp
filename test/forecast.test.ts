import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { firstUsable, parseSeries, positionQuery, positionUrl, resetAcceptedParameters, ringAround } from "../src/dmi/edr.js";
import { DEFAULT_LIMITS, assess, findWindows, hourlyPrecipitation, marineForecast } from "../src/forecast.js";
import { NOW, NO_SEA, OCEAN, POSITION, WAVES, WEATHER, edrPayload, fakeHttp, rejected } from "./fixtures.js";

const { lat, lon } = POSITION;
const close = (actual: number | null | undefined, expected: number, tolerance = 0.01): void => {
  assert.ok(typeof actual === "number" && Math.abs(actual - expected) <= tolerance, `${actual} is not ${expected}`);
};

beforeEach(resetAcceptedParameters);

test("builds a position query for the latest run", () => {
  assert.equal(
    positionUrl("wam_dw", 56.1159, 12.6026, ["significant-wave-height", "mean-wave-dir"]),
    "https://opendataapi.dmi.dk/v1/forecastedr/collections/wam_dw/position?coords=POINT(12.6026%2056.1159)&crs=crs84&parameter-name=significant-wave-height,mean-wave-dir&f=GeoJSON",
  );
});

test("reads time steps, sorts them and measures the distance to the grid point", () => {
  const payload = edrPayload(12.63, 56.12, [
    { step: "2026-12-13T11:00:00.000Z", a: 2, b: null },
    { step: "2026-12-13T10:00:00Z", a: 1, b: "NaN" },
    { step: "ikke en tid", a: 3 },
  ]);
  const series = parseSeries("x", lat, lon, payload);
  assert.deepEqual(series.steps, [
    { time: "2026-12-13T10:00:00.000Z", values: { a: 1, b: null } },
    { time: "2026-12-13T11:00:00.000Z", values: { a: 2, b: null } },
  ]);
  close(series.offsetKm, 10, 0.1);
  assert.throws(() => parseSeries("x", lat, lon, { message: "fejl" }));
});

test("asks for parameters one by one when DMI rejects the request, and remembers which worked", async () => {
  const http = fakeHttp({
    "parameter-name=a,b,c": rejected(400),
    "parameter-name=b&": rejected(400),
    "parameter-name=a&": edrPayload(lon, lat, [{ step: "2026-12-13T10:00:00Z", a: 1 }]),
    "parameter-name=c&": edrPayload(lon, lat, [{ step: "2026-12-13T10:00:00Z", c: 3 }]),
    "parameter-name=a,c": edrPayload(lon, lat, [{ step: "2026-12-13T10:00:00Z", a: 1, c: 3 }]),
  });
  const series = await positionQuery("x", lat, lon, ["a", "b", "c"], http);
  assert.deepEqual(series.steps[0]?.values, { a: 1, c: 3 });
  assert.equal(http.calls.length, 4);

  await positionQuery("x", lat, lon, ["a", "b", "c"], http);
  assert.match(http.calls[4] ?? "", /parameter-name=a,c&/);

  await assert.rejects(positionQuery("y", lat, lon, ["a", "b"], fakeHttp({ "parameter-name": rejected(404) })), /404/);
  await assert.rejects(positionQuery("z", lat, lon, ["a", "b"], fakeHttp({ "parameter-name": rejected(503) })), /503/);
});

const WAVE = { name: "significant-wave-height", min: 0, max: 30 };
const models = (...names: string[]) => names.map((collection) => ({ collection, searchKm: 3 }));

test("falls back to a coarser model when the fine one has no sea near the position", async () => {
  const outside = edrPayload(11.0, 56.03, [{ step: "2026-12-13T10:00:00Z", "significant-wave-height": 1 }]);
  const http = fakeHttp({ "/fine/": NO_SEA, "/outside/": outside, "/coarse/": WAVES });
  const usable = await firstUsable(models("fine", "outside", "broken", "coarse"), lat, lon, ["significant-wave-height"], WAVE, 15, http);
  assert.equal(usable.series?.collection, "coarse");
  assert.deepEqual(usable.notes.map((note) => note.replace(/: .*/, "")), ["fine", "outside", "broken"]);
  assert.match(usable.notes[0] ?? "", /ingen værdier inden for 3 km/);
  assert.match(usable.notes[1] ?? "", /nærmeste modelpunkt ligger 101 km væk/);
  assert.equal(http.calls.filter((url) => url.includes("/fine/")).length, 5, "the position itself and four points around it");
  assert.equal(http.calls.filter((url) => url.includes("/outside/")).length, 1, "outside the model area there is no point in looking around");

  assert.equal((await firstUsable(models("fine"), lat, lon, ["significant-wave-height"], WAVE, 15, http)).series, null);
});

test("looks a little way out to sea when the position itself is on land in the model", async () => {
  // A harbour: the grid point at the position is land, the one about 3 km to the east is water.
  const east = edrPayload(12.678, 56.03, [{ step: "2026-12-13T10:00:00Z", "significant-wave-height": 0.7 }]);
  const http = fakeHttp({ "/fine/": (url: string) => (url.includes("POINT(12.67") ? east : NO_SEA) });
  const usable = await firstUsable(models("fine", "coarse"), lat, lon, ["significant-wave-height"], WAVE, 15, http);
  assert.equal(usable.series?.collection, "fine");
  assert.equal(usable.series?.steps[0]?.values["significant-wave-height"], 0.7);
  close(usable.series?.offsetKm, 3, 0.1);
  assert.deepEqual(usable.notes, []);
  assert.deepEqual(ringAround(56, 12, 111.195).map((p) => [Number(p.lat.toFixed(2)), Number(p.lon.toFixed(2))]), [[57, 12], [56, 13.79], [55, 12], [56, 10.21]]);
});

test("merges wind, waves and sea into hourly rows with sailor's units", async () => {
  const http = fakeHttp({ "/harmonie_dini_sf/": WEATHER, "/wam_dw/": WAVES, "/dkss_idw/": OCEAN });
  const forecast = await marineForecast(lat, lon, 2, http, NOW);

  assert.deepEqual(forecast.rows.map((row) => row.time), ["2026-12-13T10:00:00.000Z", "2026-12-13T11:00:00.000Z", "2026-12-13T12:00:00.000Z"]);
  assert.deepEqual(forecast.notes, []);
  assert.equal(forecast.sources.waves?.collection, "wam_dw");

  const [ten, eleven, twelve] = forecast.rows;
  assert.equal(ten?.windMs, 8);
  assert.equal(ten?.windDir, 230);
  close(ten?.tempC ?? null, 6.5);
  close(ten?.pressureHpa ?? null, 1011);
  assert.equal(ten?.precipMm, 0);
  close(eleven?.precipMm ?? null, 1.4);
  assert.equal(ten?.waveM, 0.6);
  close(ten?.seaLevelCm ?? null, 12);
  close(ten?.currentKn ?? null, 0.97);
  assert.equal(ten?.currentDir, 0);
  assert.equal(eleven?.currentDir, 270);
  assert.equal(twelve?.currentKn, 0);
  assert.equal(twelve?.currentDir, null);
  close(twelve?.seaLevelCm ?? null, -8);
  assert.equal(ten?.waterTempC, 6.5);
});

test("keeps going when waves and sea are missing, and says so", async () => {
  const http = fakeHttp({ "/harmonie_dini_sf/": WEATHER, "/wam_": NO_SEA, "/dkss_": rejected(503) });
  const forecast = await marineForecast(lat, lon, 2, http, NOW);
  assert.equal(forecast.rows.length, 3);
  assert.equal(forecast.rows[0]?.waveM, null);
  assert.equal(forecast.sources.waves, null);
  assert.equal(forecast.notes.length, 2);
  assert.match(forecast.notes[0] ?? "", /Bølgedata mangler/);

  await assert.rejects(marineForecast(lat, lon, 2, fakeHttp({}), NOW), /Ingen af DMI's prognoser/);
});

test("reads precipitation as a running total, or as hourly amounts if it is not one", () => {
  const series = (totals: number[]) =>
    parseSeries("x", lat, lon, edrPayload(lon, lat, totals.map((total, i) => ({ step: new Date(Date.UTC(2026, 11, 13, 9 + i)).toISOString(), "total-precipitation": total }))));
  assert.deepEqual([...hourlyPrecipitation(series([1, 1, 2.5, 2.5])).values()].map((v) => Number(v.toFixed(2))), [0, 1.5, 0]);
  assert.deepEqual([...hourlyPrecipitation(series([0, 0.4, 1.2, 0.1])).values()], [0, 0.4, 1.2, 0.1]);
});

test("finds the stretches inside the limits and names what breaks them", async () => {
  const http = fakeHttp({ "/harmonie_dini_sf/": WEATHER, "/wam_dw/": WAVES, "/dkss_idw/": OCEAN });
  const forecast = await marineForecast(lat, lon, 2, http, NOW);
  const assessed = assess(forecast.rows, DEFAULT_LIMITS);
  assert.deepEqual(assessed.map((hour) => hour.reasons), [[], ["vind", "vindstød", "bølger"], []]);
  assert.deepEqual(findWindows(assessed, 1), []);

  const relaxed = assess(forecast.rows, { maxWindMs: 12, maxGustMs: 20, maxWaveM: 1.5, minVisibilityM: 500 });
  const windows = findWindows(relaxed, 2);
  assert.equal(windows.length, 1);
  assert.deepEqual(
    { from: windows[0]?.from, to: windows[0]?.to, hours: windows[0]?.hours, maxWindMs: windows[0]?.maxWindMs, maxWaveM: windows[0]?.maxWaveM },
    { from: "2026-12-13T10:00:00.000Z", to: "2026-12-13T12:00:00.000Z", hours: 2, maxWindMs: 11, maxWaveM: 1.2 },
  );

  const unknownWind = assess([{ ...(forecast.rows[0] as (typeof forecast.rows)[number]), windMs: null }], DEFAULT_LIMITS);
  assert.deepEqual(unknownWind[0]?.reasons, ["vind ukendt"]);
});
