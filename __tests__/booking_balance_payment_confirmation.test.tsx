// __tests__/booking_balance_payment_confirmation.test.tsx
//
// FRONTEND / EDGE-CONTRACT TESTS WITH MOCKED RESPONSES ONLY.
//
// These tests prove how the app decides whether a *balance* payment succeeded and whether another
// checkout may be opened. Supabase reads, the Edge Function response, navigation and
// react-native-razorpay are all jest mocks; no Razorpay payment, webhook or SQL transaction is
// exercised. A passing run is NOT end-to-end verification of a real capture, cancellation or
// refund.
//
// Rules locked down here:
//   - Only this payment order reaching `paid` proves success; a confirmed booking never does.
//   - No SDK error code or message ("cancelled", "dismissed", code 0, code 2) may be treated as
//     proof that no money moved.
//   - A local AsyncStorage marker never authorises another charge.
//   - The only thing that permits a new checkout is the server verdict from verify-payment-order,
//     and the guard is enforced inside the payment hook, not just on the Booking Details card.
import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import RazorpayCheckout from "react-native-razorpay";
import { supabase } from "../src/infrastructure/supabase/client.ts";
import { BookingPaymentScreen } from "../src/features/booking/screens/BookingPaymentScreen.tsx";
import {
  BalanceCheckoutBlockedError,
  bookingPaymentService,
} from "../src/features/booking/services/bookingPaymentService.ts";
import { balanceCheckoutAttemptStore } from "../src/features/booking/services/balanceCheckoutAttemptStore.ts";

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

type TableResult = { data?: any; error?: any };

/** Chainable PostgREST query double used only by the confirmation-poll tests. */
function chainable(result: TableResult, maybeSingleImpl?: () => Promise<any>) {
  const query: any = {};
  query.select = () => query;
  query.eq = () => query;
  query.in = () => query;
  query.order = () => query;
  query.limit = () => query;
  query.maybeSingle = maybeSingleImpl ?? (() => Promise.resolve(result));
  query.then = (onFulfilled: any, onRejected: any) =>
    Promise.resolve(result).then(onFulfilled, onRejected);
  return query;
}

function mockBalanceTables(config: {
  pollStatuses?: Array<string | null>;
  transactions?: TableResult;
  refunds?: TableResult;
}) {
  let pollIndex = 0;
  jest.spyOn(supabase, "from").mockImplementation((table: string) => {
    if (table === "payment_orders") {
      return chainable({}, () => {
        const status = config.pollStatuses![Math.min(pollIndex, config.pollStatuses!.length - 1)];
        pollIndex += 1;
        return Promise.resolve({
          data: status === null ? null : { id: "po-balance-1", status },
          error: null,
        });
      });
    }
    if (table === "payment_transactions") {
      return chainable(config.transactions ?? { data: [], error: null });
    }
    if (table === "refunds") {
      return chainable(config.refunds ?? { data: [], error: null });
    }
    return chainable({ data: null, error: null });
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

function findPayButton(renderer: ReactTestRenderer.ReactTestRenderer) {
  return renderer.root
    .findAll((node) => typeof node.props?.onPress === "function" && Boolean(node.props?.title))
    .find((node) => String(node.props.title).startsWith("Pay "));
}


function flush() {
  return act(async () => {
    await Promise.resolve();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await Promise.resolve();
  });
}

async function renderPaymentScreen(params: any) {
  mockRouteParams = params;
  let renderer: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = ReactTestRenderer.create(<BookingPaymentScreen />);
  });
  return renderer!;
}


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


describe("pollBalancePaymentConfirmation: order-scoped confirmation", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test("reports verified only when this payment order is paid", async () => {
    mockBalanceTables({ pollStatuses: ["pending", "paid"] });

    const result = await bookingPaymentService.pollBalancePaymentConfirmation(
      "po-balance-1",
      3,
      0
    );

    expect(result.state).toBe("verified");
    expect(result.orderStatus).toBe("paid");
  });

  test("reports unverified, never success, when the window ends on a pending order", async () => {
    mockBalanceTables({ pollStatuses: ["pending"] });

    const result = await bookingPaymentService.pollBalancePaymentConfirmation(
      "po-balance-1",
      2,
      0
    );

    expect(result.state).toBe("unverified");
  });

  test("reports not_applied for a closed order only when no captured charge exists", async () => {
    mockBalanceTables({
      pollStatuses: ["cancelled"],
      transactions: { data: [], error: null },
    });

    const result = await bookingPaymentService.pollBalancePaymentConfirmation(
      "po-balance-1",
      2,
      0
    );

    expect(result.state).toBe("not_applied");
  });

  test("reports refund_pending when a late capture exists and the refund is still queued", async () => {
    mockBalanceTables({
      pollStatuses: ["expired"],
      transactions: { data: [{ id: "tx-1", status: "captured", amount: 755.5 }], error: null },
      refunds: { data: [{ payment_transaction_id: "tx-1", status: "requested" }], error: null },
    });

    const result = await bookingPaymentService.pollBalancePaymentConfirmation(
      "po-balance-1",
      2,
      0
    );

    expect(result.state).toBe("refund_pending");
    expect(result.capturedAmount).toBe(755.5);
    expect(result.refundState).toBe("requested");
  });

  test("reports refunded once every captured charge was refunded", async () => {
    mockBalanceTables({
      pollStatuses: ["cancelled"],
      transactions: { data: [{ id: "tx-1", status: "captured", amount: 755.5 }], error: null },
      refunds: { data: [{ payment_transaction_id: "tx-1", status: "processed" }], error: null },
    });

    const result = await bookingPaymentService.pollBalancePaymentConfirmation(
      "po-balance-1",
      2,
      0
    );

    expect(result.state).toBe("refunded");
  });

  test("reports unverified, not not_applied, when the captured charge cannot be read", async () => {
    mockBalanceTables({
      pollStatuses: ["expired"],
      transactions: { data: null, error: { message: "network unreachable" } },
    });

    const result = await bookingPaymentService.pollBalancePaymentConfirmation(
      "po-balance-1",
      2,
      0
    );

    expect(result.state).toBe("unverified");
  });

  test("reports unverified when a captured charge has a failed refund", async () => {
    mockBalanceTables({
      pollStatuses: ["cancelled"],
      transactions: { data: [{ id: "tx-1", status: "captured", amount: 755.5 }], error: null },
      refunds: { data: [{ payment_transaction_id: "tx-1", status: "failed" }], error: null },
    });

    const result = await bookingPaymentService.pollBalancePaymentConfirmation(
      "po-balance-1",
      2,
      0
    );

    expect(result.state).toBe("unverified");
    expect(result.refundState).toBe("failed");
  });
});

describe("verifyBalancePaymentAttempt: server verdict parsing", () => {
  beforeEach(() => {
    jest.clearAllMocks();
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

  test("sends the booking and payment order to verify-payment-order", async () => {
    mockInvoke.mockResolvedValue({ data: allowedVerdict(), error: null });

    const verdict = await bookingPaymentService.verifyBalancePaymentAttempt({
      bookingId: "bk-1",
      paymentOrderId: "po-balance-1",
    });

    expect(mockInvoke).toHaveBeenCalledWith(
      "verify-payment-order",
      expect.objectContaining({
        body: { booking_id: "bk-1", payment_order_id: "po-balance-1" },
      })
    );
    expect(verdict.decision).toBe("retry_allowed");
    expect(verdict.outcome).toBe("no_payment");
  });

  test("throws instead of defaulting when the verdict is incomplete", async () => {
    mockInvoke.mockResolvedValue({ data: { decision: "retry_allowed" }, error: null });

    await expect(
      bookingPaymentService.verifyBalancePaymentAttempt({ bookingId: "bk-1" })
    ).rejects.toThrow(/incomplete|unknown|explanation/i);
  });

  test("throws instead of defaulting when the outcome is unrecognised", async () => {
    mockInvoke.mockResolvedValue({
      data: allowedVerdict({ outcome: "maybe_paid" }),
      error: null,
    });

    await expect(
      bookingPaymentService.verifyBalancePaymentAttempt({ bookingId: "bk-1" })
    ).rejects.toThrow(/outcome/i);
  });

  test("throws when the Edge Function request fails (no payment is assumed)", async () => {
    mockInvoke.mockResolvedValue({
      data: null,
      error: { message: "Edge Function returned a non-2xx status code", context: { status: 502 } },
    });

    await expect(
      bookingPaymentService.verifyBalancePaymentAttempt({ bookingId: "bk-1" })
    ).rejects.toThrow();
  });

  test("assertBalanceCheckoutAllowed throws the server's neutral block message", async () => {
    mockInvoke.mockResolvedValue({ data: blockedVerdict(), error: null });

    const error = await bookingPaymentService
      .assertBalanceCheckoutAllowed({ bookingId: "bk-1", paymentOrderId: "po-balance-1" })
      .catch((err) => err);

    expect(error).toBeInstanceOf(BalanceCheckoutBlockedError);
    expect(error.reason).toBe("payment_pending");
    expect(error.message).toContain("still processing");
  });

  test("assertBalanceCheckoutAllowed refuses a verdict for a different payment order", async () => {
    mockInvoke.mockResolvedValue({
      data: allowedVerdict({ payment_order_id: "po-other" }),
      error: null,
    });

    await expect(
      bookingPaymentService.assertBalanceCheckoutAllowed({
        bookingId: "bk-1",
        paymentOrderId: "po-balance-1",
      })
    ).rejects.toBeInstanceOf(BalanceCheckoutBlockedError);
  });
});

describe("BookingPaymentScreen: execution boundary", () => {
  let verificationResponse: any;

  beforeEach(async () => {
    jest.clearAllMocks();
    await AsyncStorage.clear();
    mockInvoke.mockReset();
    verificationResponse = { data: allowedVerdict(), error: null };
    mockInvoke.mockImplementation((name: string) => {
      if (name === "verify-payment-order") return Promise.resolve(verificationResponse);
      return Promise.resolve({ data: gatewayOrder, error: null });
    });

    Object.defineProperty(supabase, "functions", {
      value: { invoke: mockInvoke },
      writable: true,
      configurable: true,
    });

    jest.spyOn(supabase.auth, "getSession").mockResolvedValue({
      data: { session: { access_token: "mock-jwt-token" } },
      error: null,
    } as any);

    jest
      .spyOn(bookingPaymentService, "pollBalancePaymentConfirmation")
      .mockResolvedValue({
        state: "unverified",
        orderStatus: "pending",
        capturedAmount: null,
        refundState: null,
      });

    (RazorpayCheckout.open as jest.Mock).mockReset();
    (RazorpayCheckout.open as jest.Mock).mockResolvedValue({
      razorpay_payment_id: "pay_test_razorpay_id",
      razorpay_order_id: "order_balance_1",
      razorpay_signature: "sig_test_razorpay_signature",
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test("never treats a Razorpay network error as proof that no payment occurred", async () => {
    (RazorpayCheckout.open as jest.Mock).mockRejectedValueOnce({
      code: 0,
      description: "Network error",
    });

    const renderer = await renderPaymentScreen(balancePaymentParams);
    await act(async () => {
      findPayButton(renderer)!.props.onPress();
    });
    await flush();

    const text = renderedText(renderer);
    expect(text).toContain("Payment Not Confirmed Yet");
    expect(text).not.toContain("cancelled by the user");
    expect(findPayButton(renderer)).toBeFalsy();
    expect((await balanceCheckoutAttemptStore.read("po-balance-1")).outcome).toBe("attempt");
  });

  test("never treats a cancellation-shaped gateway message as proof that no payment occurred", async () => {
    (RazorpayCheckout.open as jest.Mock).mockRejectedValueOnce({
      code: 2,
      description: "Payment processing cancelled by user",
    });

    const renderer = await renderPaymentScreen(balancePaymentParams);
    await act(async () => {
      findPayButton(renderer)!.props.onPress();
    });
    await flush();

    expect(renderedText(renderer)).toContain("Payment Not Confirmed Yet");
    expect(findPayButton(renderer)).toBeFalsy();
    expect((await balanceCheckoutAttemptStore.read("po-balance-1")).outcome).toBe("attempt");
  });

  test("does not open checkout when the server blocks the retry", async () => {
    verificationResponse = { data: blockedVerdict(), error: null };
    const openCheckout = jest.spyOn(bookingPaymentService, "openRazorpayCheckout");

    const renderer = await renderPaymentScreen(balancePaymentParams);
    await act(async () => {
      findPayButton(renderer)!.props.onPress();
    });
    await flush();

    expect(openCheckout).not.toHaveBeenCalled();
    expect(renderedText(renderer)).toContain("still processing");
    expect(findPayButton(renderer)).toBeFalsy();
  });

  test("fails closed when verification itself fails", async () => {
    verificationResponse = {
      data: null,
      error: { message: "Edge Function returned a non-2xx status code", context: { status: 500 } },
    };
    const openCheckout = jest.spyOn(bookingPaymentService, "openRazorpayCheckout");

    const renderer = await renderPaymentScreen(balancePaymentParams);
    await act(async () => {
      findPayButton(renderer)!.props.onPress();
    });
    await flush();

    expect(openCheckout).not.toHaveBeenCalled();
    expect(renderedText(renderer)).toContain("could not verify whether an earlier balance payment");
    expect(findPayButton(renderer)).toBeFalsy();
  });

  test("direct entry with hand-supplied parameters cannot bypass the guard", async () => {
    // A screen opened directly (fresh params, no Booking Details guard, no local marker) is still
    // gated by the server verdict for exactly that payment order.
    verificationResponse = {
      data: blockedVerdict({ reason: "payment_captured", outcome: "captured" }),
      error: null,
    };
    const openCheckout = jest.spyOn(bookingPaymentService, "openRazorpayCheckout");

    const renderer = await renderPaymentScreen({
      ...balancePaymentParams,
      paymentOrderId: "po-direct",
    });
    await act(async () => {
      findPayButton(renderer)!.props.onPress();
    });
    await flush();

    expect(mockInvoke).toHaveBeenCalledWith(
      "verify-payment-order",
      expect.objectContaining({
        body: { booking_id: "bk-1", payment_order_id: "po-direct" },
      })
    );
    expect(openCheckout).not.toHaveBeenCalled();
    expect(findPayButton(renderer)).toBeFalsy();
  });

  test("a double tap opens checkout only once", async () => {
    const openCheckout = jest.spyOn(bookingPaymentService, "openRazorpayCheckout");

    const renderer = await renderPaymentScreen(balancePaymentParams);
    await act(async () => {
      findPayButton(renderer)!.props.onPress();
      findPayButton(renderer)!.props.onPress();
    });
    await flush();

    expect(openCheckout).toHaveBeenCalledTimes(1);
  });

  test("does not open checkout when the audit marker cannot be persisted", async () => {
    (AsyncStorage.setItem as jest.Mock).mockRejectedValueOnce(new Error("disk full"));
    const openCheckout = jest.spyOn(bookingPaymentService, "openRazorpayCheckout");

    const renderer = await renderPaymentScreen(balancePaymentParams);
    await act(async () => {
      findPayButton(renderer)!.props.onPress();
    });
    await flush();

    expect(openCheckout).not.toHaveBeenCalled();
    expect(renderedText(renderer)).toContain("could not be started safely");
  });

  test("clears the audit marker when the gateway order step fails before checkout", async () => {
    jest
      .spyOn(bookingPaymentService, "createRazorpayOrder")
      .mockRejectedValue(new Error("Payment order is not payable"));

    const renderer = await renderPaymentScreen(balancePaymentParams);
    await act(async () => {
      findPayButton(renderer)!.props.onPress();
    });
    await flush();

    expect((await balanceCheckoutAttemptStore.read("po-balance-1")).outcome).toBe("none");
    expect(findPayButton(renderer)).toBeTruthy();
  });

  test("navigates to success only after this order is reported paid", async () => {
    jest
      .spyOn(bookingPaymentService, "pollBalancePaymentConfirmation")
      .mockResolvedValue({
        state: "verified",
        orderStatus: "paid",
        capturedAmount: null,
        refundState: null,
      });

    const renderer = await renderPaymentScreen(balancePaymentParams);
    await act(async () => {
      findPayButton(renderer)!.props.onPress();
    });
    await flush();

    expect(mockReplace).toHaveBeenCalledWith(
      "BookingSuccess",
      expect.objectContaining({ bookingId: "bk-1", isBalancePayment: true })
    );
    expect((await balanceCheckoutAttemptStore.read("po-balance-1")).outcome).toBe("none");
  });
});

