import type { StationDto, StationFuel, StationsResponse } from "../types";
import type { FreshnessInfo } from "../freshness";

/**
 * Extracts the latest observedAt ISO timestamp from a station's fuels array.
 */
export function getLatestObservation(station: StationDto): string | null {
  if (!station.fuels || station.fuels.length === 0) return null;
  return station.fuels.reduce((latest: string | null, f: StationFuel) => {
    if (!latest) return f.observedAt;
    return new Date(f.observedAt).getTime() > new Date(latest).getTime()
      ? f.observedAt
      : latest;
  }, null);
}

/**
 * Formats station freshness text according to Ledger Slate rules:
 * - Fresh (<= 2h): "Updated 17m ago"
 * - Aging (2-6h): "Updated 4h ago · Aging"
 * - Stale (> 6h): "Updated 9h ago · Stale"
 * No decorative healthy "Fresh" badge.
 */
export function formatMapFreshnessText(freshness: FreshnessInfo | null): string | null {
  if (!freshness) return null;
  if (freshness.level === "aging") {
    return `${freshness.relativeText} · Aging`;
  }
  if (freshness.level === "stale") {
    return `${freshness.relativeText} · Stale`;
  }
  return freshness.relativeText;
}

/** Keep a recently refreshed fleet in memory between two-hour collections.
 * A delayed request, stale CDN response or single-club update must not extend
 * the lifetime of the previous fleet. Recheck older data after five minutes.
 */
export function stationCacheSeconds({ stations }: StationsResponse, now = Date.now()): number {
  if (!stations.length) return 300;
  const times = stations.map((station) => Date.parse(getLatestObservation(station) ?? "") || 0);
  times.sort((a, b) => b - a);
  const fleetTime = times[Math.ceil(times.length * 0.8) - 1] ?? 0;
  const ageSeconds = Math.max(0, Math.floor((now - fleetTime) / 1000));
  return Math.max(300, 90 * 60 - ageSeconds);
}
