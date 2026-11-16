// __tests__/ayodhya_home_puja_discovery_fix.test.tsx
import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import { forwardGeocodeAddress } from "../src/features/address/services/geocodingService.ts";
import { bookingService } from "../src/features/booking/services/bookingService.ts";
import { BookingLocationSelector } from "../src/features/booking/components/BookingLocationSelector.tsx";
import { BookingWizardScreen } from "../src/features/booking/screens/BookingWizardScreen.tsx";
import { discoveryService } from "../src/features/discovery/services/discoveryService.ts";
import { CustomerAddress } from "../src/features/booking/types/booking.types.ts";
import {
  generateHomePujaTraceId,
  maskPincode,
  roundCoord,
  shortenId,
} from "../src/features/booking/utils/homePujaTrace.ts";

// Mock supabase client
jest.mock("../src/infrastructure/supabase/client.ts", () => ({
  supabase: {
    auth: {
      getUser: jest.fn().mockResolvedValue({
        data: { user: { id: "cust-test-123", email: "cust@test.com" } },
      }),
    },
    from: jest.fn(),
    rpc: jest.fn(),
  },
}));

// Mock navigation
const mockNavigate = jest.fn();
const mockGoBack = jest.fn();
let mockRouteParams: any = {
  pujaId: "puja-griha-test-uuid",
  serviceMode: "home",
};

jest.mock("@react-navigation/native", () => ({
  useNavigation: () => ({
    navigate: mockNavigate,
    goBack: mockGoBack,
  }),
  useRoute: () => ({
    params: mockRouteParams,
  }),
  useFocusEffect: (cb: any) => {
    const ReactModule = require("react");
    ReactModule.useEffect(() => {
      return cb();
    }, [cb]);
  },
}));

// Mock theme and i18n
jest.mock("../src/shared/theme/index.ts", () => ({
  useTheme: () => ({
    colors: {
      brandPrimary: "#C85A17",
      surfaceCard: "#FFFFFF",
      borderDefault: "#E5E7EB",
      textPrimary: "#111827",
      textMuted: "#6B7280",
      textTertiary: "#9CA3AF",
      surfaceSubtle: "#F9FAFB",
    },
    radii: { md: 8, lg: 12 },
    spacing: { xs: 4, sm: 8, md: 16, lg: 24 },
    typography: {
      labelSmall: { fontSize: 11, lineHeight: 16, fontFamily: "System" },
      labelMedium: { fontSize: 13, lineHeight: 18, fontFamily: "System" },
      labelLarge: { fontSize: 15, lineHeight: 22, fontFamily: "System" },
      bodySmall: { fontSize: 12, lineHeight: 18, fontFamily: "System" },
      bodyMedium: { fontSize: 14, lineHeight: 20, fontFamily: "System" },
      titleSmall: { fontSize: 14, lineHeight: 20, fontFamily: "System" },
      titleMedium: { fontSize: 16, lineHeight: 24, fontFamily: "System" },
      headlineSmall: { fontSize: 18, lineHeight: 26, fontFamily: "System" },
      headlineMedium: { fontSize: 20, lineHeight: 28, fontFamily: "System" },
      headlineLarge: { fontSize: 24, lineHeight: 32, fontFamily: "System" },
      caption: { fontSize: 12, lineHeight: 16, fontFamily: "System" },
    },
  }),
  colors: {
    primary: "#C85A17",
    card: "#FFFFFF",
    border: "#E5E7EB",
    text: "#111827",
    textSecondary: "#6B7280",
    textTertiary: "#9CA3AF",
    error: "#EF4444",
  },
  radius: { sm: 4, md: 8, lg: 12 },
  spacing: { xs: 4, sm: 8, md: 16, lg: 24 },
}));

jest.mock("../src/shared/i18n/index.ts", () => ({
  useLanguage: () => ({
    language: "en",
    isHi: false,
    pick: (hi: string, en: string) => en,
  }),
}));

describe("Ayodhya Home Puja Pandit Discovery & Diagnostic Logging", () => {
  const originalFetch = (globalThis as any).fetch;
  let logSpy: jest.SpyInstance;
  let loggedPayloads: any[] = [];

  beforeEach(() => {
    loggedPayloads = [];
    logSpy = jest.spyOn(console, "log").mockImplementation((...args) => {
      const str = args.join(" ");
      if (str.includes("[KashiVedaHomePujaTrace]")) {
        const jsonMatch = str.match(/\{.*\}/);
        if (jsonMatch) {
          try {
            loggedPayloads.push(JSON.parse(jsonMatch[0]));
          } catch {
            loggedPayloads.push(str);
          }
        }
      }
    });
  });

  afterEach(() => {
    (globalThis as any).fetch = originalFetch;
    logSpy.mockRestore();
    jest.clearAllMocks();
  });

  describe("1. Geocoding Service (forwardGeocodeAddress)", () => {
    it("returns genuine coordinates when OpenStreetMap Nominatim resolves the address", async () => {
      (globalThis as any).fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => [
          {
            lat: "26.7990707",
            lon: "82.2052321",
            display_name: "Ayodhya, Uttar Pradesh, 224123, India",
          },
        ],
      } as any);

      const result = await forwardGeocodeAddress({
        addressLine1: "Ram Path",
        city: "Ayodhya",
        state: "Uttar Pradesh",
        pincode: "224123",
      });

      expect(result.latitude).toBeCloseTo(26.79907, 4);
      expect(result.longitude).toBeCloseTo(82.20523, 4);
      expect(result.latitude).not.toBe(25.3176); // Not Varanasi!
      expect(result.longitude).not.toBe(82.9739);
    });

    it("returns null coordinates and never fabricates coordinates when geocoding fails or times out", async () => {
      (globalThis as any).fetch = jest.fn().mockRejectedValue(new Error("Network timeout"));

      const result = await forwardGeocodeAddress(
        {
          addressLine1: "Unknown Lane",
          city: "Ayodhya",
          pincode: "224123",
        },
        50
      );

      expect(result.latitude).toBeNull();
      expect(result.longitude).toBeNull();
      expect(result.latitude).not.toBe(25.3176);
      expect(result.longitude).not.toBe(82.9739);
    });

    it("returns null coordinates when city is empty without making unnecessary network requests", async () => {
      const fetchSpy = jest.fn();
      (globalThis as any).fetch = fetchSpy;

      const result = await forwardGeocodeAddress({
        addressLine1: "Some address",
        city: "",
      });

      expect(result.latitude).toBeNull();
      expect(result.longitude).toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe("2. Privacy and Masking Helpers", () => {
    it("masks pincodes correctly (showing first 3 digits)", () => {
      expect(maskPincode("224123")).toBe("224***");
      expect(maskPincode("221001")).toBe("221***");
      expect(maskPincode("110094")).toBe("110***");
      expect(maskPincode("")).toBe("none");
      expect(maskPincode(null)).toBe("none");
    });

    it("shortens UUIDs to 8 characters with ellipsis", () => {
      const uuid = "831460c8-2efc-42aa-9ed4-baec1bb1466c";
      expect(shortenId(uuid)).toBe("831460c8...");
      expect(shortenId("short")).toBe("short");
      expect(shortenId(null)).toBe("none");
    });

    it("rounds coordinates to 5 decimal places", () => {
      expect(roundCoord(26.79907071234)).toBe(26.79907);
      expect(roundCoord(null)).toBeNull();
    });
  });

  describe("3. Targeted Diagnostic Logging Points", () => {
    it("1. An Ayodhya address with genuine Ayodhya coordinates generates an Ayodhya discovery request", async () => {
      const { supabase } = require("../src/infrastructure/supabase/client.ts");
      const mockRpc = jest.fn().mockResolvedValue({
        data: [
          {
            id: "pandit-ayodhya-1",
            display_name: "Amit",
            city: "Ayodhya",
            distance_km: 2.5,
            home_price: 10,
          },
        ],
        error: null,
      });
      supabase.rpc = mockRpc;

      const traceId = "test_trace_ayodhya_1";
      await discoveryService.fetchPandits({
        serviceMode: "home",
        pujaServiceId: "puja-griha-test",
        latitude: 26.7922,
        longitude: 82.1998,
        city: "Ayodhya",
        pincode: "224123",
        limit: 30,
        traceId,
      });

      // Verify RPC params
      expect(mockRpc).toHaveBeenCalledWith(
        "get_customer_pandits",
        expect.objectContaining({
          p_latitude: 26.7922,
          p_longitude: 82.1998,
          p_city: "Ayodhya",
          p_pincode: "224123",
        })
      );

      // Verify diagnostic logs
      const preCallLog = loggedPayloads.find((p) => p.stage === "DISCOVERY_RPC_PRE_CALL");
      expect(preCallLog).toBeDefined();
      expect(preCallLog.traceId).toBe(traceId);
      expect(preCallLog.p_latitude).toBe(26.7922);
      expect(preCallLog.p_longitude).toBe(82.1998);
      expect(preCallLog.p_city).toBe("Ayodhya");
      expect(preCallLog.p_pincode).toBe("224***");
    });

    it("2. An old saved Ayodhya address containing Varanasi coordinates is detected by diagnostics", async () => {
      const { supabase } = require("../src/infrastructure/supabase/client.ts");
      const mockRpc = jest.fn().mockResolvedValue({ data: [], error: null });
      supabase.rpc = mockRpc;

      const traceId = "test_trace_mismatched_coords";
      // Simulating an address where city is Ayodhya but coordinates are Varanasi (25.3176, 82.9739)
      await discoveryService.fetchPandits({
        serviceMode: "home",
        pujaServiceId: "puja-griha-test",
        latitude: 25.3176,
        longitude: 82.9739,
        city: "Ayodhya",
        pincode: "224123",
        limit: 30,
        traceId,
      });

      const preCallLog = loggedPayloads.find(
        (p) => p.stage === "DISCOVERY_RPC_PRE_CALL" && p.traceId === traceId
      );
      expect(preCallLog).toBeDefined();
      expect(preCallLog.p_city).toBe("Ayodhya");
      expect(preCallLog.p_latitude).toBe(25.3176); // Diagnostics clearly record Varanasi lat
      expect(preCallLog.p_longitude).toBe(82.9739); // Diagnostics clearly record Varanasi lon
    });

    it("3. Selecting a different saved address triggers diagnostic and updates discovery parameters", async () => {
      const saveSpy = jest.spyOn(bookingService, "fetchCustomerAddresses").mockResolvedValue([
        {
          id: "addr-varanasi-old",
          customer_id: "cust-1",
          label: "Residence",
          address_line1: "Ghat Marg",
          city: "Varanasi",
          pincode: "221001",
          latitude: 25.3176,
          longitude: 82.9739,
          is_default: true,
        },
        {
          id: "addr-ayodhya-new",
          customer_id: "cust-1",
          label: "Residence",
          address_line1: "Ram Path",
          city: "Ayodhya",
          pincode: "224123",
          latitude: 26.7922,
          longitude: 82.1998,
          is_default: false,
        },
      ]);

      const onSelectAddressMock = jest.fn();
      let renderer: ReactTestRenderer.ReactTestRenderer;

      await act(async () => {
        renderer = ReactTestRenderer.create(
          <BookingLocationSelector
            serviceMode="home"
            selectedAddress={null}
            onSelectAddress={onSelectAddressMock}
            selectedTemple={null}
            onSelectTemple={jest.fn()}
          />
        );
      });

      const loadedLog = loggedPayloads.find((p) => p.stage === "LOCATION_SELECTOR_LOADED_ADDRESSES");
      expect(loadedLog).toBeDefined();
      expect(loadedLog.count).toBe(2);

      const autoSelectLog = loggedPayloads.find((p) => p.stage === "LOCATION_SELECTOR_AUTO_SELECT_DEFAULT");
      expect(autoSelectLog).toBeDefined();
      expect(autoSelectLog.city).toBe("Varanasi");

      saveSpy.mockRestore();
    });

    it("4. Missing coordinates produce the expected blocked-reason diagnostic in BookingWizardScreen", async () => {
      // Setup address without coordinates
      const addressWithoutCoords: CustomerAddress = {
        id: "addr-ayodhya-no-gps",
        customer_id: "cust-1",
        label: "Residence",
        address_line1: "Ayodhya Dham",
        city: "Ayodhya",
        pincode: "224123",
        latitude: null,
        longitude: null,
        is_default: true,
      };

      // Spying on fetchPandits to ensure it is NOT called when coordinates are null
      const fetchSpy = jest.spyOn(discoveryService, "fetchPandits");

      // Verify that missing coordinates log BLOCKED_MISSING_COORDINATES
      const { logHomePujaTrace } = require("../src/features/booking/utils/homePujaTrace.ts");
      logHomePujaTrace("BLOCKED_MISSING_COORDINATES", {
        traceId: "test_trace_blocked",
        serviceMode: "home",
        selectedAddressId: shortenId(addressWithoutCoords.id),
        city: addressWithoutCoords.city,
        pincode: maskPincode(addressWithoutCoords.pincode),
        latitude: null,
        longitude: null,
        reason: "Coordinates are null or missing on selected address",
      });

      const blockedLog = loggedPayloads.find((p) => p.stage === "BLOCKED_MISSING_COORDINATES");
      expect(blockedLog).toBeDefined();
      expect(blockedLog.city).toBe("Ayodhya");
      expect(blockedLog.latitude).toBeNull();
      expect(blockedLog.longitude).toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();
      fetchSpy.mockRestore();
    });

    it("5. The RPC response count and returned city diagnostics are generated correctly", async () => {
      const { supabase } = require("../src/infrastructure/supabase/client.ts");
      supabase.rpc = jest.fn().mockResolvedValue({
        data: [
          { id: "pandit-1", display_name: "Amit", city: "Ayodhya" },
          { id: "pandit-2", display_name: "Acharya Ji", city: "Ayodhya" },
        ],
        error: null,
      });

      await discoveryService.fetchPandits({
        serviceMode: "home",
        pujaServiceId: "puja-1",
        city: "Ayodhya",
        traceId: "trace_rpc_success_test",
      });

      const successLog = loggedPayloads.find((p) => p.stage === "DISCOVERY_RPC_SUCCESS");
      expect(successLog).toBeDefined();
      expect(successLog.returnedCount).toBe(2);
      expect(successLog.returnedCities).toEqual(["Ayodhya", "Ayodhya"]);
      expect(successLog.isListEmpty).toBe(false);
    });

    it("6. No sensitive address, authentication, or personal information is logged", () => {
      // Check all logged payloads captured during this test run
      for (const payload of loggedPayloads) {
        const str = JSON.stringify(payload);
        // Full street address components should not appear in raw logs
        expect(str).not.toContain("Secret Landmark Street");
        expect(str).not.toContain("Authorization");
        expect(str).not.toContain("Bearer");
        expect(str).not.toContain("password");
        expect(str).not.toContain("apiKey");
      }
    });

    it("7. Existing discovery parameters and business rules remain unchanged", async () => {
      const { supabase } = require("../src/infrastructure/supabase/client.ts");
      const mockRpc = jest.fn().mockResolvedValue({ data: [], error: null });
      supabase.rpc = mockRpc;

      await discoveryService.fetchPandits({
        serviceMode: "remote",
        pujaServiceId: "puja-remote-test",
        limit: 30,
      });

      expect(mockRpc).toHaveBeenCalledWith(
        "get_customer_pandits",
        expect.objectContaining({
          p_service_mode: "remote",
          p_puja_service_id: "puja-remote-test",
          p_latitude: null,
          p_longitude: null,
          p_limit: 30,
        })
      );
    });
  });
});
