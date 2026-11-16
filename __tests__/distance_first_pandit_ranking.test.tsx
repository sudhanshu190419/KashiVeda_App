// __tests__/distance_first_pandit_ranking.test.tsx
import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import { PanditDirectoryScreen } from "../src/features/discovery/screens/PanditDirectoryScreen.tsx";
import { ExploreScreen } from "../src/features/discovery/screens/ExploreScreen.tsx";
import { PanditCard } from "../src/features/discovery/components/PanditCard.tsx";
import { addressService } from "../src/features/address/services/addressService.ts";
import { _resetLocationModuleStateForTesting } from "../src/features/address/hooks/useCustomerLocation.ts";
import { CustomerAddress } from "../src/features/booking/types/booking.types.ts";
import { PanditSummary } from "../src/features/discovery/types/discovery.ts";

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

// Dynamic mock pandit list controlled per test
let mockPanditList: PanditSummary[] = [];
let lastDirectoryOptions: any = null;

jest.mock("../src/features/discovery/hooks/usePanditDirectory.ts", () => ({
  usePanditDirectory: (options: any) => {
    lastDirectoryOptions = options;
    return {
      pandits: mockPanditList,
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

// Mock addresses
const mockGhaziabadAddress: CustomerAddress = {
  id: "addr-ghz-001",
  customer_id: "cust-001",
  label: "Home",
  address_line1: "Raj Nagar, Ghaziabad",
  city: "Ghaziabad",
  state: "Uttar Pradesh",
  pincode: "201001",
  latitude: 28.640315,
  longitude: 77.425274,
  is_default: true,
};

const mockDelhiAddress: CustomerAddress = {
  id: "addr-delhi-001",
  customer_id: "cust-001",
  label: "Home",
  address_line1: "Yamuna Vihar, Delhi",
  city: "Delhi",
  state: "Delhi",
  pincode: "110094",
  latitude: 28.7075,
  longitude: 77.284,
  is_default: true,
};

const mockNoidaAddress: CustomerAddress = {
  id: "addr-noida-001",
  customer_id: "cust-001",
  label: "Office",
  address_line1: "Sector 62, Noida",
  city: "Noida",
  state: "Uttar Pradesh",
  pincode: "201301",
  latitude: 28.628,
  longitude: 77.3649,
  is_default: true,
};

// The 5 canonical Pandit profiles from database
const createFivePandits = (): PanditSummary[] => [
  {
    id: "p-delhi-1",
    display_name: "Ritu Sharma",
    avatar_url: null,
    bio: "Vedic Priest in Delhi",
    years_experience: 2,
    languages: ["Hindi", "Sanskrit"],
    public_status: "available",
    rating_avg: 4.2,
    rating_count: 0,
    offering_names: ["Griha Test"],
    puja_price: 5336,
    distance_km: 15.68,
    kundli_enabled: false,
    kundli_price: null,
    home_price: 5336,
    temple_price: null,
    remote_price: 885,
    city: "Delhi",
  },
  {
    id: "p-delhi-2",
    display_name: "Sudhanshu Sharma",
    avatar_url: null,
    bio: "Vedic Scholar in Delhi",
    years_experience: 2,
    languages: ["Hindi", "Sanskrit"],
    public_status: "available",
    rating_avg: 4.2,
    rating_count: 0,
    offering_names: ["Griha Test"],
    puja_price: 96464,
    distance_km: 15.69,
    kundli_enabled: false,
    kundli_price: null,
    home_price: 96464,
    temple_price: null,
    remote_price: null,
    city: "Delhi",
  },
  {
    id: "p-varanasi-1",
    display_name: "ritu sharma",
    avatar_url: null,
    bio: "Vedic Priest in Varanasi",
    years_experience: 1,
    languages: ["Hindi", "Sanskrit"],
    public_status: "available",
    rating_avg: 4.2,
    rating_count: 0,
    offering_names: ["Griha Test", "Puja"],
    puja_price: 49,
    distance_km: 666.31,
    kundli_enabled: false,
    kundli_price: null,
    home_price: 49,
    temple_price: null,
    remote_price: 1000,
    city: "Varanasi",
  },
  {
    id: "p-ayodhya-1",
    display_name: "Amit",
    avatar_url: null,
    bio: "Vedic Scholar in Ayodhya",
    years_experience: 500,
    languages: ["Hindi", "Sanskrit"],
    public_status: "available",
    rating_avg: 4.2,
    rating_count: 0,
    offering_names: ["Griha Test", "Puja"],
    puja_price: 10,
    distance_km: null, // missing coordinates in PSA
    kundli_enabled: false,
    kundli_price: null,
    home_price: 10,
    temple_price: null,
    remote_price: 10,
    city: "Ayodhya",
  },
  {
    id: "p-varanasi-2",
    display_name: "Sudhanshu Sharma",
    avatar_url: null,
    bio: "Vedic Priest in Varanasi",
    years_experience: 4,
    languages: ["Hindi", "Sanskrit"],
    public_status: "available",
    rating_avg: 4.2,
    rating_count: 0,
    offering_names: [],
    puja_price: null,
    distance_km: null, // missing coordinates in PSA
    kundli_enabled: false,
    kundli_price: null,
    home_price: null,
    temple_price: null,
    remote_price: null,
    city: "Varanasi",
  },
];

function extractAllText(node: any): string {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(extractAllText).join(" ");
  if (node.children) return extractAllText(node.children);
  return "";
}

describe("Distance-First Pandit Discovery & Ranking Test Suite", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    _resetLocationModuleStateForTesting();
    mockRouteParams = {};
    mockPanditList = createFivePandits();
    lastDirectoryOptions = null;
  });

  // 1. Ghaziabad customer with all five Pandits
  it("1. Ghaziabad customer forwards coordinates to usePanditDirectory", async () => {
    (addressService.fetchAddresses as jest.Mock).mockResolvedValue([mockGhaziabadAddress]);

    await act(async () => {
      ReactTestRenderer.create(<PanditDirectoryScreen />);
    });

    expect(lastDirectoryOptions).toEqual(
      expect.objectContaining({
        latitude: mockGhaziabadAddress.latitude,
        longitude: mockGhaziabadAddress.longitude,
        city: "Ghaziabad",
        limit: 50,
      })
    );
  });

  // 2. Both Delhi Pandits appear before distant Pandits
  it("2. Both Delhi Pandits appear before distant Pandits when customer is in Ghaziabad", async () => {
    (addressService.fetchAddresses as jest.Mock).mockResolvedValue([mockGhaziabadAddress]);

    let tree: any;
    await act(async () => {
      tree = ReactTestRenderer.create(<PanditDirectoryScreen />);
    });

    const cards = tree.root.findAllByType(PanditCard);
    expect(cards.length).toBe(5);

    const firstCardPandit = cards[0].props.pandit;
    const secondCardPandit = cards[1].props.pandit;

    expect(firstCardPandit.city).toBe("Delhi");
    expect(firstCardPandit.distance_km).toBe(15.68);

    expect(secondCardPandit.city).toBe("Delhi");
    expect(secondCardPandit.distance_km).toBe(15.69);
  });

  // 3. Ayodhya and Varanasi Pandits remain visible
  it("3. Ayodhya and Varanasi Pandits remain visible in directory", async () => {
    (addressService.fetchAddresses as jest.Mock).mockResolvedValue([mockGhaziabadAddress]);

    let tree: any;
    await act(async () => {
      tree = ReactTestRenderer.create(<PanditDirectoryScreen />);
    });

    const cards = tree.root.findAllByType(PanditCard);
    const cities = cards.map((c: any) => c.props.pandit.city);

    expect(cities).toContain("Ayodhya");
    expect(cities).toContain("Varanasi");
  });

  // 4. All five are returned
  it("4. Exactly five verified Pandits are returned and displayed", async () => {
    (addressService.fetchAddresses as jest.Mock).mockResolvedValue([mockGhaziabadAddress]);

    let tree: any;
    await act(async () => {
      tree = ReactTestRenderer.create(<PanditDirectoryScreen />);
    });

    const cards = tree.root.findAllByType(PanditCard);
    expect(cards.length).toBe(5);
  });

  // 5. Missing coordinates place a Pandit at the bottom without hiding them
  it("5. Missing coordinates place a Pandit after known distances, displaying 'Distance unavailable'", async () => {
    (addressService.fetchAddresses as jest.Mock).mockResolvedValue([mockGhaziabadAddress]);

    let tree: any;
    await act(async () => {
      tree = ReactTestRenderer.create(<PanditDirectoryScreen />);
    });

    const cards = tree.root.findAllByType(PanditCard);

    // Cards with known distances come first
    expect(cards[0].props.pandit.distance_km).not.toBeNull();
    expect(cards[1].props.pandit.distance_km).not.toBeNull();
    expect(cards[2].props.pandit.distance_km).not.toBeNull();

    // Cards with missing coordinates are placed after known distances
    expect(cards[3].props.pandit.distance_km).toBeNull();
    expect(cards[4].props.pandit.distance_km).toBeNull();

    // The Ayodhya card with missing coordinates renders "Distance unavailable"
    const ayodhyaCard = cards[3];
    const cardText = extractAllText(ayodhyaCard);
    expect(cardText).toContain("Distance unavailable");
    expect(cardText).toContain("Ayodhya");
  });

  // 6. Changing location to Delhi recalculates the ordering
  it("6. Changing location to Delhi updates directory hook parameters", async () => {
    (addressService.fetchAddresses as jest.Mock).mockResolvedValue([mockDelhiAddress]);

    await act(async () => {
      ReactTestRenderer.create(<PanditDirectoryScreen />);
    });

    expect(lastDirectoryOptions).toEqual(
      expect.objectContaining({
        latitude: mockDelhiAddress.latitude,
        longitude: mockDelhiAddress.longitude,
        city: "Delhi",
      })
    );
  });

  // 7. Changing location to Noida recalculates the ordering
  it("7. Changing location to Noida updates directory hook parameters", async () => {
    (addressService.fetchAddresses as jest.Mock).mockResolvedValue([mockNoidaAddress]);

    await act(async () => {
      ReactTestRenderer.create(<PanditDirectoryScreen />);
    });

    expect(lastDirectoryOptions).toEqual(
      expect.objectContaining({
        latitude: mockNoidaAddress.latitude,
        longitude: mockNoidaAddress.longitude,
        city: "Noida",
      })
    );
  });

  // 8. All Formats passes customer coordinates
  it("8. All Formats view passes customer coordinates on both ExploreScreen and PanditDirectoryScreen", async () => {
    (addressService.fetchAddresses as jest.Mock).mockResolvedValue([mockGhaziabadAddress]);

    // Test PanditDirectoryScreen
    await act(async () => {
      ReactTestRenderer.create(<PanditDirectoryScreen />);
    });

    expect(lastDirectoryOptions.serviceMode).toBeUndefined();
    expect(lastDirectoryOptions.latitude).toBe(mockGhaziabadAddress.latitude);
    expect(lastDirectoryOptions.longitude).toBe(mockGhaziabadAddress.longitude);

    // Test ExploreScreen
    await act(async () => {
      ReactTestRenderer.create(<ExploreScreen />);
    });

    expect(lastDirectoryOptions.serviceMode).toBeUndefined();
    expect(lastDirectoryOptions.latitude).toBe(mockGhaziabadAddress.latitude);
    expect(lastDirectoryOptions.longitude).toBe(mockGhaziabadAddress.longitude);
  });

  // 9. Home mode retains existing radius validation
  it("9. Home mode preserves serviceMode parameter 'home' alongside coordinates", async () => {
    (addressService.fetchAddresses as jest.Mock).mockResolvedValue([mockGhaziabadAddress]);
    mockRouteParams = { serviceMode: "home" };

    await act(async () => {
      ReactTestRenderer.create(<PanditDirectoryScreen />);
    });

    expect(lastDirectoryOptions).toEqual(
      expect.objectContaining({
        serviceMode: "home",
        latitude: mockGhaziabadAddress.latitude,
        longitude: mockGhaziabadAddress.longitude,
        city: "Ghaziabad",
      })
    );
  });

  // 10. Online mode still permits distant Pandits
  it("10. Online mode passes serviceMode 'remote' and retains distant Pandits", async () => {
    (addressService.fetchAddresses as jest.Mock).mockResolvedValue([mockGhaziabadAddress]);
    mockRouteParams = { serviceMode: "remote" };

    let tree: any;
    await act(async () => {
      tree = ReactTestRenderer.create(<PanditDirectoryScreen />);
    });

    expect(lastDirectoryOptions.serviceMode).toBe("remote");

    // All five Pandits remain visible for remote pujas
    const cards = tree.root.findAllByType(PanditCard);
    expect(cards.length).toBe(5);
  });

  // 11. Rating only breaks meaningful distance ties
  it("11. Higher rating on a distant Pandit does not outrank a closer Pandit", async () => {
    (addressService.fetchAddresses as jest.Mock).mockResolvedValue([mockGhaziabadAddress]);

    // Distant pandit with 5.0 rating (Varanasi: 666 km)
    // Closer pandit with 4.2 rating (Delhi: 15.68 km)
    mockPanditList = [
      {
        ...mockPanditList[2], // Varanasi pandit
        rating_avg: 5.0,
        rating_count: 50,
      },
      {
        ...mockPanditList[0], // Delhi pandit
        rating_avg: 4.2,
        rating_count: 1,
      },
    ];

    let tree: any;
    await act(async () => {
      tree = ReactTestRenderer.create(<PanditDirectoryScreen />);
    });

    const cards = tree.root.findAllByType(PanditCard);
    expect(cards.length).toBe(2);

    // Closer Delhi pandit (15.68 km) MUST rank first despite lower rating
    expect(cards[0].props.pandit.city).toBe("Delhi");
    expect(cards[1].props.pandit.city).toBe("Varanasi");
  });

  it("11b. Rating breaks ties when two Pandits have the same distance", async () => {
    (addressService.fetchAddresses as jest.Mock).mockResolvedValue([mockGhaziabadAddress]);

    mockPanditList = [
      {
        ...mockPanditList[0],
        id: "tie-pandit-1",
        display_name: "Pandit Lower Rating",
        distance_km: 15.0,
        rating_avg: 4.2,
        rating_count: 5,
      },
      {
        ...mockPanditList[1],
        id: "tie-pandit-2",
        display_name: "Pandit Higher Rating",
        distance_km: 15.0,
        rating_avg: 4.9,
        rating_count: 20,
      },
    ];

    let tree: any;
    await act(async () => {
      tree = ReactTestRenderer.create(<PanditDirectoryScreen />);
    });

    const cards = tree.root.findAllByType(PanditCard);
    expect(cards[0].props.pandit.display_name).toBe("Pandit Higher Rating");
    expect(cards[1].props.pandit.display_name).toBe("Pandit Lower Rating");
  });

  // 12. No artificial coordinates are inserted
  it("12. PanditCard does not invent artificial coordinates or distance when distance_km is null", () => {
    const nullDistancePandit: PanditSummary = {
      ...mockPanditList[3], // Amit
      distance_km: null,
    };

    let tree: any;
    act(() => {
      tree = ReactTestRenderer.create(
        <PanditCard pandit={nullDistancePandit} onPress={jest.fn()} />
      );
    });

    const text = extractAllText(tree.toJSON());
    // Never invent a fabricated km distance like "0 km" or "488 km"
    expect(text).not.toContain("0 km");
    expect(text).not.toContain("488 km");
    expect(text).toContain("Distance unavailable");
  });
});

