// __tests__/payment_checkout_409_handling.test.tsx
//
// FRONTEND TESTS WITH MOCKED RESPONSES ONLY.
//
// These tests prove how the app reacts to the create-razorpay-order HTTP 409 contracts. They do
// not talk to Razorpay, Supabase, or a real Edge Function: supabase.functions.invoke and the
// payment_orders read are jest mocks, and react-native-razorpay is the global jest mock from
// jest.setup.js. A passing run here is NOT end-to-end payment verification.
import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import RazorpayCheckout from "react-native-razorpay";
import { supabase } from "../src/infrastructure/supabase/client.ts";
import { BookingPaymentScreen } from "../src/features/booking/screens/BookingPaymentScreen.tsx";
import { bookingPaymentService } from "../src/features/booking/services/bookingPaymentService.ts";
import {
  PaymentCheckoutError,
  isPaymentOrderAmountChanged,
  isPaymentOrderInProgress,
  toPaymentCheckoutError,
} from "../src/shared/utils/paymentCheckout.ts";

const mockReplace = jest.fn();
const mockNavigate = jest.fn();
const mockGoBack = jest.fn();

jest.mock("@react-navigation/native", () => {
  const ReactModule = require("react");
  return {
    NavigationContainer: ({ children }: any) => children,
    useNavigation: () => ({
      navigate: mockNavigate,
      replace: mockReplace,
      goBack: mockGoBack,
    }),
    useRoute: () => ({
      params: {
        bookingId: "bk-123",
        paymentOrderId: "11111111-2222-3333-4444-555555555555",
        bookingNumber: "KV-BK-20261112-A1B2C3",
        advanceAmount: 501,
        pujaName: "Kashi Rudrabhishek",
        panditName: "Acharya Shastri",
        isBalancePayment: true,
      },
    }),
    useFocusEffect: (cb: any) => {
      ReactModule.useEffect(() => cb(), [cb]);
    },
  };
});

jest.mock("react-native-safe-area-context", () => ({
  SafeAreaProvider: ({ children }: any) => children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

const mockInvoke = jest.fn();
const mockOpenCheckout = RazorpayCheckout.open as unknown as jest.Mock;

/** An error shaped like FunctionsHttpError with a readable JSON body. */
function functionHttpError(status: number, body: Record<string, unknown>) {
  return {
    message: "Edge Function returned a non-2xx status code",
    context: {
      status,
      json: async () => body,
    },
  };
}

/** The 409 raised when the stored obligation no longer matches what this request read. */
const amountChangedError = () =>
  functionHttpError(409, {
    error: "Payment order amount changed. Please refresh the amount and try again.",
    code: "payment_order_amount_changed",
  });

/** The other 409: a concurrent request already owns the gateway-order creation. */
const inProgressError = () =>
  functionHttpError(409, { error: "Payment order creation is currently in progress" });

function mockPaymentOrderRead(row: any) {
  jest.spyOn(supabase, "from").mockReturnValue({
    select: () => ({
      eq: () => ({
        maybeSingle: () => Promise.resolve({ data: row, error: null }),
      }),
    }),
  } as any);
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await Promise.resolve();
  });
}

async function renderAndTapPay() {
  let renderer: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = ReactTestRenderer.create(<BookingPaymentScreen />);
  });

  const payButton = renderer!.root
    .findAll((node) => typeof node.props?.onPress === "function" && Boolean(node.props?.title))
    .find((node) => String(node.props.title).startsWith("Pay "));

  expect(payButton).toBeTruthy();

  await act(async () => {
    payButton!.props.onPress();
  });
  await flush();

  return renderer!;
}

function textNodes(renderer: ReactTestRenderer.ReactTestRenderer, value: string) {
  return renderer.root.findAllByProps({ children: value });
}

describe("Razorpay checkout HTTP 409 handling (mocked responses)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockInvoke.mockReset();
    mockOpenCheckout.mockClear();

    Object.defineProperty(supabase, "functions", {
      value: { invoke: mockInvoke },
      writable: true,
      configurable: true,
    });

    jest.spyOn(supabase.auth, "getSession").mockResolvedValue({
      data: { session: { access_token: "mock-jwt-token" } },
      error: null,
    } as any);

    // The server-side retry gate is covered by the balance suite; allow it here so the 409
    // handling itself can be exercised.
    jest
      .spyOn(bookingPaymentService, "assertBalanceCheckoutAllowed")
      .mockResolvedValue({ decision: "retry_allowed" } as any);
    jest
      .spyOn(bookingPaymentService, "pollBookingConfirmation")
      .mockResolvedValue({ confirmed: false, status: "payment_pending" });
    // The route params in this suite describe a balance payment, which is confirmed per order.
    jest
      .spyOn(bookingPaymentService, "pollBalancePaymentConfirmation")
      .mockResolvedValue({
        state: "unverified",
        orderStatus: null,
        capturedAmount: null,
        refundState: null,
      });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("service layer: server code, status and message survive invoke()", () => {
    it("throws PaymentCheckoutError carrying payment_order_amount_changed and HTTP 409", async () => {
      mockInvoke.mockResolvedValue({ data: null, error: amountChangedError() });

      const error = await bookingPaymentService
        .createRazorpayOrder("11111111-2222-3333-4444-555555555555")
        .catch((err) => err);

      expect(error).toBeInstanceOf(PaymentCheckoutError);
      expect(error.code).toBe("payment_order_amount_changed");
      expect(error.status).toBe(409);
      // The actionable server message, not "Edge Function returned a non-2xx status code".
      expect(error.message).toBe(
        "Payment order amount changed. Please refresh the amount and try again."
      );
      expect(isPaymentOrderAmountChanged(error)).toBe(true);
    });

    it("classifies the code-less 409 as an in-flight order creation", async () => {
      mockInvoke.mockResolvedValue({ data: null, error: inProgressError() });

      const error = await bookingPaymentService
        .createRazorpayOrder("11111111-2222-3333-4444-555555555555")
        .catch((err) => err);

      expect(isPaymentOrderInProgress(error)).toBe(true);
      expect(isPaymentOrderAmountChanged(error)).toBe(false);
      expect(error.message).toBe("Payment order creation is currently in progress");
    });

    it("falls back to the transport message when the error body cannot be read", async () => {
      const error = await toPaymentCheckoutError(
        { message: "Edge Function returned a non-2xx status code" },
        "fallback"
      );

      expect(error.message).toBe("Edge Function returned a non-2xx status code");
      expect(error.code).toBeUndefined();
    });
  });

  describe("BookingPaymentScreen: payment_order_amount_changed", () => {
    it("stops checkout, refreshes the payable amount and shows it without charging", async () => {
      mockInvoke.mockResolvedValue({ data: null, error: amountChangedError() });
      mockPaymentOrderRead({
        id: "11111111-2222-3333-4444-555555555555",
        booking_id: "bk-123",
        purpose: "booking_balance",
        amount: "400.00",
        currency: "INR",
        status: "created",
      });

      const renderer = await renderAndTapPay();

      // No Razorpay checkout with the stale 501 figure, and no gateway order was ever created.
      expect(mockOpenCheckout).not.toHaveBeenCalled();
      expect(mockInvoke).toHaveBeenCalledTimes(1);

      // The obsolete amount the screen was opened with is no longer presented as payable.
      expect(textNodes(renderer, "₹501.00").length).toBe(0);
      // The refreshed obligation is displayed, both as the headline figure and explicitly.
      expect(textNodes(renderer, "₹400.00").length).toBeGreaterThan(0);
      expect(
        textNodes(renderer, "Updated payable amount: ₹400.00").length
      ).toBeGreaterThan(0);
      expect(textNodes(renderer, "Payable Amount Changed").length).toBeGreaterThan(0);

      // The button is still there: an explicit tap is the only way forward.
      const payButton = renderer.root
        .findAll((node) => typeof node.props?.onPress === "function" && Boolean(node.props?.title))
        .find((node) => String(node.props.title).startsWith("Pay "));
      expect(payButton).toBeTruthy();
      expect(String(payButton!.props.title)).toContain("₹400.00");
    });

    it("does not retry automatically and only retries when the customer taps again", async () => {
      mockInvoke.mockResolvedValue({ data: null, error: amountChangedError() });
      mockPaymentOrderRead({
        id: "11111111-2222-3333-4444-555555555555",
        booking_id: "bk-123",
        purpose: "booking_balance",
        amount: "400.00",
        currency: "INR",
        status: "created",
      });

      const renderer = await renderAndTapPay();
      expect(mockInvoke).toHaveBeenCalledTimes(1);

      // Give any scheduled retry a chance to fire before asserting none happened.
      await act(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 250));
      });
      expect(mockInvoke).toHaveBeenCalledTimes(1);
      expect(mockOpenCheckout).not.toHaveBeenCalled();

      // A deliberate second tap does call the Edge Function again with the same order id.
      const payButton = renderer.root
        .findAll((node) => typeof node.props?.onPress === "function" && Boolean(node.props?.title))
        .find((node) => String(node.props.title).startsWith("Pay "));
      await act(async () => {
        payButton!.props.onPress();
      });
      await flush();

      expect(mockInvoke).toHaveBeenCalledTimes(2);
      expect(mockInvoke.mock.calls[1][1].body).toEqual({
        payment_order_id: "11111111-2222-3333-4444-555555555555",
      });
      expect(mockOpenCheckout).not.toHaveBeenCalled();
    });

    it("keeps the original amount and asks the customer to reopen when the refresh read fails", async () => {
      mockInvoke.mockResolvedValue({ data: null, error: amountChangedError() });
      jest.spyOn(supabase, "from").mockReturnValue({
        select: () => ({
          eq: () => ({
            maybeSingle: () => Promise.resolve({ data: null, error: null }),
          }),
        }),
      } as any);

      const renderer = await renderAndTapPay();

      expect(mockOpenCheckout).not.toHaveBeenCalled();
      expect(
        textNodes(renderer, "Please reopen this booking to refresh the payable amount.").length
      ).toBeGreaterThan(0);
    });
  });

  describe("BookingPaymentScreen: in-flight order creation (409, no code)", () => {
    it("shows a safe retry message and never opens checkout or retries by itself", async () => {
      mockInvoke.mockResolvedValue({ data: null, error: inProgressError() });

      const renderer = await renderAndTapPay();

      expect(mockOpenCheckout).not.toHaveBeenCalled();
      expect(mockInvoke).toHaveBeenCalledTimes(1);
      expect(textNodes(renderer, "Payment Order Being Prepared").length).toBeGreaterThan(0);
      expect(
        textNodes(renderer, "Payment order creation is currently in progress").length
      ).toBeGreaterThan(0);
      expect(
        textNodes(renderer, "Please wait a moment, then tap Pay again.").length
      ).toBeGreaterThan(0);

      await act(async () => {
        await new Promise<void>((resolve) => setTimeout(resolve, 250));
      });
      expect(mockInvoke).toHaveBeenCalledTimes(1);
    });
  });

  describe("successful checkout is unchanged", () => {
    it("opens Razorpay exactly once with the server amount and keeps the original figure", async () => {
      mockInvoke.mockResolvedValue({
        data: {
          success: true,
          razorpay_order_id: "order_rzp_live_shape",
          amount: 50100,
          currency: "INR",
          key_id: "rzp_test_key",
        },
        error: null,
      });

      const renderer = await renderAndTapPay();
      await flush();

      expect(mockInvoke).toHaveBeenCalledTimes(1);
      expect(mockOpenCheckout).toHaveBeenCalledTimes(1);
      expect(mockOpenCheckout.mock.calls[0][0]).toMatchObject({
        amount: 50100,
        order_id: "order_rzp_live_shape",
        key: "rzp_test_key",
      });
      expect(textNodes(renderer, "₹501.00").length).toBeGreaterThan(0);
      expect(textNodes(renderer, "Payable Amount Changed").length).toBe(0);
    });
  });
});
