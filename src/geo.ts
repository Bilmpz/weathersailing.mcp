import { isObject } from "./http.js";

const EARTH_RADIUS_KM = 6371.0088;
const KM_PER_DEGREE_LAT = 111.195;

const toRad = (deg: number): number => (deg * Math.PI) / 180;

/** Great-circle distance in kilometres between two WGS84 points. */
export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

const COMPASS = ["N", "NNØ", "NØ", "ØNØ", "Ø", "ØSØ", "SØ", "SSØ", "S", "SSV", "SV", "VSV", "V", "VNV", "NV", "NNV"];

/** Danish 16-point compass name for a bearing in degrees. */
export function compass(degrees: number): string {
  const index = Math.round((((degrees % 360) + 360) % 360) / 22.5) % 16;
  return COMPASS[index] ?? "N";
}

/** Bearing (0-360) that a vector with an eastward part `u` and a northward part `v` points towards. */
export function bearingTowards(u: number, v: number): number {
  return ((Math.atan2(u, v) * 180) / Math.PI + 360) % 360;
}

/** WKT polygon for a box that reaches `radiusKm` in every direction from the point. Longitude comes first. */
export function boxWkt(lat: number, lon: number, radiusKm: number): string {
  const dLat = radiusKm / KM_PER_DEGREE_LAT;
  const dLon = radiusKm / (KM_PER_DEGREE_LAT * Math.max(0.2, Math.cos(toRad(lat))));
  const [w, e, s, n] = [lon - dLon, lon + dLon, lat - dLat, lat + dLat].map((value) => value.toFixed(4)) as [string, string, string, string];
  return `POLYGON((${w} ${s}, ${e} ${s}, ${e} ${n}, ${w} ${n}, ${w} ${s}))`;
}

type Position = [number, number];

function isPosition(value: unknown): value is Position {
  return Array.isArray(value) && value.length >= 2 && typeof value[0] === "number" && typeof value[1] === "number";
}

/** Splits GeoJSON coordinates into paths: a list of positions that are joined by straight segments. */
function collectPaths(coordinates: unknown, separatePoints: boolean, into: Position[][]): void {
  if (isPosition(coordinates)) into.push([[coordinates[0], coordinates[1]]]);
  else if (Array.isArray(coordinates) && coordinates.length > 0 && coordinates.every(isPosition)) {
    if (separatePoints) for (const position of coordinates) into.push([[position[0], position[1]]]);
    else into.push(coordinates.map((position): Position => [position[0], position[1]]));
  } else if (Array.isArray(coordinates)) for (const part of coordinates) collectPaths(part, separatePoints, into);
}

/** Distance in km from a point to a path, measured to the nearest spot on its segments. */
function distanceToPath(path: Position[], lat: number, lon: number): number {
  // Local flat projection around the point: accurate to well under a percent at these distances.
  const scale = Math.cos(toRad(lat));
  const xy = path.map(([pLon, pLat]): Position => [(pLon - lon) * scale * KM_PER_DEGREE_LAT, (pLat - lat) * KM_PER_DEGREE_LAT]);
  let best = Math.min(...xy.map(([x, y]) => Math.hypot(x, y)));
  for (let i = 1; i < xy.length; i++) {
    const [ax, ay] = xy[i - 1] as Position;
    const [bx, by] = xy[i] as Position;
    const lengthSquared = (bx - ax) ** 2 + (by - ay) ** 2;
    if (lengthSquared === 0) continue;
    const t = Math.min(1, Math.max(0, -(ax * (bx - ax) + ay * (by - ay)) / lengthSquared));
    best = Math.min(best, Math.hypot(ax + t * (bx - ax), ay + t * (by - ay)));
  }
  return best;
}

function ringContains(ring: unknown, lat: number, lon: number): boolean {
  if (!Array.isArray(ring)) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a: unknown = ring[i];
    const b: unknown = ring[j];
    if (!isPosition(a) || !isPosition(b)) continue;
    if (a[1] > lat !== b[1] > lat && lon < ((b[0] - a[0]) * (lat - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/**
 * Distance in km from a point to a GeoJSON geometry, feature or feature collection: zero inside
 * a polygon, otherwise the distance to the nearest point, line or edge. Null if there is no geometry.
 */
export function distanceToGeoJson(geo: unknown, lat: number, lon: number): number | null {
  if (!isObject(geo)) return null;
  if (geo.type === "FeatureCollection" && Array.isArray(geo.features)) return nearest(geo.features, lat, lon);
  if (geo.type === "Feature") return distanceToGeoJson(geo.geometry, lat, lon);
  if (geo.type === "GeometryCollection" && Array.isArray(geo.geometries)) return nearest(geo.geometries, lat, lon);

  if (geo.type === "Polygon" && Array.isArray(geo.coordinates) && ringContains(geo.coordinates[0], lat, lon)) return 0;
  if (geo.type === "MultiPolygon" && Array.isArray(geo.coordinates)) {
    for (const polygon of geo.coordinates) if (Array.isArray(polygon) && ringContains(polygon[0], lat, lon)) return 0;
  }
  const paths: Position[][] = [];
  collectPaths(geo.coordinates, geo.type === "MultiPoint", paths);
  if (paths.length === 0) return null;
  return Math.min(...paths.map((path) => distanceToPath(path, lat, lon)));
}

function nearest(parts: unknown[], lat: number, lon: number): number | null {
  const distances = parts.map((part) => distanceToGeoJson(part, lat, lon)).filter((d): d is number => d !== null);
  return distances.length > 0 ? Math.min(...distances) : null;
}
