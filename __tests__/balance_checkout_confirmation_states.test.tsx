// __tests__/balance_checkout_confirmation_states.test.tsx
//
// MOCKED-RESPONSE TESTS ONLY.
//
// Covers the confirmation-state copy (refund pending / refunded / not applied) and the Booking
// Details UI safeguard, which is a convenience layer: the hard gate is exercised in
// booking_balance_payment_confirmation.test.tsx inside the payment hook.
import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { supabase } from "../src/infrastructure/supabase/client.ts";
import { BookingPaymentScreen } from "../src/features/booking/screens/BookingPaymentScreen.tsx";
import { BookingDetailsScreen } from "../src/features/booking/screens/BookingDetailsScreen.tsx";
import { bookingPaymentService } from "../src/features/booking/services/bookingPaymentService.ts";
import { balanceCheckoutAttemptStore } from "../src/features/booking/services/balanceCheckoutAttemptStore.ts";
import { bookingService } from "../src/features/booking/services/bookingService.ts";
import { BookingDetail } from "../src/features/booking/types/booking.types.ts";

const mockReplace = jest.fn();
const mockNavigate = jest.fn();
const mockGoBack = jest.fn();
let mockRouteParams: any = {};

jest.mock("@react-navigation/native", () => {
  const ReactModule = require("react");
  return {
    NavigationContainer: ({ children }: any) => children,
    useNavigation: () => ({
      navigate: mockNavigate,
      replace: mockReplace,
      goBack: mockGoBack,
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

const mockInvoke = jest.fn();

const balancePaymentParams = {
  bookingId: "bk-1",
  paymentOrderId: "po-balance-1",
  bookingNumber: "KV-BK-20261113-A9B912",
  advanceAmount: 755.5,
  pujaName: "Rudrabhishek Puja",
  panditName: "Acharya Shastri",
  isBalancePayment: true,
};

const gatewayOrder = {
  success: true,
  razorpay_order_id: "order_balance_1",
  amount: 75550,
  currency: "INR",
  key_id: "rzp_test_key",
};

const allowedVerdict = (overrides: Record<string, any> = {}) => ({
  decision: "retry_allowed",
  reason: "allowed",
  outcome: "no_payment",
  payment_order_id: "po-balance-1",
  amount: 755.5,
  currency: "INR",
  order_status: "created",
  provider_order_id: "order_balance_1",
  provider_order_status: "created",
  captured_amount: null,
  refund_state: null,
  reuse_existing_checkout: true,
  degraded: false,
  checked_at: "2026-11-13T10:00:00Z",
  message: "No balance payment is pending or captured for this booking.",
  ...overrides,
});

const blockedVerdict = (overrides: Record<string, any> = {}) => ({
  decision: "blocked",
  reason: "payment_pending",
  outcome: "pending",
  payment_order_id: "po-balance-1",
  amount: 755.5,
  currency: "INR",
  order_status: "pending",
  provider_order_id: "order_balance_1",
  provider_order_status: "attempted",
  captured_amount: null,
  refund_state: null,
  reuse_existing_checkout: false,
  degraded: false,
  checked_at: "2026-11-13T10:00:00Z",
  message:
    "An earlier balance payment is still processing with the payment provider. Please do not pay again — refresh the status in a few minutes.",
  ...overrides,
});

const bookingFixture: BookingDetail = {
  id: "bk-1",
  booking_number: "KV-BK-20261113-A9B912",
  customer_id: "user-1",
  pandit_id: "pandit-1",
  puja_service_id: "puja-1",
  service_mode: "home",
  status: "confirmed",
  scheduled_start_at: "2026-11-20T09:00:00+05:30",
  scheduled_end_at: "2026-11-20T10:00:00+05:30",
  price_snapshot: 1011,
  currency: "INR",
  advance_percent: 25,
  advance_amount: 255.5,
  balance_amount: 755.5,
  total_amount: 1011,
  reschedule_count: 0,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
  puja_service: { id: "puja-1", name: "Rudrabhishek Puja" },
  pandit: { id: "pandit-1", display_name: "Acharya Shastri" },
  location: {
    booking_id: "bk-1",
    location_type: "home",
    address_snapshot: "Assi Ghat, Varanasi",
  },
};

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

function findPayButton(renderer: ReactTestRenderer.ReactTestRenderer) {
  return renderer.root
    .findAll((node) => typeof node.props?.onPress === "function" && Boolean(node.props?.title))
    .find((node) => String(node.props.title).startsWith("Pay "));
}

function findButton(renderer: ReactTestRenderer.ReactTestRenderer, title: string) {
  return renderer.root
    .findAll((node) => typeof node.props?.onPress === "function" && Boolean(node.props?.title))
    .find((node) => String(node.props.title).includes(title));
}

function flush() {
  return act(async () => {
    await Promise.resolve();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await Promise.resolve();
  });
}

async function renderPaymentScreen() {
  mockRouteParams = balancePaymentParams;
  let renderer: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = ReactTestRenderer.create(<BookingPaymentScreen />);
  });
  return renderer!;
}

async function renderDetailsScreen() {
  let renderer: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = ReactTestRenderer.create(<BookingDetailsScreen />);
  });
  await flush();
  return renderer!;
}

describe("balance confirmation states", () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    await AsyncStorage.clear();
    jest
      .spyOn(bookingPaymentService, "assertBalanceCheckoutAllowed")
      .mockResolvedValue({ decision: "retry_allowed" } as any);
    jest
      .spyOn(bookingPaymentService, "createRazorpayOrder")
      .mockResolvedValue(gatewayOrder as any);
    jest.spyOn(bookingPaymentService, "openRazorpayCheckout").mockResolvedValue({
      razorpay_payment_id: "pay_test",
      razorpay_order_id: "order_balance_1",
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const startBalanceCheckout = async (confirmation: any) => {
    jest
      .spyOn(bookingPaymentService, "pollBalancePaymentConfirmation")
      .mockResolvedValue(confirmation);
    const renderer = await renderPaymentScreen();
    await act(async () => {
      findPayButton(renderer)!.props.onPress();
    });
    await flush();
    return renderer;
  };

  test("an expired local order with a captured provider payment stays blocked", async () => {
    const renderer = await startBalanceCheckout({
      state: "refund_pending",
      orderStatus: "expired",
      capturedAmount: 755.5,
      refundState: "processing",
    });

    const text = renderedText(renderer);
    expect(text).toContain("Payment Received — Refund In Progress");
    expect(text).not.toContain("cancelled by the user");
    expect(findPayButton(renderer)).toBeFalsy();
  });

  test("a refunded late capture is reported as refunded, never as a failed payment", async () => {
    const renderer = await startBalanceCheckout({
      state: "refunded",
      orderStatus: "cancelled",
      capturedAmount: 755.5,
      refundState: "processed",
    });

    expect(renderedText(renderer)).toContain("Payment Received — Refund Completed");
    expect(findPayButton(renderer)).toBeFalsy();
  });

  test("a closed unpaid order shows neutral copy without claiming nothing was charged", async () => {
    const renderer = await startBalanceCheckout({
      state: "not_applied",
      orderStatus: "cancelled",
      capturedAmount: null,
      refundState: null,
    });

    const text = renderedText(renderer);
    expect(text).toContain("No Payment Recorded Yet");
    expect(text).toContain("late bank confirmation is still possible");
    expect(findPayButton(renderer)).toBeFalsy();
  });
});

describe("Booking Details guard (UI safeguard)", () => {
  const stubDetails = () => {
    mockRouteParams = { bookingId: "bk-1" };
    jest.spyOn(bookingService, "fetchBookingDetail").mockResolvedValue({
      ...bookingFixture,
      outstanding_balance: 755.5,
      total_paid: 255.5,
      net_paid: 255.5,
      total_refunded: 0,
    });
    jest.spyOn(bookingService, "fetchAdvancePaymentOrders").mockResolvedValue(new Map());
  };

  const installEdge = (first: any) => {
    mockInvoke.mockReset();
    if (first === "ERROR") {
      mockInvoke.mockResolvedValueOnce({
        data: null,
        error: { message: "network unreachable", context: { status: 502 } },
      });
      mockInvoke.mockResolvedValue({ data: allowedVerdict(), error: null });
    } else {
      mockInvoke.mockResolvedValue({ data: first, error: null });
    }

    Object.defineProperty(supabase, "functions", {
      value: { invoke: mockInvoke },
      writable: true,
      configurable: true,
    });
    jest.spyOn(supabase.auth, "getSession").mockResolvedValue({
      data: { session: { access_token: "mock-jwt-token" } },
      error: null,
    } as any);
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    await AsyncStorage.clear();
    stubDetails();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test("shows Pay only after the server allows a retry", async () => {
    installEdge(allowedVerdict());

    const renderer = await renderDetailsScreen();

    expect(renderedText(renderer)).toContain("Pay Remaining Balance");
    expect(findButton(renderer, "Check Balance Payment Status")).toBeFalsy();
  });

  test("blocks Pay and offers a status check while the provider still reports a pending payment", async () => {
    installEdge(blockedVerdict());
    const createOrder = jest.spyOn(bookingPaymentService, "createBookingBalancePaymentOrder");

    const renderer = await renderDetailsScreen();

    expect(renderedText(renderer)).toContain("previous balance payment has not been confirmed");
    expect(renderedText(renderer)).not.toContain("Pay Remaining Balance");
    expect(findPayButton(renderer)).toBeFalsy();

    const checkButton = findButton(renderer, "Check Balance Payment Status");
    expect(checkButton).toBeTruthy();
    await act(async () => {
      checkButton!.props.onPress();
    });

    expect(createOrder).not.toHaveBeenCalled();
    expect(mockNavigate).toHaveBeenCalledWith(
      "BookingPayment",
      expect.objectContaining({
        paymentOrderId: "po-balance-1",
        awaitingConfirmation: true,
      })
    );
  });

  test("shows actionable neutral copy when the provider verdict is unknown", async () => {
    installEdge(
      blockedVerdict({
        reason: "provider_unknown",
        outcome: "unknown",
        degraded: true,
      })
    );

    const renderer = await renderDetailsScreen();
    const text = renderedText(renderer);

    expect(text).toContain("could not yet confirm");
    expect(text).toContain("contact support");
    expect(findPayButton(renderer)).toBeFalsy();
    expect(findButton(renderer, "Refresh Payment Status")).toBeTruthy();
  });

  test("fails closed when verification throws, and refresh recovers", async () => {
    installEdge("ERROR");

    const renderer = await renderDetailsScreen();
    const text = renderedText(renderer);

    expect(text).toContain("could not verify whether an earlier balance payment");
    expect(findPayButton(renderer)).toBeFalsy();

    await act(async () => {
      findButton(renderer, "Refresh Payment Status")!.props.onPress();
    });
    await flush();

    expect(mockInvoke).toHaveBeenCalledTimes(2);
    expect(renderedText(renderer)).toContain("Pay Remaining Balance");
  });

  test("withholds Pay while verification is still running", async () => {
    mockInvoke.mockReset();
    let resolveVerify: (value: any) => void = () => {};
    mockInvoke.mockReturnValue(
      new Promise((resolve) => {
        resolveVerify = resolve;
      })
    );
    Object.defineProperty(supabase, "functions", {
      value: { invoke: mockInvoke },
      writable: true,
      configurable: true,
    });
    jest.spyOn(supabase.auth, "getSession").mockResolvedValue({
      data: { session: { access_token: "mock-jwt-token" } },
      error: null,
    } as any);

    const renderer = await renderDetailsScreen();

    expect(renderedText(renderer)).toContain("Checking your balance payment status");
    expect(findPayButton(renderer)).toBeFalsy();

    await act(async () => {
      resolveVerify({ data: allowedVerdict(), error: null });
    });
    await flush();

    expect(renderedText(renderer)).toContain("Pay Remaining Balance");
  });
});

describe("device state: markers, restarts and reinstall", () => {
  const ATTEMPT_KEY = "kashiveda.balance_checkout_attempt.po-balance-1";

  beforeEach(async () => {
    jest.clearAllMocks();
    await AsyncStorage.clear();
    mockRouteParams = { bookingId: "bk-1" };
    jest.spyOn(bookingService, "fetchBookingDetail").mockResolvedValue({
      ...bookingFixture,
      outstanding_balance: 755.5,
      total_paid: 255.5,
      net_paid: 255.5,
      total_refunded: 0,
    });
    jest.spyOn(bookingService, "fetchAdvancePaymentOrders").mockResolvedValue(new Map());
    mockInvoke.mockReset();
    Object.defineProperty(supabase, "functions", {
      value: { invoke: mockInvoke },
      writable: true,
      configurable: true,
    });
    jest.spyOn(supabase.auth, "getSession").mockResolvedValue({
      data: { session: { access_token: "mock-jwt-token" } },
      error: null,
    } as any);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test("a legacy 'released' marker is read as unresolved, never as permission to charge", async () => {
    await AsyncStorage.setItem(
      ATTEMPT_KEY,
      JSON.stringify({ state: "released", attemptedAt: "2026-11-13T09:00:00Z" })
    );

    const attempt = await balanceCheckoutAttemptStore.read("po-balance-1");

    expect(attempt.outcome).toBe("attempt");
    if (attempt.outcome === "attempt") {
      expect(attempt.attempt.state).toBe("opened");
    }
  });

  test("an unreadable marker is reported as unknown", async () => {
    await AsyncStorage.setItem(ATTEMPT_KEY, "{not json");

    const attempt = await balanceCheckoutAttemptStore.read("po-balance-1");

    expect(attempt.outcome).toBe("unknown");
  });

  test("a stale local marker does not block a server-verified retry (dead-end resolved)", async () => {
    await AsyncStorage.setItem(
      ATTEMPT_KEY,
      JSON.stringify({ v: 2, state: "opened", attemptedAt: "2026-11-13T09:00:00Z" })
    );
    mockInvoke.mockResolvedValue({ data: allowedVerdict(), error: null });

    const renderer = await renderDetailsScreen();
    expect(renderedText(renderer)).toContain("Pay Remaining Balance");
  });

  test("a reinstall/other device with no local marker still respects the server block", async () => {
    // No AsyncStorage marker at all: the server verdict alone decides.
    mockInvoke.mockResolvedValue({
      data: blockedVerdict({ reason: "payment_authorized", outcome: "authorized" }),
      error: null,
    });

    const renderer = await renderDetailsScreen();
    expect(findPayButton(renderer)).toBeFalsy();
    expect(renderedText(renderer)).toContain("previous balance payment has not been confirmed");
  });
});
