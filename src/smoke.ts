#!/usr/bin/env node
/**
 * Live check against DMI and Niord. Run with `npm run smoke`, or `npm run smoke -- 55.47 8.42`
 * for another position. Makes about ten requests.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { EDR_BASE, positionUrl } from "./dmi/edr.js";
import { OCEAN_BASE, readingsNear } from "./dmi/ocean.js";
import { DEFAULT_LIMITS, assess, findWindows, marineForecast } from "./forecast.js";
import { formatNotices, formatPosition, formatRow, formatWaterLevel } from "./format.js";
import { USER_AGENT, getJson, isObject, type JsonFetcher } from "./http.js";
import { NIORD_BASES, noticesNear } from "./niord.js";

// Default: the Sound off Helsingør, where all three DMI models and several tide gauges overlap.
const lat = Number(process.argv[2] ?? 56.03);
const lon = Number(process.argv[3] ?? 12.63);

const failures: string[] = [];
const seen: { url: string; payload: unknown }[] = [];

/** Same fetcher as the server uses, but remembers every answer so it can be saved for inspection. */
const http: JsonFetcher = async (url, source, ttlMs) => {
  const payload = await getJson(url, source, ttlMs);
  seen.push({ url, payload });
  return payload;
};

async function step(name: string, work: () => Promise<void>): Promise<void> {
  console.log(`\n${name}`);
  try {
    await work();
  } catch (error) {
    failures.push(name);
    console.log(`  FEJL: ${error instanceof Error ? error.message : String(error)}`);
  }
}

const share = (count: number, total: number): string => `${count}/${total}`;

console.log(`weathersailing-mcp røgtest · ${formatPosition(lat, lon)} · ${USER_AGENT}`);
console.log(`DMI prognose: ${EDR_BASE}\nDMI vandstand: ${OCEAN_BASE}\nNiord: ${NIORD_BASES.join(" (ellers) ")}`);

await step("1. Prognose (vind, bølger, strøm, vandstand)", async () => {
  const forecast = await marineForecast(lat, lon, 48, http);
  const { weather, waves, ocean } = forecast.sources;
  console.log(`  vind: ${weather ? `${weather.collection}, modelpunkt ${weather.offsetKm.toFixed(1)} km væk` : "MANGLER"}`);
  console.log(`  bølger: ${waves ? `${waves.collection}, modelpunkt ${waves.offsetKm.toFixed(1)} km væk` : "MANGLER"}`);
  console.log(`  strøm/vandstand: ${ocean ? `${ocean.collection}, modelpunkt ${ocean.offsetKm.toFixed(1)} km væk` : "MANGLER"}`);
  forecast.notes.forEach((note) => console.log(`  note: ${note}`));

  const rows = forecast.rows;
  const filled = (pick: (row: (typeof rows)[number]) => number | null): string => share(rows.filter((row) => pick(row) !== null).length, rows.length);
  console.log(`  ${rows.length} timer · vind ${filled((r) => r.windMs)} · stød ${filled((r) => r.gustMs)} · temp ${filled((r) => r.tempC)} · tryk ${filled((r) => r.pressureHpa)} · sigt ${filled((r) => r.visibilityM)} · nedbør ${filled((r) => r.precipMm)}`);
  console.log(`  bølger ${filled((r) => r.waveM)} · bølgeretning ${filled((r) => r.waveDir)} · periode ${filled((r) => r.wavePeriodS)} · strøm ${filled((r) => r.currentKn)} · vandstand ${filled((r) => r.seaLevelCm)} · vandtemp ${filled((r) => r.waterTempC)}`);
  rows.filter((_, i) => i % 12 === 0).forEach((row) => console.log(`  ${formatRow(row)}`));

  const windows = findWindows(assess(rows, DEFAULT_LIMITS), 2);
  console.log(`  sejlvinduer med standardgrænser: ${windows.length}`);
  if (!weather) throw new Error("vindprognosen mangler");
  if (!waves) throw new Error("bølgeprognosen mangler for en position midt i Øresund");
  if (!ocean) throw new Error("strøm- og vandstandsprognosen mangler for en position midt i Øresund");
  if (rows.length < 40) throw new Error(`kun ${rows.length} timer i prognosen`);
  const windOk = rows.filter((row) => row.windMs !== null).length;
  if (windOk < rows.length * 0.9) throw new Error("vindværdier mangler i mange timer — tjek parameternavne og enheder");
});

await step("2. Nedbør: løbende sum eller timeværdier?", async () => {
  const url = positionUrl("harmonie_dini_sf", lat, lon, ["total-precipitation"]);
  const payload = await http(url, "DMI prognose");
  const totals = (isObject(payload) && Array.isArray(payload.features) ? payload.features : [])
    .map((feature) => (isObject(feature) && isObject(feature.properties) ? feature.properties["total-precipitation"] : null))
    .filter((value): value is number => typeof value === "number");
  const rising = totals.every((value, i) => i === 0 || value >= (totals[i - 1] ?? 0) - 0.05);
  console.log(`  ${totals.length} trin · første ${totals[0]} · sidste ${totals[totals.length - 1]} · ${rising ? "stiger hele vejen (løbende sum)" : "falder undervejs (timeværdier)"}`);
  console.log("  koden afgør selv, hvilken af de to det er, så ingen ændring er nødvendig");
});

await step("3. Målt vandstand", async () => {
  const readings = await readingsNear(lat, lon, 3, http);
  console.log(formatWaterLevel(lat, lon, readings, null, null).split("\n").slice(2, 3 + readings.length).map((line) => `  ${line}`).join("\n"));
  if (readings.length === 0) throw new Error("ingen aktive målere fundet — tjek stationslisten");
  if (!readings.some((reading) => reading.latest !== null)) throw new Error("ingen af de nærmeste målere gav en måling — tjek parameterId");
  const nearest = readings[0];
  if (nearest && nearest.station.distanceKm > 60) throw new Error(`nærmeste måler er ${Math.round(nearest.station.distanceKm)} km væk — tjek koordinatrækkefølgen`);
});

await step("4. Farvandsefterretninger", async () => {
  const notices = await noticesNear(lat, lon, 50, "all", http);
  console.log(formatNotices(lat, lon, 50, notices, 3, false).split("\n").map((line) => `  ${line}`).join("\n"));
  const all = [...notices.near, ...notices.unplaced];
  if (all.length > 0 && all.every((notice) => notice.title === notice.id)) throw new Error("ingen titler læst — tjek feltnavne (descs/title)");
});

await mkdir(".debug", { recursive: true });
await writeFile(".debug/responses.json", JSON.stringify(seen, null, 1), "utf8");
console.log(`\n${seen.length} svar gemt i .debug/responses.json`);
console.log(failures.length === 0 ? "\nRESULTAT: OK" : `\nRESULTAT: FEJL i ${failures.join(" · ")}`);
process.exit(failures.length === 0 ? 0 : 1);
