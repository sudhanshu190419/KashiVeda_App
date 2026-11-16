// src/features/discovery/utils/panditSorting.ts
import { PanditSummary } from "../types/discovery.ts";

export interface CoordinatesLike {
  latitude?: number | null;
  longitude?: number | null;
}

/**
 * Canonically sorts pandits matching Migration 082's distance-first ordering:
 * 1. If customer coordinates are provided:
 *    - Primary: Distance in ascending order (closest pandit first).
 *      Pandits with missing distance/coordinates sort last (NULLS LAST).
 *    - Secondary: Rating average DESC (coalesced to 4.2).
 *    - Tertiary: Review count DESC.
 *    - Quaternary: Years of experience DESC.
 *    - Deterministic tie-breaker: Display name ASC.
 * 2. If customer coordinates are NOT provided:
 *    - Primary: Rating average DESC (coalesced to 4.2).
 *    - Secondary: Review count DESC.
 *    - Tertiary: Years of experience DESC.
 *    - Deterministic tie-breaker: Display name ASC.
 */
export function sortPanditsCanonical(
  pandits: PanditSummary[],
  coords?: CoordinatesLike | null
): PanditSummary[] {
  if (!pandits || pandits.length === 0) return [];
  const result = [...pandits];
  const hasCoords = coords?.latitude != null && coords?.longitude != null;

  result.sort((a, b) => {
    if (hasCoords) {
      if (a.distance_km != null && b.distance_km != null) {
        if (a.distance_km !== b.distance_km) {
          return a.distance_km - b.distance_km;
        }
        // Distance tied: proceed to secondary
      } else if (a.distance_km != null) {
        return -1; // Known distance before missing distance
      } else if (b.distance_km != null) {
        return 1; // Missing distance after known distance
      }
    }

    // Secondary: Rating average (coalesced to 4.2)
    const ratingA = a.rating_avg != null ? Number(a.rating_avg) : 4.2;
    const ratingB = b.rating_avg != null ? Number(b.rating_avg) : 4.2;
    const ratingDiff = ratingB - ratingA;
    if (Math.abs(ratingDiff) > 0.01) {
      return ratingDiff;
    }

    // Tertiary: Review count DESC
    const countA = a.rating_count != null ? Number(a.rating_count) : 0;
    const countB = b.rating_count != null ? Number(b.rating_count) : 0;
    const countDiff = countB - countA;
    if (countDiff !== 0) {
      return countDiff;
    }

    // Quaternary: Years of experience DESC
    const expA = a.years_experience != null ? Number(a.years_experience) : 0;
    const expB = b.years_experience != null ? Number(b.years_experience) : 0;
    const expDiff = expB - expA;
    if (expDiff !== 0) {
      return expDiff;
    }

    // Tie-breaker: Display name ASC
    const nameA = a.display_name || "";
    const nameB = b.display_name || "";
    return nameA.localeCompare(nameB);
  });

  return result;
}

