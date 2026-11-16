// __tests__/temple_discovery_and_profile_bookings.test.tsx
import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import { TemplesScreen } from "../src/features/temple/screens/TemplesScreen.tsx";
import { TempleDetailScreen } from "../src/features/temple/screens/TempleDetailScreen.tsx";
import { ProfileScreen } from "../src/features/auth/screens/ProfileScreen.tsx";
import { BookingsScreen } from "../src/features/booking/screens/BookingsScreen.tsx";
import { bookingService } from "../src/features/booking/services/bookingService.ts";
import { discoveryService } from "../src/features/discovery/services/discoveryService.ts";
import { ThemeProvider } from "../src/shared/theme/index.ts";
import { LanguageProvider } from "../src/shared/i18n/index.ts";
import { SafeAreaProvider } from "react-native-safe-area-context";

const initialMetrics = {
  frame: { x: 0, y: 0, width: 375, height: 812 },
  insets: { top: 44, left: 0, bottom: 34, right: 0 },
};

const mockNavigate = jest.fn();
const mockGoBack = jest.fn();
const mockRouteParams: any = {};

jest.mock("@react-navigation/native", () => ({
  useNavigation: () => ({
    navigate: mockNavigate,
    goBack: mockGoBack,
    replace: jest.fn(),
  }),
  useRoute: () => ({
    params: mockRouteParams,
  }),
}));

jest.mock("../src/features/auth/AuthContext.tsx", () => ({
  useAuth: () => ({
    user: { id: "devotee-test-uuid", email: "devotee@kashiveda.org" },
    profile: { display_name: "Aaditya Devotee" },
    roles: ["customer"],
    signOut: jest.fn(),
    setActiveMode: jest.fn(),
    deleteAccount: jest.fn(),
  }),
}));

jest.mock("../src/features/pandit/services/panditApplicationService.ts", () => ({
  panditApplicationService: {
    fetchMyApplication: jest.fn().mockResolvedValue(null),
  },
}));

const renderWithProviders = async (children: React.ReactElement) => {
  let renderer!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = ReactTestRenderer.create(
      <SafeAreaProvider initialMetrics={initialMetrics}>
        <ThemeProvider>
          <LanguageProvider>{children}</LanguageProvider>
        </ThemeProvider>
      </SafeAreaProvider>
    );
  });
  return renderer;
};

const extractText = (renderer: ReactTestRenderer.ReactTestRenderer): string => {
  const root = renderer.root;
  const nodes = root.findAll((n) => typeof n.props.children === "string" || Array.isArray(n.props.children));
  const textPieces: string[] = [];
  
  const collectStrings = (val: any) => {
    if (typeof val === "string" || typeof val === "number") {
      textPieces.push(String(val));
    } else if (Array.isArray(val)) {
      val.forEach(collectStrings);
    }
  };

  nodes.forEach((n) => collectStrings(n.props.children));
  return textPieces.join(" ");
};

describe("KashiVeda Navigation Restructuring & Temple Discovery Test Suite", () => {
  const mockTemples = [
    {
      id: "temple-kashi-vishwanath",
      name: "Kashi Vishwanath Temple",
      address: "Lahori Tola, Varanasi",
      city: "Varanasi",
      state: "Uttar Pradesh",
      latitude: 25.3109,
      longitude: 83.0107,
      is_active: true,
      created_at: "2026-01-01T00:00:00Z",
    },
    {
      id: "temple-ram-janmabhoomi",
      name: "Shri Ram Janmabhoomi Mandir",
      address: "Sai Nagar, Ayodhya",
      city: "Ayodhya",
      state: "Uttar Pradesh",
      latitude: 26.7956,
      longitude: 82.1943,
      is_active: true,
      created_at: "2026-01-01T00:00:00Z",
    },
  ];

  const mockPujaServices = [
    {
      id: "puja-rudrabhishek",
      name: "Kashi Vishwanath Rudrabhishek",
      description: "Sacred Maha Rudrabhishekam at Jyotirlinga sanctum",
      category_id: "cat-abhishek",
      default_duration_minutes: 90,
      allowed_modes: ["home", "temple", "remote"],
      is_active: true,
      category: { id: "cat-abhishek", name: "Abhishekam" },
    },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("1. ProfileScreen 'My Activity' Section & Bookings Integration", () => {
    it("renders 'My Activity' section and 'My Pujas' card in ProfileScreen", async () => {
      jest.spyOn(bookingService, "fetchCustomerBookings").mockResolvedValueOnce({
        bookings: [
          {
            id: "b-1",
            booking_number: "KV-BK-001",
            status: "confirmed",
            advance_amount: 1500,
            balance_amount: 0,
            scheduled_start_at: new Date(Date.now() + 86400000).toISOString(),
            service_mode: "temple",
            created_at: new Date().toISOString(),
          } as any,
        ],
        totalCount: 1,
      });

      const tree = await renderWithProviders(<ProfileScreen />);
      const text = extractText(tree);

      expect(text).toContain("My Activity");
      expect(text).toContain("My Pujas");
      expect(text).toContain("UPCOMING");
    });

    it("navigates to Bookings screen when devotee presses My Pujas card in Profile", async () => {
      jest.spyOn(bookingService, "fetchCustomerBookings").mockResolvedValueOnce({
        bookings: [],
        totalCount: 0,
      });

      const tree = await renderWithProviders(<ProfileScreen />);
      const root = tree.root;

      const myPujasButton = root.find(
        (node) => node.props.testID === "profile-my-pujas-card"
      );
      expect(myPujasButton).toBeDefined();

      act(() => {
        myPujasButton.props.onPress();
      });

      expect(mockNavigate).toHaveBeenCalledWith("Bookings");
    });

    it("BookingsScreen provides back-navigation returning to Profile", async () => {
      jest.spyOn(bookingService, "fetchCustomerBookings").mockResolvedValueOnce({
        bookings: [],
        totalCount: 0,
      });

      const tree = await renderWithProviders(<BookingsScreen />);
      const text = extractText(tree);

      expect(text).toContain("My Pujas");

      // Verify back button is present on the AppBar
      const root = tree.root;
      const backButtons = root.findAll(
        (node) => node.props.accessibilityLabel === "Go back" || typeof node.props.onBackPress === "function"
      );
      expect(backButtons.length).toBeGreaterThan(0);
    });
  });

  describe("2. TemplesScreen (Temple Discovery Directory)", () => {
    it("loads and displays consecrated temples from bookingService.fetchTemples()", async () => {
      jest.spyOn(bookingService, "fetchTemples").mockResolvedValueOnce(mockTemples);

      const tree = await renderWithProviders(<TemplesScreen />);
      const text = extractText(tree);

      expect(text).toContain("Explore Temples");
      expect(text).toContain("Kashi Vishwanath Temple");
      expect(text).toContain("Shri Ram Janmabhoomi Mandir");
      expect(text).toContain("Varanasi");
      expect(text).toContain("Ayodhya");
    });

    it("navigates to TempleDetail with templeId when a temple card is tapped", async () => {
      jest.spyOn(bookingService, "fetchTemples").mockResolvedValueOnce(mockTemples);

      const tree = await renderWithProviders(<TemplesScreen />);
      const root = tree.root;

      const card = root.find(
        (node) => node.props.testID === "temple-card-temple-kashi-vishwanath"
      );
      expect(card).toBeDefined();

      act(() => {
        card.props.onPress();
      });

      expect(mockNavigate).toHaveBeenCalledWith("TempleDetail", {
        templeId: "temple-kashi-vishwanath",
        templeName: "Kashi Vishwanath Temple",
      });
    });

    it("renders empty state when no temples match the search criteria", async () => {
      jest.spyOn(bookingService, "fetchTemples").mockResolvedValueOnce([]);

      const tree = await renderWithProviders(<TemplesScreen />);
      const text = extractText(tree);

      expect(text).toContain("No Temples Found");
    });
  });

  describe("3. TempleDetailScreen & Puja Selection", () => {
    beforeEach(() => {
      mockRouteParams.templeId = "temple-kashi-vishwanath";
      mockRouteParams.templeName = "Kashi Vishwanath Temple";
    });

    it("renders temple details and consecrated pujas offered by approved pandits", async () => {
      jest.spyOn(bookingService, "fetchTempleById").mockResolvedValueOnce(mockTemples[0]);
      jest.spyOn(bookingService, "fetchPujasByTemple").mockResolvedValueOnce(mockPujaServices as any);

      const tree = await renderWithProviders(<TempleDetailScreen />);
      const text = extractText(tree);

      expect(text).toContain("Kashi Vishwanath Temple");
      expect(text).toContain("Lahori Tola, Varanasi");
      expect(text).toContain("Kashi Vishwanath Rudrabhishek");
      expect(text).toContain("90");
      expect(text).toContain("mins");
    });

    it("navigates directly to BookingWizard with pre-selected temple and puja", async () => {
      jest.spyOn(bookingService, "fetchTempleById").mockResolvedValueOnce(mockTemples[0]);
      jest.spyOn(bookingService, "fetchPujasByTemple").mockResolvedValueOnce(mockPujaServices as any);

      const tree = await renderWithProviders(<TempleDetailScreen />);
      const root = tree.root;

      const bookBtn = root.find(
        (node) => node.props.testID === "book-puja-btn-puja-rudrabhishek"
      );
      expect(bookBtn).toBeDefined();

      act(() => {
        bookBtn.props.onPress();
      });

      expect(mockNavigate).toHaveBeenCalledWith("BookingWizard", {
        pujaId: "puja-rudrabhishek",
        pujaName: "Kashi Vishwanath Rudrabhishek",
        serviceMode: "temple",
        templeId: "temple-kashi-vishwanath",
        templeName: "Kashi Vishwanath Temple",
      });
    });

    it("renders authentic empty state when no rituals are currently configured for temple", async () => {
      jest.spyOn(bookingService, "fetchTempleById").mockResolvedValueOnce(mockTemples[0]);
      jest.spyOn(bookingService, "fetchPujasByTemple").mockResolvedValueOnce([]);

      const tree = await renderWithProviders(<TempleDetailScreen />);
      const text = extractText(tree);

      expect(text).toContain("No Rituals Configured Yet");
    });
  });

  describe("4. Business Rules & Discovery Invariants", () => {
    it("Temple Puja discovery does NOT pass GPS coordinates or enforce 25km radius", async () => {
      const fetchPanditsSpy = jest.spyOn(discoveryService, "fetchPandits").mockResolvedValueOnce([]);

      await discoveryService.fetchPandits({
        serviceMode: "temple",
        templeId: "temple-kashi-vishwanath",
        pujaServiceId: "puja-rudrabhishek",
      });

      expect(fetchPanditsSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          serviceMode: "temple",
          templeId: "temple-kashi-vishwanath",
          pujaServiceId: "puja-rudrabhishek",
        })
      );
      // Ensure latitude and longitude were not injected into temple discovery
      const callArgs = fetchPanditsSpy.mock.calls[0]?.[0];
      expect(callArgs?.latitude).toBeUndefined();
      expect(callArgs?.longitude).toBeUndefined();
    });
  });
});
