// __tests__/pandit_application_location_redesign.test.tsx
import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import { Alert } from "react-native";
import {
  forwardGeocodeAddress,
  reverseGeocodeCoordinates,
} from "../src/features/address/services/geocodingService.ts";
import { PanditApplicationWizardScreen } from "../src/features/pandit/screens/PanditApplicationWizardScreen.tsx";
import { panditApplicationService } from "../src/features/pandit/services/panditApplicationService.ts";
import { panditTempleService } from "../src/features/pandit/services/panditTempleService.ts";
import * as AuthModule from "../src/features/auth/AuthContext.tsx";
import * as GeocodingModule from "../src/features/address/services/geocodingService.ts";

// Mock react-native-safe-area-context
jest.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: ({ children }: any) => children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// Mock navigation
const mockNavigate = jest.fn();
const mockReplace = jest.fn();
jest.mock("@react-navigation/native", () => ({
  useNavigation: () => ({
    navigate: mockNavigate,
    replace: mockReplace,
    goBack: jest.fn(),
  }),
  useRoute: () => ({
    params: {},
  }),
}));

// Mock useCustomerLocation
const mockRequestCurrentLocation = jest.fn();
jest.mock("../src/features/address/hooks/useCustomerLocation.ts", () => ({
  useCustomerLocation: () => ({
    requestCurrentLocation: mockRequestCurrentLocation,
    currentAddress: null,
    savedAddresses: [],
    loading: false,
    locationLabel: "Varanasi",
    city: "Varanasi",
    coordinates: null,
  }),
}));

// Mock services
jest.mock("../src/features/pandit/services/panditApplicationService.ts", () => ({
  panditApplicationService: {
    fetchAvailablePujas: jest.fn(),
    fetchMyApplication: jest.fn(),
    saveDraftApplication: jest.fn(),
    submitApplication: jest.fn(),
  },
}));

jest.mock("../src/features/pandit/services/panditTempleService.ts", () => ({
  panditTempleService: {
    fetchActiveTemples: jest.fn(),
  },
}));

// Mock AuthContext
jest.mock("../src/features/auth/AuthContext.tsx", () => ({
  useAuth: jest.fn(),
}));

describe("Pandit Application Operational Coordinates & Location Redesign", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (AuthModule.useAuth as jest.Mock).mockReturnValue({
      user: { id: "test-pandit-user-id" },
      profile: { display_name: "Pandit Sharma", phone: "9876543210", email: "pandit@kashiveda.com" },
    });
    (panditApplicationService.fetchAvailablePujas as jest.Mock).mockResolvedValue([
      { id: "puja-1", name: "Ganesh Puja", allowed_modes: ["home", "temple", "remote"] },
      { id: "puja-2", name: "Rudrabhishek", allowed_modes: ["home", "temple"] },
    ]);
    (panditTempleService.fetchActiveTemples as jest.Mock).mockResolvedValue([]);
    (panditApplicationService.fetchMyApplication as jest.Mock).mockResolvedValue(null);
    (panditApplicationService.saveDraftApplication as jest.Mock).mockImplementation((userId, payload) =>
      Promise.resolve({ id: payload.id || "app-draft-123", ...payload })
    );
    (panditApplicationService.submitApplication as jest.Mock).mockResolvedValue({ id: "app-draft-123", status: "submitted" });
  });

  // Helper to get flattened text
  const getAllRenderedText = (root: ReactTestRenderer.ReactTestInstance): string => {
    return root
      .findAllByType("Text" as any)
      .map((t: any) =>
        Array.isArray(t.props.children)
          ? t.props.children.join("")
          : String(t.props.children || "")
      )
      .join(" ");
  };

  // Helper to find clickable ancestor for a given text snippet
  const findButtonWithText = (root: ReactTestRenderer.ReactTestInstance, textSnippet: string) => {
    const allTexts = root.findAllByType("Text" as any);
    const matchedText = allTexts.find((t: any) => {
      const content = Array.isArray(t.props.children)
        ? t.props.children.join("")
        : String(t.props.children || "");
      return content.includes(textSnippet);
    });
    if (!matchedText) return undefined;
    let current: ReactTestRenderer.ReactTestInstance | null = matchedText;
    while (current && typeof current.props?.onPress !== "function") {
      current = current.parent;
    }
    return current || undefined;
  };

  // Helper to advance wizard to Step 3
  const navigateToStep3 = async (root: ReactTestRenderer.ReactTestInstance) => {
    // Flush initial load
    await act(async () => {
      await Promise.resolve();
    });

    // Step 1: Ensure legal name is set
    const inputs1 = root.findAllByType("TextInput" as any);
    if (inputs1.length > 0) {
      act(() => {
        inputs1[0].props.onChangeText("Pandit Sharma");
      });
    }

    const nextBtn1 = root.findAllByProps({ title: "Next Step" })[0];
    await act(async () => {
      nextBtn1?.props.onPress();
    });

    // Step 2: Ensure experience is filled
    const expInput = root.findAllByType("TextInput" as any).find((i: any) =>
      i.props.placeholder?.includes("12")
    );
    if (expInput) {
      act(() => {
        expInput.props.onChangeText("10");
      });
    }

    const nextBtn2 = root.findAllByProps({ title: "Next Step" })[0];
    await act(async () => {
      nextBtn2?.props.onPress();
    });
  };

  // ==========================================
  // 1. GEOCODING SERVICE TESTS
  // ==========================================
  describe("Geocoding Service Functionality", () => {
    const originalFetch = global.fetch;

    afterEach(() => {
      global.fetch = originalFetch;
    });

    test("1.1 Resolves Ghaziabad address to genuine coordinates without falling back to hardcoded city center", async () => {
      global.fetch = jest.fn().mockImplementation((url: string) => {
        if (url.includes("Indirapuram") || url.includes("Ghaziabad")) {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve([
                {
                  lat: "28.6415",
                  lon: "77.3678",
                  display_name: "Indirapuram, Sector 4, Ghaziabad, Uttar Pradesh, 201014, India",
                },
              ]),
          });
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
      });

      const result = await forwardGeocodeAddress({
        addressLine1: "Indirapuram, Sector 4",
        city: "Ghaziabad",
        state: "Uttar Pradesh",
        pincode: "201014",
      });

      expect(result.latitude).toBeCloseTo(28.6415, 4);
      expect(result.longitude).toBeCloseTo(77.3678, 4);
      expect(result.displayName).toContain("Ghaziabad");
      expect(result.errorReason).toBeNull();
    });

    test("1.2 Resolves Ayodhya address to genuine coordinates", async () => {
      global.fetch = jest.fn().mockImplementation((url: string) => {
        if (url.includes("Ayodhya")) {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve([
                {
                  lat: "26.7956",
                  lon: "82.1944",
                  display_name: "Ram Janmabhoomi Marg, Ayodhya, Uttar Pradesh, 224123, India",
                },
              ]),
          });
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve([]) });
      });

      const result = await forwardGeocodeAddress({
        addressLine1: "Ram Janmabhoomi Marg",
        city: "Ayodhya",
        state: "Uttar Pradesh",
        pincode: "224123",
      });

      expect(result.latitude).toBeCloseTo(26.7956, 4);
      expect(result.longitude).toBeCloseTo(82.1944, 4);
      expect(result.displayName).toContain("Ayodhya");
    });

    test("1.3 Handles unresolvable address safely without fabricating coordinates", async () => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve([]),
      });

      const result = await forwardGeocodeAddress({
        addressLine1: "Unknown Street In The Void",
        city: "NowhereCity",
        state: "UnknownState",
        pincode: "000000",
      });

      expect(result.latitude).toBeNull();
      expect(result.longitude).toBeNull();
      expect(result.errorReason).toBe("no_results_found");
    });

    test("1.4 Reverse geocodes coordinates to structured address components", async () => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            display_name: "Indirapuram, Sector 4, Ghaziabad, Uttar Pradesh, 201014, India",
            address: {
              suburb: "Indirapuram",
              city: "Ghaziabad",
              state: "Uttar Pradesh",
              postcode: "201014",
            },
          }),
      });

      const rev = await reverseGeocodeCoordinates(28.6415, 77.3678);
      expect(rev.city).toBe("Ghaziabad");
      expect(rev.locality).toBe("Indirapuram");
      expect(rev.pincode).toBe("201014");
      expect(rev.state).toBe("Uttar Pradesh");
    });
  });

  // ==========================================
  // 2. PANDIT APPLICATION WIZARD SCREEN TESTS
  // ==========================================
  describe("PanditApplicationWizardScreen Location Redesign", () => {
    const alertSpy = jest.spyOn(Alert, "alert");

    beforeEach(() => {
      jest.useFakeTimers();
      alertSpy.mockClear();
    });

    afterEach(() => {
      act(() => {
        jest.clearAllTimers();
      });
      jest.useRealTimers();
    });

    test("2.1 Form renders address fields and does NOT render direct manual latitude or longitude inputs", async () => {
      let renderer: ReactTestRenderer.ReactTestRenderer;
      await act(async () => {
        renderer = ReactTestRenderer.create(<PanditApplicationWizardScreen />);
      });

      const root = renderer!.root;
      await navigateToStep3(root);

      // Now we are at Step 3
      const allText = getAllRenderedText(root);
      expect(allText).toContain("Step 3: Service Radius & Catalog");
      expect(allText).toContain("Primary Service City *");
      expect(allText).toContain("House / Building No.");
      expect(allText).toContain("Street / Locality / Sector / Colony *");
      expect(allText).toContain("Pincode *");
      expect(allText).toContain("State *");

      // Verify direct manual coordinate inputs are REMOVED from the normal UI
      expect(allText).not.toContain("Base Latitude (°N) *");
      expect(allText).not.toContain("Base Longitude (°E) *");

      // Verify location action buttons are present
      expect(allText).toContain("Verify Address");
      expect(allText).toContain("Pin on Map");
      expect(allText).toContain("Use GPS");
    });

    test("2.2 Changing city or address invalidates previously confirmed coordinates and blocks step progression", async () => {
      let renderer: ReactTestRenderer.ReactTestRenderer;
      await act(async () => {
        renderer = ReactTestRenderer.create(<PanditApplicationWizardScreen />);
      });

      const root = renderer!.root;
      await navigateToStep3(root);

      // Select Sacred Hub preset: Assi Ghat, Varanasi
      const assiChip = findButtonWithText(root, "Assi Ghat");
      expect(assiChip).toBeDefined();
      await act(async () => {
        assiChip!.props.onPress();
      });

      // Verified card should appear
      let texts = getAllRenderedText(root);
      expect(texts).toContain("Operational Location Confirmed");
      expect(texts).toContain("VERIFIED");

      // Now change the city to Ghaziabad manually
      const cityInput = root.findAllByType("TextInput" as any).find((input: any) =>
        input.props.placeholder?.includes("Ghaziabad or Varanasi")
      );
      expect(cityInput).toBeDefined();

      await act(async () => {
        cityInput.props.onChangeText("Ghaziabad");
      });

      // Verified status should be invalidated
      texts = getAllRenderedText(root);
      expect(texts).not.toContain("VERIFIED");

      // Attempting to proceed to Next Step must now be blocked by validation
      const nextBtn3 = root.findAllByProps({ title: "Next Step" })[0];
      await act(async () => {
        nextBtn3?.props.onPress();
      });

      expect(alertSpy).toHaveBeenCalledWith(
        "Operational Coordinates Required",
        expect.stringContaining("Please verify and confirm your operational location coordinates")
      );
    });

    test("2.3 Sacred Location Hub preset populates address fields, city, state, pincode, and confirmed coordinates", async () => {
      let renderer: ReactTestRenderer.ReactTestRenderer;
      await act(async () => {
        renderer = ReactTestRenderer.create(<PanditApplicationWizardScreen />);
      });

      const root = renderer!.root;
      await navigateToStep3(root);

      // Tap Ram Janmabhoomi, Ayodhya preset
      const ayodhyaChip = findButtonWithText(root, "Ram Janmabhoomi");
      expect(ayodhyaChip).toBeDefined();

      await act(async () => {
        ayodhyaChip!.props.onPress();
      });

      const texts = getAllRenderedText(root);
      expect(texts).toContain("Operational Location Confirmed");
      expect(texts).toContain("26.7956°N, 82.1944°E");
      expect(texts).toContain("Ram Janmabhoomi, Ayodhya");
    });

    test("2.4 Verify Address action triggers forwardGeocodeAddress and displays verified card on success", async () => {
      const geocodeSpy = jest.spyOn(GeocodingModule, "forwardGeocodeAddress").mockResolvedValueOnce({
        latitude: 28.6415,
        longitude: 77.3678,
        displayName: "Indirapuram, Sector 4, Ghaziabad, Uttar Pradesh, 201014",
        errorReason: null,
      });

      let renderer: ReactTestRenderer.ReactTestRenderer;
      await act(async () => {
        renderer = ReactTestRenderer.create(<PanditApplicationWizardScreen />);
      });

      const root = renderer!.root;
      await navigateToStep3(root);

      // Fill Ghaziabad address
      const inputs = root.findAllByType("TextInput" as any);
      const cityInput = inputs.find((i: any) => i.props.placeholder?.includes("Ghaziabad or Varanasi"));
      const houseInput = inputs.find((i: any) => i.props.placeholder?.includes("Flat 304"));
      const pinInput = inputs.find((i: any) => i.props.placeholder?.includes("201014"));
      const streetInput = inputs.find((i: any) => i.props.placeholder?.includes("Indirapuram"));

      expect(cityInput).toBeDefined();
      expect(houseInput).toBeDefined();
      expect(pinInput).toBeDefined();
      expect(streetInput).toBeDefined();

      act(() => {
        cityInput.props.onChangeText("Ghaziabad");
        houseInput.props.onChangeText("Flat 102");
        pinInput.props.onChangeText("201014");
        streetInput.props.onChangeText("Indirapuram, Sector 4");
      });

      // Tap "Verify Address" button
      const verifyBtn = findButtonWithText(root, "Verify Address");
      expect(verifyBtn).toBeDefined();

      await act(async () => {
        verifyBtn!.props.onPress();
      });

      expect(geocodeSpy).toHaveBeenCalledWith({
        addressLine1: "Flat 102, Indirapuram, Sector 4",
        city: "Ghaziabad",
        state: "Uttar Pradesh",
        pincode: "201014",
      });

      const texts = getAllRenderedText(root);
      expect(texts).toContain("Operational Location Confirmed");
      expect(texts).toContain("28.6415°N, 77.3678°E");
      expect(texts).toContain("Indirapuram, Sector 4, Ghaziabad");
    });

    test("2.5 Failed geocoding displays actionable error message without fabricating coordinates", async () => {
      jest.spyOn(GeocodingModule, "forwardGeocodeAddress").mockResolvedValueOnce({
        latitude: null,
        longitude: null,
        displayName: null,
        errorReason: "no_results_found",
      });

      let renderer: ReactTestRenderer.ReactTestRenderer;
      await act(async () => {
        renderer = ReactTestRenderer.create(<PanditApplicationWizardScreen />);
      });

      const root = renderer!.root;
      await navigateToStep3(root);

      const streetInput = root.findAllByType("TextInput" as any).find((i: any) =>
        i.props.placeholder?.includes("Indirapuram")
      );
      act(() => {
        streetInput.props.onChangeText("Unknown Road XYZ");
      });

      const verifyBtn = findButtonWithText(root, "Verify Address");
      expect(verifyBtn).toBeDefined();

      await act(async () => {
        verifyBtn!.props.onPress();
      });

      const texts = getAllRenderedText(root);
      expect(texts).toContain("Address Verification Needed");
      expect(texts).toContain("Could not resolve this address. Please check the street and pincode, or select your location on the map.");
      expect(texts).not.toContain("VERIFIED");
    });

    test("2.6 GPS 'Use GPS' button populates address fields and confirms coordinates", async () => {
      mockRequestCurrentLocation.mockResolvedValueOnce({
        latitude: 28.5355,
        longitude: 77.3910,
        city: "Noida",
        state: "Uttar Pradesh",
        locality: "Sector 62",
        pincode: "201309",
        formattedAddress: "Sector 62, Noida, Uttar Pradesh, 201309",
      });

      let renderer: ReactTestRenderer.ReactTestRenderer;
      await act(async () => {
        renderer = ReactTestRenderer.create(<PanditApplicationWizardScreen />);
      });

      const root = renderer!.root;
      await navigateToStep3(root);

      const gpsBtn = findButtonWithText(root, "Use GPS");
      expect(gpsBtn).toBeDefined();

      await act(async () => {
        gpsBtn!.props.onPress();
      });

      const texts = getAllRenderedText(root);
      expect(texts).toContain("Operational Location Confirmed");
      expect(texts).toContain("28.5355°N, 77.3910°E");
      expect(texts).toContain("Sector 62, Noida");
    });

    test("2.7 Saving draft passes confirmed coordinates and full formatted address to backend", async () => {
      let renderer: ReactTestRenderer.ReactTestRenderer;
      await act(async () => {
        renderer = ReactTestRenderer.create(<PanditApplicationWizardScreen />);
      });

      const root = renderer!.root;
      await navigateToStep3(root);

      // Tap Assi Ghat preset
      const assiGhatChip = findButtonWithText(root, "Assi Ghat");
      expect(assiGhatChip).toBeDefined();

      await act(async () => {
        assiGhatChip!.props.onPress();
      });

      // Click "Save Draft & Resume Later"
      const saveDraftBtn = findButtonWithText(root, "Save Draft");
      expect(saveDraftBtn).toBeDefined();

      await act(async () => {
        saveDraftBtn!.props.onPress();
      });

      expect(panditApplicationService.saveDraftApplication).toHaveBeenCalledWith(
        "test-pandit-user-id",
        expect.objectContaining({
          primary_city: "Varanasi",
          base_latitude: 25.2890,
          base_longitude: 82.9994,
          base_address: expect.stringContaining("Assi Ghat"),
          service_radius_km: 25,
        })
      );
    });

    test("2.8 Automatic geocoding debounces and triggers when street and 6-digit pincode are entered", async () => {
      const geocodeSpy = jest.spyOn(GeocodingModule, "forwardGeocodeAddress").mockResolvedValueOnce({
        latitude: 28.6415,
        longitude: 77.3678,
        displayName: "Indirapuram, Sector 4, Ghaziabad",
        errorReason: null,
      });

      let renderer: ReactTestRenderer.ReactTestRenderer;
      await act(async () => {
        renderer = ReactTestRenderer.create(<PanditApplicationWizardScreen />);
      });

      const root = renderer!.root;
      await navigateToStep3(root);

      const inputs = root.findAllByType("TextInput" as any);
      const cityInput = inputs.find((i: any) => i.props.placeholder?.includes("Ghaziabad or Varanasi"));
      const pinInput = inputs.find((i: any) => i.props.placeholder?.includes("201014"));
      const streetInput = inputs.find((i: any) => i.props.placeholder?.includes("Indirapuram"));

      act(() => {
        cityInput.props.onChangeText("Ghaziabad");
        streetInput.props.onChangeText("Indirapuram, Sector 4");
        pinInput.props.onChangeText("201014"); // 6 digits
      });

      // Advance timer by 1000ms to trigger auto-debounce
      await act(async () => {
        jest.advanceTimersByTime(1100);
      });

      expect(geocodeSpy).toHaveBeenCalled();
    });
  });
});
