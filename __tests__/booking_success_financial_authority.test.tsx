// __tests__/booking_success_financial_authority.test.tsx
//
// F-3: the success screen must report only payments the balance RPC confirms, must never present the
// creation-time allocation (balance_amount / advance_amount) as money paid or due, and must describe
// the balance settlement step according to the ritual format.
import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import { BookingSuccessScreen } from "../src/features/booking/screens/BookingSuccessScreen.tsx";
import { bookingService } from "../src/features/booking/services/bookingService.ts";
import { BookingDetail } from "../src/features/booking/types/booking.types.ts";

let mockRouteParams: any = {};

jest.mock("@react-navigation/native", () => {
  const ReactModule = require("react");
  return {
    NavigationContainer: ({ children }: any) => children,
    useNavigation: () => ({
      navigate: jest.fn(),
      replace: jest.fn(),
      goBack: jest.fn(),
    }),
    useRoute: () => ({
      params: mockRouteParams,
    }),
    useFocusEffect: (cb: any) => {
      ReactModule.useEffect(() => {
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

function extractAllText(node: any): string {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractAllText).join(" ");
  if (node.children) return extractAllText(node.children);
  return "";
}

function findTextNode(tree: any, testID: string): any {
  return tree.root.findAll(
    (node: any) => node.props?.testID === testID && typeof node.type === "string"
  )[0];
}

describe("F-3 — Booking success financial authority and mode-aware copy", () => {
  const bookingId = "99999999-9999-4999-8999-999999999999";

  const baseBooking = (overrides: Partial<BookingDetail> = {}): BookingDetail =>
    ({
      id: bookingId,
      booking_number: "KV-BK-20261114-F3TEST",
      customer_id: "cust-1",
      pandit_id: "pandit-1",
      puja_service_id: "puja-1",
      service_mode: "home",
      status: "confirmed",
      scheduled_start_at: "2026-11-20T09:00:00+05:30",
      scheduled_end_at: "2026-11-20T10:30:00+05:30",
      price_snapshot: 2100,
      currency: "INR",
      advance_percent: 50,
      advance_amount: 1050,
      balance_amount: 1050,
      total_amount: 2100,
      reschedule_count: 0,
      confirmed_at: "2026-11-14T09:00:00Z",
      created_at: "2026-11-14T08:00:00Z",
      updated_at: "2026-11-14T09:00:00Z",
      puja_service: { id: "puja-1", name: "Maha Rudrabhishek Puja" },
      pandit: { id: "pandit-1", display_name: "Acharya Ramkrishna Shastri" },
      location: { booking_id: bookingId, location_type: "home", city: "Varanasi" },
      line_items: [],
      ...overrides,
    } as BookingDetail);

  const renderScreen = async (params: any, booking: BookingDetail) => {
    mockRouteParams = params;
    jest.spyOn(bookingService, "fetchBookingDetail").mockResolvedValue(booking);

    let tree: any;
    await act(async () => {
      tree = ReactTestRenderer.create(<BookingSuccessScreen />);
    });
    await act(async () => {
      await Promise.resolve();
    });

    return { tree, text: extractAllText(tree.toJSON()) };
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("advance payment", () => {
    test("home ritual reports the RPC-confirmed advance and says the balance is paid after the ritual", async () => {
      const { tree, text } = await renderScreen(
        { bookingId },
        baseBooking({ outstanding_balance: 1050, net_paid: 1050, total_paid: 1050, total_refunded: 0 })
      );

      expect(text).toContain("Sankalp Confirmed!");
      expect(text).toContain("Advance Paid");
      expect(text).toContain("₹1,050.00");
      expect(text).toContain(
        "Remaining balance of ₹1,050.00 is paid after the ritual, in Pandit Ji's presence."
      );
      expect(text).not.toContain("before the ritual");
      expect(findTextNode(tree, "booking-success-balance-note")).toBeDefined();
      expect(findTextNode(tree, "booking-success-payment-unverified")).toBeUndefined();
    });

    test("temple ritual also says the balance is paid after the ritual in the Pandit's presence", async () => {
      const { text } = await renderScreen(
        { bookingId },
        baseBooking({
          service_mode: "temple",
          location: { booking_id: bookingId, location_type: "temple", temple_name_snapshot: "Kashi Vishwanath" },
          outstanding_balance: 1050,
          net_paid: 1050,
          total_paid: 1050,
          total_refunded: 0,
        })
      );

      expect(text).toContain(
        "Remaining balance of ₹1,050.00 is paid after the ritual, in Pandit Ji's presence."
      );
      expect(text).not.toContain("before joining the live session");
    });

    test("remote ritual requires the balance before joining the live session", async () => {
      const { text } = await renderScreen(
        { bookingId },
        baseBooking({
          service_mode: "remote",
          location: { booking_id: bookingId, location_type: "remote" },
          advance_percent: 50,
          advance_amount: 1050,
          balance_amount: 1050,
          outstanding_balance: 1050,
          net_paid: 1050,
          total_paid: 1050,
          total_refunded: 0,
        })
      );

      expect(text).toContain(
        "Remaining balance of ₹1,050.00 must be paid online before joining the live session."
      );
      expect(text).not.toContain("in Pandit Ji's presence");
    });

    test("a 100% booking is labelled Full Amount Paid, not an advance", async () => {
      const { text } = await renderScreen(
        { bookingId, isFullPayment: true },
        baseBooking({
          advance_percent: 100,
          advance_amount: 2100,
          balance_amount: 0,
          total_amount: 2100,
          outstanding_balance: 0,
          net_paid: 2100,
          total_paid: 2100,
          total_refunded: 0,
        })
      );

      expect(text).toContain("Full Amount Paid");
      expect(text).toContain("₹2,100.00");
      expect(text).not.toContain("Advance Paid");
      expect(text).not.toContain("Remaining balance of");
    });
  });

  describe("balance payment", () => {
    test("reports the RPC net total and drops the stale allocation from the note", async () => {
      const { text } = await renderScreen(
        { bookingId, isBalancePayment: true, amountPaid: 1050 },
        baseBooking({ outstanding_balance: 0, net_paid: 2100, total_paid: 2100, total_refunded: 0 })
      );

      expect(text).toContain("Balance Payment Received");
      expect(text).toContain("Total Paid");
      expect(text).toContain("₹2,100.00");
      expect(text).not.toContain("Remaining balance of");
      expect(text).not.toContain("Balance Paid");
      expect(text).not.toContain("before the ritual");
    });

    test("after a refund it shows the retained net amount, never the gross captured amount", async () => {
      const { text } = await renderScreen(
        { bookingId, isBalancePayment: true, amountPaid: 1050 },
        baseBooking({
          advance_percent: 100,
          advance_amount: 2100,
          balance_amount: 0,
          outstanding_balance: 525,
          total_paid: 2100,
          net_paid: 1575,
          total_refunded: 525,
        })
      );

      expect(text).toContain("₹1,575.00");
      expect(text).not.toContain("₹2,100.00");
      expect(text).not.toContain("Balance Paid");
    });

    test("amountPaid: 0 never renders ₹0.00 as money paid", async () => {
      const { tree, text } = await renderScreen(
        { bookingId, isBalancePayment: true, amountPaid: 0 },
        baseBooking({ outstanding_balance: 0, net_paid: null, total_paid: null, total_refunded: null })
      );

      expect(text).toContain("Not verified");
      expect(text).not.toContain("₹0.00");
      expect(findTextNode(tree, "booking-success-payment-unverified")).toBeDefined();
    });
  });

  describe("unreadable financial data", () => {
    test("a null RPC payload shows Not verified instead of the stale balance_amount", async () => {
      const { tree, text } = await renderScreen(
        { bookingId },
        baseBooking({
          balance_amount: 1050,
          outstanding_balance: null,
          net_paid: null,
          total_paid: null,
          total_refunded: null,
          balance_verified: false,
        })
      );

      expect(text).toContain("Not verified");
      expect(text).not.toContain("₹1,050.00");
      expect(text).not.toContain("Remaining balance of");
      expect(findTextNode(tree, "booking-success-balance-note")).toBeUndefined();
      expect(findTextNode(tree, "booking-success-payment-unverified")).toBeDefined();
    });

    test("malformed amounts are treated as unverified, not as zero", async () => {
      const { text } = await renderScreen(
        { bookingId },
        baseBooking({
          outstanding_balance: "not-a-number" as any,
          net_paid: {} as any,
          total_paid: NaN as any,
          total_refunded: undefined as any,
        })
      );

      expect(text).toContain("Not verified");
      expect(text).not.toContain("₹0.00");
      expect(text).not.toContain("Remaining balance of");
    });

    test("the advance flow no longer falls back to advance_amount as money received", async () => {
      const { text } = await renderScreen(
        { bookingId },
        baseBooking({
          advance_amount: 1050,
          balance_amount: 1050,
          outstanding_balance: null,
          net_paid: null,
          total_paid: null,
        })
      );

      expect(text).toContain("Not verified");
      expect(text).not.toContain("₹1,050.00");
    });
  });

  test("navigation stays backward compatible when the payment flags are absent", async () => {
    // Existing callers only guarantee bookingId; the payment flags remain optional.
    const { text } = await renderScreen(
      { bookingId },
      baseBooking({ outstanding_balance: 1050, net_paid: 1050, total_paid: 1050, total_refunded: 0 })
    );

    expect(text).toContain("Sankalp Confirmed!");
    expect(text).toContain("Advance Paid");
    expect(text).not.toContain("Balance Payment Received");
  });
});
