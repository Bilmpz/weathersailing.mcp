import { boxWkt, distanceToGeoJson } from "./geo.js";
import { MINUTE, isObject, type JsonFetcher } from "./http.js";

/**
 * Niord is the Danish system for navigational warnings (NW) and Notices to Mariners (NM).
 * The second address is the one it was published under earlier, kept as a fallback.
 */
export const NIORD_BASES = ["https://niord.brs2.dk", "https://nautiskinformation.soefartsstyrelsen.dk"];
const SOURCE = "Niord";
const MESSAGES_PATH = "/rest/public/v1/messages";

export type NoticeKind = "all" | "warnings" | "notices";

export interface Notice {
  /** Short id such as "NW-061-26", or the internal id when there is none. */
  id: string;
  mainType: string;
  type: string | null;
  title: string;
  areas: string[];
  details: string;
  publishedAt: string | null;
  /** Distance from the asked position; null when the notice has no position. */
  distanceKm: number | null;
}

const TYPE_LABELS: Record<string, string> = {
  LOCAL_WARNING: "lokal advarsel",
  COASTAL_WARNING: "kystadvarsel",
  SUBAREA_WARNING: "områdeadvarsel",
  NAVAREA_WARNING: "NAVAREA-advarsel",
  TEMPORARY_NOTICE: "midlertidig (T)",
  PRELIMINARY_NOTICE: "foreløbig (P)",
  PERMANENT_NOTICE: "permanent",
  MISCELLANEOUS_NOTICE: "diverse",
};

export function typeLabel(notice: Pick<Notice, "mainType" | "type">): string {
  const main = notice.mainType === "NW" ? "Navigationsadvarsel" : notice.mainType === "NM" ? "Efterretning for Søfarende" : notice.mainType;
  const detail = notice.type ? TYPE_LABELS[notice.type] : undefined;
  return detail ? `${main}, ${detail}` : main;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", deg: "°", prime: "′", Prime: "″", middot: "·",
  aelig: "æ", AElig: "Æ", oslash: "ø", Oslash: "Ø", aring: "å", Aring: "Å", eacute: "é", ouml: "ö", auml: "ä", uuml: "ü",
  ndash: "–", mdash: "—", hellip: "…", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”",
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, body: string) => {
    if (body.startsWith("#")) {
      const code = /^#x/i.test(body) ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[body] ?? NAMED_ENTITIES[body.toLowerCase()] ?? match;
  });
}

export function htmlToText(html: string): string {
  return decodeEntities(html.replace(/<\s*(br|\/p|\/div|\/li|\/tr|\/h\d)\s*\/?>/gi, "\n").replace(/<[^>]*>/g, " "))
    .replace(/[ \t\r\f\v\u00a0]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

/** Picks the Danish text when a message carries several languages. */
function pickDesc(descs: unknown): Record<string, unknown> | null {
  if (!Array.isArray(descs)) return null;
  const objects = descs.filter(isObject);
  return objects.find((desc) => desc.lang === "da") ?? objects[0] ?? null;
}

function toIso(value: unknown): string | null {
  const date = typeof value === "number" || typeof value === "string" ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
}

function areaNames(areas: unknown): string[] {
  if (!Array.isArray(areas)) return [];
  const names: string[] = [];
  for (const area of areas) {
    let current: unknown = area;
    const chain: string[] = [];
    for (let depth = 0; isObject(current) && depth < 3; depth++) {
      const name = pickDesc(current.descs)?.name;
      if (typeof name === "string" && name) chain.push(name);
      current = current.parent;
    }
    if (chain.length > 0) names.push(chain.slice(0, 2).join(", "));
  }
  return names;
}

export function parseMessage(raw: unknown, lat: number, lon: number): Notice | null {
  if (!isObject(raw)) return null;
  const parts = Array.isArray(raw.parts) ? raw.parts.filter(isObject) : [];
  const title = pickDesc(raw.descs)?.title;
  const texts: string[] = [];
  const distances: number[] = [];
  for (const part of parts) {
    const desc = pickDesc(part.descs);
    const subject = typeof desc?.subject === "string" && part.hideSubject !== true ? desc.subject.trim() : "";
    const details = typeof desc?.details === "string" ? htmlToText(desc.details) : "";
    const text = [subject, details].filter(Boolean).join(": ");
    if (text) texts.push(text);
    const distance = distanceToGeoJson(part.geometry, lat, lon);
    if (distance !== null) distances.push(distance);
  }
  const id = typeof raw.shortId === "string" && raw.shortId ? raw.shortId : typeof raw.id === "string" ? raw.id : null;
  if (!id) return null;
  return {
    id,
    mainType: typeof raw.mainType === "string" ? raw.mainType : "",
    type: typeof raw.type === "string" ? raw.type : null,
    title: typeof title === "string" && title.trim() ? title.trim() : (texts[0]?.slice(0, 80) ?? id),
    areas: areaNames(raw.areas),
    details: texts.join("\n"),
    publishedAt: toIso(raw.publishDateFrom ?? raw.created),
    distanceKm: distances.length > 0 ? Math.min(...distances) : null,
  };
}

export function messagesUrl(base: string, lat: number, lon: number, radiusKm: number, kind: NoticeKind): string {
  const query = ["lang=da", "dateFormat=ISO_8601", `wkt=${encodeURIComponent(boxWkt(lat, lon, radiusKm))}`];
  if (kind !== "notices") query.push("mainType=NW");
  if (kind !== "warnings") query.push("mainType=NM");
  return `${base}${MESSAGES_PATH}?${query.join("&")}`;
}

export interface NoticesNear {
  /** Notices with a position inside the radius, nearest first. */
  near: Notice[];
  /** Notices without a position. They may or may not concern the area. */
  unplaced: Notice[];
}

let workingBase: string | null = null;

/** Active warnings and notices around a position. */
export async function noticesNear(lat: number, lon: number, radiusKm: number, kind: NoticeKind, http: JsonFetcher): Promise<NoticesNear> {
  const bases = workingBase ? [workingBase, ...NIORD_BASES.filter((base) => base !== workingBase)] : NIORD_BASES;
  let payload: unknown;
  let lastError: unknown;
  for (const base of bases) {
    try {
      payload = await http(messagesUrl(base, lat, lon, radiusKm, kind), SOURCE, 10 * MINUTE);
      workingBase = base;
      break;
    } catch (error) {
      lastError = error;
    }
  }
  if (payload === undefined) throw lastError instanceof Error ? lastError : new Error("Niord kunne ikke nås.");
  const messages = Array.isArray(payload) ? payload : isObject(payload) && Array.isArray(payload.messages) ? payload.messages : null;
  if (!messages) throw new Error("Niord: uventet svar.");

  const notices = messages.map((raw) => parseMessage(raw, lat, lon)).filter((notice): notice is Notice => notice !== null);
  return {
    near: notices
      .filter((notice) => notice.distanceKm !== null && notice.distanceKm <= radiusKm)
      .sort((a, b) => (a.distanceKm ?? 0) - (b.distanceKm ?? 0)),
    unplaced: notices.filter((notice) => notice.distanceKm === null),
  };
}
