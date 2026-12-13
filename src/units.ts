const KNOTS_PER_MS = 1.943844;

export const msToKnots = (ms: number): number => ms * KNOTS_PER_MS;

/** Upper wind-speed limit (m/s) of Beaufort force 0-11; anything above the last is force 12. */
const BEAUFORT_LIMITS = [0.3, 1.6, 3.4, 5.5, 8.0, 10.8, 13.9, 17.2, 20.8, 24.5, 28.5, 32.7];

const BEAUFORT_NAMES = [
  "stille",
  "næsten stille",
  "svag vind",
  "let vind",
  "jævn vind",
  "frisk vind",
  "hård vind",
  "stiv kuling",
  "hård kuling",
  "stormende kuling",
  "storm",
  "stærk storm",
  "orkan",
];

export function beaufort(ms: number): number {
  const force = BEAUFORT_LIMITS.findIndex((limit) => ms < limit);
  return force === -1 ? 12 : force;
}

export function beaufortName(ms: number): string {
  return BEAUFORT_NAMES[beaufort(ms)] ?? "orkan";
}

/** Returns the value if it is a finite number inside the range, otherwise null. Guards against fill values over land. */
export function inRange(value: number | null | undefined, min: number, max: number): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max ? value : null;
}
