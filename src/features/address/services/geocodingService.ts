// src/features/address/services/geocodingService.ts
import {
  logHomePujaTrace,
  maskPincode,
  roundCoord,
} from "../../booking/utils/homePujaTrace.ts";

export interface ForwardGeocodeParams {
  addressLine1?: string;
  addressLine2?: string;
  city: string;
  state?: string;
  pincode?: string;
  traceId?: string;
}

export interface GeocodeResult {
  latitude: number | null;
  longitude: number | null;
  matchedLevel?: string | null;
  errorReason?: string | null;
  displayName?: string | null;
}

export interface ReverseGeocodeResult {
  city: string | null;
  state: string | null;
  locality: string | null;
  pincode: string | null;
  formattedAddress: string | null;
  displayName: string | null;
}

interface GeocodeQueryPlan {
  level: string;
  queryString: string;
  queryType: "full_address" | "city_pincode" | "city_state" | "city_only";
}

/**
 * Resolves physical address components to genuine geographic coordinates.
 * Queries OpenStreetMap Nominatim with strict timeout protection.
 * If coordinates cannot be genuinely resolved, returns null without fabricating fallbacks.
 */
export async function forwardGeocodeAddress(
  params: ForwardGeocodeParams,
  timeoutMs = 4000
): Promise<GeocodeResult> {
  const { addressLine1, city, state, pincode, traceId } = params;
  if (!city || !city.trim()) {
    logHomePujaTrace("GEOCODE_ABORT_EMPTY_CITY", {
      traceId: traceId || "none",
      reason: "City is required for geocoding",
    });
    return { latitude: null, longitude: null, matchedLevel: null, errorReason: "empty_city" };
  }

  const cleanLine = addressLine1?.trim();
  const cleanCity = city.trim();
  const cleanState = state?.trim();
  const cleanPin = pincode?.trim();

  // Construct search queries in order of granularity
  const queryPlans: GeocodeQueryPlan[] = [];

  // Level 1: Specific address line + city + pincode
  if (cleanLine && cleanPin) {
    queryPlans.push({
      level: "level_1_full_address",
      queryType: "full_address",
      queryString: `${cleanLine}, ${cleanCity}, ${cleanState ? cleanState + ", " : ""}${cleanPin}, India`,
    });
  } else if (cleanLine) {
    queryPlans.push({
      level: "level_1_full_address",
      queryType: "full_address",
      queryString: `${cleanLine}, ${cleanCity}, ${cleanState ? cleanState + ", " : ""}India`,
    });
  }

  // Level 2: City + Pincode
  if (cleanPin) {
    queryPlans.push({
      level: "level_2_city_pincode",
      queryType: "city_pincode",
      queryString: `${cleanCity}, ${cleanPin}, India`,
    });
  }

  // Level 3: City + State
  if (cleanState) {
    queryPlans.push({
      level: "level_3_city_state",
      queryType: "city_state",
      queryString: `${cleanCity}, ${cleanState}, India`,
    });
  }

  // Level 4: City only
  queryPlans.push({
    level: "level_4_city_only",
    queryType: "city_only",
    queryString: `${cleanCity}, India`,
  });

  logHomePujaTrace("GEOCODE_ATTEMPT_START", {
    traceId: traceId || "none",
    city: cleanCity,
    state: cleanState || "none",
    pincode: maskPincode(cleanPin),
    totalQueryLevels: queryPlans.length,
    planLevels: queryPlans.map((p) => p.level),
  });

  let lastErrorReason: string | null = null;

  for (const plan of queryPlans) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    logHomePujaTrace("GEOCODE_LEVEL_TRY", {
      traceId: traceId || "none",
      level: plan.level,
      queryType: plan.queryType,
      city: cleanCity,
      pincode: maskPincode(cleanPin),
      hasAddressDetails: !!cleanLine,
    });

    try {
      const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(
        plan.queryString
      )}&countrycodes=in&limit=1`;

      const resp = await fetch(url, {
        headers: {
          "User-Agent": "KashiVedaApp/1.0 (contact@kashiveda.com)",
        },
        signal: controller.signal,
      });

      clearTimeout(timer);

      if (resp.ok) {
        const data = await resp.json();
        if (Array.isArray(data) && data.length > 0 && data[0].lat && data[0].lon) {
          const lat = parseFloat(data[0].lat);
          const lon = parseFloat(data[0].lon);
          if (isFinite(lat) && isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
            logHomePujaTrace("GEOCODE_LEVEL_SUCCESS", {
              traceId: traceId || "none",
              matchedLevel: plan.level,
              queryType: plan.queryType,
              latitude: roundCoord(lat),
              longitude: roundCoord(lon),
              city: cleanCity,
              pincode: maskPincode(cleanPin),
            });
            return {
              latitude: lat,
              longitude: lon,
              matchedLevel: plan.level,
              errorReason: null,
              displayName: data[0].display_name || null,
            };
          }
        } else {
          logHomePujaTrace("GEOCODE_LEVEL_EMPTY_RESULT", {
            traceId: traceId || "none",
            level: plan.level,
            city: cleanCity,
            pincode: maskPincode(cleanPin),
          });
        }
      } else {
        lastErrorReason = `HTTP_${resp.status}`;
        logHomePujaTrace("GEOCODE_LEVEL_HTTP_ERROR", {
          traceId: traceId || "none",
          level: plan.level,
          httpStatus: resp.status,
          statusText: resp.statusText,
        });
      }
    } catch (err: any) {
      clearTimeout(timer);
      const isAbort = err?.name === "AbortError";
      lastErrorReason = isAbort ? "timeout" : err?.message || "network_error";
      logHomePujaTrace("GEOCODE_LEVEL_FAILED", {
        traceId: traceId || "none",
        level: plan.level,
        isTimeout: isAbort,
        errorMessage: err?.message || String(err),
      });
    }
  }

  logHomePujaTrace("GEOCODE_EXHAUSTED_NO_MATCH", {
    traceId: traceId || "none",
    city: cleanCity,
    pincode: maskPincode(cleanPin),
    lastErrorReason,
    result: "null_coordinates",
  });

  return {
    latitude: null,
    longitude: null,
    matchedLevel: null,
    errorReason: lastErrorReason || "no_results_found",
  };
}

/**
 * Resolves geographic coordinates (latitude, longitude) to address components.
 * Queries OpenStreetMap Nominatim reverse endpoint with strict timeout protection.
 * Returns null if resolution fails, without fabricating fallbacks.
 */
export async function reverseGeocodeCoordinates(
  latitude: number,
  longitude: number,
  timeoutMs = 4000
): Promise<ReverseGeocodeResult | null> {
  if (
    typeof latitude !== "number" ||
    !isFinite(latitude) ||
    latitude < -90 ||
    latitude > 90 ||
    typeof longitude !== "number" ||
    !isFinite(longitude) ||
    longitude < -180 ||
    longitude > 180
  ) {
    return null;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${latitude}&lon=${longitude}&zoom=18&addressdetails=1`;
    const resp = await fetch(url, {
      headers: {
        "User-Agent": "KashiVedaApp/1.0 (contact@kashiveda.com)",
      },
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (resp.ok) {
      const data = await resp.json();
      const addr = data.address || {};
      const detectedCity =
        addr.city || addr.town || addr.village || addr.county || addr.state_district || null;
      const state = addr.state || null;
      const locality =
        addr.suburb ||
        addr.neighbourhood ||
        addr.residential ||
        addr.subdistrict ||
        addr.road ||
        null;
      const pincode = addr.postcode || null;
      const displayName = data.display_name || null;
      const formattedAddress = displayName || (detectedCity && locality ? `${locality}, ${detectedCity}` : detectedCity || locality);

      return {
        city: detectedCity,
        state,
        locality,
        pincode,
        formattedAddress,
        displayName,
      };
    }
    return null;
  } catch {
    clearTimeout(timer);
    return null;
  }
}
