// __tests__/location_diagnostic_logging.test.tsx
import React from "react";
import { Alert, PermissionsAndroid, Platform } from "react-native";
import ReactTestRenderer, { act } from "react-test-renderer";
import Geolocation from "@react-native-community/geolocation";
import {
  useCustomerLocation,
  _resetLocationModuleStateForTesting,
} from "../src/features/address/hooks/useCustomerLocation.ts";
import { LocationSelectorModal } from "../src/features/address/components/LocationSelectorModal.tsx";
import { addressService } from "../src/features/address/services/addressService.ts";

jest.mock("../src/features/address/services/addressService.ts", () => ({
  addressService: {
    fetchAddresses: jest.fn(() => Promise.resolve([])),
    saveAddress: jest.fn((input) => Promise.resolve({ id: "mock-addr-1", ...input })),
    setDefaultAddress: jest.fn(() => Promise.resolve()),
  },
}));

describe("KashiVeda Two-Stage Location Acquisition & Diagnostic Logging Suite (18 Scenarios)", () => {
  const originalPlatform = Platform.OS;
  const originalFetch = globalThis.fetch;
  const originalGetCurrentPosition = Geolocation.getCurrentPosition;
  const originalSetRNConfiguration = Geolocation.setRNConfiguration;

  let consoleLogSpy: jest.SpyInstance;
  let loggedEntries: Array<{ stage: string; payload: any }> = [];
  let currentHook: ReturnType<typeof useCustomerLocation> | null = null;

  function TestHookComponent({ isHi = false }: { isHi?: boolean }) {
    currentHook = useCustomerLocation(isHi);
    return null;
  }

  beforeEach(() => {
    jest.clearAllMocks();
    _resetLocationModuleStateForTesting();
    loggedEntries = [];
    currentHook = null;
    (Platform as any).OS = "android";
    jest.spyOn(Alert, "alert").mockImplementation(() => {});

    consoleLogSpy = jest.spyOn(console, "log").mockImplementation((...args: any[]) => {
      const firstArg = String(args[0] || "");
      if (firstArg.startsWith("[KashiVedaLocation]")) {
        try {
          const jsonPayload = JSON.parse(args[1] || "{}");
          loggedEntries.push({
            stage: firstArg.replace("[KashiVedaLocation] [", "").replace("]", ""),
            payload: jsonPayload,
          });
        } catch {
          loggedEntries.push({ stage: firstArg, payload: args[1] });
        }
      }
    });
  });

  afterEach(() => {
    (Platform as any).OS = originalPlatform;
    globalThis.fetch = originalFetch;
    Geolocation.getCurrentPosition = originalGetCurrentPosition;
    Geolocation.setRNConfiguration = originalSetRNConfiguration;
    consoleLogSpy.mockRestore();
    _resetLocationModuleStateForTesting();
  });

  // --------------------------------------------------------------------------
  // Scenario 1: Correct playServices configuration (locationProvider: 'playServices')
  // --------------------------------------------------------------------------
  it("Scenario 1: configures @react-native-community/geolocation with locationProvider: 'playServices'", async () => {
    const setRNConfigurationSpy = jest.spyOn(Geolocation, "setRNConfiguration");

    jest.spyOn(PermissionsAndroid, "requestMultiple").mockResolvedValueOnce({
      "android.permission.ACCESS_FINE_LOCATION": "granted",
      "android.permission.ACCESS_COARSE_LOCATION": "granted",
    } as any);

    jest.spyOn(Geolocation, "getCurrentPosition").mockImplementationOnce((success: any) => {
      success({
        coords: { latitude: 28.6139, longitude: 77.209, accuracy: 10 },
        timestamp: Date.now(),
      });
    });

    await act(async () => {
      ReactTestRenderer.create(<TestHookComponent />);
    });

    await act(async () => {
      await currentHook!.requestCurrentLocation();
    });

    expect(setRNConfigurationSpy).toHaveBeenCalledWith({
      skipPermissionRequests: false,
      authorizationLevel: "whenInUse",
      locationProvider: "playServices",
    });

    const stageC = loggedEntries.find((e) => e.payload.stage === "STAGE_C_PROVIDER_CHECK");
    expect(stageC).toBeDefined();
    expect(stageC?.payload.locationProviderConfig).toContain("playServices");
  });

  // --------------------------------------------------------------------------
  // Scenario 2: Stage 1 high-accuracy success
  // --------------------------------------------------------------------------
  it("Scenario 2: Stage 1 high-accuracy success yields locationSource: 'fused_gps' with 6000ms timeout", async () => {
    jest.spyOn(PermissionsAndroid, "requestMultiple").mockResolvedValueOnce({
      "android.permission.ACCESS_FINE_LOCATION": "granted",
      "android.permission.ACCESS_COARSE_LOCATION": "granted",
    } as any);

    let stage1Options: any;
    jest.spyOn(Geolocation, "getCurrentPosition").mockImplementationOnce((success: any, _err: any, opts: any) => {
      stage1Options = opts;
      success({
        coords: { latitude: 28.6139, longitude: 77.209, accuracy: 12 },
        timestamp: Date.now(),
      });
    });

    globalThis.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ address: { city: "New Delhi" } }),
      } as any)
    );

    await act(async () => {
      ReactTestRenderer.create(<TestHookComponent />);
    });

    let res: any;
    await act(async () => {
      res = await currentHook!.requestCurrentLocation();
    });

    expect(stage1Options?.enableHighAccuracy).toBe(true);
    expect(stage1Options?.timeout).toBe(6000);
    expect(stage1Options?.maximumAge).toBe(120000);

    expect(res).not.toBeNull();
    expect(res.locationSource).toBe("fused_gps");
    expect(res.isApproximate).toBe(false);
    expect(res.accuracy).toBe(12);

    const stageD = loggedEntries.find((e) => e.payload.stage === "STAGE_D_GPS_REQUEST_START");
    expect(stageD?.payload.attemptStage).toBe("STAGE_1_HIGH_ACCURACY");
  });

  // --------------------------------------------------------------------------
  // Scenario 3: Stage 1 cache hit (locationSource: 'cached')
  // --------------------------------------------------------------------------
  it("Scenario 3: Stage 1 returns locationSource: 'cached' when hardware provides recent cached fix", async () => {
    jest.spyOn(PermissionsAndroid, "requestMultiple").mockResolvedValueOnce({
      "android.permission.ACCESS_FINE_LOCATION": "granted",
      "android.permission.ACCESS_COARSE_LOCATION": "granted",
    } as any);

    const cachedTimestamp = Date.now() - 30000; // 30 seconds ago (< 120000ms maxAge)
    jest.spyOn(Geolocation, "getCurrentPosition").mockImplementationOnce((success: any) => {
      success({
        coords: { latitude: 28.6139, longitude: 77.209, accuracy: 15 },
        timestamp: cachedTimestamp,
      });
    });

    globalThis.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ address: { city: "New Delhi" } }),
      } as any)
    );

    await act(async () => {
      ReactTestRenderer.create(<TestHookComponent />);
    });

    let res: any;
    await act(async () => {
      res = await currentHook!.requestCurrentLocation();
    });

    expect(res).not.toBeNull();
    expect(res.locationSource).toBe("cached");
    expect(res.positionTimestamp).toBe(cachedTimestamp);
  });

  // --------------------------------------------------------------------------
  // Scenario 4: Stage 1 timeout triggers Stage 2 fallback
  // --------------------------------------------------------------------------
  it("Scenario 4: Stage 1 timeout triggers Stage 2 fallback with STAGE_D_PRIMARY_FAILED_ATTEMPTING_FALLBACK", async () => {
    jest.spyOn(PermissionsAndroid, "requestMultiple").mockResolvedValueOnce({
      "android.permission.ACCESS_FINE_LOCATION": "granted",
      "android.permission.ACCESS_COARSE_LOCATION": "granted",
    } as any);

    let stageCalls = 0;
    let stage2Options: any;

    jest.spyOn(Geolocation, "getCurrentPosition").mockImplementation((success: any, error: any, opts: any) => {
      stageCalls++;
      if (stageCalls === 1) {
        // Stage 1 times out
        error({ code: 3, message: "Location request timed out after 6000ms" });
      } else {
        // Stage 2 called with fallback options
        stage2Options = opts;
        success({
          coords: { latitude: 28.6139, longitude: 77.209, accuracy: 25 },
          timestamp: Date.now(),
        });
      }
    });

    globalThis.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ address: { city: "New Delhi" } }),
      } as any)
    );

    await act(async () => {
      ReactTestRenderer.create(<TestHookComponent />);
    });

    let res: any;
    await act(async () => {
      res = await currentHook!.requestCurrentLocation();
    });

    expect(stageCalls).toBe(2);
    expect(stage2Options?.enableHighAccuracy).toBe(false);
    expect(stage2Options?.timeout).toBe(8000);
    expect(stage2Options?.maximumAge).toBe(300000);

    const fallbackLog = loggedEntries.find(
      (e) => e.payload.stage === "STAGE_D_PRIMARY_FAILED_ATTEMPTING_FALLBACK"
    );
    expect(fallbackLog).toBeDefined();
    expect(fallbackLog?.payload.fallbackStrategy).toBe("STAGE_2_BALANCED_FALLBACK");
    expect(res).not.toBeNull();
  });

  // --------------------------------------------------------------------------
  // Scenario 5: Stage 2 network/balanced success (locationSource: 'fused_network')
  // --------------------------------------------------------------------------
  it("Scenario 5: Stage 2 network/balanced success returns locationSource: 'fused_network'", async () => {
    jest.spyOn(PermissionsAndroid, "requestMultiple").mockResolvedValueOnce({
      "android.permission.ACCESS_FINE_LOCATION": "granted",
      "android.permission.ACCESS_COARSE_LOCATION": "granted",
    } as any);

    let callCount = 0;
    jest.spyOn(Geolocation, "getCurrentPosition").mockImplementation((success: any, error: any) => {
      callCount++;
      if (callCount === 1) {
        error({ code: 2, message: "GPS position unavailable" });
      } else {
        success({
          coords: { latitude: 28.5355, longitude: 77.391, accuracy: 250 }, // Cell/Wi-Fi > 100m
          timestamp: Date.now(),
        });
      }
    });

    globalThis.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ address: { city: "Noida" } }),
      } as any)
    );

    await act(async () => {
      ReactTestRenderer.create(<TestHookComponent />);
    });

    let res: any;
    await act(async () => {
      res = await currentHook!.requestCurrentLocation();
    });

    expect(res).not.toBeNull();
    expect(res.locationSource).toBe("fused_network");
    expect(res.isApproximate).toBe(true); // accuracy > 100m
    expect(res.accuracy).toBe(250);
  });

  // --------------------------------------------------------------------------
  // Scenario 6: Stage 2 timeout sets LOCATION_TIMEOUT
  // --------------------------------------------------------------------------
  it("Scenario 6: Stage 2 timeout sets LOCATION_TIMEOUT, logs error, returns null", async () => {
    jest.spyOn(PermissionsAndroid, "requestMultiple").mockResolvedValueOnce({
      "android.permission.ACCESS_FINE_LOCATION": "granted",
      "android.permission.ACCESS_COARSE_LOCATION": "granted",
    } as any);

    jest.spyOn(Geolocation, "getCurrentPosition").mockImplementation((_success: any, error: any) => {
      error({
        code: 3,
        message: "Location request timed out",
      });
    });

    await act(async () => {
      ReactTestRenderer.create(<TestHookComponent />);
    });

    let res: any;
    await act(async () => {
      res = await currentHook!.requestCurrentLocation();
    });

    expect(res).toBeNull();

    const stageG = loggedEntries.find((e) => e.payload.stage === "STAGE_G_FINAL_RESULT");
    expect(stageG?.payload.finalResult).toBe("LOCATION_TIMEOUT");
    expect(stageG?.payload.errorCode).toBe(3);
    expect(Alert.alert).toHaveBeenCalledWith("Location Unavailable", expect.any(String));
  });

  // --------------------------------------------------------------------------
  // Scenario 7: Both stages fail (returns null, alert shown exactly once)
  // --------------------------------------------------------------------------
  it("Scenario 7: both stages fail returns null and displays alert exactly once", async () => {
    jest.spyOn(PermissionsAndroid, "requestMultiple").mockResolvedValueOnce({
      "android.permission.ACCESS_FINE_LOCATION": "granted",
      "android.permission.ACCESS_COARSE_LOCATION": "granted",
    } as any);

    let attempts = 0;
    jest.spyOn(Geolocation, "getCurrentPosition").mockImplementation((_success: any, error: any) => {
      attempts++;
      error({
        code: 2,
        message: "No provider available",
      });
    });

    await act(async () => {
      ReactTestRenderer.create(<TestHookComponent />);
    });

    let res: any;
    await act(async () => {
      res = await currentHook!.requestCurrentLocation();
    });

    expect(res).toBeNull();
    expect(attempts).toBe(2); // Attempted Stage 1, then Stage 2
    expect(Alert.alert).toHaveBeenCalledTimes(1); // Alert shown only once
  });

  // --------------------------------------------------------------------------
  // Scenario 8: Permission denial prevents retries (never calls Stage 2)
  // --------------------------------------------------------------------------
  it("Scenario 8: permission denial prevents retries, never calls Stage 2, returns null", async () => {
    jest.spyOn(PermissionsAndroid, "requestMultiple").mockResolvedValueOnce({
      "android.permission.ACCESS_FINE_LOCATION": "denied",
      "android.permission.ACCESS_COARSE_LOCATION": "denied",
    } as any);

    const getCurrentPositionSpy = jest.spyOn(Geolocation, "getCurrentPosition");

    await act(async () => {
      ReactTestRenderer.create(<TestHookComponent />);
    });

    let res: any;
    await act(async () => {
      res = await currentHook!.requestCurrentLocation();
    });

    expect(res).toBeNull();
    expect(getCurrentPositionSpy).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenCalledWith(
      "Permission Denied",
      "You can enter your service location manually."
    );

    const stageG = loggedEntries.find((e) => e.payload.stage === "STAGE_G_FINAL_RESULT");
    expect(stageG?.payload.finalResult).toBe("PERMISSION_DENIED");
  });

  // --------------------------------------------------------------------------
  // Scenario 9: Permanent permission denial (never_ask_again, settings guidance)
  // --------------------------------------------------------------------------
  it("Scenario 9: permanent denial (never_ask_again) guides user to device settings", async () => {
    jest.spyOn(PermissionsAndroid, "requestMultiple").mockResolvedValueOnce({
      "android.permission.ACCESS_FINE_LOCATION": "never_ask_again",
      "android.permission.ACCESS_COARSE_LOCATION": "never_ask_again",
    } as any);

    await act(async () => {
      ReactTestRenderer.create(<TestHookComponent />);
    });

    let res: any;
    await act(async () => {
      res = await currentHook!.requestCurrentLocation();
    });

    expect(res).toBeNull();
    expect(Alert.alert).toHaveBeenCalledWith(
      "Location Permission Blocked",
      expect.stringContaining("device settings")
    );

    const stageG = loggedEntries.find((e) => e.payload.stage === "STAGE_G_FINAL_RESULT");
    expect(stageG?.payload.finalResult).toBe("PERMISSION_BLOCKED");
  });

  // --------------------------------------------------------------------------
  // Scenario 10: Accuracy metadata present on DetectedLocation
  // --------------------------------------------------------------------------
  it("Scenario 10: DetectedLocation includes accuracy, isApproximate, locationSource, and positionTimestamp", async () => {
    jest.spyOn(PermissionsAndroid, "requestMultiple").mockResolvedValueOnce({
      "android.permission.ACCESS_FINE_LOCATION": "granted",
      "android.permission.ACCESS_COARSE_LOCATION": "granted",
    } as any);

    const now = Date.now();
    jest.spyOn(Geolocation, "getCurrentPosition").mockImplementationOnce((success: any) => {
      success({
        coords: { latitude: 25.3176, longitude: 82.9739, accuracy: 15 },
        timestamp: now,
      });
    });

    globalThis.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ address: { city: "Varanasi" } }),
      } as any)
    );

    await act(async () => {
      ReactTestRenderer.create(<TestHookComponent />);
    });

    let res: any;
    await act(async () => {
      res = await currentHook!.requestCurrentLocation();
    });

    expect(res).not.toBeNull();
    expect(res).toHaveProperty("accuracy", 15);
    expect(res).toHaveProperty("isApproximate", false);
    expect(res).toHaveProperty("locationSource", "fused_gps");
    expect(res).toHaveProperty("positionTimestamp", now);
  });

  // --------------------------------------------------------------------------
  // Scenario 11: Stale position rejection (older than maximumAge)
  // --------------------------------------------------------------------------
  it("Scenario 11: cached position older than maximumAge is rejected as STALE_POSITION", async () => {
    jest.spyOn(PermissionsAndroid, "requestMultiple").mockResolvedValueOnce({
      "android.permission.ACCESS_FINE_LOCATION": "granted",
      "android.permission.ACCESS_COARSE_LOCATION": "granted",
    } as any);

    let callCount = 0;
    jest.spyOn(Geolocation, "getCurrentPosition").mockImplementation((success: any) => {
      callCount++;
      if (callCount === 1) {
        // Stage 1 gives stale position (300,000ms old > 120,000ms maxAge)
        success({
          coords: { latitude: 28.6139, longitude: 77.209, accuracy: 10 },
          timestamp: Date.now() - 300000,
        });
      } else {
        // Stage 2 gives fresh position
        success({
          coords: { latitude: 28.6139, longitude: 77.209, accuracy: 50 },
          timestamp: Date.now(),
        });
      }
    });

    globalThis.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ address: { city: "New Delhi" } }),
      } as any)
    );

    await act(async () => {
      ReactTestRenderer.create(<TestHookComponent />);
    });

    let res: any;
    await act(async () => {
      res = await currentHook!.requestCurrentLocation();
    });

    // Verify fallback from stale position occurred
    expect(callCount).toBe(2);
    const fallbackLog = loggedEntries.find(
      (e) => e.payload.stage === "STAGE_D_PRIMARY_FAILED_ATTEMPTING_FALLBACK"
    );
    expect(fallbackLog).toBeDefined();
    expect(fallbackLog?.payload.stage1ErrorCode).toBe("STALE_POSITION");
    expect(res).not.toBeNull();
  });

  // --------------------------------------------------------------------------
  // Scenario 12: Invalid coordinates rejection
  // --------------------------------------------------------------------------
  it("Scenario 12: non-finite or out-of-range coordinates are rejected with INVALID_COORDINATES", async () => {
    jest.spyOn(PermissionsAndroid, "requestMultiple").mockResolvedValueOnce({
      "android.permission.ACCESS_FINE_LOCATION": "granted",
      "android.permission.ACCESS_COARSE_LOCATION": "granted",
    } as any);

    // Provide out-of-range latitude (999) on both attempts
    jest.spyOn(Geolocation, "getCurrentPosition").mockImplementation((success: any) => {
      success({
        coords: { latitude: 999.0, longitude: 77.209, accuracy: 10 },
        timestamp: Date.now(),
      });
    });

    await act(async () => {
      ReactTestRenderer.create(<TestHookComponent />);
    });

    let res: any;
    await act(async () => {
      res = await currentHook!.requestCurrentLocation();
    });

    expect(res).toBeNull();
    const stageDSuccess = loggedEntries.find((e) => e.payload.stage === "STAGE_D_GPS_SUCCESS_CALLBACK");
    expect(stageDSuccess?.payload.coordinateValidity).toBe(false);
  });

  // --------------------------------------------------------------------------
  // Scenario 13: Concurrent requests prevention
  // --------------------------------------------------------------------------
  it("Scenario 13: prevents concurrent requests and logs STAGE_A_CONCURRENT_BLOCKED", async () => {
    jest.spyOn(PermissionsAndroid, "requestMultiple").mockResolvedValue({
      "android.permission.ACCESS_FINE_LOCATION": "granted",
      "android.permission.ACCESS_COARSE_LOCATION": "granted",
    } as any);

    // Make getCurrentPosition hang until we release it
    let releaseGps: any;
    jest.spyOn(Geolocation, "getCurrentPosition").mockImplementation((success: any) => {
      releaseGps = () =>
        success({
          coords: { latitude: 28.6139, longitude: 77.209, accuracy: 10 },
          timestamp: Date.now(),
        });
    });

    globalThis.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ address: { city: "New Delhi" } }),
      } as any)
    );

    await act(async () => {
      ReactTestRenderer.create(<TestHookComponent />);
    });

    let p1: Promise<any>;
    let p2: Promise<any>;

    await act(async () => {
      p1 = currentHook!.requestCurrentLocation();
      p2 = currentHook!.requestCurrentLocation(); // simultaneous call
    });

    const res2 = await p2!;
    expect(res2).toBeNull(); // Immediately blocked

    const blockedEntry = loggedEntries.find((e) => e.payload.stage === "STAGE_A_CONCURRENT_BLOCKED");
    expect(blockedEntry).toBeDefined();

    // Release first call
    releaseGps();
    const res1 = await p1!;
    expect(res1).not.toBeNull();
  });

  // --------------------------------------------------------------------------
  // Scenario 14: Late callback handling
  // --------------------------------------------------------------------------
  it("Scenario 14: late callback arriving after settlement is safely dropped with STAGE_D_LATE_CALLBACK_DROPPED", async () => {
    jest.spyOn(PermissionsAndroid, "requestMultiple").mockResolvedValueOnce({
      "android.permission.ACCESS_FINE_LOCATION": "granted",
      "android.permission.ACCESS_COARSE_LOCATION": "granted",
    } as any);

    let lateCallback: any;
    let callIndex = 0;
    jest.spyOn(Geolocation, "getCurrentPosition").mockImplementation((success: any, error: any) => {
      callIndex++;
      if (callIndex === 1) {
        // Hold onto late callback, simulate immediate error
        lateCallback = success;
        error({ code: 3, message: "Timed out" });
      } else {
        success({
          coords: { latitude: 28.6139, longitude: 77.209, accuracy: 20 },
          timestamp: Date.now(),
        });
      }
    });

    globalThis.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ address: { city: "New Delhi" } }),
      } as any)
    );

    await act(async () => {
      ReactTestRenderer.create(<TestHookComponent />);
    });

    await act(async () => {
      await currentHook!.requestCurrentLocation();
    });

    // Fire late callback after Stage 1 has settled
    expect(lateCallback).toBeDefined();
    lateCallback({
      coords: { latitude: 12.3456, longitude: 65.4321, accuracy: 5 },
      timestamp: Date.now(),
    });

    const droppedLog = loggedEntries.find((e) => e.payload.stage === "STAGE_D_LATE_CALLBACK_DROPPED");
    expect(droppedLog).toBeDefined();
    expect(droppedLog?.payload.reason).toBe("already_settled");
  });

  // --------------------------------------------------------------------------
  // Scenario 15: Native request cleanup and timer clearance
  // --------------------------------------------------------------------------
  it("Scenario 15: clears pending timeouts upon successful position acquisition", async () => {
    const clearTimeoutSpy = jest.spyOn(globalThis, "clearTimeout");

    jest.spyOn(PermissionsAndroid, "requestMultiple").mockResolvedValueOnce({
      "android.permission.ACCESS_FINE_LOCATION": "granted",
      "android.permission.ACCESS_COARSE_LOCATION": "granted",
    } as any);

    jest.spyOn(Geolocation, "getCurrentPosition").mockImplementationOnce((success: any) => {
      success({
        coords: { latitude: 28.6139, longitude: 77.209, accuracy: 10 },
        timestamp: Date.now(),
      });
    });

    globalThis.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ address: { city: "New Delhi" } }),
      } as any)
    );

    await act(async () => {
      ReactTestRenderer.create(<TestHookComponent />);
    });

    await act(async () => {
      await currentHook!.requestCurrentLocation();
    });

    expect(clearTimeoutSpy).toHaveBeenCalled();
  });

  // --------------------------------------------------------------------------
  // Scenario 16: Reverse-geocoding failure preserves genuine coordinates
  // --------------------------------------------------------------------------
  it("Scenario 16: reverse-geocoding failure retains genuine GPS coordinates without aborting", async () => {
    jest.spyOn(PermissionsAndroid, "requestMultiple").mockResolvedValueOnce({
      "android.permission.ACCESS_FINE_LOCATION": "granted",
      "android.permission.ACCESS_COARSE_LOCATION": "granted",
    } as any);

    jest.spyOn(Geolocation, "getCurrentPosition").mockImplementationOnce((success: any) => {
      success({
        coords: { latitude: 19.076, longitude: 72.8777, accuracy: 15 },
        timestamp: Date.now(),
      });
    });

    globalThis.fetch = jest.fn(() => Promise.reject(new Error("Network offline")));

    await act(async () => {
      ReactTestRenderer.create(<TestHookComponent />);
    });

    let res: any;
    await act(async () => {
      res = await currentHook!.requestCurrentLocation();
    });

    expect(res).not.toBeNull();
    expect(res.latitude).toBeCloseTo(19.076, 3);
    expect(res.longitude).toBeCloseTo(72.8777, 3);

    const stageFFailed = loggedEntries.find((e) => e.payload.stage === "STAGE_F_REVERSE_GEOCODE_FAILED");
    expect(stageFFailed?.payload.coordinatesPreserved).toBe(true);

    const stageG = loggedEntries.find((e) => e.payload.stage === "STAGE_G_FINAL_RESULT");
    expect(stageG?.payload.finalResult).toBe("LOCATION_SUCCESS");
    expect(stageG?.payload.reverseGeocodeSuccess).toBe(false);
  });

  // --------------------------------------------------------------------------
  // Scenario 17: No fabricated Varanasi city when city is unknown
  // --------------------------------------------------------------------------
  it("Scenario 17: CRITICAL - no fabricated Varanasi city label when city is unknown (returns 'Current Location', city !== 'Varanasi')", async () => {
    jest.spyOn(PermissionsAndroid, "requestMultiple").mockResolvedValueOnce({
      "android.permission.ACCESS_FINE_LOCATION": "granted",
      "android.permission.ACCESS_COARSE_LOCATION": "granted",
    } as any);

    jest.spyOn(Geolocation, "getCurrentPosition").mockImplementationOnce((success: any) => {
      success({
        coords: { latitude: 15.2993, longitude: 74.124, accuracy: 25 },
        timestamp: Date.now(),
      });
    });

    globalThis.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ address: {} }),
      } as any)
    );

    await act(async () => {
      ReactTestRenderer.create(<TestHookComponent />);
    });

    let res: any;
    await act(async () => {
      res = await currentHook!.requestCurrentLocation();
    });

    expect(res).not.toBeNull();
    expect(res.city).toBe("Current Location");
    expect(res.city).not.toBe("Varanasi");
  });

  // --------------------------------------------------------------------------
  // Scenario 18: Saved address selection remains functional
  // --------------------------------------------------------------------------
  it("Scenario 18: saved address selection updates currentAddress without invoking GPS", async () => {
    const mockSavedAddr: any = {
      id: "saved-101",
      customer_id: "user-abc",
      user_id: "user-abc",
      label: "Office",
      address_line1: "Tower B, Cyber City",
      city: "Gurugram",
      state: "Haryana",
      pincode: "122002",
      latitude: 28.4986,
      longitude: 77.0878,
      is_default: false,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const getCurrentPositionSpy = jest.spyOn(Geolocation, "getCurrentPosition");

    await act(async () => {
      ReactTestRenderer.create(<TestHookComponent />);
    });

    await act(async () => {
      await currentHook!.selectSavedAddress(mockSavedAddr);
    });

    expect(currentHook!.currentAddress).toEqual(mockSavedAddr);
    expect(currentHook!.city).toBe("Gurugram");
    expect(currentHook!.coordinates).toEqual({ latitude: 28.4986, longitude: 77.0878 });
    expect(getCurrentPositionSpy).not.toHaveBeenCalled();
  });

  // --------------------------------------------------------------------------
  // UI Integration: LocationSelectorModal displays non-fabricated metadata
  // --------------------------------------------------------------------------
  it("UI Integration: LocationSelectorModal displays accuracy metadata without fabricating pincode 221001", async () => {
    const mockDetectedLocation = {
      latitude: 28.6139,
      longitude: 77.209,
      city: "Current Location",
      formattedAddress: "28.6139, 77.2090",
      accuracy: 45,
      isApproximate: false,
      locationSource: "fused_gps" as const,
      positionTimestamp: Date.now(),
    };

    const mockRequestCurrentLocation = jest.fn(() => Promise.resolve(mockDetectedLocation));

    let renderer: ReactTestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = ReactTestRenderer.create(
        <LocationSelectorModal
          visible={true}
          onClose={jest.fn()}
          savedAddresses={[]}
          currentAddress={null}
          onSelectAddress={jest.fn()}
          onRequestCurrentLocation={mockRequestCurrentLocation}
          onConfirmDetectedLocation={jest.fn()}
          onSaveManualAddress={jest.fn()}
        />
      );
    });

    const useLocationBtn = renderer!.root.findByProps({ testID: "use-current-location-btn" });
    expect(useLocationBtn).toBeDefined();

    await act(async () => {
      await useLocationBtn.props.onPress();
    });

    // Ensure state transition to confirm-detected
    const renderedText = JSON.stringify(renderer!.toJSON());
    // Should NOT contain fabricated pincode 221001
    expect(renderedText).not.toContain("221001");
    // Should display accuracy metadata
    expect(renderedText).toContain("±45m");
  });
});
