// src/features/booking/services/balanceCheckoutAttemptStore.ts
import AsyncStorage from "@react-native-async-storage/async-storage";

/**
 * Persistent record that this device opened a balance checkout for a payment order.
 *
 * This marker is **audit evidence only**. It can never establish that a payment did not happen,
 * so it is never allowed to re-enable a Pay action:
 *
 * - A missing marker proves nothing (another device, a reinstall, a write that failed).
 * - `opened` only tells us a sheet was launched; it says nothing about the outcome.
 * - Legacy `released` records written by earlier app versions are read as unresolved attempts,
 *   because "the gateway reported cancellation/decline" was never proof that no money moved
 *   (an SDK error callback can arrive after a payment was already captured).
 *
 * The only thing that may permit another checkout is an authoritative server verdict from the
 * `verify-payment-order` Edge Function, which reads the actual Razorpay order and payments.
 * The marker is kept for diagnostics and so a crash while the sheet is open still leaves a
 * trace that support can use.
 */
export type BalanceCheckoutAttemptState = "opened";

export interface BalanceCheckoutAttempt {
  state: BalanceCheckoutAttemptState;
  attemptedAt: string;
}

export type BalanceCheckoutAttemptRead =
  | { outcome: "none" }
  | { outcome: "attempt"; attempt: BalanceCheckoutAttempt }
  /** The marker exists but could not be read/parsed: treat the attempt as unresolved. */
  | { outcome: "unknown" };

const KEY_PREFIX = "kashiveda.balance_checkout_attempt.";
/** v2 records only ever store `state: "opened"`. */
const RECORD_VERSION = 2;

const keyFor = (paymentOrderId: string) => `${KEY_PREFIX}${paymentOrderId}`;

function parseAttempt(raw: string | null): BalanceCheckoutAttempt | null {
  if (!raw) return null;

  let parsed: any;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Stored balance checkout attempt is not valid JSON.");
  }

  // Any record this store recognises means an attempt exists. A legacy `released` record is
  // deliberately mapped to `opened`: it must not be used to justify another charge.
  if (parsed?.state !== "opened" && parsed?.state !== "released") {
    throw new Error("Stored balance checkout attempt has an unknown state.");
  }

  return {
    state: "opened",
    attemptedAt: typeof parsed.attemptedAt === "string" ? parsed.attemptedAt : "",
  };
}

export const balanceCheckoutAttemptStore = {
  /**
   * Records that a checkout is about to be opened for this payment order.
   *
   * Throws when the marker cannot be persisted: the caller must not open Razorpay in that case,
   * so a crash cannot leave an unreported checkout behind.
   */
  async markOpened(paymentOrderId: string): Promise<void> {
    if (!paymentOrderId) {
      throw new Error("A payment order ID is required to record a checkout attempt.");
    }

    await AsyncStorage.setItem(
      keyFor(paymentOrderId),
      JSON.stringify({
        v: RECORD_VERSION,
        state: "opened",
        attemptedAt: new Date().toISOString(),
      })
    );
  },

  /**
   * Forgets the marker once an authoritative server verdict resolved this order (paid, closed
   * with no capture, or refunded). Never call this on local evidence alone.
   */
  async clear(paymentOrderId: string): Promise<void> {
    if (!paymentOrderId) return;

    try {
      await AsyncStorage.removeItem(keyFor(paymentOrderId));
    } catch {
      // A stale marker can only cost storage now; it no longer gates any payment action.
    }
  },

  async read(paymentOrderId: string): Promise<BalanceCheckoutAttemptRead> {
    if (!paymentOrderId) return { outcome: "none" };

    let raw: string | null;
    try {
      raw = await AsyncStorage.getItem(keyFor(paymentOrderId));
    } catch {
      return { outcome: "unknown" };
    }

    try {
      const attempt = parseAttempt(raw);
      return attempt ? { outcome: "attempt", attempt } : { outcome: "none" };
    } catch {
      return { outcome: "unknown" };
    }
  },
};
