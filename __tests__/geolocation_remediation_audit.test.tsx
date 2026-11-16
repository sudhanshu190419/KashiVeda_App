// __tests__/geolocation_remediation_audit.test.ts
import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import { Alert, PermissionsAndroid, Platform } from "react-native";
import Geolocation from "@react-native-community/geolocation";
import { useCustomerLocation } from "../src/features/address/hooks/useCustomerLocation.ts";
import { addressService } from "../src/features/address/services/addressService.ts";
import { discoveryService } from "../src/features/discovery/services/discoveryService.ts";
import { supabase } from "../src/infrastructure/supabase/client.ts";

jest.mock("../src/features/address/services/addressService.ts", () => ({
  addressService: {
    fetchAddresses: jest.fn(() => Promise.resolve([])),
    saveAddress: jest.fn((input) => Promise.resolve({ id: "mock-addr-1", ...input })),
    setDefaultAddress: jest.fn(() => Promise.resolve()),
  },
}));

describe("Geolocation & Pandit Detail Remediation Audit Suite", () => {
  const originalPlatform = Platform.OS;
  const originalFetch = globalThis.fetch;
  const originalNavigator = (globalThis as any).navigator;

  let currentHook: ReturnType<typeof useCustomerLocation> | null = null;

  function TestHookComponent({ isHi = false }: { isHi?: boolean }) {
    currentHook = useCustomerLocation(isHi);
    return null;
  }

  beforeEach(() => {
    jest.clearAllMocks();
    currentHook = null;
    (Platform as any).OS = "android";
    jest.spyOn(Alert, "alert").mockImplementation(() => {});
  });

  afterEach(() => {
    (Platform as any).OS = originalPlatform;
    globalThis.fetch = originalFetch;
    (globalThis as any).navigator = originalNavigator;
  });

  describe("Issue 1 & 3: useCustomerLocation Android 12+ Permissions & No Fake Fallback", () => {
    it("requests both ACCESS_FINE_LOCATION and ACCESS_COARSE_LOCATION simultaneously on Android", async () => {
      const requestMultipleSpy = jest
        .spyOn(PermissionsAndroid, "requestMultiple")
        .mockResolvedValueOnce({
          "android.permission.ACCESS_FINE_LOCATION": "granted",
          "android.permission.ACCESS_COARSE_LOCATION": "granted",
        } as any);

      let highAccuracyRequested: boolean | undefined;
      jest
        .spyOn(Geolocation, "getCurrentPosition")
        .mockImplementationOnce((success: any, _error: any, options: any) => {
          highAccuracyRequested = options?.enableHighAccuracy;
          success({
            coords: {
              latitude: 28.6139,
              longitude: 77.209,
            },
          });
        });

      globalThis.fetch = jest.fn(() =>
        Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              address: {
                city: "New Delhi",
                state: "Delhi",
                suburb: "Connaught Place",
                postcode: "110001",
              },
              display_name: "Connaught Place, New Delhi",
            }),
        } as any)
      );

      await act(async () => {
        ReactTestRenderer.create(<TestHookComponent />);
      });

      let locationResult: any;
      await act(async () => {
        locationResult = await currentHook!.requestCurrentLocation();
      });

      expect(requestMultipleSpy).toHaveBeenCalledWith([
        PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
        PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION,
      ]);
      expect(highAccuracyRequested).toBe(true);
      expect(locationResult).toMatchObject({
        latitude: 28.6139,
        longitude: 77.209,
        city: "New Delhi",
        state: "Delhi",
        locality: "Connaught Place",
        pincode: "110001",
        formattedAddress: "Connaught Place, New Delhi",
      });
    });

    it("uses enableHighAccuracy: false when only ACCESS_COARSE_LOCATION is granted (Android 12+ approximate location)", async () => {
      jest.spyOn(PermissionsAndroid, "requestMultiple").mockResolvedValueOnce({
        "android.permission.ACCESS_FINE_LOCATION": "denied",
        "android.permission.ACCESS_COARSE_LOCATION": "granted",
      } as any);

      let highAccuracyRequested: boolean | undefined;
      jest
        .spyOn(Geolocation, "getCurrentPosition")
        .mockImplementationOnce((success: any, _error: any, options: any) => {
          highAccuracyRequested = options?.enableHighAccuracy;
          success({
            coords: {
              latitude: 26.8467,
              longitude: 80.9462,
            },
          });
        });

      globalThis.fetch = jest.fn(() =>
        Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              address: {
                city: "Lucknow",
                state: "Uttar Pradesh",
                suburb: "Hazratganj",
                postcode: "226001",
              },
              display_name: "Hazratganj, Lucknow",
            }),
        } as any)
      );

      await act(async () => {
        ReactTestRenderer.create(<TestHookComponent />);
      });

      let locationResult: any;
      await act(async () => {
        locationResult = await currentHook!.requestCurrentLocation();
      });

      expect(highAccuracyRequested).toBe(false);
      expect(locationResult?.city).toBe("Lucknow");
      expect(locationResult?.latitude).toBe(26.8467);
      expect(locationResult?.longitude).toBe(80.9462);
    });

    it("returns null and alerts user when location permissions are denied (never fakes coordinates)", async () => {
      jest.spyOn(PermissionsAndroid, "requestMultiple").mockResolvedValueOnce({
        "android.permission.ACCESS_FINE_LOCATION": "denied",
        "android.permission.ACCESS_COARSE_LOCATION": "denied",
      } as any);

      await act(async () => {
        ReactTestRenderer.create(<TestHookComponent />);
      });

      let locationResult: any;
      await act(async () => {
        locationResult = await currentHook!.requestCurrentLocation();
      });

      expect(locationResult).toBeNull();
      expect(Alert.alert).toHaveBeenCalledWith(
        "Permission Denied",
        "You can enter your service location manually."
      );
    });

    it("handles permanent denial (never_ask_again) by guiding user to device settings", async () => {
      jest.spyOn(PermissionsAndroid, "requestMultiple").mockResolvedValueOnce({
        "android.permission.ACCESS_FINE_LOCATION": "never_ask_again",
        "android.permission.ACCESS_COARSE_LOCATION": "never_ask_again",
      } as any);

      await act(async () => {
        ReactTestRenderer.create(<TestHookComponent />);
      });

      let locationResult: any;
      await act(async () => {
        locationResult = await currentHook!.requestCurrentLocation();
      });

      expect(locationResult).toBeNull();
      expect(Alert.alert).toHaveBeenCalledWith(
        "Location Permission Blocked",
        "Location permission is permanently denied. Please enable it in device settings or enter your service address manually."
      );
    });

    it("CRITICAL: GPS timeout/failure returns null and NEVER fakes Varanasi (25.3176, 82.9739) coordinates", async () => {
      jest.spyOn(PermissionsAndroid, "requestMultiple").mockResolvedValueOnce({
        "android.permission.ACCESS_FINE_LOCATION": "granted",
        "android.permission.ACCESS_COARSE_LOCATION": "granted",
      } as any);

      // Simulate persistent native GPS timeout error (both stages time out)
      jest.spyOn(Geolocation, "getCurrentPosition").mockImplementation((_success: any, error: any) => {
        error({ code: 3, message: "Location request timed out" });
      });

      await act(async () => {
        ReactTestRenderer.create(<TestHookComponent />);
      });

      let locationResult: any;
      await act(async () => {
        locationResult = await currentHook!.requestCurrentLocation();
      });

      // Must return null, NOT fake Varanasi coordinates
      expect(locationResult).toBeNull();
      expect(Alert.alert).toHaveBeenCalledWith(
        "Location Unavailable",
        "Unable to detect your current GPS location. Please verify that location services are enabled or enter your address manually."
      );
    });

    it("preserves genuine coordinates even if reverse geocoding is offline", async () => {
      jest.spyOn(PermissionsAndroid, "requestMultiple").mockResolvedValueOnce({
        "android.permission.ACCESS_FINE_LOCATION": "granted",
        "android.permission.ACCESS_COARSE_LOCATION": "granted",
      } as any);

      jest.spyOn(Geolocation, "getCurrentPosition").mockImplementationOnce((success: any) => {
        success({
          coords: {
            latitude: 19.076,
            longitude: 72.8777,
          },
        });
      });

      // Simulate reverse geocoding network failure
      globalThis.fetch = jest.fn(() => Promise.reject(new Error("Network offline")));

      await act(async () => {
        ReactTestRenderer.create(<TestHookComponent />);
      });

      let locationResult: any;
      await act(async () => {
        locationResult = await currentHook!.requestCurrentLocation();
      });

      expect(locationResult).toMatchObject({
        latitude: 19.076,
        longitude: 72.8777,
        city: "Current Location",
        state: undefined,
        locality: "Current Location",
        pincode: "",
        formattedAddress: "19.0760, 72.8777",
      });
      expect(locationResult?.latitude).toBe(19.076);
      expect(locationResult?.longitude).toBe(72.8777);
      expect(locationResult?.city).not.toBe("Varanasi");
    });
  });

  describe("Issue 2 & 4: Discovery Service & get_customer_pandit_detail Contract", () => {
    it("fetchPanditDetail successfully receives reviewer_label as 'Verified Devotee' from get_customer_pandit_detail RPC", async () => {
      const mockRpcResponse = {
        pandit: {
          id: "pandit-uuid-1",
          display_name: "Pt. Rameshwar Shastri",
          bio: "Authentic Vedic Priest",
          years_experience: 12,
          rating_avg: 4.9,
          rating_count: 8,
          service_areas: [],
          temples: [],
        },
        offerings: [
          {
            id: "offering-1",
            pandit_id: "pandit-uuid-1",
            puja_service_id: "puja-1",
            price: 2100,
            is_active: true,
            puja_service: { id: "puja-1", name: "Rudrabhishek", allowed_modes: ["home", "temple"] },
          },
        ],
        reviews: [
          {
            id: "review-1",
            rating: 5,
            comment: "Very authentic and pure rituals.",
            visibility_status: "published",
            reviewer_label: "Verified Devotee",
            created_at: "2026-11-10T10:00:00Z",
            service_mode: "home",
            puja_name: "Rudrabhishek",
          },
        ],
      };

      const rpcSpy = jest.spyOn(supabase, "rpc").mockResolvedValueOnce({
        data: mockRpcResponse,
        error: null,
      } as any);

      const result = await discoveryService.fetchPanditDetail("pandit-uuid-1");

      expect(rpcSpy).toHaveBeenCalledWith("get_customer_pandit_detail", {
        p_pandit_id: "pandit-uuid-1",
      });
      expect(result.pandit?.display_name).toBe("Pt. Rameshwar Shastri");
      expect(result.reviews).toHaveLength(1);
      expect(result.reviews[0].reviewer_label).toBe("Verified Devotee");
      expect(result.offerings).toHaveLength(1);
    });

    it("fetchPandits passes p_service_mode = null for HomeScreen directory fallback while supporting proximity ranking", async () => {
      const rpcSpy = jest.spyOn(supabase, "rpc").mockResolvedValueOnce({
        data: [
          {
            id: "pandit-1",
            display_name: "Pt. Anand Shastri",
            city: "Varanasi",
          },
        ],
        error: null,
      } as any);

      await discoveryService.fetchPandits({
        latitude: 25.3176,
        longitude: 82.9739,
        serviceMode: undefined, // HomeScreen passes undefined/null
        limit: 10,
      });

      expect(rpcSpy).toHaveBeenCalledWith("get_customer_pandits", expect.objectContaining({
        p_service_mode: null,
        p_latitude: 25.3176,
        p_longitude: 82.9739,
        p_limit: 10,
      }));
    });

    it("fetchPandits enforces p_service_mode = 'home' with strict customer coordinates for ExploreScreen", async () => {
      const rpcSpy = jest.spyOn(supabase, "rpc").mockResolvedValueOnce({
        data: [],
        error: null,
      } as any);

      await discoveryService.fetchPandits({
        latitude: 25.3176,
        longitude: 82.9739,
        serviceMode: "home",
        bookingEligibleOnly: true,
        limit: 20,
      });

      expect(rpcSpy).toHaveBeenCalledWith("get_customer_pandits", expect.objectContaining({
        p_service_mode: "home",
        p_latitude: 25.3176,
        p_longitude: 82.9739,
        p_booking_eligible_only: true,
      }));
    });
  });
});
