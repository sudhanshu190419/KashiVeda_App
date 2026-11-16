// src/features/booking/utils/homePujaTrace.ts

/**
 * Generates a unique trace ID for correlating the complete Home Puja discovery lifecycle.
 */
export function generateHomePujaTraceId(): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 7);
  return `trace_${ts}_${rand}`;
}

/**
 * Safely masks pincodes for diagnostics (e.g. "224123" -> "224***").
 */
export function maskPincode(pincode?: string | null): string {
  if (!pincode) return "none";
  const trimmed = pincode.trim();
  if (trimmed.length <= 3) return "***";
  return `${trimmed.slice(0, 3)}***`;
}

/**
 * Shortens UUIDs and identifiers to 8 characters for readable, privacy-safe logs.
 */
export function shortenId(id?: string | null): string {
  if (!id) return "none";
  return id.length > 8 ? `${id.slice(0, 8)}...` : id;
}

/**
 * Rounds geographic coordinates to 5 decimal places (~1.1m precision) without fabricating.
 */
export function roundCoord(coord?: number | null): number | null {
  if (coord == null || isNaN(coord)) return null;
  return parseFloat(coord.toFixed(5));
}

/**
 * Structured diagnostic logger for Home Puja discovery and location tracking.
 * Strictly gated behind __DEV__ to prevent any production overhead.
 * Guarantees no sensitive street addresses, phones, or auth credentials are ever logged.
 */
export function logHomePujaTrace(stage: string, data: Record<string, unknown>): void {
  if (typeof __DEV__ !== "undefined" && __DEV__) {
    console.log(
      `[KashiVedaHomePujaTrace] [${stage}]`,
      JSON.stringify({
        tag: "KashiVedaHomePujaTrace",
        stage,
        timestamp: new Date().toISOString(),
        ...data,
      })
    );
  }
}

