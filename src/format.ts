import type { StationReading } from "./dmi/ocean.js";
import type { Assessed, HourRow, Limits, MarineForecast, Window } from "./forecast.js";
import { compass } from "./geo.js";
import { HOUR } from "./http.js";
import { typeLabel, type Notice, type NoticesNear } from "./niord.js";
import { beaufort, beaufortName, msToKnots } from "./units.js";

export const DISCLAIMER = "Vejledende modeldata, ikke til navigation. Tjek DMI's farvandsudsigt og gældende varsler før afgang.";

const WEEKDAYS: Record<string, string> = { Mon: "man", Tue: "tir", Wed: "ons", Thu: "tor", Fri: "fre", Sat: "lør", Sun: "søn" };
const clock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Copenhagen",
  weekday: "short",
  day: "numeric",
  month: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function timeParts(iso: string): { day: string; time: string } {
  const parts = Object.fromEntries(clock.formatToParts(new Date(iso)).map((part) => [part.type, part.value]));
  return { day: `${WEEKDAYS[parts.weekday ?? ""] ?? ""} ${Number(parts.day)}/${Number(parts.month)}`, time: `${parts.hour}:${parts.minute}` };
}

/** Danish local time, e.g. "søn 13/12 14:00". */
export function formatTime(iso: string): string {
  const { day, time } = timeParts(iso);
  return `${day} ${time}`;
}

/** Danish date with year, e.g. "10/12-2026". Used where the year is not obvious. */
export function formatDate(iso: string): string {
  const parts = Object.fromEntries(clock.formatToParts(new Date(iso)).map((part) => [part.type, part.value]));
  const year = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Copenhagen", year: "numeric" }).format(new Date(iso));
  return `${Number(parts.day)}/${Number(parts.month)}-${year}`;
}

/** A time span in Danish local time; the day is only repeated when it changes. */
export function formatSpan(fromIso: string, toIso: string): string {
  const from = timeParts(fromIso);
  const to = timeParts(toIso);
  return from.day === to.day ? `${from.day} ${from.time}–${to.time}` : `${from.day} ${from.time} – ${to.day} ${to.time}`;
}

export function num(value: number, digits = 0): string {
  const rounded = Number(value.toFixed(digits));
  return new Intl.NumberFormat("da-DK", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(rounded === 0 ? 0 : rounded);
}

const signed = (value: number): string => `${Math.round(value) > 0 ? "+" : Math.round(value) < 0 ? "−" : ""}${num(Math.abs(value))}`;

export function formatPosition(lat: number, lon: number): string {
  return `${num(Math.abs(lat), 3)}°${lat >= 0 ? "N" : "S"} ${num(Math.abs(lon), 3)}°${lon >= 0 ? "Ø" : "V"}`;
}

export function formatWind(ms: number, direction: number | null): string {
  const from = direction === null ? "" : ` fra ${compass(direction)}`;
  return `${num(ms)} m/s${from} (${num(msToKnots(ms))} kn, ${beaufort(ms)} Bft ${beaufortName(ms)})`;
}

export function formatRow(row: HourRow): string {
  const parts = [formatTime(row.time)];
  if (row.windMs !== null) parts.push(`vind ${formatWind(row.windMs, row.windDir)}`);
  if (row.gustMs !== null) parts.push(`stød ${num(row.gustMs)} m/s`);
  if (row.waveM !== null) {
    const from = row.waveDir === null ? "" : ` fra ${compass(row.waveDir)}`;
    const period = row.wavePeriodS === null ? "" : `, ${num(row.wavePeriodS)} s`;
    parts.push(`bølger ${num(row.waveM, 1)} m${from}${period}`);
  }
  if (row.currentKn !== null) {
    parts.push(row.currentDir === null || row.currentKn < 0.05 ? "strøm 0 kn" : `strøm ${num(row.currentKn, 1)} kn mod ${compass(row.currentDir)}`);
  }
  if (row.seaLevelCm !== null) parts.push(`vandstand ${signed(row.seaLevelCm)} cm`);
  if (row.tempC !== null) parts.push(`${num(row.tempC)} °C`);
  if (row.precipMm !== null && row.precipMm >= 0.05) parts.push(`nedbør ${num(row.precipMm, 1)} mm`);
  if (row.visibilityM !== null && row.visibilityM < 10_000) parts.push(`sigt ${num(row.visibilityM / 1000, 1)} km`);
  return parts.join(" · ");
}

function sourceLine(forecast: MarineForecast): string {
  const { weather, waves, ocean } = forecast.sources;
  const describe = (label: string, source: { collection: string; offsetKm: number } | null): string | null =>
    source ? `${label} ${source.collection} (modelpunkt ${num(source.offsetKm)} km væk)` : null;
  const parts = [describe("vind", weather), describe("bølger", waves), describe("strøm og vandstand", ocean)].filter(Boolean);
  return `Kilde: DMI's åbne prognosedata — ${parts.join(" · ")}`;
}

/** Notes about missing data, where the numbers come from, and the caveat. */
export function formatFooter(forecast: MarineForecast): string[] {
  return [...forecast.notes, sourceLine(forecast), DISCLAIMER];
}

export function formatForecast(forecast: MarineForecast, stepHours: number, withFooter = true): string {
  const first = forecast.rows[0];
  const rows = first ? forecast.rows.filter((row) => ((Date.parse(row.time) - Date.parse(first.time)) / HOUR) % stepHours === 0) : [];
  return [
    `Sejlvejr for ${formatPosition(forecast.lat, forecast.lon)} · dansk tid · vindretning er hvor vinden kommer fra, strømretning hvor strømmen løber hen`,
    ...rows.map(formatRow),
    ...(withFooter ? ["", ...formatFooter(forecast)] : []),
  ].join("\n");
}

export function describeLimits(limits: Limits): string {
  return `vind højst ${num(limits.maxWindMs)} m/s, stød højst ${num(limits.maxGustMs)} m/s, bølger højst ${num(limits.maxWaveM, 1)} m, sigt mindst ${num(limits.minVisibilityM / 1000, 1)} km`;
}

function formatWindow(window: Window): string {
  const facts: string[] = [];
  if (window.maxWindMs !== null) facts.push(`vind op til ${num(window.maxWindMs)} m/s`);
  if (window.maxGustMs !== null) facts.push(`stød op til ${num(window.maxGustMs)} m/s`);
  if (window.maxWaveM !== null) facts.push(`bølger op til ${num(window.maxWaveM, 1)} m`);
  return `- ${formatSpan(window.from, window.to)} (${window.hours} ${window.hours === 1 ? "time" : "timer"}) · ${facts.join(", ")}`;
}

/** Stretches outside the limits, with the reasons that occur in each. */
function blockedStretches(assessed: Assessed[]): string[] {
  const lines: string[] = [];
  let run: Assessed[] = [];
  const close = (): void => {
    const first = run[0];
    const last = run[run.length - 1];
    if (first && last) lines.push(`- ${formatSpan(first.row.time, last.row.time)}: ${[...new Set(run.flatMap((hour) => hour.reasons))].join(", ")}`);
    run = [];
  };
  for (const hour of assessed) {
    if (hour.ok) close();
    else run.push(hour);
  }
  close();
  return lines;
}

export function formatWindows(forecast: MarineForecast, assessed: Assessed[], windows: Window[], limits: Limits, minHours: number, withFooter = true): string {
  const lines = [`Sejlvindue ved ${formatPosition(forecast.lat, forecast.lon)} · dansk tid`, `Grænser: ${describeLimits(limits)} · mindst ${minHours} timer i træk`];
  if (windows.length > 0) lines.push("", "Inden for grænserne:", ...windows.map(formatWindow));
  else lines.push("", "Ingen sammenhængende periode ligger inden for grænserne.");
  const blocked = blockedStretches(assessed);
  if (blocked.length > 0) lines.push("", "Uden for grænserne:", ...blocked);
  if (forecast.sources.waves === null) lines.push("", "Bølger indgår ikke i vurderingen, fordi der ikke er bølgedata for positionen.");
  lines.push("", "Vurderingen ser kun på vind, stød, bølger og sigt — ikke på strøm, dagslys, båd eller besætning.");
  if (withFooter) lines.push(...formatFooter(forecast));
  return lines.join("\n");
}

function formatReading(reading: StationReading): string {
  const station = `${reading.station.name}${reading.station.owner ? ` (${reading.station.owner})` : ""}, ${num(reading.station.distanceKm)} km væk`;
  if (reading.error) return `- ${station}: kunne ikke hentes (${reading.error})`;
  if (!reading.latest) return `- ${station}: ingen målinger det seneste døgn`;
  const parts = [`${signed(reading.latest.value)} cm ift. ${reading.reference} ${formatTime(reading.latest.time)}`];
  if (reading.change3hCm !== null) {
    const change = Math.round(reading.change3hCm);
    parts.push(change === 0 ? "uændret over 3 timer" : `${change > 0 ? "steget" : "faldet"} ${num(Math.abs(change))} cm på 3 timer`);
  }
  if (reading.min24h && reading.max24h) parts.push(`seneste døgn fra ${signed(reading.min24h.value)} til ${signed(reading.max24h.value)} cm`);
  if (reading.waterTempC !== null) parts.push(`vandtemperatur ${num(reading.waterTempC, 1)} °C`);
  return `- ${station}: ${parts.join(" · ")}`;
}

export function formatWaterLevel(
  lat: number,
  lon: number,
  readings: StationReading[],
  forecast: MarineForecast | null,
  forecastError: string | null,
  withFooter = true,
): string {
  const lines = [`Vandstand ved ${formatPosition(lat, lon)} · dansk tid`, "", "Målt ved de nærmeste vandstandsmålere:"];
  lines.push(...(readings.length > 0 ? readings.map(formatReading) : ["- ingen aktive målere fundet"]));

  const levels = (forecast?.rows ?? []).filter((row): row is HourRow & { seaLevelCm: number } => row.seaLevelCm !== null);
  const now = levels[0];
  lines.push("", "Prognose på positionen (DMI's stormflodsmodel, ift. middelvandstand):");
  if (now) {
    const high = levels.reduce((best, row) => (row.seaLevelCm > best.seaLevelCm ? row : best), now);
    const low = levels.reduce((best, row) => (row.seaLevelCm < best.seaLevelCm ? row : best), now);
    const last = levels[levels.length - 1] ?? now;
    lines.push(
      `- nu ${signed(now.seaLevelCm)} cm · højest ${signed(high.seaLevelCm)} cm ${formatTime(high.time)} · lavest ${signed(low.seaLevelCm)} cm ${formatTime(low.time)} (frem til ${formatTime(last.time)})`,
    );
  } else lines.push(`- ikke tilgængelig${forecastError ? ` (${forecastError})` : forecast?.notes.length ? ` (${forecast.notes.join(" ")})` : ""}`);

  lines.push("", "Målingerne er automatiske og ikke kvalitetssikrede. Kilde: DMI's åbne data (DMI's og Kystdirektoratets målere).");
  if (withFooter) lines.push(DISCLAIMER);
  return lines.join("\n");
}

function formatNotice(notice: Notice, index: number, fullText: boolean): string {
  const facts = [notice.id, typeLabel(notice)];
  if (notice.distanceKm !== null) {
    facts.push(notice.distanceKm === 0 ? "dækker positionen" : notice.distanceKm < 1 ? "under 1 km væk" : `${num(notice.distanceKm)} km væk`);
  }
  if (notice.areas.length > 0) facts.push(notice.areas[0] ?? "");
  if (notice.publishedAt) facts.push(`udsendt ${formatDate(notice.publishedAt)}`);
  const limit = fullText ? 4000 : 400;
  const details = notice.details.length > limit ? `${notice.details.slice(0, limit).trimEnd()} …` : notice.details;
  const body = details && details !== notice.title ? `\n   ${details.replace(/\n/g, "\n   ")}` : "";
  return `${index}. ${notice.title}\n   ${facts.join(" · ")}${body}`;
}

export function formatNotices(lat: number, lon: number, radiusKm: number, result: NoticesNear, limit: number, fullText: boolean): string {
  const shown = result.near.slice(0, limit);
  const lines = [
    `Farvandsefterretninger inden for ${num(radiusKm)} km af ${formatPosition(lat, lon)}: ${result.near.length} med position${shown.length < result.near.length ? ` (viser de ${shown.length} nærmeste)` : ""}, ${result.unplaced.length} uden position`,
  ];
  if (shown.length > 0) lines.push("", ...shown.map((notice, i) => formatNotice(notice, i + 1, fullText)));
  if (result.unplaced.length > 0) {
    lines.push("", "Uden position (kan gælde området):", ...result.unplaced.slice(0, 10).map((notice) => `- ${notice.id}: ${notice.title}`));
  }
  if (result.near.length === 0 && result.unplaced.length === 0) lines.push("", "Ingen aktive advarsler eller efterretninger fundet for området.");
  lines.push("", "Kilde: Niord, det danske system for navigationsadvarsler og Efterretninger for Søfarende. Afstanden er målt til det nærmeste punkt i efterretningen.");
  return lines.join("\n");
}
