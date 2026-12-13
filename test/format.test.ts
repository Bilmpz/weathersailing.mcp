import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_LIMITS, assess, findWindows, marineForecast } from "../src/forecast.js";
import { formatDate, formatForecast, formatNotices, formatPosition, formatRow, formatSpan, formatTime, formatWaterLevel, formatWindows, num } from "../src/format.js";
import { bearingTowards, boxWkt, compass, distanceToGeoJson, haversineKm } from "../src/geo.js";
import { beaufort, beaufortName, inRange, msToKnots } from "../src/units.js";
import { NOW, OCEAN, POSITION, WAVES, WEATHER, fakeHttp } from "./fixtures.js";

const { lat, lon } = POSITION;

test("names directions and wind forces the Danish way", () => {
  assert.deepEqual([0, 45, 225, 349, 359, -90].map(compass), ["N", "NØ", "SV", "N", "N", "V"]);
  assert.deepEqual([bearingTowards(0, 1), bearingTowards(1, 0), bearingTowards(0, -1), bearingTowards(-1, 0)], [0, 90, 180, 270]);
  assert.deepEqual([0, 0.3, 5.4, 5.5, 10.7, 10.8, 24.5, 40].map(beaufort), [0, 1, 3, 4, 5, 6, 10, 12]);
  assert.equal(beaufortName(9), "frisk vind");
  assert.equal(beaufortName(18), "hård kuling");
  assert.equal(Math.round(msToKnots(10) * 10) / 10, 19.4);
  assert.deepEqual([inRange(5, 0, 10), inRange(9999, 0, 30), inRange(null, 0, 1), inRange(Number.NaN, 0, 1)], [5, null, null, null]);
});

test("measures distances on the sea", () => {
  assert.ok(Math.abs(haversineKm(56.03, 12.63, 56.03, 12.69) - 3.73) < 0.05);
  assert.equal(distanceToGeoJson({ type: "Point", coordinates: [12.63, 56.03] }, lat, lon), 0);
  assert.equal(distanceToGeoJson({ type: "Feature", geometry: null }, lat, lon), null);
  const multi = distanceToGeoJson({ type: "MultiPoint", coordinates: [[12.0, 56.03], [13.3, 56.03]] }, lat, lon);
  assert.ok((multi ?? 0) > 38, "separate points are not joined into a line");
  assert.equal(boxWkt(56, 12, 111.195).startsWith("POLYGON((10.2117 55.0000, 13.7883 55.0000"), true);
});

test("writes times in Danish local time, winter and summer", () => {
  assert.equal(formatTime("2026-12-13T13:00:00Z"), "søn 13/12 14:00");
  assert.equal(formatTime("2026-07-01T22:30:00Z"), "tor 2/7 00:30");
  assert.equal(formatSpan("2026-12-13T10:00:00Z", "2026-12-13T15:00:00Z"), "søn 13/12 11:00–16:00");
  assert.equal(formatSpan("2026-12-13T20:00:00Z", "2026-12-14T02:00:00Z"), "søn 13/12 21:00 – man 14/12 03:00");
  assert.equal(formatDate("2025-12-31T23:30:00Z"), "1/1-2026");
  assert.equal(num(0.64, 1), "0,6");
  assert.equal(num(-0.04, 1), "0,0");
  assert.equal(formatPosition(56.03, 12.63), "56,030°N 12,630°Ø");
});

test("writes a forecast, a sailing window and a water level a sailor can read", async () => {
  const http = fakeHttp({ "/harmonie_dini_sf/": WEATHER, "/wam_dw/": WAVES, "/dkss_idw/": OCEAN });
  const forecast = await marineForecast(lat, lon, 2, http, NOW);

  assert.equal(
    formatRow(forecast.rows[1] as (typeof forecast.rows)[number]),
    "søn 13/12 12:00 · vind 11 m/s fra VSV (21 kn, 6 Bft hård vind) · stød 16 m/s · bølger 1,2 m fra SV, 4 s · strøm 0,6 kn mod V · vandstand +25 cm · 7 °C · nedbør 1,4 mm · sigt 4,0 km",
  );
  const text = formatForecast(forecast, 2);
  assert.equal(text.split("\n").filter((line) => line.startsWith("søn")).length, 2);
  assert.match(text, /Kilde: DMI's åbne prognosedata — vind harmonie_dini_sf \(modelpunkt 1 km væk\) · bølger wam_dw/);
  assert.match(text, /ikke til navigation/);

  const assessed = assess(forecast.rows, DEFAULT_LIMITS);
  const windows = formatWindows(forecast, assessed, findWindows(assessed, 1), DEFAULT_LIMITS, 1);
  assert.match(windows, /Grænser: vind højst 10 m\/s, stød højst 14 m\/s, bølger højst 1,0 m, sigt mindst 2,0 km · mindst 1 timer i træk/);
  assert.match(windows, /Ingen sammenhængende periode/);
  assert.match(windows, /- søn 13\/12 12:00–12:00: vind, vindstød, bølger/);

  const relaxed = assess(forecast.rows, { ...DEFAULT_LIMITS, maxWindMs: 12, maxGustMs: 20, maxWaveM: 2 });
  assert.match(formatWindows(forecast, relaxed, findWindows(relaxed, 2), DEFAULT_LIMITS, 2), /- søn 13\/12 11:00–13:00 \(2 timer\) · vind op til 11 m\/s, stød op til 16 m\/s, bølger op til 1,2 m/);

  const level = formatWaterLevel(lat, lon, [], forecast, null);
  assert.match(level, /- nu \+12 cm · højest \+25 cm søn 13\/12 12:00 · lavest −8 cm søn 13\/12 13:00/);
  assert.match(formatWaterLevel(lat, lon, [], null, "DMI prognose: svarede HTTP 503"), /ikke tilgængelig \(DMI prognose: svarede HTTP 503\)/);
});

test("lists notices nearest first and keeps long texts short", () => {
  const notice = { id: "NW-061-26", mainType: "NW", type: "LOCAL_WARNING", title: "Fyr slukket", areas: ["Sundet, Danmark"], details: `Fyr slukket: ${"x".repeat(600)}`, publishedAt: "2026-12-10T08:30:00.000Z", distanceKm: 0.4 };
  assert.match(formatNotices(lat, lon, 30, { near: [{ ...notice, distanceKm: 0 }], unplaced: [] }, 1, false), /· dækker positionen ·/);
  const text = formatNotices(lat, lon, 30, { near: [notice, { ...notice, id: "NM-1-26", distanceKm: 12.4 }], unplaced: [{ ...notice, id: "abc", title: "Rettelser", distanceKm: null }] }, 1, false);
  assert.match(text, /2 med position \(viser de 1 nærmeste\), 1 uden position/);
  assert.match(text, /1\. Fyr slukket\n   NW-061-26 · Navigationsadvarsel, lokal advarsel · under 1 km væk · Sundet, Danmark · udsendt 10\/12-2026/);
  assert.ok(text.includes(" …") && !text.includes("x".repeat(500)));
  assert.match(text, /- abc: Rettelser/);
  assert.match(formatNotices(lat, lon, 30, { near: [], unplaced: [] }, 10, false), /Ingen aktive advarsler/);
});
