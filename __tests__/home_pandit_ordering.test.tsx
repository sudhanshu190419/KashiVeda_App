// __tests__/home_pandit_ordering.test.tsx
import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import { sortPanditsCanonical } from "../src/features/discovery/utils/panditSorting.ts";
import { usePanditDirectory } from "../src/features/discovery/hooks/usePanditDirectory.ts";
import { discoveryService } from "../src/features/discovery/services/discoveryService.ts";
import { HomeScreen } from "../src/features/discovery/screens/HomeScreen.tsx";
import { PanditDirectoryScreen } from "../src/features/discovery/screens/PanditDirectoryScreen.tsx";
import { PanditCard, PanditCardSkeleton } from "../src/features/discovery/components/PanditCard.tsx";
import { PanditSummary } from "../src/features/discovery/types/discovery.ts";

let mockLocationHookState: any = {
  currentAddress: null,
  savedAddresses: [],
  loading: false,
  locationLabel: "Select Your Location",
  city: null,
  coordinates: null,
  requestCurrentLocation: jest.fn(),
  confirmAndSaveDetectedLocation: jest.fn(),
  selectSavedAddress: jest.fn(),
  saveManualAddress: jest.fn(),
  refreshLocation: jest.fn(),
};

jest.mock("../src/features/address/hooks/useCustomerLocation.ts", () => ({
  __esModule: true,
  useCustomerLocation: () => mockLocationHookState,
  default: () => mockLocationHookState,
}));

// Navigation mocks
const mockNavigate = jest.fn();
const mockGoBack = jest.fn();
jest.mock("@react-navigation/native", () => {
  const actualReact = jest.requireActual("react");
  return {
    NavigationContainer: ({ children }: any) => children,
    useNavigation: () => ({ navigate: mockNavigate, goBack: mockGoBack }),
    useRoute: () => ({ params: {} }),
    useFocusEffect: (cb: any) => {
      actualReact.useEffect(() => {
        return cb();
      }, [cb]);
    },
  };
});

// Mock other Home screen hooks so unmounted background promises do not fire after test teardown
jest.mock("../src/features/discovery/hooks/usePujaCategories.ts", () => ({
  usePujaCategories: () => ({
    categories: [],
    loading: false,
    error: null,
    refresh: jest.fn(),
  }),
}));

jest.mock("../src/features/discovery/hooks/usePujaList.ts", () => ({
  usePujaList: () => ({
    pujas: [],
    loading: false,
    error: null,
    refresh: jest.fn(),
  }),
}));

jest.mock("../src/features/booking/hooks/useUpcomingOnlinePuja.ts", () => ({
  useUpcomingOnlinePuja: () => ({
    booking: null,
    additionalCount: 0,
    refresh: jest.fn(),
  }),
}));

jest.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: ({ children }: any) => children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

jest.mock("../src/features/auth/AuthContext.tsx", () => ({
  useAuth: () => ({
    user: { id: "test-user-id", phone: "+919876543210" },
    profile: { display_name: "Rahul Sharma" },
    role: "customer",
    isLoading: false,
    error: null,
  }),
  AuthProvider: ({ children }: any) => children,
}));

// Five real database Pandits fixture
const MOCK_FIVE_PANDITS: PanditSummary[] = [
  {
    id: "p-amit-ayodhya",
    display_name: "Amit",
    city: "Ayodhya",
    avatar_url: null,
    rating_avg: 4.2,
    rating_count: 0,
    years_experience: 500,
    distance_km: null,
    public_status: "available",
  } as any,
  {
    id: "p-ritu-delhi",
    display_name: "Ritu Sharma",
    city: "Delhi",
    avatar_url: "https://wfovneedmwetxnzhhobh.supabase.co/storage/v1/object/public/profile-images/cffdad3b/ritu.jpg",
    rating_avg: 4.2,
    rating_count: 0,
    years_experience: 2,
    distance_km: 15.68,
    public_status: "available",
  } as any,
  {
    id: "p-ritu-varanasi",
    display_name: "ritu sharma",
    city: "Varanasi",
    avatar_url: "https://lh3.googleusercontent.com/a/ritu_google.jpg",
    rating_avg: 4.2,
    rating_count: 0,
    years_experience: 1,
    distance_km: 666.31,
    public_status: "available",
  } as any,
  {
    id: "p-sudhanshu-varanasi",
    display_name: "Sudhanshu Sharma",
    city: "Varanasi",
    avatar_url: "https://wfovneedmwetxnzhhobh.supabase.co/storage/v1/object/public/profile-images/35fa84a1/sudhanshu.jpg",
    rating_avg: 4.2,
    rating_count: 0,
    years_experience: 4,
    distance_km: null,
    public_status: "available",
  } as any,
  {
    id: "p-sudhanshu-delhi",
    display_name: "Sudhanshu Sharma",
    city: "Delhi",
    avatar_url: "https://lh3.googleusercontent.com/a/sudhanshu_google.jpg",
    rating_avg: 4.2,
    rating_count: 0,
    years_experience: 2,
    distance_km: 15.69,
    public_status: "available",
  } as any,
];

// Fallback list when coordinates are NULL (all distance_km := null)
const MOCK_FIVE_PANDITS_NULL_COORDS: PanditSummary[] = MOCK_FIVE_PANDITS.map((p) => ({
  ...p,
  distance_km: null,
}));

describe("Home & Directory Distance-First Synchronization & Loading Lifecycle", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("1. Pure Canonical Sorting Logic", () => {
    test("ranks distance-first with Ghaziabad coordinates (closest first, missing distance last)", () => {
      const sorted = sortPanditsCanonical(MOCK_FIVE_PANDITS, {
        latitude: 28.640315,
        longitude: 77.425274,
      });

      expect(sorted.map((p) => p.id)).toEqual([
        "p-ritu-delhi",          // 15.68 km
        "p-sudhanshu-delhi",     // 15.69 km
        "p-ritu-varanasi",       // 666.31 km
        "p-amit-ayodhya",        // null distance (exp 500)
        "p-sudhanshu-varanasi",  // null distance (exp 4)
      ]);
    });

    test("ranks by rating & experience formula when coordinates are NULL", () => {
      const sorted = sortPanditsCanonical(MOCK_FIVE_PANDITS_NULL_COORDS, null);

      expect(sorted[0].id).toBe("p-amit-ayodhya"); // 500 years experience ranks #1
      expect(sorted[1].id).toBe("p-sudhanshu-varanasi"); // 4 years experience ranks #2
    });
  });

  describe("2. usePanditDirectory Lifecycle, Enabled Gate & Race Protection", () => {
    const TestComponent: React.FC<{
      enabled?: boolean;
      latitude?: number;
      longitude?: number;
      onData?: (data: any) => void;
    }> = ({ enabled, latitude, longitude, onData }) => {
      const result = usePanditDirectory({
        enabled,
        latitude,
        longitude,
        limit: 10,
      });
      React.useEffect(() => {
        onData?.(result);
      }, [result, onData]);
      return null;
    };

    test("does not execute fetchPandits when enabled is false", async () => {
      const fetchSpy = jest.spyOn(discoveryService, "fetchPandits").mockResolvedValue([]);

      let latestResult: any;
      await act(async () => {
        ReactTestRenderer.create(
          <TestComponent
            enabled={false}
            latitude={28.64}
            longitude={77.42}
            onData={(res) => (latestResult = res)}
          />
        );
      });

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(latestResult.loading).toBe(false);
      expect(latestResult.pandits).toEqual([]);
    });

    test("executes fetchPandits when enabled flips to true", async () => {
      const fetchSpy = jest
        .spyOn(discoveryService, "fetchPandits")
        .mockResolvedValue(MOCK_FIVE_PANDITS);

      let latestResult: any;
      let renderer: any;
      await act(async () => {
        renderer = ReactTestRenderer.create(
          <TestComponent
            enabled={false}
            latitude={28.64}
            longitude={77.42}
            onData={(res) => (latestResult = res)}
          />
        );
      });

      expect(fetchSpy).not.toHaveBeenCalled();

      // Enable the hook
      await act(async () => {
        renderer.update(
          <TestComponent
            enabled={true}
            latitude={28.64}
            longitude={77.42}
            onData={(res) => (latestResult = res)}
          />
        );
      });

      expect(fetchSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          latitude: 28.64,
          longitude: 77.42,
          limit: 10,
        })
      );
      expect(latestResult.pandits).toHaveLength(5);
    });

    test("race-condition protection: slower previous request cannot overwrite newer response", async () => {
      let resolveFirstReq: (val: any) => void = () => {};
      let resolveSecondReq: (val: any) => void = () => {};

      const fetchSpy = jest.spyOn(discoveryService, "fetchPandits").mockImplementation((opts: any) => {
        if (opts.city === "Ghaziabad") {
          return new Promise((resolve) => {
            resolveFirstReq = () => resolve(MOCK_FIVE_PANDITS); // 15.7 km
          });
        }
        return new Promise((resolve) => {
          resolveSecondReq = () => resolve([MOCK_FIVE_PANDITS[2]]); // Varanasi
        });
      });

      let latestResult: any;
      let renderer: any;

      // 1. Initial request with Ghaziabad
      await act(async () => {
        renderer = ReactTestRenderer.create(
          <TestComponent
            enabled={true}
            latitude={28.64}
            longitude={77.42}
            onData={(res) => (latestResult = res)}
          />
        );
      });

      // 2. Customer quickly changes location to Varanasi (triggers second request before first finishes)
      await act(async () => {
        renderer.update(
          <TestComponent
            enabled={true}
            latitude={25.31}
            longitude={82.97}
            onData={(res) => (latestResult = res)}
          />
        );
      });

      // 3. Second request resolves first
      await act(async () => {
        resolveSecondReq(null);
      });
      expect(latestResult.pandits).toHaveLength(1);
      expect(latestResult.pandits[0].id).toBe("p-ritu-varanasi");

      // 4. Stale first request now finishes late
      await act(async () => {
        resolveFirstReq(null);
      });

      // Assert stale response was discarded! It must NOT revert to the 5 Ghaziabad pandits!
      expect(latestResult.pandits).toHaveLength(1);
      expect(latestResult.pandits[0].id).toBe("p-ritu-varanasi");
    });
  });

  describe("3. HomeScreen Address Hydration & Skeleton Cards", () => {
    test("shows skeleton cards during address initialization and never fires request with NULL coords", async () => {
      const fetchSpy = jest
        .spyOn(discoveryService, "fetchPandits")
        .mockResolvedValue(MOCK_FIVE_PANDITS);

      // 1. Initial cold start: loading is true, no coordinates yet
      mockLocationHookState = {
        currentAddress: null,
        savedAddresses: [],
        loading: true,
        locationLabel: "Select Your Location",
        city: null,
        coordinates: null,
        requestCurrentLocation: jest.fn(),
        confirmAndSaveDetectedLocation: jest.fn(),
        selectSavedAddress: jest.fn(),
        saveManualAddress: jest.fn(),
        refreshLocation: jest.fn(),
      };

      let tree: any;
      await act(async () => {
        tree = ReactTestRenderer.create(<HomeScreen />);
      });

      // Assert fetchPandits must NOT have been called with NULL coordinates
      expect(fetchSpy).not.toHaveBeenCalled();

      // Skeletons must be rendered
      const skeletons = tree.root.findAllByType(PanditCardSkeleton);
      expect(skeletons.length).toBeGreaterThanOrEqual(1);

      // 2. Address hydration completes with Ghaziabad saved address
      mockLocationHookState = {
        ...mockLocationHookState,
        currentAddress: {
          id: "addr-ghz",
          city: "Ghaziabad",
          latitude: 28.640315,
          longitude: 77.425274,
        } as any,
        loading: false,
        locationLabel: "Ghaziabad",
        city: "Ghaziabad",
        coordinates: { latitude: 28.640315, longitude: 77.425274 },
      };

      await act(async () => {
        tree.update(<HomeScreen />);
      });

      // Request fires once with Ghaziabad coordinates
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          latitude: 28.640315,
          longitude: 77.425274,
          city: "Ghaziabad",
        })
      );

      // Skeletons disappear and exactly 4 distance-first cards appear
      const cardComponents = tree.root.findAllByType(PanditCard);
      expect(cardComponents).toHaveLength(4);
      expect(cardComponents[0].props.pandit.id).toBe("p-ritu-delhi");
      expect(cardComponents[1].props.pandit.id).toBe("p-sudhanshu-delhi");
      expect(cardComponents[2].props.pandit.id).toBe("p-ritu-varanasi");
      expect(cardComponents[3].props.pandit.id).toBe("p-amit-ayodhya");
    });

    test("customer with no saved address completes without endless loader and runs once with NULL coords", async () => {
      const fetchSpy = jest
        .spyOn(discoveryService, "fetchPandits")
        .mockResolvedValue(MOCK_FIVE_PANDITS_NULL_COORDS);

      mockLocationHookState = {
        currentAddress: null,
        savedAddresses: [],
        loading: false, // Hydration finished, no saved address
        locationLabel: "Select Your Location",
        city: null,
        coordinates: null,
        requestCurrentLocation: jest.fn(),
        confirmAndSaveDetectedLocation: jest.fn(),
        selectSavedAddress: jest.fn(),
        saveManualAddress: jest.fn(),
        refreshLocation: jest.fn(),
      };

      let tree: any;
      await act(async () => {
        tree = ReactTestRenderer.create(<HomeScreen />);
      });

      // Must execute exactly once with null coords
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          latitude: undefined,
          longitude: undefined,
        })
      );

      // Renders cards without endless skeleton
      const skeletons = tree.root.findAllByType(PanditCardSkeleton);
      expect(skeletons).toHaveLength(0);

      const cardComponents = tree.root.findAllByType(PanditCard);
      expect(cardComponents).toHaveLength(4);
      expect(cardComponents[0].props.pandit.id).toBe("p-amit-ayodhya"); // Fallback top candidate
    });
  });

  describe("4. Home and Pandit Directory Ordering Consistency", () => {
    test("Home displays exactly the first 4 of the 5 distance-first Pandits from Directory", async () => {
      jest.spyOn(discoveryService, "fetchPandits").mockResolvedValue(MOCK_FIVE_PANDITS);

      mockLocationHookState = {
        currentAddress: {
          id: "addr-ghz",
          city: "Ghaziabad",
          latitude: 28.640315,
          longitude: 77.425274,
        } as any,
        savedAddresses: [],
        loading: false,
        locationLabel: "Ghaziabad",
        city: "Ghaziabad",
        coordinates: { latitude: 28.640315, longitude: 77.425274 },
        requestCurrentLocation: jest.fn(),
        confirmAndSaveDetectedLocation: jest.fn(),
        selectSavedAddress: jest.fn(),
        saveManualAddress: jest.fn(),
        refreshLocation: jest.fn(),
      };

      let homeTree: any;
      let dirTree: any;

      await act(async () => {
        homeTree = ReactTestRenderer.create(<HomeScreen />);
        dirTree = ReactTestRenderer.create(<PanditDirectoryScreen />);
      });

      const homeCards = homeTree.root.findAllByType(PanditCard);
      const dirCards = dirTree.root.findAllByType(PanditCard);

      // Home displays exactly 4
      expect(homeCards).toHaveLength(4);

      // Directory displays all 5
      expect(dirCards).toHaveLength(5);

      // The first 4 on Home and Directory must have 100% identical IDs in the identical order!
      const homeIds = homeCards.map((c: any) => c.props.pandit.id);
      const dirFirstFourIds = dirCards.slice(0, 4).map((c: any) => c.props.pandit.id);

      expect(homeIds).toEqual(dirFirstFourIds);
      expect(homeIds).toEqual([
        "p-ritu-delhi",
        "p-sudhanshu-delhi",
        "p-ritu-varanasi",
        "p-amit-ayodhya",
      ]);
    });
  });

  describe("5. Pandit Profile Image Rendering on Home Screen", () => {
    test("HomeScreen renders actual pandit avatar_url without overriding with stock placeholders", async () => {
      jest.spyOn(discoveryService, "fetchPandits").mockResolvedValue(MOCK_FIVE_PANDITS);

      mockLocationHookState = {
        currentAddress: {
          id: "addr-ghz",
          city: "Ghaziabad",
          latitude: 28.640315,
          longitude: 77.425274,
        } as any,
        savedAddresses: [],
        loading: false,
        locationLabel: "Ghaziabad",
        city: "Ghaziabad",
        coordinates: { latitude: 28.640315, longitude: 77.425274 },
        requestCurrentLocation: jest.fn(),
        confirmAndSaveDetectedLocation: jest.fn(),
        selectSavedAddress: jest.fn(),
        saveManualAddress: jest.fn(),
        refreshLocation: jest.fn(),
      };

      let homeTree: any;
      await act(async () => {
        homeTree = ReactTestRenderer.create(<HomeScreen />);
      });

      const cardComponents = homeTree.root.findAllByType(PanditCard);
      expect(cardComponents).toHaveLength(4);

      // Verify that PanditCard on Home receives no hardcoded avatarSource override
      expect(cardComponents[0].props.avatarSource).toBeUndefined();

      // Check inner Image component sources
      // 1. Ritu Sharma (Delhi) - has valid uploaded avatar_url
      const rituImgComponent = cardComponents[0].findAllByType(require("react-native").Image)[0];
      expect(rituImgComponent.props.source).toEqual({
        uri: "https://wfovneedmwetxnzhhobh.supabase.co/storage/v1/object/public/profile-images/cffdad3b/ritu.jpg",
      });

      // 2. Sudhanshu Sharma (Delhi) - has Google OAuth avatar_url
      const sudhanshuImgComponent = cardComponents[1].findAllByType(require("react-native").Image)[0];
      expect(sudhanshuImgComponent.props.source).toEqual({
        uri: "https://lh3.googleusercontent.com/a/sudhanshu_google.jpg",
      });

      // 3. Amit (Ayodhya) - avatar_url is null, so it falls back to deterministic avatar asset
      const amitCard = cardComponents[3];
      const amitImgComponent = amitCard.findAllByType(require("react-native").Image)[0];
      expect(amitImgComponent.props.source).not.toBeNull();
      // Amit's source is the static fallback asset, NOT an object with a remote uri
      expect((amitImgComponent.props.source as any).uri).toBeUndefined();
    });
  });
});

