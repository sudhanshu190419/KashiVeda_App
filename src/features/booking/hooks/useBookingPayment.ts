// src/features/booking/hooks/useBookingPayment.ts
import { useCallback, useRef, useState } from "react";
import {
  BalanceCheckoutBlockedError,
  BalancePaymentConfirmation,
  bookingPaymentService,
} from "../services/bookingPaymentService.ts";
import { balanceCheckoutAttemptStore } from "../services/balanceCheckoutAttemptStore.ts";
import {
  isPaymentOrderAmountChanged,
  isPaymentOrderExpired,
  isPaymentOrderInProgress,
} from "../../../shared/utils/paymentCheckout.ts";
import { Booking, RazorpayOrderResponse } from "../types/booking.types.ts";

export type PaymentFlowStatus =
  | "idle"
  | "creating_order"
  | "ready_for_payment"
  | "processing_payment"
  | "polling_confirmation"
  | "confirmed"
  /** Checkout finished but the server has not confirmed this attempt. Never shown as success. */
  | "confirmation_unverified"
  /** This balance order closed but a captured charge exists that could not be applied. */
  | "refund_pending"
  /** This balance order closed, the charge was captured and the refund has been processed. */
  | "refunded"
  | "failed";

export interface UseBookingPaymentProps {
  bookingId: string;
  paymentOrderId: string;
  bookingNumber?: string;
  advanceAmount?: number;
  /** Balance payments are confirmed per payment order, not per booking status. */
  isBalancePayment?: boolean;
  /**
   * The customer arrived from a previous unconfirmed balance attempt. The screen starts in the
   * unconfirmed state so no second Pay action is offered until the outcome is known.
   */
  awaitingConfirmation?: boolean;
}

export const useBookingPayment = ({
  bookingId,
  paymentOrderId,
  isBalancePayment = false,
  awaitingConfirmation = false,
}: UseBookingPaymentProps) => {
  const [status, setStatus] = useState<PaymentFlowStatus>(
    awaitingConfirmation ? "confirmation_unverified" : "idle"
  );
  const [error, setError] = useState<string | null>(null);
  const [orderData, setOrderData] = useState<RazorpayOrderResponse | null>(null);
  const [confirmedBooking, setConfirmedBooking] = useState<Booking | null>(null);

  // Set when the gateway refused to charge the amount this screen was showing. The updated
  // obligation is read back from the database so the customer can review it, but nothing is
  // charged until the customer explicitly taps Pay again.
  const [amountChanged, setAmountChanged] = useState<boolean>(false);
  const [payableAmount, setPayableAmount] = useState<number | null>(null);
  // Set when another request is already creating the gateway order for this payment order.
  const [inProgress, setInProgress] = useState<boolean>(false);
  // Set when the server refuses this advance checkout because its deadline has passed. Retrying
  // is pointless in that case, so the screen offers no Pay action.
  const [expired, setExpired] = useState<boolean>(false);
  // Set when this balance order can no longer take money, so Pay is never offered again on it.
  // The customer returns to the booking to retry after the outcome is resolved.
  const [notApplied, setNotApplied] = useState<boolean>(false);
  // Amount the gateway captured against a closed balance order (shown only with refund copy).
  const [capturedAmount, setCapturedAmount] = useState<number | null>(null);

  // Guards against a double tap (or any programmatic re-entry) while an attempt is in flight.
  // There is deliberately no automatic retry anywhere in this flow.
  const attemptInFlight = useRef<boolean>(false);

  /**
   * Maps an order-scoped balance confirmation onto screen state.
   * "No payment recorded" is only reported for a closed order whose backend data shows no captured
   * charge, and even then the copy stays neutral (a late confirmation is still possible). A
   * captured charge on a closed order is reported as a refund in progress, never as a failed
   * payment the customer should retry blindly.
   */
  const applyBalanceConfirmation = useCallback((confirmation: BalancePaymentConfirmation) => {
    setCapturedAmount(confirmation.capturedAmount);

    if (confirmation.state !== "unverified") {
      // This order is resolved (paid, closed or refunded): the local attempt marker is no longer
      // needed to stop a second checkout.
      void balanceCheckoutAttemptStore.clear(paymentOrderId);
    }

    switch (confirmation.state) {
      case "verified":
        setStatus("confirmed");
        return;
      case "not_applied":
        // Neutral on purpose: a late bank confirmation can still arrive for a closed order, so this
        // must not read as proof that the customer's money was never taken.
        setError(
          "This balance payment order can no longer be paid. No payment is recorded for it yet, but a late bank confirmation is still possible, so please check your booking before paying again."
        );
        setNotApplied(true);
        setStatus("failed");
        return;
      case "refund_pending":
        // Money was captured but could not be applied: no Pay, no success, just the refund status.
        setNotApplied(true);
        setStatus("refund_pending");
        return;
      case "refunded":
        setNotApplied(true);
        setStatus("refunded");
        return;
      default:
        // Still pending or not verifiable: never navigate to success and never claim failure.
        setStatus("confirmation_unverified");
    }
  }, [paymentOrderId]);

  const startPayment = useCallback(
    async (customerInfo: { name?: string; email?: string; phone?: string } = {}) => {
      if (attemptInFlight.current) {
        return;
      }

      attemptInFlight.current = true;
      setStatus("creating_order");
      setError(null);
      setAmountChanged(false);
      setInProgress(false);
      setExpired(false);
      setNotApplied(false);
      setCapturedAmount(null);

      // SECURITY BOUNDARY: every balance checkout is re-verified server-side immediately before
      // Razorpay can open. Route parameters, the Booking Details card and local markers are not
      // trusted, so a stale or hand-supplied payment_order_id still cannot bypass the guard.
      if (isBalancePayment) {
        try {
          await bookingPaymentService.assertBalanceCheckoutAllowed({
            bookingId,
            paymentOrderId,
          });
        } catch (guardErr: any) {
          setError(
            guardErr instanceof BalanceCheckoutBlockedError
              ? guardErr.message
              : "We could not verify whether an earlier balance payment is still pending, so the checkout was not opened. Please refresh the payment status and try again."
          );
          // Fail closed: the outcome of the earlier attempt is not established, so this screen must
          // not offer Pay again until the server resolves it.
          setStatus("confirmation_unverified");
          attemptInFlight.current = false;
          return;
        }

        // Audit marker written before the sheet opens. It is evidence for support, never a reason
        // to allow or refuse a payment. If it cannot be written, no checkout is opened.
        try {
          await balanceCheckoutAttemptStore.markOpened(paymentOrderId);
        } catch {
          setError(
            "This payment could not be started safely, so the checkout was not opened. Please check your connection and try again."
          );
          setStatus("failed");
          attemptInFlight.current = false;
          return;
        }
      }

      // Whether Razorpay was actually asked to collect money. A failure after this point may still
      // have moved funds even though the SDK reported an error.
      let checkoutOpened = false;

      try {
        // 1. Create Razorpay order via Edge Function
        const rzpOrder = await bookingPaymentService.createRazorpayOrder(paymentOrderId);
        setOrderData(rzpOrder);
        setStatus("ready_for_payment");

        // 2. Open Razorpay Checkout SDK
        setStatus("processing_payment");
        checkoutOpened = true;
        await bookingPaymentService.openRazorpayCheckout(
          rzpOrder,
          customerInfo,
          isBalancePayment ? "balance" : "advance"
        );

        // 3. Poll PostgreSQL for authoritative webhook confirmation.
        // The checkout resolving only means "submitted"; it is never treated as paid.
        setStatus("polling_confirmation");

        if (isBalancePayment) {
          // The booking is already `confirmed` from the advance, so it cannot prove this attempt.
          // Only this payment order reaching `paid` (set together with the captured transaction)
          // confirms the balance payment.
          applyBalanceConfirmation(
            await bookingPaymentService.pollBalancePaymentConfirmation(paymentOrderId)
          );
        } else {
          const pollResult = await bookingPaymentService.pollBookingConfirmation(bookingId);

          if (pollResult.confirmed && pollResult.booking) {
            setConfirmedBooking(pollResult.booking);
            setStatus("confirmed");
          } else {
            // Webhook might still be in-flight; show an explicit unconfirmed state rather than
            // claiming success or spinning forever.
            setStatus("confirmation_unverified");
          }
        }
      } catch (err: any) {
        // Checkout is never opened for an error thrown by the gateway-order step: the throw
        // happens before openRazorpayCheckout() below, so a stale amount can never be charged.
        const msg = err?.message || "Payment could not be completed. Please try again.";
        setError(msg);

        if (isBalancePayment) {
          if (!checkoutOpened) {
            // No gateway sheet was opened (the payment-order/gateway-order step failed), so nothing
            // can have been charged: drop the audit marker and let the normal 409/expired/retry
            // handling below run unchanged.
            void balanceCheckoutAttemptStore.clear(paymentOrderId);
          } else {
            // Razorpay was opened and then errored. That is ambiguous by definition: an SDK error
            // can arrive after the bank accepted the payment. Money may have moved, so Pay stays
            // hidden and the attempt stays unresolved until the server verifies the provider order.
            setStatus("confirmation_unverified");
            return;
          }
        }

        setStatus("failed");

        if (isPaymentOrderAmountChanged(err)) {
          // Stop this attempt. Refresh the obligation that is actually stored now and show it.
          // The customer has to tap Pay again; the updated amount is never charged implicitly.
          setAmountChanged(true);
          try {
            const obligation = await bookingPaymentService.fetchPaymentOrderObligation(
              paymentOrderId
            );
            setPayableAmount(obligation.amount);
          } catch {
            // Keep the server's explanation; the screen simply shows no refreshed figure.
            setPayableAmount(null);
          }
        } else if (isPaymentOrderInProgress(err)) {
          setInProgress(true);
        } else if (isPaymentOrderExpired(err)) {
          setExpired(true);
        }
      } finally {
        attemptInFlight.current = false;
      }
    },
    [applyBalanceConfirmation, bookingId, isBalancePayment, paymentOrderId]
  );

  const checkConfirmationManually = useCallback(async () => {
    setStatus("polling_confirmation");
    try {
      if (isBalancePayment) {
        applyBalanceConfirmation(
          await bookingPaymentService.pollBalancePaymentConfirmation(paymentOrderId, 5, 1500)
        );
        return;
      }

      const pollResult = await bookingPaymentService.pollBookingConfirmation(bookingId, 5, 1500);
      if (pollResult.confirmed && pollResult.booking) {
        setConfirmedBooking(pollResult.booking);
        setStatus("confirmed");
      } else {
        setStatus("confirmation_unverified");
      }
    } catch (err: any) {
      setError(err?.message || "Error checking confirmation.");
      // For a balance payment an unreadable status must not re-offer Pay: an earlier attempt may
      // still settle. Keep the explicit unconfirmed state instead.
      setStatus(isBalancePayment ? "confirmation_unverified" : "failed");
    }
  }, [applyBalanceConfirmation, bookingId, isBalancePayment, paymentOrderId]);

  return {
    status,
    error,
    orderData,
    confirmedBooking,
    amountChanged,
    payableAmount,
    inProgress,
    expired,
    notApplied,
    capturedAmount,
    startPayment,
    checkConfirmationManually,
  };
};
