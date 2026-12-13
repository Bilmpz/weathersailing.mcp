import assert from "node:assert/strict";
import { test } from "node:test";
import { nearestStations, parseObservations, parseStations, readingsNear, seaLevelParameter, summarise } from "../src/dmi/ocean.js";
import { SourceError } from "../src/http.js";
import { NIORD_BASES, htmlToText, messagesUrl, noticesNear, parseMessage, typeLabel } from "../src/niord.js";
import { AREA, CABLE, FAR, GENERAL, LEVELS, MESSAGE, POSITION, STATIONS, fakeHttp } from "./fixtures.js";

const { lat, lon } = POSITION;

test("reads the station list and finds the nearest tide gauges", () => {
  const stations = parseStations(STATIONS);
  assert.deepEqual(stations.map((s) => [s.id, s.name]), [["30017", "Hornbæk"], ["30336", "Københavns Havn"], ["88888", "Kun temperatur"]]);
  assert.equal(seaLevelParameter(stations[1] as (typeof stations)[number]), "sealev_ln");
  assert.equal(seaLevelParameter({ ...(stations[0] as (typeof stations)[number]), parameters: [] }), "sealev_dvr");

  const near = nearestStations(stations, lat, lon, 5);
  assert.deepEqual(near.map((s) => s.id), ["30017", "30336"]);
  assert.ok((near[0]?.distanceKm ?? 0) > 11 && (near[0]?.distanceKm ?? 0) < 14);
  assert.throws(() => parseStations({ error: "x" }), SourceError);
});

test("summarises a day of sea-level readings", () => {
  const levels = parseObservations(LEVELS);
  assert.deepEqual(levels.map((o) => o.value), [-8, 21, 5, 12]);
  const summary = summarise(levels);
  assert.deepEqual(
    { latest: summary.latest?.value, change: summary.change3hCm, min: summary.min24h?.value, max: summary.max24h?.value },
    { latest: 12, change: 7, min: -8, max: 21 },
  );
  assert.equal(summarise([]).latest, null);
  assert.equal(summarise(levels.slice(-1)).change3hCm, null);
});

test("fetches readings for the nearest stations and survives one failing", async () => {
  const http = fakeHttp({
    "/station/items": STATIONS,
    "stationId=30017&parameterId=sealev_dvr": LEVELS,
    "stationId=30017&parameterId=tw": { type: "FeatureCollection", features: [{ type: "Feature", properties: { observed: "2026-12-13T10:00:00Z", value: 6.1 } }] },
    "stationId=30336": new SourceError("DMI vandstand", "svarede HTTP 500", 500),
  });
  const readings = await readingsNear(lat, lon, 2, http);
  assert.deepEqual(
    readings.map((r) => [r.station.name, r.reference, r.latest?.value ?? null, r.waterTempC, r.error !== null]),
    [["Hornbæk", "DVR90", 12, 6.1, false], ["Københavns Havn", "lokalt nul", null, null, true]],
  );
  assert.ok(http.calls.some((url) => url.includes("period=latest-day")));
});

test("turns a Niord message into a notice", () => {
  const notice = parseMessage(MESSAGE, lat, lon);
  assert.equal(notice?.id, "NW-061-26");
  assert.equal(notice?.title, "Sundet. Helsingør. Fyr slukket");
  assert.deepEqual(notice?.areas, ["Sundet, Danmark"]);
  assert.equal(notice?.publishedAt, "2026-12-10T08:30:00.000Z");
  assert.equal(notice?.details, "Fyr slukket: Fyret på molen er slukket.\nPosition 56° 02,0'N\nVis agtpågivenhed & hold afstand.");
  assert.ok((notice?.distanceKm ?? 9) < 1.5);
  assert.equal(typeLabel(notice as NonNullable<typeof notice>), "Navigationsadvarsel, lokal advarsel");
  assert.equal(parseMessage({ mainType: "NW" }, lat, lon), null);
});

test("measures distance to lines and areas, not just their corners", () => {
  const cable = parseMessage(CABLE, lat, lon);
  assert.ok((cable?.distanceKm ?? 99) > 7 && (cable?.distanceKm ?? 99) < 8.5, `cable is ${cable?.distanceKm} km away`);
  assert.equal(cable?.publishedAt, new Date(1765350000000).toISOString());
  assert.equal(parseMessage(AREA, lat, lon)?.distanceKm, 0);
  assert.equal(parseMessage(GENERAL, lat, lon)?.distanceKm, null);
});

test("strips markup from notice text", () => {
  assert.equal(htmlToText("<div>Linje 1</div><ul><li>a</li><li>b &lt; c</li></ul>"), "Linje 1\na\nb < c");
  assert.equal(htmlToText("&Oslash;resund&nbsp;&#8211; l&#xE6;s &amp;quot; &ukendt;"), "Øresund – læs &quot; &ukendt;");
});

test("asks Niord for the area, falls back to the older address, and sorts by distance", async () => {
  assert.equal(
    messagesUrl("https://niord.example", 56, 12, 111.195, "warnings"),
    "https://niord.example/rest/public/v1/messages?lang=da&dateFormat=ISO_8601&wkt=POLYGON((10.2117%2055.0000%2C%2013.7883%2055.0000%2C%2013.7883%2057.0000%2C%2010.2117%2057.0000%2C%2010.2117%2055.0000))&mainType=NW",
  );
  const http = fakeHttp({
    "niord.dma.dk": new SourceError("Niord", "kunne ikke nås"),
    "nautiskinformation.soefartsstyrelsen.dk": [FAR, CABLE, GENERAL, MESSAGE, AREA, "skrammel"],
  });
  const result = await noticesNear(lat, lon, 30, "all", http);
  assert.deepEqual(result.near.map((n) => n.id), ["NM-776-26", "NW-061-26", "NM-775-26"]);
  assert.deepEqual(result.unplaced.map((n) => n.id), ["abc"]);
  assert.match(http.calls[0] ?? "", /mainType=NW&mainType=NM$/);

  await noticesNear(lat, lon, 30, "notices", http);
  assert.match(http.calls[2] ?? "", /^https:\/\/nautiskinformation\.soefartsstyrelsen\.dk.*mainType=NM$/);
  assert.equal((await noticesNear(lat, lon, 30, "all", fakeHttp({ "/rest/": { messages: [MESSAGE] } }))).near.length, 1);
  await assert.rejects(noticesNear(lat, lon, 30, "all", fakeHttp({ "/rest/": { fejl: true } })), /uventet svar/);
});

test("reads notices from Niord's public server, not the test server", async () => {
  assert.equal(NIORD_BASES[0], "https://niord.dma.dk");
  assert.ok(!NIORD_BASES.some((base) => base.includes("brs2")), "niord.brs2.dk only serves messages marked TEST DATA");

  // Shortened from a real answer from niord.dma.dk, December 2026.
  const live = {
    id: "ce483c6a-9d3f-4c82-97de-8797c65abeb2",
    created: "2026-12-08T12:18:18.000+00:00",
    shortId: "NM-1206-26",
    mainType: "NM",
    type: "PERMANENT_NOTICE",
    status: "PUBLISHED",
    areas: [{ id: 473, parent: { id: 453, descs: [{ lang: "da", name: "Danmark" }] }, descs: [{ lang: "da", name: "Sundet" }] }],
    publishDateFrom: "2026-12-08T13:38:37.000+00:00",
    parts: [
      {
        indexNo: 0,
        type: "DETAILS",
        geometry: {
          type: "FeatureCollection",
          features: [{ type: "Feature", geometry: { type: "Point", coordinates: [12.4588, 56.096183333333336] }, properties: { "name:0:da": "Hornbæk Havn" } }],
        },
        descs: [{ lang: "da", subject: "Normal dybde", details: "<p></p>\n<ul class=\"positions\">\n<li>56&deg; 05,771'N - 012&deg; 27,528'E, Hornb&aelig;k Havn.</li>\n</ul>\n<p></p>" }],
        hideSubject: true,
      },
    ],
    descs: [{ lang: "da", title: "Danmark. Sundet. Hornbæk Havn. Normal dybde.", vicinity: "Hornbæk Havn" }],
  };
  const http = fakeHttp({ "niord.dma.dk": [live] });
  const result = await noticesNear(lat, lon, 30, "all", http);
  assert.ok(http.calls.some((url) => url.startsWith("https://niord.dma.dk/rest/public/v1/messages?")));
  const notice = result.near[0];
  assert.equal(notice?.id, "NM-1206-26");
  assert.equal(notice?.title, "Danmark. Sundet. Hornbæk Havn. Normal dybde.");
  assert.deepEqual(notice?.areas, ["Sundet, Danmark"]);
  assert.equal(notice?.details, "56° 05,771'N - 012° 27,528'E, Hornbæk Havn.");
  assert.equal(notice?.publishedAt, "2026-12-08T13:38:37.000Z");
  assert.ok((notice?.distanceKm ?? 0) > 10 && (notice?.distanceKm ?? 99) < 15, `notice is ${notice?.distanceKm} km away`);
});
