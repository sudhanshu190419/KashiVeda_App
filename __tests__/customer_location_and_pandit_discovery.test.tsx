// __tests__/customer_location_and_pandit_discovery.test.tsx
import React, { useEffect, useState } from "react";
import { Text, TouchableOpacity } from "react-native";
import ReactTestRenderer, { act } from "react-test-renderer";
import {
  useCustomerLocation,
  _resetLocationModuleStateForTesting,
} from "../src/features/address/hooks/useCustomerLocation.ts";
import { addressService } from "../src/features/address/services/addressService.ts";
import { PanditCard } from "../src/features/discovery/components/PanditCard.tsx";
import { ExploreScreen } from "../src/features/discovery/screens/ExploreScreen.tsx";
import { PanditDirectoryScreen } from "../src/features/discovery/screens/PanditDirectoryScreen.tsx";
import { PanditSummary } from "../src/features/discovery/types/discovery.ts";
import { CustomerAddress } from "../src/features/booking/types/booking.types.ts";

// Mock react-native-safe-area-context
jest.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: ({ children }: any) => children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// Mock addressService
jest.mock("../src/features/address/services/addressService.ts", () => ({
  addressService: {
    fetchAddresses: jest.fn(),
    saveAddress: jest.fn(),
    setDefaultAddress: jest.fn(),
  },
  isGenericHomeLabel: jest.fn((label?: string) => {
    if (!label) return true;
    const l = label.trim().toLowerCase();
    return l === "home" || l === "गृह" || l === "घर";
  }),
}));

// Mock navigation
const mockNavigate = jest.fn();
const mockGoBack = jest.fn();
let mockRouteParams: any = {};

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

// Mock discovery hooks
const mockFetchPandits = jest.fn();
jest.mock("../src/features/discovery/hooks/usePanditDirectory.ts", () => ({
  usePanditDirectory: (options: any) => {
    mockFetchPandits(options);
    return {
      pandits: [],
      loading: false,
      error: null,
      refresh: jest.fn(),
    };
  },
}));

jest.mock("../src/features/discovery/hooks/usePujaCategories.ts", () => ({
  usePujaCategories: () => ({
    categories: [],
    loading: false,
    refresh: jest.fn(),
  }),
}));

jest.mock("../src/features/discovery/hooks/usePujaList.ts", () => ({
  usePujaList: () => ({
    pujas: [],
    loading: false,
    refresh: jest.fn(),
  }),
}));

function extractAllText(node: any): string {
  if (!node) return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractAllText).join(" ");
  if (node.children) {
    if (Array.isArray(node.children)) {
      return node.children.map(extractAllText).join(" ");
    }
    return extractAllText(node.children);
  }
  return "";
}

describe("Customer Location and Pandit Discovery UI Corrections", () => {
  const mockVaranasiAddress: CustomerAddress = {
    id: "addr-varanasi-1",
    customer_id: "cust-1",
    label: "Home",
    address_line1: "Godowlia Chowk",
    city: "Varanasi",
    state: "Uttar Pradesh",
    pincode: "221001",
    latitude: 25.3176,
    longitude: 82.9739,
    is_default: true,
    created_at: new Date().toISOString(),
  };

  const mockDelhiAddress: CustomerAddress = {
    id: "addr-delhi-2",
    customer_id: "cust-1",
    label: "Delhi Home",
    address_line1: "Sector 7, Rohini",
    city: "Delhi",
    state: "Delhi",
    pincode: "110085",
    latitude: 28.7041,
    longitude: 77.1025,
    is_default: false,
    created_at: new Date().toISOString(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    _resetLocationModuleStateForTesting();
    mockRouteParams = {};
  });

  describe("A. Location Header in ExploreScreen and PanditDirectoryScreen", () => {
    it("1. Delhi selected → ExploreScreen header displays Delhi and not hardcoded Varanasi", async () => {
      (addressService.fetchAddresses as jest.Mock).mockResolvedValue([
        { ...mockDelhiAddress, is_default: true },
        { ...mockVaranasiAddress, is_default: false },
      ]);

      let tree: any;
      await act(async () => {
        tree = ReactTestRenderer.create(<ExploreScreen />);
      });

      const text = extractAllText(tree.toJSON());
      expect(text).toContain("Delhi");
    });

    it("2. Varanasi selected → ExploreScreen header displays Varanasi", async () => {
      (addressService.fetchAddresses as jest.Mock).mockResolvedValue([
        mockVaranasiAddress,
        mockDelhiAddress,
      ]);

      let tree: any;
      await act(async () => {
        tree = ReactTestRenderer.create(<ExploreScreen />);
      });

      const text = extractAllText(tree.toJSON());
      expect(text).toContain("Varanasi");
    });

    it("3. Address not loaded / empty → displays neutral fallback 'Select Your Location'", async () => {
      (addressService.fetchAddresses as jest.Mock).mockResolvedValue([]);

      let tree: any;
      await act(async () => {
        tree = ReactTestRenderer.create(<ExploreScreen />);
      });

      const text = extractAllText(tree.toJSON());
      expect(text).toContain("Select Your Location");
      // Must NOT fabricate Varanasi
      expect(text).not.toContain("📍 Varanasi");
    });

    it("4. PanditDirectoryScreen displays selected customer location instead of hardcoded Varanasi", async () => {
      (addressService.fetchAddresses as jest.Mock).mockResolvedValue([
        { ...mockDelhiAddress, is_default: true },
      ]);

      let tree: any;
      await act(async () => {
        tree = ReactTestRenderer.create(<PanditDirectoryScreen />);
      });

      const text = extractAllText(tree.toJSON());
      expect(text).toContain("Delhi");
      expect(text).not.toContain("📍 Varanasi");
    });

    it("5. In-screen address selector modal is integrated in ExploreScreen and PanditDirectoryScreen", async () => {
      (addressService.fetchAddresses as jest.Mock).mockResolvedValue([
        mockVaranasiAddress,
        mockDelhiAddress,
      ]);

      let exploreTree: any;
      let directoryTree: any;
      await act(async () => {
        exploreTree = ReactTestRenderer.create(<ExploreScreen />);
        directoryTree = ReactTestRenderer.create(<PanditDirectoryScreen />);
      });

      // Both trees should include LocationSelectorModal elements without throwing
      expect(exploreTree.toJSON()).toBeTruthy();
      expect(directoryTree.toJSON()).toBeTruthy();
    });
  });

  describe("B. Address State Synchronization across Multiple Screens", () => {
    // Component representing Screen A (e.g. HomeScreen)
    const ScreenA = () => {
      const { locationLabel, selectSavedAddress, savedAddresses } = useCustomerLocation();
      return (
        <>
          <Text testID="screen-a-label">{locationLabel}</Text>
          {savedAddresses.map((addr) => (
            <TouchableOpacity
              key={addr.id}
              testID={`select-btn-${addr.id}`}
              onPress={() => selectSavedAddress(addr)}
            />
          ))}
        </>
      );
    };

    // Component representing Screen B (e.g. ExploreScreen)
    const ScreenB = () => {
      const { locationLabel } = useCustomerLocation();
      return <Text testID="screen-b-label">{locationLabel}</Text>;
    };

    // Component representing Screen C (e.g. PanditDirectoryScreen)
    const ScreenC = () => {
      const { locationLabel } = useCustomerLocation();
      return <Text testID="screen-c-label">{locationLabel}</Text>;
    };

    it("1. Multiple screens initially load Varanasi, and when customer selects Delhi in Screen A, Screen B and Screen C receive Delhi immediately", async () => {
      (addressService.fetchAddresses as jest.Mock).mockResolvedValue([
        mockVaranasiAddress,
        mockDelhiAddress,
      ]);
      (addressService.setDefaultAddress as jest.Mock).mockResolvedValue(undefined);

      let treeA: any;
      let treeB: any;
      let treeC: any;

      await act(async () => {
        treeA = ReactTestRenderer.create(<ScreenA />);
        treeB = ReactTestRenderer.create(<ScreenB />);
        treeC = ReactTestRenderer.create(<ScreenC />);
      });

      // All initially load Varanasi
      expect(extractAllText(treeA.toJSON())).toContain("Varanasi");
      expect(extractAllText(treeB.toJSON())).toContain("Varanasi");
      expect(extractAllText(treeC.toJSON())).toContain("Varanasi");

      // Now customer selects Delhi on Screen A
      (addressService.fetchAddresses as jest.Mock).mockResolvedValue([
        { ...mockVaranasiAddress, is_default: false },
        { ...mockDelhiAddress, is_default: true },
      ]);

      const selectDelhiBtn = treeA.root.findByProps({ testID: "select-btn-addr-delhi-2" });
      await act(async () => {
        await selectDelhiBtn.props.onPress();
      });

      // All active screens must now display Delhi!
      expect(extractAllText(treeA.toJSON())).toContain("Delhi");
      expect(extractAllText(treeB.toJSON())).toContain("Delhi");
      expect(extractAllText(treeC.toJSON())).toContain("Delhi");

      // Verify setDefaultAddress was called with Delhi address ID
      expect(addressService.setDefaultAddress).toHaveBeenCalledWith("addr-delhi-2");
    });

    it("2. Switching back to Varanasi updates all relevant screens", async () => {
      (addressService.fetchAddresses as jest.Mock).mockResolvedValue([
        { ...mockDelhiAddress, is_default: true },
        mockVaranasiAddress,
      ]);
      (addressService.setDefaultAddress as jest.Mock).mockResolvedValue(undefined);

      let treeA: any;
      let treeB: any;

      await act(async () => {
        treeA = ReactTestRenderer.create(<ScreenA />);
        treeB = ReactTestRenderer.create(<ScreenB />);
      });

      expect(extractAllText(treeA.toJSON())).toContain("Delhi");
      expect(extractAllText(treeB.toJSON())).toContain("Delhi");

      // Customer switches back to Varanasi
      (addressService.fetchAddresses as jest.Mock).mockResolvedValue([
        mockDelhiAddress,
        { ...mockVaranasiAddress, is_default: true },
      ]);

      const selectVaranasiBtn = treeA.root.findByProps({ testID: "select-btn-addr-varanasi-1" });
      await act(async () => {
        await selectVaranasiBtn.props.onPress();
      });

      expect(extractAllText(treeA.toJSON())).toContain("Varanasi");
      expect(extractAllText(treeB.toJSON())).toContain("Varanasi");
    });

    it("3. Temporary manually selected booking addresses are not overwritten by background refresh", async () => {
      (addressService.fetchAddresses as jest.Mock).mockResolvedValue([mockVaranasiAddress]);

      let hookResult: any;
      const TestComponent = () => {
        hookResult = useCustomerLocation();
        return <Text>{hookResult.locationLabel}</Text>;
      };

      await act(async () => {
        ReactTestRenderer.create(<TestComponent />);
      });

      expect(hookResult.currentAddress?.city).toBe("Varanasi");

      // Customer temporarily selects Haridwar for a booking session
      const temporaryAddress: CustomerAddress = {
        id: "temp-haridwar",
        customer_id: "cust-1",
        label: "Guest House",
        address_line1: "Har Ki Pauri",
        city: "Haridwar",
        state: "Uttarakhand",
        pincode: "249401",
        latitude: 29.956,
        longitude: 78.17,
        is_default: false,
        created_at: new Date().toISOString(),
      };

      act(() => {
        hookResult.setTemporarySessionAddress(temporaryAddress);
      });

      expect(hookResult.currentAddress?.city).toBe("Haridwar");

      // Background refresh runs with Varanasi default in database
      await act(async () => {
        await hookResult.refreshLocation();
      });

      // Temporary session address MUST be preserved and not overwritten!
      expect(hookResult.currentAddress?.city).toBe("Haridwar");
    });

    it("4. Failed address updates do not leave misleading selected-address state", async () => {
      (addressService.fetchAddresses as jest.Mock).mockResolvedValue([mockVaranasiAddress]);
      (addressService.setDefaultAddress as jest.Mock).mockRejectedValue(
        new Error("Network connection failed")
      );

      let hookResult: any;
      const TestComponent = () => {
        hookResult = useCustomerLocation();
        return <Text>{hookResult.locationLabel}</Text>;
      };

      await act(async () => {
        ReactTestRenderer.create(<TestComponent />);
      });

      expect(hookResult.currentAddress?.city).toBe("Varanasi");

      // Attempt to select Delhi, which fails on network
      let errorThrown = false;
      try {
        await act(async () => {
          await hookResult.selectSavedAddress(mockDelhiAddress);
        });
      } catch {
        errorThrown = true;
      }

      expect(errorThrown).toBe(true);
      // Must NOT remain showing Delhi when DB write failed!
      expect(hookResult.currentAddress?.city).toBe("Varanasi");
    });
  });

  describe("C. Pandit Card Location Display", () => {
    const basePandit: PanditSummary = {
      id: "p-1",
      display_name: "Acharya Somnath",
      avatar_url: null,
      bio: "Vedic Scholar",
      years_experience: 18,
      languages: ["Sanskrit", "Hindi"],
      public_status: "available",
      rating_avg: 4.9,
      rating_count: 24,
      offering_names: ["Rudra Abhishek"],
      puja_price: 2100,
      distance_km: null,
      kundli_enabled: true,
      kundli_price: 501,
    };

    it("1. Actual Ayodhya city displays Ayodhya", () => {
      const pandit = { ...basePandit, city: "Ayodhya" };
      let tree: any;
      act(() => {
        tree = ReactTestRenderer.create(<PanditCard pandit={pandit} onPress={jest.fn()} />);
      });

      const text = extractAllText(tree.toJSON());
      expect(text).toContain("Ayodhya");
    });

    it("2. Actual Delhi city displays Delhi", () => {
      const pandit = { ...basePandit, city: "Delhi" };
      let tree: any;
      act(() => {
        tree = ReactTestRenderer.create(<PanditCard pandit={pandit} onPress={jest.fn()} />);
      });

      const text = extractAllText(tree.toJSON());
      expect(text).toContain("Delhi");
    });

    it("3. Actual Varanasi city displays Varanasi", () => {
      const pandit = { ...basePandit, city: "Varanasi" };
      let tree: any;
      act(() => {
        tree = ReactTestRenderer.create(<PanditCard pandit={pandit} onPress={jest.fn()} />);
      });

      const text = extractAllText(tree.toJSON());
      expect(text).toContain("Varanasi");
    });

    it("4. NULL city does NOT display Kashi (Varanasi) automatically", () => {
      const pandit = { ...basePandit, city: null };
      let tree: any;
      act(() => {
        tree = ReactTestRenderer.create(<PanditCard pandit={pandit} onPress={jest.fn()} />);
      });

      const text = extractAllText(tree.toJSON());
      // Must not fabricate Kashi (Varanasi)
      expect(text).not.toContain("Kashi (Varanasi)");
      expect(text).not.toContain("काशी (वाराणसी)");
      // Experience is still displayed cleanly
      expect(text).toContain("18 Years Experience");
    });

    it("5. Pandit location comes from pandit's own operational data, not customer location", () => {
      // Even if customer location is Delhi, a Varanasi pandit still displays Varanasi
      const pandit = { ...basePandit, city: "Varanasi" };
      let tree: any;
      act(() => {
        tree = ReactTestRenderer.create(<PanditCard pandit={pandit} onPress={jest.fn()} />);
      });

      const text = extractAllText(tree.toJSON());
      expect(text).toContain("Varanasi");
      expect(text).not.toContain("Delhi");
    });
  });

  describe("D. Business-Logic Preservation & Discovery Integrity", () => {
    it("1. Verified Pandits directory does not restrict by customer location when serviceMode is undefined", async () => {
      (addressService.fetchAddresses as jest.Mock).mockResolvedValue([mockDelhiAddress]);

      await act(async () => {
        ReactTestRenderer.create(<ExploreScreen />);
      });

      // mockFetchPandits was called by usePanditDirectory
      expect(mockFetchPandits).toHaveBeenCalledWith(
        expect.objectContaining({
          serviceMode: undefined, // All Formats
          latitude: undefined,    // NO geographic coordinate restriction
          longitude: undefined,   // NO geographic coordinate restriction
          limit: 50,
        })
      );
    });

    it("2. When serviceMode is 'home', customer coordinates are passed for strict proximity filtering", async () => {
      (addressService.fetchAddresses as jest.Mock).mockResolvedValue([mockDelhiAddress]);
      mockRouteParams = { serviceMode: "home" };

      await act(async () => {
        ReactTestRenderer.create(<ExploreScreen />);
      });

      expect(mockFetchPandits).toHaveBeenCalledWith(
        expect.objectContaining({
          serviceMode: "home",
          latitude: mockDelhiAddress.latitude,
          longitude: mockDelhiAddress.longitude,
          city: "Delhi",
        })
      );
    });
  });
});
