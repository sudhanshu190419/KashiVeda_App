// src/features/booking/services/bookingPaymentService.ts
import RazorpayCheckout from "react-native-razorpay";
import { supabase } from "../../../infrastructure/supabase/client.ts";
import { toPaymentCheckoutError } from "../../../shared/utils/paymentCheckout.ts";
import {
  BalanceCheckoutBlockReason,
  BalanceCheckoutOutcome,
  BalanceCheckoutRefundState,
  BalanceCheckoutVerification,
  BalancePaymentOrderResponse,
  Booking,
  BookingStatus,
  PaymentOrderObligation,
  PaymentOrderStatus,
  RazorpayOrderResponse,
} from "../types/booking.types.ts";

export interface RazorpayPaymentResult {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature?: string;
}

/**
 * Outcome of an order-scoped balance-payment confirmation poll.
 * - pending: the order is still open; the bank/webhook has not settled it yet.
 * - verified: the server recorded this exact order as paid (capture committed with the webhook).
 * - not_applied: the order is closed (cancelled/expired/failed) and no captured gateway charge is
 *   recorded for it yet. A late bank confirmation (and its automatic refund) can still arrive, so
 *   this is reported as "no payment recorded", never as proof that nothing was charged.
 * - refund_pending: the order is closed but a captured charge exists that could not be applied;
 *   the backend queues an automatic refund, which is still in the refund lifecycle.
 * - refunded: the order is closed, the charge was captured and the refund has been processed.
 * - unverified: no definitive answer (poll window ended, read failed, or a captured charge exists
 *   whose refund state could not be established). Nothing may be claimed in this state.
 */
export type BalancePaymentConfirmationState =
  | "pending"
  | "verified"
  | "not_applied"
  | "refund_pending"
  | "refunded"
  | "unverified";

/**
 * Refund lifecycle state read for a captured charge on a closed balance order.
 * Mirror of the `refunds.status` values that matter to a customer, or null when no refund row
 * exists yet (the backend reconciliation queues one automatically).
 */
export type BalancePaymentRefundState =
  | "requested"
  | "processing"
  | "processed"
  | "failed"
  | null;

export interface BalancePaymentConfirmation {
  state: BalancePaymentConfirmationState;
  orderStatus: PaymentOrderStatus | null;
  /** Amount captured against this order, only when the gateway really took money. */
  capturedAmount: number | null;
  refundState: BalancePaymentRefundState;
}

/** Order states that can no longer take a new payment. */
const CLOSED_BALANCE_ORDER_STATUSES: PaymentOrderStatus[] = ["cancelled", "expired", "failed"];
/** Transaction states that mean money was actually taken by the gateway. */
const CAPTURED_TRANSACTION_STATUSES = ["captured", "partially_refunded", "refunded"];

/**
 * Raised when the server refuses to let a balance checkout start. The message is safe to show: it
 * never claims that a payment failed, only that the outcome is not established yet.
 */
export class BalanceCheckoutBlockedError extends Error {
  readonly reason: BalanceCheckoutBlockReason | "allowed";

  constructor(reason: BalanceCheckoutBlockReason | "allowed", message: string) {
    super(message);
    this.name = "BalanceCheckoutBlockedError";
    this.reason = reason;
  }
}

const CHECKOUT_OUTCOMES: BalanceCheckoutOutcome[] = [
  "no_payment",
  "pending",
  "authorized",
  "captured",
  "refund_pending",
  "refunded",
  "unknown",
];

const REFUND_STATES: Array<BalanceCheckoutRefundState> = [
  "requested",
  "processing",
  "processed",
  "failed",
  null,
];

/**
 * Rejects any server answer that is not a complete, well-formed verdict.
 *
 * A malformed or partial reconciliation response is treated exactly like a failed one: the caller
 * must not read it as "no payment", so it is thrown instead of being defaulted.
 */
function parseBalanceCheckoutVerification(raw: any): BalanceCheckoutVerification {
  if (!raw || typeof raw !== "object") {
    throw new Error("Payment verification returned an incomplete response.");
  }

  const decision = raw.decision;
  if (decision !== "retry_allowed" && decision !== "blocked") {
    throw new Error("Payment verification returned an unknown decision.");
  }

  if (!CHECKOUT_OUTCOMES.includes(raw.outcome)) {
    throw new Error("Payment verification returned an unknown payment outcome.");
  }

  if (typeof raw.message !== "string" || raw.message.trim().length === 0) {
    throw new Error("Payment verification returned no explanation.");
  }

  const refundState = raw.refund_state ?? null;
  if (!REFUND_STATES.includes(refundState)) {
    throw new Error("Payment verification returned an unknown refund state.");
  }

  const paymentOrderId = raw.payment_order_id ?? null;
  if (paymentOrderId !== null && typeof paymentOrderId !== "string") {
    throw new Error("Payment verification returned a malformed payment order id.");
  }

  const providerOrderId = raw.provider_order_id ?? null;
  if (providerOrderId !== null && typeof providerOrderId !== "string") {
    throw new Error("Payment verification returned a malformed provider order id.");
  }

  const amount = raw.amount == null ? null : Number(raw.amount);
  const capturedAmount = raw.captured_amount == null ? null : Number(raw.captured_amount);

  return {
    decision,
    reason: typeof raw.reason === "string" ? raw.reason : "verification_failed",
    outcome: raw.outcome,
    paymentOrderId,
    amount: amount != null && Number.isFinite(amount) ? amount : null,
    currency: typeof raw.currency === "string" ? raw.currency : null,
    orderStatus: (raw.order_status ?? null) as PaymentOrderStatus | null,
    providerOrderId,
    providerOrderStatus: typeof raw.provider_order_status === "string" ? raw.provider_order_status : null,
    capturedAmount:
      capturedAmount != null && Number.isFinite(capturedAmount) ? capturedAmount : null,
    refundState,
    reuseExistingCheckout: raw.reuse_existing_checkout === true,
    degraded: raw.degraded === true,
    checkedAt: typeof raw.checked_at === "string" ? raw.checked_at : new Date().toISOString(),
    message: raw.message,
  };
}

/**
 * Reads the gateway charge recorded for this order and the refund lifecycle attached to it.
 *
 * A closed payment order says nothing about whether the bank later captured the charge (a late
 * capture is reconciled by the webhook by writing the transaction and queuing a refund), so the
 * transaction rows are the authority here. A read failure is surfaced as "unknown" instead of
 * being interpreted as "no money", because telling a customer nothing was charged is only
 * allowed when the backend data proves it.
 */
async function readCapturedCharge(
  paymentOrderId: string
): Promise<
  | { outcome: "none" }
  | { outcome: "unknown" }
  | { outcome: "captured"; amount: number; refundState: BalancePaymentRefundState }
> {
  const { data: transactions, error: txError } = await supabase
    .from("payment_transactions")
    .select("id, status, amount")
    .eq("payment_order_id", paymentOrderId);

  if (txError) {
    return { outcome: "unknown" };
  }

  const capturedRows = ((transactions as any[]) || []).filter((row) =>
    CAPTURED_TRANSACTION_STATUSES.includes(row?.status)
  );

  if (capturedRows.length === 0) {
    return { outcome: "none" };
  }

  const capturedAmount = capturedRows.reduce((sum, row) => sum + Number(row?.amount ?? 0), 0);
  const transactionIds = capturedRows
    .map((row) => row?.id)
    .filter((id): id is string => typeof id === "string");

  let refundState: BalancePaymentRefundState = null;

  if (transactionIds.length > 0) {
    const { data: refunds, error: refundError } = await supabase
      .from("refunds")
      .select("payment_transaction_id, status")
      .in("payment_transaction_id", transactionIds);

    if (refundError) {
      // Money was taken but the refund state is unreadable: never guess.
      return { outcome: "unknown" };
    }

    const refundRows = (refunds as any[]) || [];
    const hasStatus = (status: string) => refundRows.some((row) => row?.status === status);
    // A refund only counts as complete when every captured charge on this order has a processed
    // refund; one open (or missing) refund keeps the whole order in the refund pipeline.
    const everyCaptureRefunded = transactionIds.every((id) =>
      refundRows.some((row) => row?.payment_transaction_id === id && row?.status === "processed")
    );

    if (hasStatus("failed") || hasStatus("cancelled")) {
      refundState = "failed";
    } else if (hasStatus("processing")) {
      refundState = "processing";
    } else if (hasStatus("requested")) {
      refundState = "requested";
    } else if (everyCaptureRefunded) {
      refundState = "processed";
    }
  }

  return { outcome: "captured", amount: capturedAmount, refundState };
}

export const bookingPaymentService = {
  /**
   * Authoritative RPC to create or reuse a payment order for the remaining booking balance.
   */
  async createBookingBalancePaymentOrder(bookingId: string): Promise<BalancePaymentOrderResponse> {
    if (!bookingId) {
      throw new Error("Booking ID is required to create balance payment order.");
    }

    const { data, error } = await supabase.rpc("create_booking_balance_payment_order", {
      p_booking_id: bookingId,
    });

    if (error) {
      throw new Error(error.message || "Failed to initialize balance payment order.");
    }

    return data as unknown as BalancePaymentOrderResponse;
  },

  /**
   * Invoke the create-razorpay-order Supabase Edge Function.
   * Sends payment_order_id with authenticated Supabase JWT.
   */
  async createRazorpayOrder(paymentOrderId: string): Promise<RazorpayOrderResponse> {
    const {
      data: { session },
    } = await supabase.auth.getSession();

    if (!session || !session.access_token) {
      throw new Error("Authentication session required to create payment order.");
    }

    const { data, error } = await supabase.functions.invoke("create-razorpay-order", {
      body: { payment_order_id: paymentOrderId },
      headers: {
        Authorization: `Bearer ${session.access_token}`,
      },
    });

    if (error) {
      // Keep the server message, HTTP status and machine-readable code (for example
      // payment_order_amount_changed) instead of the generic "non-2xx status code" text.
      throw await toPaymentCheckoutError(error, "Failed to initialize payment gateway order.");
    }

    if (!data || !data.razorpay_order_id) {
      throw new Error(data?.error || "Invalid response from payment gateway service.");
    }

    return data as RazorpayOrderResponse;
  },

  /**
   * Reads the authoritative obligation currently stored on a payment order.
   * Used only to refresh the displayed payable amount after the gateway refused to charge the
   * amount the screen was showing (HTTP 409 payment_order_amount_changed). The customer must still
   * tap Pay again; nothing here creates a gateway order or moves money.
   */
  async fetchPaymentOrderObligation(paymentOrderId: string): Promise<PaymentOrderObligation> {
    if (!paymentOrderId) {
      throw new Error("Payment order ID is required to read the payable amount.");
    }

    const { data, error } = await supabase
      .from("payment_orders")
      .select("id, booking_id, purpose, amount, currency, status")
      .eq("id", paymentOrderId)
      .maybeSingle();

    if (error) {
      throw new Error(error.message || "Could not refresh the payable amount.");
    }

    if (!data) {
      throw new Error("Could not refresh the payable amount: payment order not found.");
    }

    return {
      payment_order_id: data.id,
      booking_id: data.booking_id,
      purpose: data.purpose,
      amount: Number(data.amount),
      currency: data.currency,
      status: data.status,
    };
  },

  /**
   * Bounded polling to verify authoritative webhook confirmation from PostgreSQL.
   * Stops immediately once status transitions to 'confirmed' or a terminal state.
   */
  async pollBookingConfirmation(
    bookingId: string,
    maxAttempts: number = 10,
    intervalMs: number = 2000
  ): Promise<{ confirmed: boolean; status: BookingStatus; booking?: Booking }> {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const { data, error } = await supabase
        .from("bookings")
        .select("id, booking_number, status, advance_amount, total_amount, confirmed_at, scheduled_start_at, scheduled_end_at")
        .eq("id", bookingId)
        .maybeSingle();

      if (!error && data) {
        const booking = data as unknown as Booking;
        if (booking.status === "confirmed") {
          return { confirmed: true, status: "confirmed", booking };
        }
        if (["cancelled", "disputed"].includes(booking.status)) {
          return { confirmed: false, status: booking.status, booking };
        }
      }

      if (attempt < maxAttempts) {
        await new Promise<void>((resolve) => setTimeout(() => resolve(), intervalMs));
      }
    }

    return { confirmed: false, status: "payment_pending" };
  },

  /**
   * Bounded polling of the specific payment order used for a balance payment.
   *
   * A balance payment is charged on a booking that is already `confirmed` (the advance did that),
   * so the booking row cannot prove anything about this attempt: `confirm_booking_payment()`
   * deliberately leaves the booking status untouched for `booking_balance`. The only
   * attempt-scoped signal the customer may read is `payment_orders.status === 'paid'`, which the
   * same transaction sets only after the captured `payment_transactions` row is committed.
   */
  async pollBalancePaymentConfirmation(
    paymentOrderId: string,
    maxAttempts: number = 15,
    intervalMs: number = 2000
  ): Promise<BalancePaymentConfirmation> {
    if (!paymentOrderId) {
      throw new Error("Payment order ID is required to confirm the balance payment.");
    }

    let orderStatus: PaymentOrderStatus | null = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const { data, error } = await supabase
        .from("payment_orders")
        .select("id, status")
        .eq("id", paymentOrderId)
        .maybeSingle();

      if (!error && data) {
        orderStatus = data.status as PaymentOrderStatus;

        if (orderStatus === "paid") {
          return { state: "verified", orderStatus, capturedAmount: null, refundState: null };
        }

        if (CLOSED_BALANCE_ORDER_STATUSES.includes(orderStatus)) {
          let charge = await readCapturedCharge(paymentOrderId);

          // A capture can land just after the order was closed. Give the webhook one more short
          // window before telling the customer that no money was received.
          if (charge.outcome === "none" && attempt < maxAttempts) {
            await new Promise<void>((resolve) =>
              setTimeout(() => resolve(), Math.min(intervalMs, 2000))
            );
            charge = await readCapturedCharge(paymentOrderId);
          }

          if (charge.outcome === "none") {
            // Backend data confirms no captured charge: nothing was taken on this attempt.
            return { state: "not_applied", orderStatus, capturedAmount: null, refundState: null };
          }

          if (charge.outcome === "captured") {
            if (charge.refundState === "processed") {
              return {
                state: "refunded",
                orderStatus,
                capturedAmount: charge.amount,
                refundState: charge.refundState,
              };
            }

            if (charge.refundState !== "failed") {
              // requested / processing / no refund row yet (auto-queued by reconciliation).
              return {
                state: "refund_pending",
                orderStatus,
                capturedAmount: charge.amount,
                refundState: charge.refundState,
              };
            }
          }

          // A capture exists but its refund could not be established (read failure or failed
          // refund). Neither success nor "nothing was charged" may be claimed.
          return {
            state: "unverified",
            orderStatus,
            capturedAmount: charge.outcome === "captured" ? charge.amount : null,
            refundState: charge.outcome === "captured" ? charge.refundState : null,
          };
        }
      }

      if (attempt < maxAttempts) {
        await new Promise<void>((resolve) => setTimeout(() => resolve(), intervalMs));
      }
    }

    // No definitive answer. The caller must present this as unconfirmed, never as success.
    return { state: "unverified", orderStatus, capturedAmount: null, refundState: null };
  },

  /**
   * Asks the `verify-payment-order` Edge Function for an authoritative verdict about earlier
   * balance payment attempts for this booking.
   *
   * The function reads the real Razorpay order and its payment attempts with server-held
   * credentials. A local marker, a missing transaction row or a closed local order are never
   * evidence on their own, so no decision is derived here. Any transport error, non-2xx answer or
   * malformed body is thrown: the customer must not be shown Pay because a check failed.
   */
  async verifyBalancePaymentAttempt(params: {
    bookingId: string;
    paymentOrderId?: string;
  }): Promise<BalanceCheckoutVerification> {
    if (!params?.bookingId) {
      throw new Error("Booking ID is required to verify the balance payment status.");
    }

    const {
      data: { session },
    } = await supabase.auth.getSession();

    if (!session || !session.access_token) {
      throw new Error("Authentication session required to verify the balance payment status.");
    }

    const { data, error } = await supabase.functions.invoke("verify-payment-order", {
      body: {
        booking_id: params.bookingId,
        payment_order_id: params.paymentOrderId ?? null,
      },
      headers: {
        Authorization: `Bearer ${session.access_token}`,
      },
    });

    if (error) {
      throw await toPaymentCheckoutError(
        error,
        "Could not verify the balance payment status right now."
      );
    }

    return parseBalanceCheckoutVerification(data);
  },

  /**
   * Hard gate used immediately before Razorpay is opened for a balance payment.
   *
   * This is the security boundary: the Booking Details card is only a convenience. The call
   * re-verifies server-side, so a stale, missing or hand-supplied navigation parameter cannot
   * bypass it. Anything other than an explicit `retry_allowed` verdict throws, including a
   * verdict for a different payment order than the one being paid.
   */
  async assertBalanceCheckoutAllowed(params: {
    bookingId: string;
    paymentOrderId: string;
  }): Promise<BalanceCheckoutVerification> {
    if (!params?.bookingId || !params?.paymentOrderId) {
      throw new BalanceCheckoutBlockedError(
        "verification_failed",
        "This payment could not be verified safely, so the checkout was not opened. Please reopen your booking and try again."
      );
    }

    const verification = await this.verifyBalancePaymentAttempt({
      bookingId: params.bookingId,
      paymentOrderId: params.paymentOrderId,
    });

    if (verification.decision !== "retry_allowed") {
      throw new BalanceCheckoutBlockedError(
        (verification.reason as BalanceCheckoutBlockReason) || "verification_failed",
        verification.message
      );
    }

    if (
      verification.paymentOrderId !== null &&
      verification.paymentOrderId !== params.paymentOrderId
    ) {
      throw new BalanceCheckoutBlockedError(
        "verification_failed",
        "This checkout does not match the balance payment order on file. Please reopen your booking and try again."
      );
    }

    return verification;
  },

  /**
   * Launches Razorpay checkout interface.
   */
  async openRazorpayCheckout(
    orderData: RazorpayOrderResponse,
    customerInfo: { name?: string; email?: string; phone?: string } = {},
    purpose: "advance" | "balance" = "advance"
  ): Promise<RazorpayPaymentResult> {
    const options = {
      description:
        purpose === "balance"
          ? "Kashi Veda Ritual Booking Balance"
          : "Kashi Veda Ritual Booking Advance",
      image: "https://kashiveda.org/assets/logo.png",
      currency: orderData.currency || "INR",
      key: orderData.key_id,
      amount: orderData.amount,
      order_id: orderData.razorpay_order_id,
      name: "Kashi Veda",
      prefill: {
        name: customerInfo.name || "Devotee",
        email: customerInfo.email || "",
        contact: customerInfo.phone || "",
      },
      theme: { color: "#8B1E0F" },
    };

    try {
      const data = await RazorpayCheckout.open(options);
      if (!data || !data.razorpay_payment_id) {
        throw new Error("Payment gateway did not return a valid payment ID.");
      }
      return {
        razorpay_payment_id: data.razorpay_payment_id,
        razorpay_order_id: data.razorpay_order_id || orderData.razorpay_order_id,
        razorpay_signature: data.razorpay_signature,
      };
    } catch {
      // Every checkout error is ambiguous. Razorpay's error callback can fire after a payment was
      // already captured, its numeric error codes differ per platform (code 0 is NETWORK_ERROR,
      // not "cancelled"), and messages such as "you may have cancelled the payment or there was a
      // delay in response from the UPI app" explicitly admit a pending payment. None of that may be
      // shown as proof that no money moved, so the caller receives a neutral message and must keep
      // the attempt unresolved until the server proves otherwise.
      throw new Error(
        "The payment result could not be confirmed. Please check your booking's balance payment status before trying again."
      );
    }
  },
};
