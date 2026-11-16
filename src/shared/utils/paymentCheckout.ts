// src/shared/utils/paymentCheckout.ts
//
// Shared typing for errors returned by the create-razorpay-order Edge Function.
//
// supabase.functions.invoke() resolves with { data: null, error } for any non-2xx response and
// error.message is only "Edge Function returned a non-2xx status code". The actionable part of the
// response lives in the JSON body (error + code) and in error.context.status, so every checkout
// call site must read those instead of surfacing error.message to the customer.

/** Returned with HTTP 409 when the obligation amount changed after this request read it. */
export const PAYMENT_ORDER_AMOUNT_CHANGED_CODE = "payment_order_amount_changed";

/**
 * Returned with HTTP 400 when a booking_advance checkout deadline has passed (or is missing).
 * Enforced server-side, so a device clock can never extend a payment window.
 */
export const PAYMENT_ORDER_EXPIRED_CODE = "payment_order_expired";

/**
 * Client-side label for the other HTTP 409: a concurrent request already claimed the payment
 * order and is still creating the gateway order ("Payment order creation is currently in
 * progress"). That response carries no machine-readable code, so it is derived from the status.
 */
export const PAYMENT_ORDER_IN_PROGRESS_CODE = "payment_order_in_progress";

export class PaymentCheckoutError extends Error {
  readonly code?: string;
  readonly status?: number;

  constructor(message: string, options: { code?: string; status?: number } = {}) {
    super(message);
    this.name = "PaymentCheckoutError";
    this.code = options.code;
    this.status = options.status;
  }
}

interface FunctionErrorBody {
  error?: string;
  code?: string;
}

async function readErrorBody(error: any): Promise<FunctionErrorBody | null> {
  const context = error?.context;
  if (!context) return null;

  try {
    if (typeof context.json === "function") {
      const body = await context.json();
      return body && typeof body === "object" ? (body as FunctionErrorBody) : null;
    }
    if (typeof context.error === "string" || typeof context.code === "string") {
      return context as FunctionErrorBody;
    }
  } catch {
    // Unreadable or already-consumed body: fall back to the transport message.
  }

  return null;
}

/**
 * Converts a supabase.functions.invoke() error into a PaymentCheckoutError that keeps the server
 * message, the machine-readable code and the HTTP status.
 */
export async function toPaymentCheckoutError(
  error: any,
  fallbackMessage: string
): Promise<PaymentCheckoutError> {
  const body = await readErrorBody(error);
  const status: number | undefined =
    typeof error?.context?.status === "number"
      ? error.context.status
      : typeof error?.status === "number"
        ? error.status
        : undefined;

  const serverMessage =
    typeof body?.error === "string" && body.error.trim().length > 0 ? body.error.trim() : null;

  const bodyCode =
    typeof body?.code === "string" && body.code.trim().length > 0 ? body.code.trim() : null;

  // The only 409 without a body code is the in-flight claim ("...currently in progress").
  const code = bodyCode ?? (status === 409 ? PAYMENT_ORDER_IN_PROGRESS_CODE : undefined);

  return new PaymentCheckoutError(serverMessage || error?.message || fallbackMessage, {
    code,
    status,
  });
}

export function isPaymentOrderAmountChanged(error: unknown): boolean {
  return (error as any)?.code === PAYMENT_ORDER_AMOUNT_CHANGED_CODE;
}

export function isPaymentOrderInProgress(error: unknown): boolean {
  return (error as any)?.code === PAYMENT_ORDER_IN_PROGRESS_CODE;
}

export function isPaymentOrderExpired(error: unknown): boolean {
  return (error as any)?.code === PAYMENT_ORDER_EXPIRED_CODE;
}
