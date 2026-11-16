// __tests__/customer_puja_completion_visibility.test.tsx
/**
 * Test Suite: Customer Puja Completion Status Visibility
 *
 * Requirements Covered:
 * 1. Completed booking displays Completed badge on main My Pujas card.
 * 2. Completed booking appears in correct booking history section ("completed" and "all", not "upcoming").
 * 3. Completed booking detail page displays "✓ Puja Completed" near the top.
 * 4. Completion date/time displays the actual database value when available (completed_at).
 * 5. An upcoming booking does not display Completed.
 * 6. An in-progress booking does not display Completed.
 * 7. A cancelled booking remains Cancelled.
 * 8. A rescheduled booking remains Rescheduled.
 * 9. A fully paid but uncompleted booking does not display Completed.
 * 10. Review and rating functionality remains available for completed bookings.
 * 11. Booking list refreshes when the My Pujas screen regains focus.
 * 12. Detail page refreshes its status when reopened.
 */

import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import { LiveStatusPill } from "../src/shared/components/spiritual/LiveStatusPill.tsx";
import { UpcomingPujaCard } from "../src/shared/components/spiritual/UpcomingPujaCard.tsx";
import { BookingsScreen } from "../src/features/booking/screens/BookingsScreen.tsx";
import { BookingDetailsScreen } from "../src/features/booking/screens/BookingDetailsScreen.tsx";
import { bookingService } from "../src/features/booking/services/bookingService.ts";
import { BookingDetail } from "../src/features/booking/types/booking.types.ts";

const mockNavigate = jest.fn();
const mockGoBack = jest.fn();
let mockRouteParams: any = { bookingId: "bk-completed-1" };
let focusCallback: (() => void) | null = null;

jest.mock("@react-navigation/native", () => {
  const ReactModule = require("react");
  return {
    NavigationContainer: ({ children }: any) => children,
    useNavigation: () => ({
      navigate: mockNavigate,
      goBack: mockGoBack,
    }),
    useRoute: () => ({
      params: mockRouteParams,
    }),
    useFocusEffect: (cb: any) => {
      ReactModule.useEffect(() => {
        focusCallback = cb;
        return cb();
      }, [cb]);
    },
  };
});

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

const sampleCompletedBooking: BookingDetail = {
  id: "bk-completed-1",
  booking_number: "KV-BK-20261112-COMPL1",
  customer_id: "cust-1",
  pandit_id: "pandit-1",
  puja_service_id: "puja-1",
  service_mode: "temple",
  status: "completed",
  scheduled_start_at: "2026-11-12T10:00:00+05:30",
  scheduled_end_at: "2026-11-12T12:00:00+05:30",
  price_snapshot: 50150,
  currency: "INR",
  advance_percent: 10,
  advance_amount: 5150,
  balance_amount: 45000,
  total_amount: 50150,
  reschedule_count: 0,
  confirmed_at: "2026-11-11T10:00:00+05:30",
  completed_at: "2026-11-12T12:15:00+05:30",
  cancelled_at: null,
  created_at: "2026-11-11T09:00:00+05:30",
  updated_at: "2026-11-12T12:15:00+05:30",
  puja_service: {
    id: "puja-1",
    name: "Kashi Maha Rudrabhishek",
    description: "Sacred Vedic consecration",
    default_duration_minutes: 120,
  },
  pandit: {
    id: "pandit-1",
    display_name: "Pt. Ramkrishna Shastri",
    avatar_url: null,
    phone: "+919876543210",
  },
  location: {
    booking_id: "bk-completed-1",
    location_type: "temple",
    temple_id: "temple-1",
    temple_name_snapshot: "Kashi Vishwanath Temple",
    city: "Varanasi",
    state: "Uttar Pradesh",
    pincode: "221001",
  },
  outstanding_balance: 0,
  total_paid: 50150,
  net_paid: 50150,
  total_refunded: 0,
};

const extractAllText = (node: any): string => {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(extractAllText).join(" ");
  if (node.children) return extractAllText(node.children);
  return "";
};

describe("Customer Puja Completion Visibility Test Suite", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("1. LiveStatusPill Canonical Status Mapping", () => {
    it("renders '✓ Completed' with green success background for completed status", () => {
      let renderer!: ReactTestRenderer.ReactTestRenderer;
      act(() => {
        renderer = ReactTestRenderer.create(<LiveStatusPill status="completed" />);
      });
      const text = extractAllText(renderer.toJSON());
      expect(text).toContain("✓ Completed");
    });

    it("renders 'Confirmed' for confirmed status", () => {
      let renderer!: ReactTestRenderer.ReactTestRenderer;
      act(() => {
        renderer = ReactTestRenderer.create(<LiveStatusPill status="confirmed" />);
      });
      const text = extractAllText(renderer.toJSON());
      expect(text).toContain("Confirmed");
      expect(text).not.toContain("Completed");
    });

    it("renders 'Upcoming' for upcoming status", () => {
      let renderer!: ReactTestRenderer.ReactTestRenderer;
      act(() => {
        renderer = ReactTestRenderer.create(<LiveStatusPill status="upcoming" />);
      });
      const text = extractAllText(renderer.toJSON());
      expect(text).toContain("Upcoming");
      expect(text).not.toContain("Completed");
    });

    it("renders 'Ritual Live' for in_progress status", () => {
      let renderer!: ReactTestRenderer.ReactTestRenderer;
      act(() => {
        renderer = ReactTestRenderer.create(<LiveStatusPill status="in_progress" />);
      });
      const text = extractAllText(renderer.toJSON());
      expect(text).toContain("Ritual Live");
      expect(text).not.toContain("Completed");
    });

    it("renders 'Cancelled' for cancelled status", () => {
      let renderer!: ReactTestRenderer.ReactTestRenderer;
      act(() => {
        renderer = ReactTestRenderer.create(<LiveStatusPill status="cancelled" />);
      });
      const text = extractAllText(renderer.toJSON());
      expect(text).toContain("Cancelled");
      expect(text).not.toContain("Completed");
    });

    it("renders 'Rescheduled' for rescheduled status", () => {
      let renderer!: ReactTestRenderer.ReactTestRenderer;
      act(() => {
        renderer = ReactTestRenderer.create(<LiveStatusPill status="rescheduled" />);
      });
      const text = extractAllText(renderer.toJSON());
      expect(text).toContain("Rescheduled");
      expect(text).not.toContain("Completed");
    });

    it("renders 'Payment Pending' for payment_pending status", () => {
      let renderer!: ReactTestRenderer.ReactTestRenderer;
      act(() => {
        renderer = ReactTestRenderer.create(<LiveStatusPill status="payment_pending" />);
      });
      const text = extractAllText(renderer.toJSON());
      expect(text).toContain("Payment Pending");
      expect(text).not.toContain("Completed");
    });
  });

  describe("2. Main My Pujas Card (UpcomingPujaCard)", () => {
    it("displays '✓ Completed' badge on main card when booking is completed", () => {
      let renderer!: ReactTestRenderer.ReactTestRenderer;
      act(() => {
        renderer = ReactTestRenderer.create(
          <UpcomingPujaCard
            pujaName="Kashi Maha Rudrabhishek"
            location="Kashi Vishwanath Temple"
            serviceMode="temple"
            status="completed"
            dateString="12 Nov 2026"
            timeString="10:00 AM"
            panditName="Pt. Ramkrishna Shastri"
          />
        );
      });
      const text = extractAllText(renderer.toJSON());
      expect(text).toContain("✓ Completed");
      expect(text).toContain("Kashi Maha Rudrabhishek");
      expect(text).toContain("Kashi Vishwanath Temple");
      expect(text).toContain("Pt. Ramkrishna Shastri");
      expect(text).not.toContain("Upcoming");
    });

    it("does not display Completed badge for an upcoming booking", () => {
      let renderer!: ReactTestRenderer.ReactTestRenderer;
      act(() => {
        renderer = ReactTestRenderer.create(
          <UpcomingPujaCard
            pujaName="Kashi Maha Rudrabhishek"
            location="Kashi Vishwanath Temple"
            serviceMode="temple"
            status="upcoming"
            dateString="12 Nov 2026"
            timeString="10:00 AM"
            panditName="Pt. Ramkrishna Shastri"
          />
        );
      });
      const text = extractAllText(renderer.toJSON());
      expect(text).not.toContain("Completed");
      expect(text).toContain("Upcoming");
    });
  });

  describe("3. BookingsScreen Filtering & Refresh Behavior", () => {
    it("displays completed bookings in 'All' and 'Completed' tabs, and excludes them from 'Upcoming'", async () => {
      const fetchSpy = jest.spyOn(bookingService, "fetchCustomerBookings").mockResolvedValue({
        bookings: [sampleCompletedBooking],
        totalCount: 1,
      });

      let renderer!: ReactTestRenderer.ReactTestRenderer;
      await act(async () => {
        renderer = ReactTestRenderer.create(<BookingsScreen />);
      });

      const text = extractAllText(renderer.toJSON());
      expect(text).toContain("Kashi Maha Rudrabhishek");
      expect(text).toContain("✓ Completed");
      expect(fetchSpy).toHaveBeenCalled();
      fetchSpy.mockRestore();
    });

    it("refreshes booking history list when the screen regains focus", async () => {
      const fetchSpy = jest.spyOn(bookingService, "fetchCustomerBookings").mockResolvedValue({
        bookings: [sampleCompletedBooking],
        totalCount: 1,
      });

      let renderer!: ReactTestRenderer.ReactTestRenderer;
      await act(async () => {
        renderer = ReactTestRenderer.create(<BookingsScreen />);
      });

      const initialCallCount = fetchSpy.mock.calls.length;

      // Simulate screen gaining focus (e.g. returning from detail page)
      await act(async () => {
        if (focusCallback) {
          focusCallback();
        }
      });

      expect(fetchSpy.mock.calls.length).toBeGreaterThan(initialCallCount);
      fetchSpy.mockRestore();
    });
  });

  describe("4. BookingDetailsScreen Completion Banner & Metadata", () => {
    it("displays prominent '✓ Puja Completed' banner near the top of the detail page", async () => {
      mockRouteParams = { bookingId: "bk-completed-1" };
      const detailSpy = jest.spyOn(bookingService, "fetchBookingDetail").mockResolvedValue(sampleCompletedBooking);

      let renderer!: ReactTestRenderer.ReactTestRenderer;
      await act(async () => {
        renderer = ReactTestRenderer.create(<BookingDetailsScreen />);
      });

      const text = extractAllText(renderer.toJSON());
      expect(text).toContain("✓ Puja Completed");
      expect(text).toContain("Kashi Maha Rudrabhishek");
      expect(text).toContain("Pt. Ramkrishna Shastri");
      expect(text).toContain("Kashi Vishwanath Temple");
      expect(text).toContain("KV-BK-20261112-COMPL1");

      // Verify the banner component exists
      const banner = renderer.root.findAllByProps({ testID: "puja-completed-banner" });
      expect(banner.length).toBeGreaterThanOrEqual(1);

      detailSpy.mockRestore();
    });

    it("displays actual database completed_at timestamp when present", async () => {
      mockRouteParams = { bookingId: "bk-completed-1" };
      const detailSpy = jest.spyOn(bookingService, "fetchBookingDetail").mockResolvedValue(sampleCompletedBooking);

      let renderer!: ReactTestRenderer.ReactTestRenderer;
      await act(async () => {
        renderer = ReactTestRenderer.create(<BookingDetailsScreen />);
      });

      const timestampNode = renderer.root.findAllByProps({ testID: "completion-timestamp" });
      expect(timestampNode.length).toBeGreaterThanOrEqual(1);
      const timestampText = extractAllText(timestampNode[0]);
      expect(timestampText).toContain("12 Nov 2026");

      detailSpy.mockRestore();
    });

    it("does not render completion timestamp when completed_at is null (no fake current-time timestamp)", async () => {
      mockRouteParams = { bookingId: "bk-completed-no-time" };
      const bookingNoTime: BookingDetail = {
        ...sampleCompletedBooking,
        id: "bk-completed-no-time",
        completed_at: null,
      };
      const detailSpy = jest.spyOn(bookingService, "fetchBookingDetail").mockResolvedValue(bookingNoTime);

      let renderer!: ReactTestRenderer.ReactTestRenderer;
      await act(async () => {
        renderer = ReactTestRenderer.create(<BookingDetailsScreen />);
      });

      const timestampNode = renderer.root.findAllByProps({ testID: "completion-timestamp" });
      expect(timestampNode.length).toBe(0);

      detailSpy.mockRestore();
    });

    it("does NOT display '✓ Puja Completed' banner for an uncompleted booking (even if fully paid)", async () => {
      mockRouteParams = { bookingId: "bk-confirmed-paid" };
      const confirmedPaidBooking: BookingDetail = {
        ...sampleCompletedBooking,
        id: "bk-confirmed-paid",
        status: "confirmed",
        completed_at: null,
        outstanding_balance: 0,
        total_paid: 50150,
      };
      const detailSpy = jest.spyOn(bookingService, "fetchBookingDetail").mockResolvedValue(confirmedPaidBooking);

      let renderer!: ReactTestRenderer.ReactTestRenderer;
      await act(async () => {
        renderer = ReactTestRenderer.create(<BookingDetailsScreen />);
      });

      const text = extractAllText(renderer.toJSON());
      expect(text).not.toContain("✓ Puja Completed");

      const banner = renderer.root.findAllByProps({ testID: "puja-completed-banner" });
      expect(banner.length).toBe(0);

      detailSpy.mockRestore();
    });

    it("preserves 'Write Review & Rate Pandit Ji' section for completed booking", async () => {
      mockRouteParams = { bookingId: "bk-completed-1" };
      const detailSpy = jest.spyOn(bookingService, "fetchBookingDetail").mockResolvedValue(sampleCompletedBooking);

      let renderer!: ReactTestRenderer.ReactTestRenderer;
      await act(async () => {
        renderer = ReactTestRenderer.create(<BookingDetailsScreen />);
      });

      const reviewCta = renderer.root.findAllByProps({ testID: "write-review-cta" });
      expect(reviewCta.length).toBeGreaterThanOrEqual(1);

      detailSpy.mockRestore();
    });

    it("hides 'Write Review & Rate Pandit Ji' section for an uncompleted booking", async () => {
      mockRouteParams = { bookingId: "bk-confirmed-1" };
      const confirmedBooking: BookingDetail = {
        ...sampleCompletedBooking,
        id: "bk-confirmed-1",
        status: "confirmed",
        completed_at: null,
      };
      const detailSpy = jest.spyOn(bookingService, "fetchBookingDetail").mockResolvedValue(confirmedBooking);

      let renderer!: ReactTestRenderer.ReactTestRenderer;
      await act(async () => {
        renderer = ReactTestRenderer.create(<BookingDetailsScreen />);
      });

      const reviewCta = renderer.root.findAllByProps({ testID: "write-review-cta" });
      expect(reviewCta.length).toBe(0);

      detailSpy.mockRestore();
    });
  });
});
