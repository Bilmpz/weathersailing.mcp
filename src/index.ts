#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { readingsNear } from "./dmi/ocean.js";
import { DEFAULT_LIMITS, MAX_HOURS, assess, findWindows, marineForecast, type Limits, type MarineForecast } from "./forecast.js";
import { DISCLAIMER, formatFooter, formatForecast, formatNotices, formatWaterLevel, formatWindows } from "./format.js";
import { getJson } from "./http.js";
import { noticesNear } from "./niord.js";
import { VERSION } from "./version.js";

const position = {
  lat: z
    .number()
    .min(53)
    .max(59)
    .describe("Latitude of the position at sea or in harbour, decimal degrees. Use the approximate coordinates of the harbour or water the user mentions."),
  lon: z.number().min(3).max(17).describe("Longitude belonging to lat, decimal degrees east."),
};

const limitsShape = {
  max_wind_ms: z.number().min(1).max(40).optional().describe(`Highest acceptable mean wind in m/s. Default ${DEFAULT_LIMITS.maxWindMs}.`),
  max_gust_ms: z.number().min(1).max(60).optional().describe(`Highest acceptable gust in m/s. Default ${DEFAULT_LIMITS.maxGustMs}.`),
  max_wave_m: z.number().min(0.1).max(10).optional().describe(`Highest acceptable significant wave height in metres. Default ${DEFAULT_LIMITS.maxWaveM}.`),
  min_visibility_m: z.number().min(0).max(50_000).optional().describe(`Lowest acceptable visibility in metres. Default ${DEFAULT_LIMITS.minVisibilityM}.`),
};

type LimitArgs = { max_wind_ms?: number; max_gust_ms?: number; max_wave_m?: number; min_visibility_m?: number };

const toLimits = (args: LimitArgs): Limits => ({
  maxWindMs: args.max_wind_ms ?? DEFAULT_LIMITS.maxWindMs,
  maxGustMs: args.max_gust_ms ?? DEFAULT_LIMITS.maxGustMs,
  maxWaveM: args.max_wave_m ?? DEFAULT_LIMITS.maxWaveM,
  minVisibilityM: args.min_visibility_m ?? DEFAULT_LIMITS.minVisibilityM,
});

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

async function respond(work: () => Promise<string>): Promise<ToolResult> {
  try {
    return { content: [{ type: "text", text: await work() }] };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { content: [{ type: "text", text: `Fejl: ${message}` }], isError: true };
  }
}

const readOnly = { readOnlyHint: true, openWorldHint: true };
const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function windowText(forecast: MarineForecast, limits: Limits, minHours: number, withFooter = true): string {
  const assessed = assess(forecast.rows, limits);
  return formatWindows(forecast, assessed, findWindows(assessed, minHours), limits, minHours, withFooter);
}

const server = new McpServer({ name: "weathersailing-mcp", version: VERSION });

server.registerTool(
  "marine_forecast",
  {
    title: "Sejlvejr time for time",
    description:
      "Hour-by-hour marine forecast for a position in Danish waters from DMI's models: wind, gusts, waves, current, sea level, temperature, precipitation and visibility.",
    inputSchema: {
      ...position,
      hours: z.number().int().min(1).max(MAX_HOURS).optional().describe(`How many hours ahead. Default 24, max ${MAX_HOURS}.`),
      step_hours: z.number().int().min(1).max(6).optional().describe("Show every n-th hour. Default 1 up to 24 hours ahead, otherwise 3."),
    },
    annotations: readOnly,
  },
  ({ lat, lon, hours, step_hours }) =>
    respond(async () => {
      const span = hours ?? 24;
      return formatForecast(await marineForecast(lat, lon, span, getJson), step_hours ?? (span <= 24 ? 1 : 3));
    }),
);

server.registerTool(
  "sailing_window",
  {
    title: "Find et sejlvindue",
    description:
      "Find the periods where wind, gusts, waves and visibility stay within the given limits at a position in Danish waters, and say what breaks the limits the rest of the time. Ask the user about their boat and experience and set the limits accordingly.",
    inputSchema: {
      ...position,
      hours: z.number().int().min(3).max(MAX_HOURS).optional().describe(`How far ahead to look. Default 48, max ${MAX_HOURS}.`),
      ...limitsShape,
      min_hours: z.number().int().min(1).max(24).optional().describe("Shortest window worth reporting, in hours. Default 2."),
    },
    annotations: readOnly,
  },
  ({ lat, lon, hours, min_hours, ...limits }) =>
    respond(async () => windowText(await marineForecast(lat, lon, hours ?? 48, getJson), toLimits(limits), min_hours ?? 2)),
);

server.registerTool(
  "water_level",
  {
    title: "Vandstand",
    description:
      "Sea level around a position in Danish waters: the latest measurements from the nearest tide gauges, and DMI's storm-surge forecast for the position for the coming two days.",
    inputSchema: {
      ...position,
      stations: z.number().int().min(1).max(5).optional().describe("How many of the nearest tide gauges to include. Default 2."),
    },
    annotations: readOnly,
  },
  ({ lat, lon, stations }) =>
    respond(async () => {
      const [readings, forecast] = await Promise.allSettled([readingsNear(lat, lon, stations ?? 2, getJson), marineForecast(lat, lon, 48, getJson)]);
      if (readings.status === "rejected" && forecast.status === "rejected") throw new Error(`${errorText(readings.reason)} ${errorText(forecast.reason)}`);
      const text = formatWaterLevel(
        lat,
        lon,
        readings.status === "fulfilled" ? readings.value : [],
        forecast.status === "fulfilled" ? forecast.value : null,
        forecast.status === "rejected" ? errorText(forecast.reason) : null,
      );
      return readings.status === "rejected" ? `${text}\nMålingerne kunne ikke hentes: ${errorText(readings.reason)}` : text;
    }),
);

server.registerTool(
  "nautical_warnings",
  {
    title: "Farvandsefterretninger",
    description:
      "Active navigational warnings and Notices to Mariners (Efterretninger for Søfarende) near a position in Danish waters: obstructions, unlit buoys, firing exercises, works and similar.",
    inputSchema: {
      ...position,
      radius_km: z.number().min(1).max(300).optional().describe("How far from the position to look, in km. Default 30."),
      kind: z.enum(["all", "warnings", "notices"]).optional().describe("'warnings' = navigational warnings only, 'notices' = Notices to Mariners only. Default all."),
      limit: z.number().int().min(1).max(40).optional().describe("How many of the nearest to show. Default 10."),
      full_text: z.boolean().optional().describe("Show the full text of each notice instead of the first few lines."),
    },
    annotations: readOnly,
  },
  ({ lat, lon, radius_km, kind, limit, full_text }) =>
    respond(async () => {
      const radius = radius_km ?? 30;
      return formatNotices(lat, lon, radius, await noticesNear(lat, lon, radius, kind ?? "all", getJson), limit ?? 10, full_text ?? false);
    }),
);

server.registerTool(
  "sailing_brief",
  {
    title: "Samlet sejladsbriefing",
    description:
      "One-call briefing before a trip in Danish waters: forecast every third hour, the sailing windows within the limits, measured and forecast sea level, and the warnings nearby. Start here for questions like 'can I sail tomorrow?'.",
    inputSchema: {
      ...position,
      hours: z.number().int().min(6).max(MAX_HOURS).optional().describe(`How far ahead. Default 36, max ${MAX_HOURS}.`),
      ...limitsShape,
      radius_km: z.number().min(1).max(100).optional().describe("Radius for warnings, in km. Default 25."),
    },
    annotations: readOnly,
  },
  ({ lat, lon, hours, radius_km, ...limits }) =>
    respond(async () => {
      const radius = radius_km ?? 25;
      const [forecast, readings, notices] = await Promise.allSettled([
        marineForecast(lat, lon, hours ?? 36, getJson),
        readingsNear(lat, lon, 1, getJson),
        noticesNear(lat, lon, radius, "all", getJson),
      ]);
      const sections: string[] = [];
      if (forecast.status === "fulfilled") {
        sections.push(formatForecast(forecast.value, 3, false), windowText(forecast.value, toLimits(limits), 2, false));
      } else sections.push(`Prognosen kunne ikke hentes: ${errorText(forecast.reason)}`);
      sections.push(
        readings.status === "fulfilled" || forecast.status === "fulfilled"
          ? formatWaterLevel(lat, lon, readings.status === "fulfilled" ? readings.value : [], forecast.status === "fulfilled" ? forecast.value : null, null, false)
          : `Vandstanden kunne ikke hentes: ${errorText(readings.reason)}`,
      );
      sections.push(
        notices.status === "fulfilled"
          ? formatNotices(lat, lon, radius, notices.value, 8, false)
          : `Farvandsefterretningerne kunne ikke hentes: ${errorText(notices.reason)}`,
      );
      if (forecast.status === "rejected" && readings.status === "rejected" && notices.status === "rejected") throw new Error(sections.join(" "));
      // Sources and the caveat are stated once, at the end, instead of under every section.
      sections.push((forecast.status === "fulfilled" ? formatFooter(forecast.value) : [DISCLAIMER]).join("\n"));
      return sections.join("\n\n———\n\n");
    }),
);

await server.connect(new StdioServerTransport());
console.error(`weathersailing-mcp ${VERSION} kører (stdio).`);
