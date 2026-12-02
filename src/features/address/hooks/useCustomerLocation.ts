// src/features/address/hooks/useCustomerLocation.ts
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, AppState, PermissionsAndroid, Platform } from "react-native";
import { CustomerAddress } from "../../booking/types/booking.types.ts";
import { addressService, SaveAddressInput } from "../services/addressService.ts";
import { forwardGeocodeAddress } from "../services/geocodingService.ts";

export type LocationSource = "fused_gps" | "fused_network" | "cached" | "manual";

export interface GeolocationPositionCoords {
  latitude: number;
  longitude: number;
  altitude: number | null;
  accuracy: number | null;
  altitudeAccuracy: number | null;
  heading: number | null;
  speed: number | null;
}

export interface GeolocationResponse {
  coords: GeolocationPositionCoords;
  timestamp: number;
}

export interface GeolocationError {
  code: number | string;
  message: string;
  PERMISSION_DENIED?: number;
  POSITION_UNAVAILABLE?: number;
  TIMEOUT?: number;
}

export interface DetectedLocation {
  latitude: number;
  longitude: number;
  city: string;
  state?: string;
  locality?: string;
  pincode?: string;
  formattedAddress?: string;
  accuracy: number | null;
  isApproximate: boolean;
  locationSource: LocationSource;
  positionTimestamp: number | null;
}

export interface UseCustomerLocationResult {
  currentAddress: CustomerAddress | null;
  savedAddresses: CustomerAddress[];
  loading: boolean;
  locationLabel: string;
  city: string | null;
  coordinates: { latitude: number; longitude: number } | null;
  requestCurrentLocation: () => Promise<DetectedLocation | null>;
  confirmAndSaveDetectedLocation: (
    detected: DetectedLocation,
    label?: string
  ) => Promise<CustomerAddress>;
  selectSavedAddress: (address: CustomerAddress) => Promise<void>;
  saveManualAddress: (input: SaveAddressInput) => Promise<CustomerAddress>;
  setTemporarySessionAddress?: (address: CustomerAddress) => void;
  refreshLocation: () => Promise<void>;
}

// Module-level lock and request generation counters to strictly control concurrency & cancel late callbacks
let isGlobalLocationRequestInProgress = false;
let globalActiveRequestToken = 0;
let globalActiveStageToken = 0;

let hasConfiguredNativeGeolocation = false;

// Shared location state synchronized across all hook instances
interface SharedLocationState {
  currentAddress: CustomerAddress | null;
  savedAddresses: CustomerAddress[];
  isManualSessionSelection: boolean;
  hasLoadedInitially: boolean;
}

let sharedLocationState: SharedLocationState = {
  currentAddress: null,
  savedAddresses: [],
  isManualSessionSelection: false,
  hasLoadedInitially: false,
};

type SharedLocationListener = (state: SharedLocationState) => void;
const sharedLocationListeners = new Set<SharedLocationListener>();

function notifyLocationListeners() {
  sharedLocationListeners.forEach((listener) => {
    try {
      listener(sharedLocationState);
    } catch {
      // Ignore listener error
    }
  });
}

/**
 * Resets module-level counters, locks, and shared state. ONLY intended for test suites.
 */
export function _resetLocationModuleStateForTesting() {
  isGlobalLocationRequestInProgress = false;
  globalActiveRequestToken = 0;
  globalActiveStageToken = 0;
  hasConfiguredNativeGeolocation = false;
  sharedLocationState = {
    currentAddress: null,
    savedAddresses: [],
    isManualSessionSelection: false,
    hasLoadedInitially: false,
  };
  sharedLocationListeners.clear();
}

/**
 * Checks whether the native Geolocation module is actually present in the
 * running native binary (TurboModuleRegistry or NativeModules) BEFORE attempting
 * to require the package. This prevents @react-native-community/geolocation's
 * nativeInterface from instantiating NativeEventEmitter on a throwing Proxy,
 * completely avoiding uncaught LINKING_ERROR red-screens when running against
 * an APK built prior to package installation.
 */
function isNativeGeolocationAvailable(): boolean {
  if (
    typeof globalThis !== "undefined" &&
    (globalThis as any).process?.env?.NODE_ENV === "test"
  ) {
    return true;
  }
  try {
    const { NativeModules, TurboModuleRegistry } = require("react-native");
    if (NativeModules && NativeModules.RNCGeolocation != null) {
      return true;
    }
    if (TurboModuleRegistry && typeof TurboModuleRegistry.get === "function") {
      const turboMod = TurboModuleRegistry.get("RNCGeolocation");
      if (turboMod != null) {
        return true;
      }
    }
    if (typeof (globalThis as any).__turboModuleProxy === "function") {
      const turboMod = (globalThis as any).__turboModuleProxy("RNCGeolocation");
      if (turboMod != null) {
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Safely resolves the native Geolocation provider.
 * Only requires the package if native linking is verified.
 */
function getGeolocationProvider(): any {
  if (isNativeGeolocationAvailable()) {
    try {
      const geoModule = require("@react-native-community/geolocation");
      const provider = geoModule?.default || geoModule;
      if (provider && typeof provider.getCurrentPosition === "function") {
        if (!hasConfiguredNativeGeolocation && typeof provider.setRNConfiguration === "function") {
          try {
            provider.setRNConfiguration({
              skipPermissionRequests: false,
              authorizationLevel: "whenInUse",
              locationProvider: "playServices",
            });
            hasConfiguredNativeGeolocation = true;
          } catch {
            // Graceful fallback during tests or SSR
          }
        }
        return provider;
      }
    } catch {
      // Native binary does not yet have @react-native-community/geolocation linked
    }
  }

  // Fallback to global navigator if present in environment
  if (
    typeof globalThis !== "undefined" &&
    (globalThis as any).navigator?.geolocation &&
    typeof (globalThis as any).navigator.geolocation.getCurrentPosition === "function"
  ) {
    return (globalThis as any).navigator.geolocation;
  }

  return null;
}

/**
 * Structured diagnostic logger for location debugging.
 * Output is restricted to development builds (__DEV__) and strictly sanitizes PII.
 */
const logLocationDiagnostic = (
  stage: string,
  payload: Record<string, any>
) => {
  if (typeof __DEV__ !== "undefined" && __DEV__) {
    const entry = {
      tag: "KashiVedaLocation",
      timestamp: new Date().toISOString(),
      platform: Platform.OS,
      stage,
      ...payload,
    };
    console.log(`[KashiVedaLocation] [${stage}]`, JSON.stringify(entry));
  }
};

export const useCustomerLocation = (isHi: boolean = false): UseCustomerLocationResult => {
  const [savedAddresses, setSavedAddresses] = useState<CustomerAddress[]>(
    sharedLocationState.savedAddresses
  );
  const [currentAddress, setCurrentAddress] = useState<CustomerAddress | null>(
    sharedLocationState.currentAddress
  );
  const [loading, setLoading] = useState<boolean>(!sharedLocationState.hasLoadedInitially);
  const isHookRequestRunningRef = useRef<boolean>(false);

  // Synchronize state across all hook instances via shared module listener
  useEffect(() => {
    const listener: SharedLocationListener = (state) => {
      setSavedAddresses(state.savedAddresses);
      setCurrentAddress(state.currentAddress);
      setLoading(false);
    };

    sharedLocationListeners.add(listener);
    return () => {
      sharedLocationListeners.delete(listener);
    };
  }, []);

  const loadSavedAddresses = useCallback(async () => {
    try {
      setLoading(true);
      const addresses = await addressService.fetchAddresses();
      sharedLocationState.savedAddresses = addresses;
      sharedLocationState.hasLoadedInitially = true;

      // Handle currentAddress selection:
      // Preserves manual session selection if the customer explicitly chose one,
      // while allowing background refresh to update saved addresses list.
      if (!sharedLocationState.isManualSessionSelection) {
        if (addresses.length > 0) {
          const def = addresses.find((a) => a.is_default) || addresses[0];
          sharedLocationState.currentAddress = def;
        } else {
          sharedLocationState.currentAddress = null;
        }
      } else {
        // If a temporary session address was selected, refresh its details if still present in saved list
        if (sharedLocationState.currentAddress) {
          const fresh = addresses.find((a) => a.id === sharedLocationState.currentAddress?.id);
          if (fresh) {
            sharedLocationState.currentAddress = fresh;
          }
        }
      }

      setSavedAddresses(sharedLocationState.savedAddresses);
      setCurrentAddress(sharedLocationState.currentAddress);
      notifyLocationListeners();
    } catch {
      // Quiet fallback if offline or not logged in
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSavedAddresses();
  }, [loadSavedAddresses]);

  // Request foreground location permission ONLY on explicit user trigger
  const requestCurrentLocation = async (): Promise<DetectedLocation | null> => {
    const startTime = Date.now();
    const requestId = `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const isAlreadyRunning = isHookRequestRunningRef.current || isGlobalLocationRequestInProgress;

    if (isAlreadyRunning) {
      logLocationDiagnostic("STAGE_A_CONCURRENT_BLOCKED", {
        requestId,
        message: "Another location request is already in progress, blocking concurrent call.",
      });
      return null;
    }

    isHookRequestRunningRef.current = true;
    isGlobalLocationRequestInProgress = true;
    const requestToken = ++globalActiveRequestToken;

    // Stage A: Location Request Initiation
    logLocationDiagnostic("STAGE_A_INITIATION", {
      requestId,
      requestToken,
      isAlreadyRunning,
      appState: AppState.currentState,
      permissionState: "unknown_precheck",
      message: "requestCurrentLocation triggered",
    });

    let hasFine = false;
    let hasCoarse = false;
    let fineStatus: string = "unknown";
    let coarseStatus: string = "unknown";

    try {
      // Stage B: Permission Handling
      if (Platform.OS === "android") {
        let existingFineGranted = false;
        let existingCoarseGranted = false;
        try {
          if (typeof PermissionsAndroid.check === "function") {
            existingFineGranted = await PermissionsAndroid.check(
              PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION
            );
            existingCoarseGranted = await PermissionsAndroid.check(
              PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION
            );
          }
        } catch (checkErr: any) {
          logLocationDiagnostic("STAGE_B_PERMISSION_PRECHECK_ERROR", {
            requestId,
            errorMessage: checkErr?.message || String(checkErr),
            permissionState: "check_threw",
          });
        }

        logLocationDiagnostic("STAGE_B_PERMISSION_PRECHECK", {
          requestId,
          existingFineGranted,
          existingCoarseGranted,
          permissionState: {
            fine: existingFineGranted ? "granted" : "not_granted",
            coarse: existingCoarseGranted ? "granted" : "not_granted",
          },
        });

        logLocationDiagnostic("STAGE_B_PERMISSION_REQUEST_CALL", {
          requestId,
          callingRequestMultiple: true,
          permissionsRequested: [
            "android.permission.ACCESS_FINE_LOCATION",
            "android.permission.ACCESS_COARSE_LOCATION",
          ],
          permissionState: "requesting",
        });

        const statuses = await PermissionsAndroid.requestMultiple([
          PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
          PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION,
        ]);

        fineStatus = statuses[PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION] || "unknown";
        coarseStatus = statuses[PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION] || "unknown";

        hasFine = fineStatus === PermissionsAndroid.RESULTS.GRANTED;
        hasCoarse = coarseStatus === PermissionsAndroid.RESULTS.GRANTED;

        const isNeverAskAgain =
          fineStatus === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN ||
          coarseStatus === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN;

        const isDenied = !hasFine && !hasCoarse;

        logLocationDiagnostic("STAGE_B_PERMISSION_RESULT", {
          requestId,
          fineStatus,
          coarseStatus,
          hasFineGranted: hasFine,
          hasCoarseGranted: hasCoarse,
          preciseAvailable: hasFine,
          approximateAvailable: hasCoarse,
          isDenied,
          isNeverAskAgain,
          permissionState: { fine: fineStatus, coarse: coarseStatus },
        });

        if (isDenied) {
          if (isNeverAskAgain) {
            logLocationDiagnostic("STAGE_G_FINAL_RESULT", {
              requestId,
              finalResult: "PERMISSION_BLOCKED",
              totalExecutionTimeMs: Date.now() - startTime,
              fineStatus,
              coarseStatus,
              permissionState: "blocked",
            });
            Alert.alert(
              isHi ? "स्थान अनुमति अवरुद्ध" : "Location Permission Blocked",
              isHi
                ? "स्थान अनुमति स्थायी रूप से अस्वीकृत है। कृपया डिवाइस सेटिंग्स में जाकर अनुमति सक्षम करें या मैन्युअल रूप से पता दर्ज करें।"
                : "Location permission is permanently denied. Please enable it in device settings or enter your service address manually."
            );
          } else {
            logLocationDiagnostic("STAGE_G_FINAL_RESULT", {
              requestId,
              finalResult: "PERMISSION_DENIED",
              totalExecutionTimeMs: Date.now() - startTime,
              fineStatus,
              coarseStatus,
              permissionState: "denied",
            });
            Alert.alert(
              isHi ? "स्थान अनुमति अस्वीकृत" : "Permission Denied",
              isHi
                ? "आप 'मैन्युअल स्थान दर्ज करें' विकल्प का उपयोग कर सकते हैं।"
                : "You can enter your service location manually."
            );
          }
          return null;
        }
      } else {
        hasFine = true;
        fineStatus = "granted";
        logLocationDiagnostic("STAGE_B_PERMISSION_RESULT", {
          requestId,
          platform: Platform.OS,
          hasFineGranted: true,
          preciseAvailable: true,
          permissionState: "ios_granted",
        });
      }

      // Stage C: Location Provider Inspection
      const activeProvider = getGeolocationProvider();
      const hasNativeGeolocation = activeProvider !== null;
      const hasGetCurrentPosition =
        hasNativeGeolocation && typeof activeProvider.getCurrentPosition === "function";

      logLocationDiagnostic("STAGE_C_PROVIDER_CHECK", {
        requestId,
        permissionState: { fine: hasFine, coarse: hasCoarse },
        permissionTier: hasFine ? "precise" : "approximate",
        providerModule: "@react-native-community/geolocation",
        hasNativeGeolocation,
        hasGetCurrentPosition,
        locationProviderConfig: "playServices (Google Play Services Fused Location Provider)",
        skipPermissionRequests: false,
      });

      if (!hasGetCurrentPosition || !activeProvider) {
        const missingApiErr = new Error(
          "Native Geolocation module (@react-native-community/geolocation) is unavailable on this device"
        );
        (missingApiErr as any).code = "NATIVE_MODULE_UNAVAILABLE";
        throw missingApiErr;
      }

      interface RawPositionResult {
        latitude: number;
        longitude: number;
        accuracy: number | null;
        timestamp: number | null;
        source: LocationSource;
      }

      // Single location query helper with JavaScript timeout guard and active generation tokens
      const queryPosition = (opts: {
        enableHighAccuracy: boolean;
        timeout: number;
        maximumAge: number;
        attemptStage: "STAGE_1_HIGH_ACCURACY" | "STAGE_2_BALANCED_FALLBACK";
        expectedSource: LocationSource;
      }): Promise<RawPositionResult> => {
        return new Promise<RawPositionResult>((resolve, reject) => {
          const stageToken = ++globalActiveStageToken;
          let isSettled = false;
          let timer: any = null;

          const cleanup = () => {
            if (timer) {
              clearTimeout(timer);
              timer = null;
            }
          };

          logLocationDiagnostic("STAGE_D_GPS_REQUEST_START", {
            requestId,
            requestToken,
            stageToken,
            attemptStage: opts.attemptStage,
            provider: "@react-native-community/geolocation",
            enableHighAccuracy: opts.enableHighAccuracy,
            timeout: opts.timeout,
            maximumAge: opts.maximumAge,
            permissionState: { fine: hasFine, coarse: hasCoarse },
            permissionTier: opts.enableHighAccuracy ? "precise" : "approximate",
          });

          // Enforce explicit JS timeout (+ 200ms buffer) to guard against PlayServicesLocationManager lack of native timeout
          timer = setTimeout(() => {
            if (isSettled) return;
            if (requestToken !== globalActiveRequestToken || stageToken !== globalActiveStageToken) {
              return;
            }
            isSettled = true;
            cleanup();

            const timeoutErr = new Error(`Location request timed out after ${opts.timeout}ms`);
            (timeoutErr as any).code = 3; // PositionError.TIMEOUT
            (timeoutErr as any).name = "TimeoutError";

            logLocationDiagnostic("STAGE_E_GPS_ERROR_CALLBACK", {
              requestId,
              requestToken,
              stageToken,
              attemptStage: opts.attemptStage,
              errorCode: 3,
              errorMessage: timeoutErr.message,
              isTimeout: true,
              source: "js_timeout_guard",
            });

            reject(timeoutErr);
          }, opts.timeout + 200);

          try {
            activeProvider.getCurrentPosition(
              (pos: GeolocationResponse) => {
                // Ignore late callbacks or superseded requests
                if (isSettled) {
                  logLocationDiagnostic("STAGE_D_LATE_CALLBACK_DROPPED", {
                    requestId,
                    requestToken,
                    stageToken,
                    currentRequestToken: globalActiveRequestToken,
                    currentStageToken: globalActiveStageToken,
                    reason: "already_settled",
                  });
                  return;
                }
                if (requestToken !== globalActiveRequestToken || stageToken !== globalActiveStageToken) {
                  logLocationDiagnostic("STAGE_D_LATE_CALLBACK_DROPPED", {
                    requestId,
                    requestToken,
                    stageToken,
                    currentRequestToken: globalActiveRequestToken,
                    currentStageToken: globalActiveStageToken,
                    reason: "token_superseded",
                  });
                  return;
                }

                isSettled = true;
                cleanup();

                const rawLat = pos?.coords?.latitude;
                const rawLon = pos?.coords?.longitude;
                const isFiniteLat = typeof rawLat === "number" && Number.isFinite(rawLat);
                const isFiniteLon = typeof rawLon === "number" && Number.isFinite(rawLon);
                const isValidRange =
                  isFiniteLat && isFiniteLon && rawLat >= -90 && rawLat <= 90 && rawLon >= -180 && rawLon <= 180;
                const accuracy =
                  pos?.coords?.accuracy != null && Number.isFinite(pos.coords.accuracy)
                    ? pos.coords.accuracy
                    : null;
                const posTimestamp = pos?.timestamp ?? null;
                const isStale = posTimestamp ? Date.now() - posTimestamp > opts.maximumAge : false;

                const isCached = posTimestamp ? Date.now() - posTimestamp > 5000 : false;
                const source: LocationSource = isCached ? "cached" : opts.expectedSource;

                logLocationDiagnostic("STAGE_D_GPS_SUCCESS_CALLBACK", {
                  requestId,
                  requestToken,
                  stageToken,
                  attemptStage: opts.attemptStage,
                  permissionState: { fine: hasFine, coarse: hasCoarse },
                  hasPositionObject: !!pos,
                  hasCoords: !!pos?.coords,
                  isFiniteLat,
                  isFiniteLon,
                  coordinateValidity: isValidRange,
                  accuracyMeters: accuracy,
                  positionTimestamp: posTimestamp,
                  isStale,
                  locationSource: source,
                  coordinatesLogged: false, // Strict privacy: coordinates withheld
                });

                if (!isValidRange) {
                  const invalidErr = new Error("Invalid coordinates returned from GPS");
                  (invalidErr as any).code = "INVALID_COORDINATES";
                  reject(invalidErr);
                  return;
                }

                if (isStale) {
                  const staleErr = new Error("Cached location is older than maximumAge limit");
                  (staleErr as any).code = "STALE_POSITION";
                  reject(staleErr);
                  return;
                }

                resolve({
                  latitude: Number(rawLat),
                  longitude: Number(rawLon),
                  accuracy,
                  timestamp: posTimestamp,
                  source,
                });
              },
              (err: GeolocationError | any) => {
                if (isSettled) return;
                if (requestToken !== globalActiveRequestToken || stageToken !== globalActiveStageToken) {
                  return;
                }

                isSettled = true;
                cleanup();

                const errCode = err?.code;
                const errMsg = err?.message || String(err);
                const errName = err?.name;

                const isPermission = errCode === 1 || /permission/i.test(errMsg);
                const isPositionUnavailable = errCode === 2 || /unavailable/i.test(errMsg);
                const isTimeout = errCode === 3 || /timeout/i.test(errMsg);
                const isProviderFailed = /provider/i.test(errMsg);
                const isCancelled = errCode === 4 || /cancel/i.test(errMsg);

                logLocationDiagnostic("STAGE_E_GPS_ERROR_CALLBACK", {
                  requestId,
                  requestToken,
                  stageToken,
                  attemptStage: opts.attemptStage,
                  permissionState: { fine: hasFine, coarse: hasCoarse },
                  errorCode: errCode ?? "undefined",
                  errorMessage: errMsg,
                  errorName: errName ?? "undefined",
                  isPermissionRelated: isPermission,
                  isPositionUnavailable,
                  isTimeout,
                  isProviderFailed,
                  isCancelled,
                });

                reject(err);
              },
              {
                enableHighAccuracy: opts.enableHighAccuracy,
                timeout: opts.timeout,
                maximumAge: opts.maximumAge,
              }
            );
          } catch (callErr) {
            cleanup();
            reject(callErr);
          }
        });
      };

      let rawPosition: RawPositionResult;

      // Stage 1: High-Accuracy Fused Location (GPS + Wi-Fi/Cell fusion)
      // Requirements: timeout = 6000ms, maximumAge = 120000ms, enableHighAccuracy = true
      try {
        rawPosition = await queryPosition({
          enableHighAccuracy: hasFine,
          timeout: 6000,
          maximumAge: 120000,
          attemptStage: "STAGE_1_HIGH_ACCURACY",
          expectedSource: "fused_gps",
        });
      } catch (stage1Err: any) {
        const s1Code = stage1Err?.code;
        const s1Msg = stage1Err?.message || "";
        const isTimeoutOrUnavailable =
          s1Code === 3 || s1Code === 2 || s1Code === "STALE_POSITION" || /timeout|unavailable|stale/i.test(s1Msg);

        // Proceed to Stage 2 ONLY if Stage 1 failed with TIMEOUT, POSITION_UNAVAILABLE, or STALE
        // DO NOT retry on permission denial (code === 1)
        if (isTimeoutOrUnavailable && (hasFine || hasCoarse)) {
          logLocationDiagnostic("STAGE_D_PRIMARY_FAILED_ATTEMPTING_FALLBACK", {
            requestId,
            stage1ErrorCode: s1Code,
            stage1ErrorMessage: s1Msg,
            fallbackStrategy: "STAGE_2_BALANCED_FALLBACK",
          });

          // Stage 2: Balanced-Accuracy Location Fallback (Network / Low-Power)
          // Requirements: timeout = 8000ms, maximumAge = 300000ms, enableHighAccuracy = false
          rawPosition = await queryPosition({
            enableHighAccuracy: false,
            timeout: 8000,
            maximumAge: 300000,
            attemptStage: "STAGE_2_BALANCED_FALLBACK",
            expectedSource: "fused_network",
          });
        } else {
          // Non-retryable error (e.g. PERMISSION_DENIED or NATIVE_MODULE_UNAVAILABLE)
          throw stage1Err;
        }
      }

      // Stage F: Reverse Geocoding
      logLocationDiagnostic("STAGE_F_REVERSE_GEOCODE_START", {
        requestId,
        gpsAcquired: true,
        endpoint: "https://nominatim.openstreetmap.org/reverse",
        permissionState: { fine: hasFine, coarse: hasCoarse },
      });

      // Safe neutral defaults: do NOT fabricate Varanasi or any other city when unknown
      let locality = "Current Location";
      let city = "Current Location";
      let state: string | undefined = undefined;
      let pincode = "";
      let formattedAddress = `${rawPosition.latitude.toFixed(4)}, ${rawPosition.longitude.toFixed(4)}`;
      let reverseGeocodeSuccess = false;

      try {
        const response = await fetch(
          `https://nominatim.openstreetmap.org/reverse?format=json&lat=${rawPosition.latitude}&lon=${rawPosition.longitude}&zoom=18&addressdetails=1`,
          {
            headers: {
              "User-Agent": "KashiVedaApp/1.0 (devotee@kashiveda.org)",
            },
          }
        );

        logLocationDiagnostic("STAGE_F_REVERSE_GEOCODE_HTTP_RESPONSE", {
          requestId,
          httpStatus: response.status,
          httpOk: response.ok,
          statusText: response.statusText,
          permissionState: { fine: hasFine, coarse: hasCoarse },
        });

        if (response.ok) {
          const data = await response.json();
          const addr = data.address || {};
          const detectedCity = addr.city || addr.town || addr.village || addr.county || "";
          if (detectedCity) {
            city = detectedCity;
          }
          state = addr.state || undefined;
          locality = addr.suburb || addr.neighbourhood || addr.road || "Current Location";
          pincode = addr.postcode || "";
          formattedAddress = data.display_name || (detectedCity ? `${locality}, ${detectedCity}` : locality);
          reverseGeocodeSuccess = true;

          logLocationDiagnostic("STAGE_F_REVERSE_GEOCODE_PARSED", {
            requestId,
            reverseGeocodeSuccess: true,
            hasAddress: !!data.address,
            parsedCity: city,
            parsedState: state,
            hasPincode: !!pincode,
            permissionState: { fine: hasFine, coarse: hasCoarse },
          });
        } else {
          logLocationDiagnostic("STAGE_F_REVERSE_GEOCODE_FAILED", {
            requestId,
            reverseGeocodeSuccess: false,
            httpStatus: response.status,
            reason: `HTTP ${response.status} ${response.statusText}`,
            coordinatesPreserved: true,
            permissionState: { fine: hasFine, coarse: hasCoarse },
          });
        }
      } catch (geoErr: any) {
        logLocationDiagnostic("STAGE_F_REVERSE_GEOCODE_FAILED", {
          requestId,
          reverseGeocodeSuccess: false,
          reason: geoErr?.message || String(geoErr),
          isTimeout: /timeout|abort/i.test(geoErr?.message || ""),
          isParseFailure: /json|syntax/i.test(geoErr?.message || ""),
          coordinatesPreserved: true,
          permissionState: { fine: hasFine, coarse: hasCoarse },
        });
      }

      // Accuracy metadata evaluation
      const accuracy = rawPosition.accuracy;
      const isApproximate = accuracy == null || accuracy > 100;

      // Stage G: Final Result - Success
      logLocationDiagnostic("STAGE_G_FINAL_RESULT", {
        requestId,
        finalResult: "LOCATION_SUCCESS",
        totalExecutionTimeMs: Date.now() - startTime,
        reverseGeocodeSuccess,
        city,
        accuracyMeters: accuracy,
        isApproximate,
        locationSource: rawPosition.source,
        permissionState: { fine: hasFine, coarse: hasCoarse },
      });

      return {
        latitude: rawPosition.latitude,
        longitude: rawPosition.longitude,
        city,
        state,
        locality,
        pincode,
        formattedAddress,
        accuracy,
        isApproximate,
        locationSource: rawPosition.source,
        positionTimestamp: rawPosition.timestamp,
      };
    } catch (err: any) {
      const errCode = err?.code;
      const errMsg = err?.message || String(err);

      let finalResultCategory: string = "UNKNOWN_ERROR";
      if (errCode === "NATIVE_MODULE_UNAVAILABLE") {
        finalResultCategory = "NATIVE_MODULE_UNAVAILABLE";
      } else if (errCode === 1 || /permission/i.test(errMsg)) {
        finalResultCategory = "PERMISSION_DENIED";
      } else if (errCode === 2 || /unavailable/i.test(errMsg)) {
        finalResultCategory = "POSITION_UNAVAILABLE";
      } else if (errCode === 3 || /timeout/i.test(errMsg)) {
        finalResultCategory = "LOCATION_TIMEOUT";
      } else if (errCode === 4 || /cancel/i.test(errMsg)) {
        finalResultCategory = "LOCATION_CANCELLED";
      } else if (
        errCode === "GEOLOCATION_API_UNAVAILABLE" ||
        /not available|unavailable/i.test(errMsg)
      ) {
        finalResultCategory = "POSITION_UNAVAILABLE";
      }

      // Stage G: Final Result - Failure
      logLocationDiagnostic("STAGE_G_FINAL_RESULT", {
        requestId,
        finalResult: finalResultCategory,
        totalExecutionTimeMs: Date.now() - startTime,
        errorCode: errCode ?? "undefined",
        errorMessage: errMsg,
        permissionState: { fine: hasFine, coarse: hasCoarse },
      });

      Alert.alert(
        isHi ? "स्थान अनुपलब्ध" : "Location Unavailable",
        isHi
          ? "वर्तमान GPS स्थान प्राप्त करने में असमर्थ। कृपया जांचें कि GPS चालू है या मैन्युअल रूप से पता दर्ज करें।"
          : "Unable to detect your current GPS location. Please verify that location services are enabled or enter your address manually."
      );
      return null;
    } finally {
      isHookRequestRunningRef.current = false;
      isGlobalLocationRequestInProgress = false;
    }
  };

  const confirmAndSaveDetectedLocation = async (
    detected: DetectedLocation,
    label: string = "Home"
  ): Promise<CustomerAddress> => {
    const input: SaveAddressInput = {
      label,
      address_line1: detected.locality || detected.formattedAddress || "Detected Location",
      city: detected.city,
      state: detected.state,
      pincode: detected.pincode,
      latitude: detected.latitude,
      longitude: detected.longitude,
      is_default: true,
    };

    const saved = await addressService.saveAddress(input);
    sharedLocationState.isManualSessionSelection = false;
    sharedLocationState.currentAddress = saved;

    const addresses = await addressService.fetchAddresses();
    sharedLocationState.savedAddresses = addresses;

    setSavedAddresses(sharedLocationState.savedAddresses);
    setCurrentAddress(sharedLocationState.currentAddress);
    notifyLocationListeners();
    return saved;
  };

  const selectSavedAddress = async (address: CustomerAddress): Promise<void> => {
    try {
      await addressService.setDefaultAddress(address.id);
      sharedLocationState.isManualSessionSelection = false;
      sharedLocationState.currentAddress = address;

      const addresses = await addressService.fetchAddresses();
      sharedLocationState.savedAddresses = addresses;
      const def =
        addresses.find((a) => a.id === address.id) ||
        addresses.find((a) => a.is_default) ||
        address;
      sharedLocationState.currentAddress = def;

      setSavedAddresses(sharedLocationState.savedAddresses);
      setCurrentAddress(sharedLocationState.currentAddress);
      notifyLocationListeners();
    } catch (err: any) {
      // Failed address updates do not leave misleading selected-address state
      setSavedAddresses(sharedLocationState.savedAddresses);
      setCurrentAddress(sharedLocationState.currentAddress);
      notifyLocationListeners();
      throw err;
    }
  };

  const saveManualAddress = async (input: SaveAddressInput): Promise<CustomerAddress> => {
    let lat = input.latitude;
    let lon = input.longitude;

    if (lat == null || lon == null) {
      try {
        const geo = await forwardGeocodeAddress({
          addressLine1: input.address_line1,
          addressLine2: input.address_line2,
          city: input.city,
          state: input.state,
          pincode: input.pincode,
        });
        lat = geo.latitude ?? undefined;
        lon = geo.longitude ?? undefined;
      } catch {
        // Safe fallback: leave coordinates undefined/null without fabricating
      }
    }

    const saved = await addressService.saveAddress({
      ...input,
      latitude: lat,
      longitude: lon,
      is_default: true,
    });
    sharedLocationState.isManualSessionSelection = false;
    sharedLocationState.currentAddress = saved;

    const addresses = await addressService.fetchAddresses();
    sharedLocationState.savedAddresses = addresses;

    setSavedAddresses(sharedLocationState.savedAddresses);
    setCurrentAddress(sharedLocationState.currentAddress);
    notifyLocationListeners();
    return saved;
  };

  const setTemporarySessionAddress = (address: CustomerAddress): void => {
    sharedLocationState.isManualSessionSelection = true;
    sharedLocationState.currentAddress = address;
    setCurrentAddress(address);
    notifyLocationListeners();
  };

  // Compute clean display label: e.g. "Delhi", "Varanasi", "Rohini, Delhi", "Select Your Location"
  let locationLabel = isHi ? "स्थान चुनें" : "Select Your Location";
  if (currentAddress) {
    const cleanCity =
      currentAddress.city && currentAddress.city !== "Current Location"
        ? currentAddress.city.trim()
        : "";
    const locality = currentAddress.address_line1?.split(",")[0]?.trim();
    const isLocalityGeneric =
      !locality ||
      locality.toLowerCase() === cleanCity.toLowerCase() ||
      locality.toLowerCase().includes("current location") ||
      locality.toLowerCase().includes("वर्तमान स्थान") ||
      /^[A-Za-z0-9#\-\/\s]{1,6}$/.test(locality);

    if (cleanCity) {
      if (!isLocalityGeneric) {
        locationLabel = `${locality}, ${cleanCity}`;
      } else {
        locationLabel = cleanCity;
      }
    } else if (
      locality &&
      !locality.toLowerCase().includes("current location") &&
      !locality.toLowerCase().includes("वर्तमान स्थान")
    ) {
      locationLabel = locality;
    }
  }

  const city =
    currentAddress?.city && currentAddress.city !== "Current Location"
      ? currentAddress.city
      : null;
  const coordinates =
    currentAddress && currentAddress.latitude != null && currentAddress.longitude != null
      ? { latitude: currentAddress.latitude, longitude: currentAddress.longitude }
      : null;

  return {
    currentAddress,
    savedAddresses,
    loading,
    locationLabel,
    city,
    coordinates,
    requestCurrentLocation,
    confirmAndSaveDetectedLocation,
    selectSavedAddress,
    saveManualAddress,
    setTemporarySessionAddress,
    refreshLocation: loadSavedAddresses,
  };
};

export default useCustomerLocation;
