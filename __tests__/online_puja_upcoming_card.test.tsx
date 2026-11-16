// __tests__/online_puja_upcoming_card.test.tsx
import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import { OnlinePujaUpcomingCard } from "../src/shared/components/spiritual/OnlinePujaUpcomingCard.tsx";
import { bookingService } from "../src/features/booking/services/bookingService.ts";
import { bookingPaymentService } from "../src/features/booking/services/bookingPaymentService.ts";
import { BookingDetail } from "../src/features/booking/types/booking.types.ts";
import { ThemeProvider } from "../src/shared/theme/index.ts";
import { LanguageProvider } from "../src/shared/i18n/index.ts";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { Alert } from "react-native";

jest.setTimeout(30000);

const mockNavigate = jest.fn();
const mockGoBack = jest.fn();

jest.mock("@react-navigation/native", () => ({
  NavigationContainer: ({ children }: any) => children,
  useNavigation: () => ({
    navigate: mockNavigate,
    goBack: mockGoBack,
  }),
  useFocusEffect: (cb: any) => {
    const ReactModule = require("react");
    ReactModule.useEffect(() => {
      return cb();
    }, [cb]);
  },
}));

jest.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: ({ children }: any) => children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

jest.mock("react-native-encrypted-storage", () => ({
  getItem: jest.fn(() => Promise.resolve(null)),
  setItem: jest.fn(() => Promise.resolve()),
  removeItem: jest.fn(() => Promise.resolve()),
  clear: jest.fn(() => Promise.resolve()),
}));

jest.mock("@react-native-async-storage/async-storage", () => ({
  getItem: jest.fn(() => Promise.resolve(null)),
  setItem: jest.fn(() => Promise.resolve()),
  removeItem: jest.fn(() => Promise.resolve()),
}));

jest.mock("../src/infrastructure/supabase/client.ts", () => ({
  supabase: {
    auth: {
      getUser: jest.fn(() =>
        Promise.resolve({ data: { user: { id: "cust-123" } }, error: null })
      ),
      getSession: jest.fn(() =>
        Promise.resolve({
          data: { session: { access_token: "test-token", user: { id: "cust-123" } } },
          error: null,
        })
      ),
    },
    from: jest.fn(),
    rpc: jest.fn(),
  },
}));

function extractAllText(node: any): string {
  function collect(n: any): string {
    if (!n) return "";
    if (typeof n === "string" || typeof n === "number") return String(n);
    if (Array.isArray(n)) return n.map(collect).join(" ");
    if (n.children) return collect(n.children);
    if (n.props && n.props.children) return collect(n.props.children);
    return "";
  }
  return collect(node).replace(/\s+/g, " ").trim();
}

const initialMetrics = {
  frame: { x: 0, y: 0, width: 375, height: 812 },
  insets: { top: 44, left: 0, bottom: 34, right: 0 },
};

function renderWithProviders(ui: React.ReactElement, language: "en" | "hi" = "en") {
  let renderer!: ReactTestRenderer.ReactTestRenderer;
  act(() => {
    renderer = ReactTestRenderer.create(
      <SafeAreaProvider initialMetrics={initialMetrics}>
        <ThemeProvider initialColorScheme="light">
          <LanguageProvider initialLanguage={language}>{ui}</LanguageProvider>
        </ThemeProvider>
      </SafeAreaProvider>
    );
  });
  return renderer;
}

const baseBooking: BookingDetail = {
  id: "b-001",
  booking_number: "KV-BK-20261115-001",
  customer_id: "cust-123",
  pandit_id: "pandit-456",
  puja_service_id: "puja-789",
  service_mode: "remote",
  status: "confirmed",
  scheduled_start_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(), // 30m away
  scheduled_end_at: new Date(Date.now() + 75 * 60 * 1000).toISOString(),   // 45m duration
  price_snapshot: 1500,
  currency: "INR",
  advance_percent: 100,
  advance_amount: 1500,
  balance_amount: 0,
  total_amount: 1500,
  reschedule_count: 0,
  created_at: new Date(Date.now() - 3600000).toISOString(),
  updated_at: new Date(Date.now() - 3600000).toISOString(),
  puja_service: {
    id: "puja-789",
    name: "Maha Rudrabhishek Puja",
    description: "Vedic Shiva invocation",
    default_duration_minutes: 45,
  },
  pandit: {
    id: "pandit-456",
    display_name: "Pt. Ramesh Shastri",
    avatar_url: null,
    phone: null,
  },
  outstanding_balance: 0,
  balance_verified: true,
  live_session: {
    id: "ls-001",
    status: "scheduled",
    actual_started_at: null,
    actual_ended_at: null,
  },
};

describe("Online Puja Upcoming Session Card Component & Logic", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  // Test 1: Online Puja card renders for eligible remote booking
  test("renders Online Puja card for an eligible remote booking", () => {
    const renderer = renderWithProviders(
      <OnlinePujaUpcomingCard booking={baseBooking} now={Date.now()} />
    );
    const json = renderer.toJSON();
    expect(json).toBeTruthy();

    const text = extractAllText(json);
    expect(text).toContain("Maha Rudrabhishek Puja");
    expect(text).toContain("Pt. Ramesh Shastri");
    expect(text).toContain("ONLINE PUJA");
  });

  // Test 2: Card renders nothing if expired or completed
  test("card renders null when session is completed or expired past window", () => {
    const expiredBooking: BookingDetail = {
      ...baseBooking,
      status: "completed",
      scheduled_start_at: new Date(Date.now() - 3 * 3600000).toISOString(),
      scheduled_end_at: new Date(Date.now() - 2 * 3600000).toISOString(),
    };

    const renderer = renderWithProviders(
      <OnlinePujaUpcomingCard booking={expiredBooking} now={Date.now()} />
    );
    expect(renderer.toJSON()).toBeNull();
  });

  // Test 3: Upcoming state (> 15m away) shows countdown and View Details button
  test("displays Upcoming state (>15m away) with countdown and View Details button", () => {
    const scheduledStart = Date.now() + 30 * 60 * 1000; // 30m in future
    const booking: BookingDetail = {
      ...baseBooking,
      scheduled_start_at: new Date(scheduledStart).toISOString(),
    };

    const renderer = renderWithProviders(
      <OnlinePujaUpcomingCard booking={booking} now={Date.now()} />
    );

    const text = extractAllText(renderer.toJSON());
    expect(text).toContain("Upcoming");
    expect(text).toContain("Starts in");
    expect(text).toContain("View Booking Details");

    // Pressing View Details navigates to BookingDetail
    const viewDetailsBtn = renderer.root.findByProps({ testID: "online-puja-upcoming-card-view-details-action" });
    act(() => {
      viewDetailsBtn.props.onPress();
    });
    expect(mockNavigate).toHaveBeenCalledWith("BookingDetail", { bookingId: "b-001" });
  });

  // Test 4: Starting Soon state (<= 15m away) activates JOIN PUJA button
  test("activates JOIN PUJA button when within 15 minutes before start", () => {
    const scheduledStart = Date.now() + 10 * 60 * 1000; // 10m in future
    const booking: BookingDetail = {
      ...baseBooking,
      scheduled_start_at: new Date(scheduledStart).toISOString(),
    };

    const renderer = renderWithProviders(
      <OnlinePujaUpcomingCard booking={booking} now={Date.now()} />
    );

    const text = extractAllText(renderer.toJSON());
    expect(text).toContain("Starting Soon");
    expect(text).toContain("JOIN PUJA");
  });

  // Test 5: Live state displays LIVE NOW and prominent join action
  test("displays LIVE NOW when current time is within session start and end window", () => {
    const scheduledStart = Date.now() - 5 * 60 * 1000; // Started 5 mins ago
    const scheduledEnd = Date.now() + 40 * 60 * 1000;   // Ends in 40 mins
    const booking: BookingDetail = {
      ...baseBooking,
      scheduled_start_at: new Date(scheduledStart).toISOString(),
      scheduled_end_at: new Date(scheduledEnd).toISOString(),
    };

    const renderer = renderWithProviders(
      <OnlinePujaUpcomingCard booking={booking} now={Date.now()} />
    );

    const text = extractAllText(renderer.toJSON());
    expect(text).toContain("LIVE NOW");
    expect(text).toContain("JOIN LIVE PUJA");
    expect(text).toContain("Ritual in progress");
  });

  // Test 6: Join action requests existing LiveKit token and navigates to CustomerLiveSession
  test("join action requests LiveKit token and navigates with correct parameters", async () => {
    const scheduledStart = Date.now() + 5 * 60 * 1000; // 5m away
    const booking: BookingDetail = {
      ...baseBooking,
      scheduled_start_at: new Date(scheduledStart).toISOString(),
    };

    const mockRequestToken = jest
      .spyOn(bookingService, "requestLiveSessionToken")
      .mockResolvedValueOnce({
        token: "livekit-jwt-token-xyz",
        server_url: "wss://livekit.kashiveda.com",
        room_name: "room_b-001",
      });

    const renderer = renderWithProviders(
      <OnlinePujaUpcomingCard booking={booking} now={Date.now()} />
    );

    const joinBtn = renderer.root.findByProps({ testID: "online-puja-upcoming-card-join-action" });

    await act(async () => {
      joinBtn.props.onPress();
    });

    expect(mockRequestToken).toHaveBeenCalledWith("b-001");
    expect(mockNavigate).toHaveBeenCalledWith("CustomerLiveSession", {
      bookingId: "b-001",
      roomName: "room_b-001",
      token: "livekit-jwt-token-xyz",
      serverUrl: "wss://livekit.kashiveda.com",
      pujaName: "Maha Rudrabhishek Puja",
      panditName: "Pt. Ramesh Shastri",
    });

    mockRequestToken.mockRestore();
  });

  // Test 7: Handles token generation error gracefully with Alert
  test("handles live session token generation error with Alert", async () => {
    const scheduledStart = Date.now() + 5 * 60 * 1000;
    const booking: BookingDetail = {
      ...baseBooking,
      scheduled_start_at: new Date(scheduledStart).toISOString(),
    };

    const alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => {});
    const mockRequestToken = jest
      .spyOn(bookingService, "requestLiveSessionToken")
      .mockRejectedValueOnce(new Error("LiveKit Cloud unavailable"));

    const renderer = renderWithProviders(
      <OnlinePujaUpcomingCard booking={booking} now={Date.now()} />
    );

    const joinBtn = renderer.root.findByProps({ testID: "online-puja-upcoming-card-join-action" });

    await act(async () => {
      joinBtn.props.onPress();
    });

    expect(mockRequestToken).toHaveBeenCalledWith("b-001");
    expect(alertSpy).toHaveBeenCalledWith("Live Session Notice", "LiveKit Cloud unavailable");
    expect(mockNavigate).not.toHaveBeenCalled();

    alertSpy.mockRestore();
    mockRequestToken.mockRestore();
  });

  // Test 8: Outstanding balance displays Pay Remaining Balance action
  test("displays Pay Remaining Balance action when customer has outstanding balance", async () => {
    const scheduledStart = Date.now() + 5 * 60 * 1000;
    const balanceBooking: BookingDetail = {
      ...baseBooking,
      scheduled_start_at: new Date(scheduledStart).toISOString(),
      balance_amount: 500,
      outstanding_balance: 500,
      balance_verified: true,
    };

    const mockCreateBalanceOrder = jest
      .spyOn(bookingPaymentService, "createBookingBalancePaymentOrder")
      .mockResolvedValueOnce({
        payment_order_id: "po-bal-001",
        amount: 500,
        currency: "INR",
        provider: "razorpay",
      } as any);

    const renderer = renderWithProviders(
      <OnlinePujaUpcomingCard booking={balanceBooking} now={Date.now()} />
    );

    const text = extractAllText(renderer.toJSON());
    expect(text).toContain("Pay Remaining Balance · ₹500.00");

    const payBtn = renderer.root.findByProps({ testID: "online-puja-upcoming-card-pay-balance-action" });

    await act(async () => {
      payBtn.props.onPress();
    });

    expect(mockCreateBalanceOrder).toHaveBeenCalledWith("b-001");
    expect(mockNavigate).toHaveBeenCalledWith("BookingPayment", {
      bookingId: "b-001",
      paymentOrderId: "po-bal-001",
      bookingNumber: "KV-BK-20261115-001",
      advanceAmount: 500,
      pujaName: "Maha Rudrabhishek Puja",
      panditName: "Pt. Ramesh Shastri",
      isBalancePayment: true,
    });

    mockCreateBalanceOrder.mockRestore();
  });

  // Test 9: Multiple online pujas renders footer with accurate count
  test("renders multiple online pujas footer with accurate count", () => {
    const renderer = renderWithProviders(
      <OnlinePujaUpcomingCard booking={baseBooking} additionalCount={2} now={Date.now()} />
    );

    const text = extractAllText(renderer.toJSON());
    expect(text).toContain("+2 more online ritual scheduled • View All");

    const viewAllBtn = renderer.root.findByProps({ testID: "online-puja-upcoming-card-view-all-online-pujas" });
    act(() => {
      viewAllBtn.props.onPress();
    });

    expect(mockNavigate).toHaveBeenCalledWith("Bookings");
  });

  // Test 10: Rescheduled booking reflects new start time
  test("displays updated schedule when booking is rescheduled", () => {
    const rescheduledStart = "2026-11-20T10:00:00Z";
    const booking: BookingDetail = {
      ...baseBooking,
      reschedule_count: 1,
      scheduled_start_at: rescheduledStart,
    };

    const renderer = renderWithProviders(
      <OnlinePujaUpcomingCard booking={booking} now={Date.now()} />
    );

    const scheduleText = renderer.root.findByProps({ testID: "online-puja-upcoming-card-schedule-time" });
    expect(scheduleText.props.children).toBeTruthy();
  });
});
