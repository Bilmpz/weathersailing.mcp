import { REPO_URL, VERSION } from "./version.js";

export const USER_AGENT = `weathersailing-mcp/${VERSION} (+${REPO_URL})`;

const TIMEOUT_MS = 20_000;
const CACHE_MAX_ENTRIES = 200;
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

/** A data source answered with an error, or could not be reached. */
export class SourceError extends Error {
  constructor(
    readonly source: string,
    message: string,
    readonly status?: number,
  ) {
    super(`${source}: ${message}`);
    this.name = "SourceError";
  }
}

/** Fetches a JSON document. `ttlMs` says how long an identical request may be answered from memory. */
export type JsonFetcher = (url: string, source: string, ttlMs?: number) => Promise<unknown>;

const cache = new Map<string, { expires: number; value: unknown }>();

export const getJson: JsonFetcher = async (url, source, ttlMs = 5 * MINUTE) => {
  const hit = cache.get(url);
  if (hit && hit.expires > Date.now()) return hit.value;

  let response: Response;
  try {
    response = await fetch(url, {
      headers: { "user-agent": USER_AGENT, accept: "application/geo+json, application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw new SourceError(source, `kunne ikke nås (${error instanceof Error ? error.message : String(error)})`);
  }
  if (!response.ok) throw new SourceError(source, `svarede HTTP ${response.status}`, response.status);

  let value: unknown;
  try {
    value = await response.json();
  } catch {
    throw new SourceError(source, "svarede ikke med gyldig JSON");
  }
  cache.set(url, { expires: Date.now() + ttlMs, value });
  if (cache.size > CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return value;
};

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
