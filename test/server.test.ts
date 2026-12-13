import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const serverPath = fileURLToPath(new URL("../src/index.js", import.meta.url));
const mockFetch = new URL("./mock-fetch.js", import.meta.url).href;
const position = { lat: 56.03, lon: 12.63 };

let client: Client;

async function call(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  const result = (await client.callTool({ name, arguments: args })) as { content?: { text?: string }[]; isError?: boolean };
  return { text: (result.content ?? []).map((part) => part.text ?? "").join("\n"), isError: result.isError === true };
}

// The server runs as its own process, exactly as an MCP client starts it, with fetch replaced by canned answers.
before(async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverPath],
    env: { ...(process.env as Record<string, string>), NODE_OPTIONS: `--import ${mockFetch}` },
    stderr: "ignore",
  });
  client = new Client({ name: "weathersailing-mcp-test", version: "0.0.0" });
  await client.connect(transport);
});
after(() => client.close());

test("lists five tools that only need a position", async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), ["marine_forecast", "nautical_warnings", "sailing_brief", "sailing_window", "water_level"]);
  for (const tool of tools) {
    assert.deepEqual(tool.inputSchema.required, ["lat", "lon"], `${tool.name} needs only a position`);
    assert.ok((tool.description ?? "").length > 40);
  }
});

test("rejects positions outside Danish waters before asking anyone", async () => {
  const outside = await call("marine_forecast", { lat: 40.7, lon: -74 }).catch(() => ({ text: "", isError: true }));
  assert.equal(outside.isError, true);
});

test("marine_forecast gives one line per hour", async () => {
  const { text, isError } = await call("marine_forecast", { ...position, hours: 6 });
  assert.equal(isError, false, text);
  const rows = text.split("\n").filter((line) => line.includes(" · vind "));
  assert.equal(rows.length, 7);
  assert.match(rows[0] ?? "", /vind 6 m\/s fra SV \(12 kn, 4 Bft jævn vind\) · stød 9 m\/s · bølger 0,5 m fra SV, 3 s · strøm 0,8 kn mod N · vandstand \+1\d cm · 6 °C · nedbør 0,1 mm$/);
  assert.match(text, /strøm og vandstand dkss_idw/);
});

test("sailing_window finds the calm stretches around the blow", async () => {
  const { text, isError } = await call("sailing_window", { ...position, hours: 24 });
  assert.equal(isError, false, text);
  assert.match(text, /Inden for grænserne:\n- .+\(6 timer\) · vind op til 6 m\/s, stød op til 9 m\/s, bølger op til 0,5 m\n- .+\(11 timer\)/);
  assert.match(text, /Uden for grænserne:\n- .+: vind, vindstød, bølger/);

  const relaxed = await call("sailing_window", { ...position, hours: 24, max_wind_ms: 15, max_gust_ms: 20, max_wave_m: 2 });
  assert.match(relaxed.text, /\(24 timer\) · vind op til 13 m\/s/);
  assert.doesNotMatch(relaxed.text, /Uden for grænserne/);
});

test("water_level combines the nearest gauge with the forecast", async () => {
  const { text, isError } = await call("water_level", { ...position, stations: 2 });
  assert.equal(isError, false, text);
  assert.match(text, /- Hornbæk \(DMI\), 13 km væk: \+12 cm ift\. DVR90 søn 13\/12 11:00 · steget 7 cm på 3 timer · seneste døgn fra −8 til \+21 cm · vandtemperatur 6,1 °C/);
  assert.match(text, /- Københavns Havn \(DMI\), 36 km væk: kunne ikke hentes/);
  assert.match(text, /- nu \+1\d cm · højest \+21 cm .+ · lavest \+10 cm /);
});

test("nautical_warnings lists what is near, nearest first", async () => {
  const { text, isError } = await call("nautical_warnings", { ...position, radius_km: 30 });
  assert.equal(isError, false, text);
  assert.match(text, /3 med position, 1 uden position/);
  assert.ok(text.indexOf("NM-776-26") < text.indexOf("NW-061-26") && text.indexOf("NW-061-26") < text.indexOf("NM-775-26"));
  assert.ok(!text.includes("NM-001-26"), "a notice 270 km away is left out");
  assert.match((await call("nautical_warnings", { ...position, radius_km: 5 })).text, /2 med position/);
});

test("sailing_brief puts it all in one answer", async () => {
  const { text, isError } = await call("sailing_brief", position);
  assert.equal(isError, false, text);
  for (const heading of ["Sejlvejr for 56,030°N 12,630°Ø", "Sejlvindue ved", "Vandstand ved", "Farvandsefterretninger inden for 25 km"]) {
    assert.ok(text.includes(heading), `mangler "${heading}"`);
  }
  assert.equal(text.split("\n").filter((line) => / · vind \d+ m\/s fra /.test(line)).length, 13, "every third hour for 36 hours");
  assert.equal(text.split("ikke til navigation").length - 1, 1, "the caveat is stated once");
  assert.equal(text.split("\n").filter((line) => line.includes("nedbør 0,1 mm")).length, 13);
});
