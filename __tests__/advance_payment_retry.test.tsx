// __tests__/advance_payment_retry.test.tsx
//
// FRONTEND TESTS ONLY — every network boundary is mocked (Supabase client, navigation, Razorpay
// checkout). A passing run proves the UI decisions and the arguments handed to the existing
// services/navigation; it is NOT verification of a real Razorpay payment, a real webhook, or the
// deployed Edge Function. The Edge Function deadline rule is covered separately in
// __tests__/payment_edge_functions.test.ts against the function handler with a mock DB.
import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import { BookingsScreen } from "../src/features/booking/screens/BookingsScreen.tsx";
import { BookingDetailsScreen } from "../src/features/booking/screens/BookingDetailsScreen.tsx";
import { BookingPaymentScreen } from "../src/features/booking/screens/BookingPaymentScreen.tsx";
import {
  bookingService,
  buildAdvancePaymentNavigationParams,
  resolveAdvancePaymentRetryState,
} from "../src/features/booking/services/bookingService.ts";
import { bookingPaymentService } from "../src/features/booking/services/bookingPaymentService.ts";
import {
  BookingAdvancePaymentOrder,
  BookingDetail,
} from "../src/features/booking/types/booking.types.ts";
import {
  PaymentCheckoutError,
  isPaymentOrderExpired,
} from "../src/shared/utils/paymentCheckout.ts";
import { supabase } from "../src/infrastructure/supabase/client.ts";

const mockNavigate = jest.fn();
const mockGoBack = jest.fn();
const mockReplace = jest.fn();
let mockRouteParams: any = {};

const balanceRetryAllowedVerification = () => ({
  decision: "retry_allowed" as const,
  reason: "allowed" as const,
  outcome: "no_payment" as const,
  paymentOrderId: null,
  amount: null,
  currency: null,
  orderStatus: null,
  providerOrderId: null,
  providerOrderStatus: null,
  capturedAmount: null,
  refundState: null,
  reuseExistingCheckout: false,
  degraded: false,
  checkedAt: "2026-11-13T10:00:00Z",
  message: "No balance payment is pending or captured for this booking.",
});

jest.mock("@react-navigation/native", () => {
  const ReactModule = require("react");
  return {
    NavigationContainer: ({ children }: any) => children,
    useNavigation: () => ({
      navigate: mockNavigate,
      goBack: mockGoBack,
      replace: mockReplace,
    }),
    useRoute: () => ({ params: mockRouteParams }),
    useFocusEffect: (cb: any) => {
      ReactModule.useEffect(() => {
        const cleanup = cb();
        return typeof cleanup === "function" ? cleanup : undefined;
      }, [cb]);
    },
  };
});

jest.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: ({ children }: any) => children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

function flush() {
  return act(async () => {
    await Promise.resolve();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await Promise.resolve();
  });
}

function renderedText(renderer: ReactTestRenderer.ReactTestRenderer): string {
  const walk = (node: any): string => {
    if (!node) return "";
    if (typeof node === "string") return `${node} `;
    if (typeof node === "number") return `${node} `;
    if (Array.isArray(node)) return node.map(walk).join("");
    if (node.children) return walk(node.children);
    return "";
  };
  return walk(renderer.toJSON());
}

const NOW = Date.now();

const bookingFixture: BookingDetail = {
  id: "bk-1",
  booking_number: "KV-BK-20261113-A9B912",
  customer_id: "user-1",
  pandit_id: "pandit-1",
  puja_service_id: "puja-1",
  service_mode: "home",
  status: "payment_pending",
  scheduled_start_at: new Date(NOW + 3 * 24 * 60 * 60 * 1000).toISOString(),
  scheduled_end_at: new Date(NOW + 3 * 24 * 60 * 60 * 1000 + 60 * 60 * 1000).toISOString(),
  price_snapshot: 1005,
  currency: "INR",
  advance_percent: 95,
  advance_amount: 955.5,
  balance_amount: 49.5,
  total_amount: 1005,
  reschedule_count: 0,
  created_at: new Date(NOW - 10 * 60 * 1000).toISOString(),
  updated_at: new Date(NOW - 10 * 60 * 1000).toISOString(),
  puja_service: { id: "puja-1", name: "Rudrabhishek Puja" },
  pandit: { id: "pandit-1", display_name: "Acharya Shastri" },
  location: null,
  line_items: [],
  outstanding_balance: 1005,
  total_paid: 0,
  net_paid: 0,
  total_refunded: 0,
};

function orderFixture(
  overrides: Partial<BookingAdvancePaymentOrder> = {}
): BookingAdvancePaymentOrder {
  return {
    id: "po-1",
    booking_id: "bk-1",
    purpose: "booking_advance",
    amount: 955.5,
    currency: "INR",
    status: "pending",
    provider_order_id: "order_Tzc2b78l4KXFxD",
    due_at: new Date(NOW + 20 * 60 * 1000).toISOString(),
    ...overrides,
  };
}

function advanceOrdersMap(order: BookingAdvancePaymentOrder | null) {
  const map = new Map<string, BookingAdvancePaymentOrder>();
  if (order) map.set("bk-1", order);
  return map;
}

function stubBookingList(booking: BookingDetail, order: BookingAdvancePaymentOrder | null) {
  jest.spyOn(bookingService, "fetchCustomerBookings").mockResolvedValue({
    bookings: [booking],
    totalCount: 1,
  });
  jest
    .spyOn(bookingService, "fetchAdvancePaymentOrders")
    .mockResolvedValue(advanceOrdersMap(order));
}

async function renderBookingsScreen() {
  let renderer: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = ReactTestRenderer.create(<BookingsScreen />);
  });
  await flush();
  return renderer!;
}

async function renderBookingDetails(booking: BookingDetail) {
  mockRouteParams = { bookingId: booking.id };
  jest.spyOn(bookingService, "fetchBookingDetail").mockResolvedValue(booking);
  let renderer: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = ReactTestRenderer.create(<BookingDetailsScreen />);
  });
  await flush();
  return renderer!;
}

async function renderPaymentScreen(params: any) {
  mockRouteParams = params;
  let renderer: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = ReactTestRenderer.create(<BookingPaymentScreen />);
  });
  await flush();
  return renderer!;
}

function findPayButton(renderer: ReactTestRenderer.ReactTestRenderer) {
  return renderer.root
    .findAll((node) => typeof node.props?.onPress === "function" && Boolean(node.props?.title))
    .find((node) => String(node.props.title).startsWith("Pay "));
}

beforeEach(() => {
  mockNavigate.mockReset();
  mockGoBack.mockReset();
  mockReplace.mockReset();
  mockRouteParams = {};
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("resolveAdvancePaymentRetryState", () => {
  test("retryable while the order is open and the deadline is in the future", () => {
    expect(resolveAdvancePaymentRetryState("payment_pending", orderFixture(), NOW)).toBe(
      "retryable"
    );
    expect(
      resolveAdvancePaymentRetryState("payment_pending", orderFixture({ status: "created" }), NOW)
    ).toBe("retryable");
  });

  test("expired for a past deadline, an unparseable deadline, or a NULL due_at", () => {
    expect(
      resolveAdvancePaymentRetryState(
        "payment_pending",
        orderFixture({ due_at: new Date(NOW - 1000).toISOString() }),
        NOW
      )
    ).toBe("expired");
    expect(
      resolveAdvancePaymentRetryState("payment_pending", orderFixture({ due_at: null }), NOW)
    ).toBe("expired");
    expect(
      resolveAdvancePaymentRetryState("payment_pending", orderFixture({ due_at: "not-a-date" }), NOW)
    ).toBe("expired");
  });

  test("expired when the order itself already expired", () => {
    expect(
      resolveAdvancePaymentRetryState("payment_pending", orderFixture({ status: "expired" }), NOW)
    ).toBe("expired");
  });

  test("reports a paid, failed or cancelled order as its own state, never as one bucket", () => {
    expect(resolveAdvancePaymentRetryState("payment_pending", orderFixture({ status: "paid" }), NOW)).toBe(
      "paid"
    );
    expect(
      resolveAdvancePaymentRetryState("payment_pending", orderFixture({ status: "failed" }), NOW)
    ).toBe("failed");
    expect(
      resolveAdvancePaymentRetryState("payment_pending", orderFixture({ status: "cancelled" }), NOW)
    ).toBe("cancelled");
  });

  test("a paid order stays paid even after its deadline, because the capture already happened", () => {
    expect(
      resolveAdvancePaymentRetryState(
        "payment_pending",
        orderFixture({ status: "paid", due_at: new Date(NOW - 60 * 60 * 1000).toISOString() }),
        NOW
      )
    ).toBe("paid");
  });

  test("an unrecognised order status resolves to unknown instead of a success state", () => {
    expect(
      resolveAdvancePaymentRetryState(
        "payment_pending",
        orderFixture({ status: "refunded" as any }),
        NOW
      )
    ).toBe("unknown");
  });

  test("missing when no order is available and not_applicable for other booking states", () => {
    expect(resolveAdvancePaymentRetryState("payment_pending", null, NOW)).toBe("missing");
    for (const status of ["confirmed", "cancelled", "completed", "in_progress"] as const) {
      expect(resolveAdvancePaymentRetryState(status, orderFixture(), NOW)).toBe("not_applicable");
    }
  });
});

describe("fetchAdvancePaymentOrders", () => {
  test("reads every booking's advance orders in ONE query and keeps the latest per booking", async () => {
    const inCalls: any[] = [];
    const eqCalls: any[] = [];
    const rows = [
      // Newest first, as PostgREST returns them for this query.
      {
        id: "po-new",
        booking_id: "bk-1",
        purpose: "booking_advance",
        amount: "955.50",
        currency: "INR",
        status: "pending",
        provider_order_id: "order_new",
        due_at: new Date(NOW + 600000).toISOString(),
        created_at: new Date(NOW).toISOString(),
      },
      {
        id: "po-old",
        booking_id: "bk-1",
        purpose: "booking_advance",
        amount: "900.00",
        currency: "INR",
        status: "expired",
        provider_order_id: null,
        due_at: new Date(NOW - 600000).toISOString(),
        created_at: new Date(NOW - 600000).toISOString(),
      },
      {
        id: "po-2",
        booking_id: "bk-2",
        purpose: "booking_advance",
        amount: "500.00",
        currency: "INR",
        status: "created",
        provider_order_id: null,
        due_at: new Date(NOW + 600000).toISOString(),
        created_at: new Date(NOW).toISOString(),
      },
    ];

    const builder: any = {
      select: jest.fn(() => builder),
      in: jest.fn((...args: any[]) => {
        inCalls.push(args);
        return builder;
      }),
      eq: jest.fn((...args: any[]) => {
        eqCalls.push(args);
        return builder;
      }),
      order: jest.fn(() => builder),
      then: (resolve: any) => resolve({ data: rows, error: null }),
    };
    const fromSpy = jest.spyOn(supabase, "from").mockReturnValue(builder as any);

    const orders = await bookingService.fetchAdvancePaymentOrders(["bk-1", "bk-2", "bk-1"]);

    expect(fromSpy).toHaveBeenCalledTimes(1);
    expect(fromSpy).toHaveBeenCalledWith("payment_orders");
    // No N+1: exactly one `.in("booking_id", [...])` for the whole batch, deduplicated.
    expect(inCalls).toEqual([["booking_id", ["bk-1", "bk-2"]]]);
    expect(eqCalls).toContainEqual(["purpose", "booking_advance"]);
    expect(orders.get("bk-1")?.id).toBe("po-new");
    expect(orders.get("bk-1")?.amount).toBe(955.5);
    expect(orders.get("bk-2")?.id).toBe("po-2");
    expect(orders.size).toBe(2);
  });

  test("returns an empty map without querying when no booking ids are supplied", async () => {
    const fromSpy = jest.spyOn(supabase, "from");
    await expect(bookingService.fetchAdvancePaymentOrders([])).resolves.toEqual(new Map());
    expect(fromSpy).not.toHaveBeenCalled();
  });
});

describe("Upcoming filter", () => {
  test("includes payment_pending bookings", async () => {
    jest.spyOn(supabase.auth, "getUser").mockResolvedValue({
      data: { user: { id: "user-1" } },
      error: null,
    } as any);

    const inCalls: any[] = [];
    const builder: any = {
      select: jest.fn(() => builder),
      eq: jest.fn(() => builder),
      in: jest.fn((...args: any[]) => {
        inCalls.push(args);
        return builder;
      }),
      order: jest.fn(() => builder),
      range: jest.fn(() => Promise.resolve({ data: [], count: 0, error: null })),
    };
    jest.spyOn(supabase, "from").mockReturnValue(builder as any);

    await bookingService.fetchCustomerBookings({ statusFilter: "upcoming" });

    expect(inCalls).toContainEqual([
      "status",
      ["confirmed", "upcoming", "in_progress", "payment_pending"],
    ]);
  });
});

describe("My Pujas — Complete Payment", () => {
  test("shows Complete Payment with the order amount and keeps the Payment Pending badge", async () => {
    stubBookingList(bookingFixture, orderFixture());
    const renderer = await renderBookingsScreen();
    const json = renderedText(renderer);

    expect(json).toContain("Complete Payment");
    expect(json).toContain("955.50");
    expect(json).toContain("Payment Pending");
  });

  test("navigates to BookingPayment with the stored order id and amount (navigate, not replace)", async () => {
    stubBookingList(bookingFixture, orderFixture());
    const renderer = await renderBookingsScreen();

    const action = renderer.root.findAll(
      (node) =>
        typeof node.props?.onPress === "function" &&
        node.props?.testID === "booking-card-bk-1-action"
    )[0];
    expect(action).toBeTruthy();

    await act(async () => {
      action.props.onPress();
    });

    expect(mockNavigate).toHaveBeenCalledWith("BookingPayment", {
      bookingId: "bk-1",
      paymentOrderId: "po-1",
      bookingNumber: "KV-BK-20261113-A9B912",
      advanceAmount: 955.5,
      pujaName: "Rudrabhishek Puja",
      panditName: "Acharya Shastri",
      isFullPayment: false,
      totalAmount: 1005,
    });
    expect(mockReplace).not.toHaveBeenCalled();
  });

  test("shows no payment button and an expiry notice once the deadline has passed", async () => {
    stubBookingList(
      bookingFixture,
      orderFixture({ due_at: new Date(NOW - 60 * 1000).toISOString() })
    );
    const renderer = await renderBookingsScreen();
    const json = renderedText(renderer);

    expect(json).not.toContain("Complete Payment");
    expect(json).toContain("payment window for this ritual has expired");
  });

  test("shows no payment button for a cancelled booking, a paid order or a missing order", async () => {
    stubBookingList({ ...bookingFixture, status: "cancelled" }, orderFixture());
    let renderer = await renderBookingsScreen();
    expect(renderedText(renderer)).not.toContain("Complete Payment");

    stubBookingList(bookingFixture, orderFixture({ status: "paid" }));
    renderer = await renderBookingsScreen();
    expect(renderedText(renderer)).not.toContain("Complete Payment");

    stubBookingList(bookingFixture, null);
    renderer = await renderBookingsScreen();
    expect(renderedText(renderer)).not.toContain("Complete Payment");
  });
});

describe("Booking Details — Pay Advance Now", () => {
  beforeEach(() => {
    jest
      .spyOn(bookingService, "fetchAdvancePaymentOrders")
      .mockResolvedValue(advanceOrdersMap(orderFixture()));
  });

  test("shows the advance card, amount and deadline", async () => {
    const renderer = await renderBookingDetails(bookingFixture);
    const json = renderedText(renderer);

    expect(json).toContain("Advance Payment Pending");
    expect(json).toContain("Pay Advance Now");
    expect(json).toContain("955.50");
    expect(json).toContain("Payment Deadline");
  });

  test("navigates to BookingPayment with the existing order id and amount", async () => {
    const renderer = await renderBookingDetails(bookingFixture);

    const cta = renderer.root.findAll(
      (node) => typeof node.props?.onPress === "function" && node.props?.testID === "pay-advance-cta"
    )[0];
    expect(cta).toBeTruthy();

    await act(async () => {
      cta.props.onPress();
    });

    expect(mockNavigate).toHaveBeenCalledWith(
      "BookingPayment",
      expect.objectContaining({ bookingId: "bk-1", paymentOrderId: "po-1", advanceAmount: 955.5 })
    );
    expect(mockReplace).not.toHaveBeenCalled();
  });

  test("removes the CTA and shows the expiry message after the deadline", async () => {
    (bookingService.fetchAdvancePaymentOrders as jest.Mock).mockResolvedValue(
      advanceOrdersMap(orderFixture({ due_at: new Date(NOW - 60 * 1000).toISOString() }))
    );
    const renderer = await renderBookingDetails(bookingFixture);
    const json = renderedText(renderer);

    expect(json).not.toContain("Pay Advance Now");
    expect(json).toContain("payment window for this booking has expired");
  });

  test("removes the CTA for a NULL due_at, a paid order, a cancelled booking and a missing order", async () => {
    (bookingService.fetchAdvancePaymentOrders as jest.Mock).mockResolvedValue(
      advanceOrdersMap(orderFixture({ due_at: null }))
    );
    let renderer = await renderBookingDetails(bookingFixture);
    expect(renderedText(renderer)).not.toContain("Pay Advance Now");

    (bookingService.fetchAdvancePaymentOrders as jest.Mock).mockResolvedValue(
      advanceOrdersMap(orderFixture({ status: "paid" }))
    );
    renderer = await renderBookingDetails(bookingFixture);
    expect(renderedText(renderer)).not.toContain("Pay Advance Now");

    (bookingService.fetchAdvancePaymentOrders as jest.Mock).mockResolvedValue(new Map());
    renderer = await renderBookingDetails(bookingFixture);
    expect(renderedText(renderer)).not.toContain("Pay Advance Now");

    (bookingService.fetchAdvancePaymentOrders as jest.Mock).mockResolvedValue(
      advanceOrdersMap(orderFixture())
    );
    renderer = await renderBookingDetails({ ...bookingFixture, status: "cancelled" });
    expect(renderedText(renderer)).not.toContain("Pay Advance Now");
  });

  test("claims a received payment only for a paid order", async () => {
    (bookingService.fetchAdvancePaymentOrders as jest.Mock).mockResolvedValue(
      advanceOrdersMap(orderFixture({ status: "paid" }))
    );
    const json = renderedText(await renderBookingDetails(bookingFixture));

    expect(json).toContain("Payment received");
    expect(json).toContain("being confirmed");
    expect(json).not.toContain("Pay Advance Now");
  });

  test("a failed order never claims a received payment and offers no retry", async () => {
    (bookingService.fetchAdvancePaymentOrders as jest.Mock).mockResolvedValue(
      advanceOrdersMap(orderFixture({ status: "failed" }))
    );
    const json = renderedText(await renderBookingDetails(bookingFixture));

    expect(json).not.toContain("Payment received");
    expect(json).toContain("last payment attempt did not complete");
    expect(json).not.toContain("Pay Advance Now");
  });

  test("a cancelled order and an unknown order status never claim a received payment", async () => {
    (bookingService.fetchAdvancePaymentOrders as jest.Mock).mockResolvedValue(
      advanceOrdersMap(orderFixture({ status: "cancelled" }))
    );
    let json = renderedText(await renderBookingDetails(bookingFixture));
    expect(json).not.toContain("Payment received");
    expect(json).toContain("no longer active");
    expect(json).not.toContain("Pay Advance Now");

    (bookingService.fetchAdvancePaymentOrders as jest.Mock).mockResolvedValue(
      advanceOrdersMap(orderFixture({ status: "refunded" as any }))
    );
    json = renderedText(await renderBookingDetails(bookingFixture));
    expect(json).not.toContain("Payment received");
    expect(json).toContain("couldn't verify this payment's status");
    expect(json).not.toContain("Pay Advance Now");
  });

  test("a missing order shows a neutral message instead of a receipt claim", async () => {
    (bookingService.fetchAdvancePaymentOrders as jest.Mock).mockResolvedValue(new Map());
    const json = renderedText(await renderBookingDetails(bookingFixture));

    expect(json).toContain("Payment details are unavailable");
    expect(json).not.toContain("Payment received");
    expect(json).not.toContain("Pay Advance Now");
  });

  test("keeps the existing balance-payment CTA independent of the advance card", async () => {
    const confirmed: BookingDetail = {
      ...bookingFixture,
      status: "confirmed",
      balance_amount: 49.5,
      outstanding_balance: 49.5,
      total_paid: 955.5,
      net_paid: 955.5,
    };
    // Pay Remaining Balance only appears after the read-only open-order lookup verified there is
    // no unresolved balance order for this booking.
    jest
      .spyOn(bookingPaymentService, "verifyBalancePaymentAttempt")
      .mockResolvedValue(balanceRetryAllowedVerification());

    const renderer = await renderBookingDetails(confirmed);
    const json = renderedText(renderer);

    expect(json).toContain("Pay Remaining Balance");
    expect(json).not.toContain("Pay Advance Now");
  });
});

describe("Razorpay dismissal and retry", () => {
  const paymentParams = {
    bookingId: "bk-1",
    paymentOrderId: "po-1",
    bookingNumber: "KV-BK-20261113-A9B912",
    advanceAmount: 955.5,
    pujaName: "Rudrabhishek Puja",
    panditName: "Acharya Shastri",
  };

  const gatewayOrder = {
    success: true,
    razorpay_order_id: "order_Tzc2b78l4KXFxD",
    amount: 95550,
    currency: "INR",
    key_id: "rzp_test_key",
  };

  test("a dismissed checkout leaves the booking untouched and shows Pay again", async () => {
    const createSpy = jest
      .spyOn(bookingPaymentService, "createRazorpayOrder")
      .mockResolvedValue(gatewayOrder);
    const openSpy = jest
      .spyOn(bookingPaymentService, "openRazorpayCheckout")
      .mockRejectedValue(new Error("Payment was cancelled by the user."));
    const pollSpy = jest.spyOn(bookingPaymentService, "pollBookingConfirmation");

    const renderer = await renderPaymentScreen(paymentParams);
    const payButton = findPayButton(renderer);
    expect(payButton).toBeTruthy();

    await act(async () => {
      payButton!.props.onPress();
    });
    await flush();

    // No confirmation was claimed and the retry action is still on screen.
    expect(pollSpy).not.toHaveBeenCalled();
    expect(renderedText(renderer)).toContain("Payment was cancelled by the user.");
    expect(findPayButton(renderer)).toBeTruthy();
    expect(createSpy).toHaveBeenCalledWith("po-1");
    expect(openSpy).toHaveBeenCalledTimes(1);
  });

  test("retrying reuses the same Razorpay order id and never creates a new one", async () => {
    const createSpy = jest
      .spyOn(bookingPaymentService, "createRazorpayOrder")
      .mockResolvedValue(gatewayOrder);
    jest
      .spyOn(bookingPaymentService, "openRazorpayCheckout")
      .mockRejectedValue(new Error("Payment was cancelled by the user."));

    const renderer = await renderPaymentScreen(paymentParams);

    await act(async () => {
      findPayButton(renderer)!.props.onPress();
    });
    await flush();

    await act(async () => {
      findPayButton(renderer)!.props.onPress();
    });
    await flush();

    expect(createSpy).toHaveBeenCalledTimes(2);
    // Both attempts were made for the SAME payment order, which the Edge Function answers with
    // the SAME gateway order. No new order, booking or payment order is created client-side.
    expect(createSpy.mock.calls.map((call) => call[0])).toEqual(["po-1", "po-1"]);
    const openedOrderIds = (bookingPaymentService.openRazorpayCheckout as jest.Mock).mock.calls.map(
      (call) => call[0].razorpay_order_id
    );
    expect(openedOrderIds).toEqual(["order_Tzc2b78l4KXFxD", "order_Tzc2b78l4KXFxD"]);
  });

  test("a double tap while an attempt is in flight opens checkout only once", async () => {
    const createSpy = jest
      .spyOn(bookingPaymentService, "createRazorpayOrder")
      .mockResolvedValue(gatewayOrder);
    jest
      .spyOn(bookingPaymentService, "openRazorpayCheckout")
      .mockRejectedValue(new Error("Payment was cancelled by the user."));

    const renderer = await renderPaymentScreen(paymentParams);
    const payButton = findPayButton(renderer)!;

    await act(async () => {
      payButton.props.onPress();
      payButton.props.onPress();
    });
    await flush();

    expect(createSpy).toHaveBeenCalledTimes(1);
  });

  test("an expired order removes the Pay action and shows the expiry message", async () => {
    jest
      .spyOn(bookingPaymentService, "createRazorpayOrder")
      .mockRejectedValue(
        new PaymentCheckoutError("The payment window for this booking has expired.", {
          code: "payment_order_expired",
          status: 400,
        })
      );

    const renderer = await renderPaymentScreen(paymentParams);

    await act(async () => {
      findPayButton(renderer)!.props.onPress();
    });
    await flush();

    const json = renderedText(renderer);
    expect(json).toContain("Payment Window Expired");
    expect(findPayButton(renderer)).toBeUndefined();
    expect(
      renderer.root.findAll(
        (node) => node.props?.testID === "payment-expired-go-back" && typeof node.props?.onPress === "function"
      ).length
    ).toBeGreaterThan(0);
  });
});

describe("buildAdvancePaymentNavigationParams", () => {
  test("uses payment_orders.amount and flags a full-payment booking", () => {
    const params = buildAdvancePaymentNavigationParams(
      { ...bookingFixture, balance_amount: 0, total_amount: 955.5 },
      orderFixture({ amount: 1005 })
    );
    expect(params).toEqual({
      bookingId: "bk-1",
      paymentOrderId: "po-1",
      bookingNumber: "KV-BK-20261113-A9B912",
      advanceAmount: 1005,
      pujaName: "Rudrabhishek Puja",
      panditName: "Acharya Shastri",
      isFullPayment: true,
      totalAmount: 955.5,
    });
  });
});

describe("isPaymentOrderExpired", () => {
  test("recognises only the server expiry code", () => {
    expect(isPaymentOrderExpired({ code: "payment_order_expired" })).toBe(true);
    expect(isPaymentOrderExpired({ code: "payment_order_amount_changed" })).toBe(false);
    expect(isPaymentOrderExpired(new Error("boom"))).toBe(false);
  });
});
