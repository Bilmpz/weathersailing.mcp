/**
 * Preloaded into the server process by server.test.ts (node --import). Replaces fetch with canned
 * answers shaped like DMI's and Niord's, so the tools can be exercised end to end without a network.
 */
import { AREA, CABLE, FAR, GENERAL, LEVELS, MESSAGE, STATIONS, syntheticRun } from "./fixtures.js";

const HOUR = 3_600_000;
const run = syntheticRun(Math.floor(Date.now() / HOUR) * HOUR - 3 * HOUR);

const routes: [fragment: string, payload: unknown][] = [
  ["/harmonie_dini_sf/", run.weather],
  ["/wam_dw/", run.waves],
  ["/dkss_idw/", run.ocean],
  ["/station/items", STATIONS],
  ["stationId=30017&parameterId=tw", { type: "FeatureCollection", features: [{ type: "Feature", properties: { observed: "2026-12-13T10:00:00Z", value: 6.1 } }] }],
  ["stationId=30017", LEVELS],
  ["/rest/public/v1/messages", [FAR, CABLE, GENERAL, MESSAGE, AREA]],
];

globalThis.fetch = async (input: string | URL | Request): Promise<Response> => {
  const url = input instanceof Request ? input.url : String(input);
  const route = routes.find(([fragment]) => url.includes(fragment));
  return route ? Response.json(route[1]) : new Response("not found", { status: 404 });
};
