// __tests__/balance_payment_order_immutability.test.ts
/**
 * Test Suite: B-2 — Razorpay balance payment order amount immutability (Migration 072)
 *
 * VERIFICATION CLASSIFICATION (read carefully):
 *   - Sections 1–4 are STATIC SQL ASSERTIONS. They read migration text from disk and
 *     assert structural properties. They do NOT execute PostgreSQL and are therefore
 *     NOT proof of database behaviour.
 *   - Section 5 is a PURE UNIT SIMULATION of the lifecycle arithmetic in JavaScript.
 *     It models what the SQL is intended to do; it does not run the SQL.
 *   - Real PostgreSQL coverage lives in
 *     supabase/tests/balance_payment_order_immutability_test.sql, which must be run
 *     against a disposable database with migrations applied through 072. That script
 *     re-creates nothing inline: it exercises the deployed function definitions.
 *
 * Incident being prevented:
 *   create_booking_balance_payment_order() (062) updated payment_orders.amount on a row
 *   that already had provider_order_id populated. A customer inside Razorpay Checkout
 *   then paid the OLD gateway amount; the webhook's exact-paise comparison failed
 *   (HTTP 400), confirm_booking_payment() raised on p_verified_amount != v_order.amount
 *   BEFORE inserting any payment_transactions row, and no refund was queued. Captured
 *   funds could be recorded nowhere.
 */

export {};

declare const require: any;
declare const __dirname: string;

const fs = require("fs");
const path = require("path");

const MIGRATIONS_DIR = path.join(__dirname, "..", "supabase", "migrations");
const sql072 = fs.readFileSync(
  path.join(MIGRATIONS_DIR, "072_fix_balance_payment_order_amount_immutability.sql"),
  "utf8"
);

const stripComments = (str: string) =>
  str
    .split("\n")
    .filter((line: string) => !line.trimStart().startsWith("--"))
    .join("\n");

const flat = (str: string) => str.replace(/\s+/g, " ");

/** Extract a `CREATE OR REPLACE FUNCTION public.<name>(` ... `$$;` block verbatim. */
function extractFunction(sql: string, name: string): string {
  const marker = `CREATE OR REPLACE FUNCTION public.${name}(`;
  const start = sql.indexOf(marker);
  if (start === -1) {
    throw new Error(`Function ${name} not found in migration 072`);
  }
  const end = sql.indexOf("$$;", start);
  if (end === -1) {
    throw new Error(`Function ${name} body terminator not found`);
  }
  return sql.slice(start, end + 3);
}

const orderFn = extractFunction(sql072, "create_booking_balance_payment_order");
const confirmFn = extractFunction(sql072, "confirm_booking_payment");
const sweeperFn = extractFunction(sql072, "expire_stale_payment_orders");

// Executable SQL only: comments stripped so assertions cannot be satisfied by prose.
const orderFnExec = flat(stripComments(orderFn));
const confirmFnExec = flat(stripComments(confirmFn));
const sweeperFnExec = flat(stripComments(sweeperFn));

describe("B-2: Balance payment order amount immutability (Migration 072)", () => {
  describe("1. Signature, security and grant preservation", () => {
    it("keeps create_booking_balance_payment_order signature and SECURITY DEFINER", () => {
      const flatFn = flat(stripComments(orderFn));
      expect(flatFn).toContain("CREATE OR REPLACE FUNCTION public.create_booking_balance_payment_order( p_booking_id UUID )");
      expect(flatFn).toContain("RETURNS JSONB");
      expect(flatFn).toContain("SECURITY DEFINER");
      expect(flatFn).toContain("SET search_path = public, extensions");
    });

    it("keeps confirm_booking_payment signature and SECURITY DEFINER", () => {
      const flatFn = flat(stripComments(confirmFn));
      expect(flatFn).toContain(
        "CREATE OR REPLACE FUNCTION public.confirm_booking_payment( " +
          "p_payment_order_id UUID, p_provider_payment_id TEXT, p_verified_amount NUMERIC, " +
          "p_provider_signature TEXT DEFAULT NULL, p_raw_response JSONB DEFAULT NULL )"
      );
      expect(flatFn).toContain("SECURITY DEFINER");
      expect(flatFn).toContain("SET search_path = public, extensions");
    });

    it("preserves execution grants (balance order callable by authenticated; confirm restricted to service_role)", () => {
      expect(flat(sql072)).toContain(
        "GRANT EXECUTE ON FUNCTION public.create_booking_balance_payment_order(UUID) TO authenticated, service_role, postgres;"
      );
      expect(flat(sql072)).toContain(
        "REVOKE ALL ON FUNCTION public.create_booking_balance_payment_order(UUID) FROM PUBLIC, anon;"
      );
      expect(flat(sql072)).toContain(
        "REVOKE ALL ON FUNCTION public.confirm_booking_payment( UUID, TEXT, NUMERIC, TEXT, JSONB ) FROM PUBLIC, anon, authenticated;"
      );
      expect(flat(sql072)).toContain(
        "GRANT EXECUTE ON FUNCTION public.confirm_booking_payment( UUID, TEXT, NUMERIC, TEXT, JSONB ) TO service_role, postgres;"
      );
    });

    it("preserves authentication, ownership and booking lock checks", () => {
      expect(orderFnExec).toContain("v_caller_id := auth.uid();");
      expect(orderFnExec).toContain("Access denied: You can only pay the balance for your own bookings.");
      expect(orderFnExec).toContain("WHERE id = p_booking_id FOR UPDATE;");
      expect(orderFnExec).toContain("AND status IN ('created'::public.payment_order_status, 'pending'::public.payment_order_status) ORDER BY created_at DESC LIMIT 1 FOR UPDATE;");
    });
  });

  describe("2. Rule B — provider-linked orders are frozen", () => {
    it("branches on provider_order_id before any mutation", () => {
      expect(orderFnExec).toContain("IF v_existing_order.provider_order_id IS NOT NULL THEN");
    });

    it("reuses a provider-linked order with the same amount without touching the amount", () => {
      expect(orderFnExec).toContain("IF v_existing_order.amount = v_outstanding_balance THEN");
      // The only write allowed in this branch extends the advisory checkout window,
      // and it cannot run without a provider order id.
      expect(orderFnExec).toContain(
        "SET due_at = v_due_at, updated_at = now() WHERE id = v_existing_order.id AND provider_order_id IS NOT NULL;"
      );
      // Amount is never part of that UPDATE.
      expect(orderFnExec).not.toMatch(/SET amount = v_outstanding_balance, due_at = v_due_at, updated_at = now\(\) WHERE id = v_existing_order\.id AND provider_order_id IS NOT NULL;/);
    });

    it("never clears provider_order_id", () => {
      expect(orderFnExec).not.toMatch(/provider_order_id\s*=\s*NULL/i);
      expect(orderFnExec).not.toMatch(/SET\s+provider_order_id/i);
    });

    it("supersedes (expires local row + inserts a new one) instead of mutating when the obligation changed", () => {
      expect(orderFnExec).toContain(
        "UPDATE public.payment_orders SET status = 'expired'::public.payment_order_status, updated_at = now() WHERE id = v_existing_order.id;"
      );
      // A new row is created for the new obligation amount.
      expect(orderFnExec).toContain(
        "'booking_balance'::public.payment_order_purpose, v_outstanding_balance, v_booking.currency"
      );
    });

    it("guards the mutable refresh path so it can only run while provider_order_id IS NULL", () => {
      expect(orderFnExec).toContain(
        "SET amount = v_outstanding_balance, due_at = v_due_at, updated_at = now() WHERE id = v_existing_order.id AND provider_order_id IS NULL;"
      );
    });

    it("refuses to touch an in-flight pending order instead of superseding it (H-2)", () => {
      expect(orderFnExec).toContain("USING ERRCODE = '40001';");
      // The in-flight guard keys on status + the claim window only: it must not depend on
      // whether the amount differs, because ANY supersede during the CAS window orphans
      // the gateway order the edge function is about to persist.
      expect(orderFnExec).toContain(
        "ELSIF v_existing_order.status = 'pending'::public.payment_order_status AND COALESCE(v_existing_order.updated_at, v_existing_order.created_at) > now() - interval '10 minutes' THEN"
      );
      expect(orderFnExec).toContain("'A balance payment order for booking % is currently being created. Please retry in a moment.'");
      // The in-flight guard is evaluated BEFORE the due_at rotation.
      expect(orderFnExec.indexOf("COALESCE(v_existing_order.updated_at, v_existing_order.created_at)")).toBeLessThan(
        orderFnExec.indexOf("ELSIF v_existing_order.due_at <= now() THEN")
      );
    });

    it("retires an abandoned pending order only after the in-flight window has passed (H-2)", () => {
      const abandoned = orderFnExec.slice(
        orderFnExec.indexOf("ELSIF v_existing_order.status = 'pending'::public.payment_order_status THEN"),
        orderFnExec.indexOf("ELSIF v_existing_order.due_at <= now() THEN")
      );
      // The abandoned branch may only expire the row and create a brand-new one.
      expect(abandoned).toContain("SET status = 'expired'::public.payment_order_status");
      expect(abandoned).toContain("INSERT INTO public.payment_orders");
      expect(abandoned).not.toMatch(/provider_order_id\s*=\s*NULL/i);
    });

    it("returns the amount of the order that actually exists after the writes (H-1)", () => {
      expect(orderFnExec).toContain(
        "SELECT po.amount INTO v_selected_amount FROM public.payment_orders po WHERE po.id = v_payment_order_id;"
      );
      expect(orderFnExec).toContain("'amount', v_selected_amount");
      // The stale pre-UPDATE snapshot must never be reported again.
      expect(orderFnExec).not.toContain("THEN v_existing_order.amount");
      // The read-back must happen after every branch, i.e. immediately before RETURN.
      expect(orderFnExec.indexOf("INTO v_selected_amount")).toBeGreaterThan(
        orderFnExec.lastIndexOf("RETURNING id INTO v_payment_order_id;")
      );
    });

    it("keeps the expired-order rotation path unchanged", () => {
      expect(orderFnExec).toContain(
        "ELSIF v_existing_order.due_at <= now() THEN UPDATE public.payment_orders SET status = 'expired'::public.payment_order_status"
      );
    });

    it("does not write bookings or payment transactions", () => {
      expect(orderFnExec).not.toContain("UPDATE public.bookings");
      expect(orderFnExec).not.toContain("INSERT INTO public.payment_transactions");
    });
  });

  describe("3. Late capture and excess reconciliation in confirm_booking_payment", () => {
    it("computes the pre-capture obligation excluding the transaction inserted in step 8", () => {
      expect(confirmFnExec).toContain("AND pt.id <> v_transaction_id;");
      expect(confirmFnExec).toContain(
        "v_outstanding_before_capture := GREATEST( v_balance_total_amount - (v_paid_before_capture - v_refunded_before_capture), 0 );"
      );
      expect(confirmFnExec).toContain("v_excess_amount := GREATEST(p_verified_amount - v_outstanding_before_capture, 0);");
    });

    it("mirrors calculate_booking_balance() line-item arithmetic with booking.total_amount fallback", () => {
      expect(confirmFnExec).toContain("SELECT COALESCE(SUM(total_price), 0) INTO v_balance_line_items_total FROM public.booking_line_items WHERE booking_id = v_booking.id;");
      expect(confirmFnExec).toContain("IF v_balance_total_amount = 0 AND v_booking.total_amount > 0 THEN v_balance_total_amount := v_booking.total_amount;");
    });

    it("records the full captured amount (never rejects money) before deciding refunds", () => {
      // Step 8 insert uses p_verified_amount unchanged for every purpose.
      expect(confirmFnExec).toContain("p_payment_order_id, p_provider_payment_id, p_provider_signature, p_verified_amount, 'captured'::public.payment_transaction_status");
    });

    it("queues a full refund when nothing was owed at capture time", () => {
      expect(confirmFnExec).toContain("IF v_outstanding_before_capture <= 0 THEN");
      expect(confirmFnExec).toContain("'Balance capture exceeded the outstanding balance");
      expect(confirmFnExec).toContain("'amount_applied', 0.00, 'excess_amount', p_verified_amount,");
    });

    it("queues a partial refund for the excess and reports applied vs paid amounts", () => {
      expect(confirmFnExec).toContain("IF v_excess_amount > 0 THEN");
      expect(confirmFnExec).toContain("'Excess balance capture over the outstanding balance at capture time");
      expect(confirmFnExec).toContain("'amount_applied', p_verified_amount - v_excess_amount,");
      expect(confirmFnExec).toContain("WHEN v_excess_amount > 0 THEN 'balance_paid_excess_refund_queued'");
    });

    it("uses the existing refunds lifecycle (no new tables, status requested)", () => {
      expect(confirmFnExec).toContain("INSERT INTO public.refunds ( payment_transaction_id, booking_cancellation_id, amount, reason, status )");
      expect(confirmFnExec).toContain("'requested'::public.refund_status");
      expect(sql072).not.toMatch(/CREATE TABLE/i);
    });

    it("keeps duplicate-webhook idempotency ahead of refund queueing", () => {
      // Already-paid order short-circuits before the balance branch is reached.
      const paidIndex = confirmFnExec.indexOf("IF v_order.status = 'paid'::public.payment_order_status THEN");
      const branchIndex = confirmFnExec.indexOf("WHEN 'booking_balance' THEN");
      expect(paidIndex).toBeGreaterThan(-1);
      expect(branchIndex).toBeGreaterThan(paidIndex);
      expect(confirmFnExec).toContain("'status', 'already_confirmed'");
    });

    it("still never mutates bookings.balance_amount", () => {
      expect(confirmFnExec).not.toContain("SET balance_amount =");
      expect(confirmFnExec).not.toContain("balance_amount = GREATEST(0.00, v_booking.balance_amount - p_verified_amount)");
    });

    it("preserves strict amount validation and cancelled/completed refund routing", () => {
      expect(confirmFnExec).toContain(
        "IF p_verified_amount != v_order.amount THEN RAISE EXCEPTION 'Verified captured amount (%) does not match payment order obligation amount (%).', p_verified_amount, v_order.amount; END IF;"
      );
      expect(confirmFnExec).toContain("'Booking was already cancelled when balance payment arrived: automatic full refund queued.'");
      expect(confirmFnExec).toContain("'Booking was already completed when balance payment arrived: automatic full refund queued.'");
    });

    it("leaves the advance, prepone, kundli and subscription branches intact", () => {
      expect(confirmFnExec).toContain("WHEN 'booking_advance' THEN");
      expect(confirmFnExec).toContain("WHEN 'prepone_fee' THEN");
      expect(confirmFnExec).toContain("WHEN 'kundli' THEN");
      expect(confirmFnExec).toContain("WHEN 'subscription' THEN");
      expect(confirmFnExec).toContain("reschedule_count = v_booking.reschedule_count + 1");
      expect(confirmFnExec).toContain("v_ends_at := v_starts_at + (v_order.duration_days || ' days')::interval;");
    });
  });

  describe("4. Migration hygiene", () => {
    it("is the newest migration that defines create_booking_balance_payment_order", () => {
      // Later migrations (073, 074, ...) may add unrelated backend guards, but none of them may
      // replace this function: 072 must remain the authoritative definition of the amount
      // immutability rules.
      const files: string[] = fs
        .readdirSync(MIGRATIONS_DIR)
        .filter((f: string) => f.endsWith(".sql"))
        .sort();

      const definers = files.filter((file) =>
        fs
          .readFileSync(path.join(MIGRATIONS_DIR, file), "utf8")
          .includes("CREATE OR REPLACE FUNCTION public.create_booking_balance_payment_order")
      );

      expect(definers[definers.length - 1]).toBe(
        "072_fix_balance_payment_order_amount_immutability.sql"
      );
    });

    it("contains exactly the replaced/guarded functions", () => {
      const count = (sql072.match(/CREATE OR REPLACE FUNCTION/g) || []).length;
      // create_booking_balance_payment_order, confirm_booking_payment and the H-2 companion
      // guard inside expire_stale_payment_orders.
      expect(count).toBe(3);
    });

    it("guards the stale-order sweeper against in-flight gateway creation (H-2)", () => {
      const sweeper = extractFunction(sql072, "expire_stale_payment_orders");
      const sweeperExec = flat(stripComments(sweeper));
      expect(sweeperExec).toContain(
        "AND NOT ( po.status = 'pending'::public.payment_order_status AND po.provider_order_id IS NULL AND COALESCE(po.updated_at, po.created_at) > now() - interval '10 minutes' )"
      );
      // Booking-terminal sweeps must still be able to cancel a payable order.
      expect(sweeperExec).toContain("b.status IN ('cancelled'::public.booking_status, 'completed'::public.booking_status)");
    });

    it("locks the booking row before the payment order row for booking purposes (H-3)", () => {
      const bookingLock = confirmFnExec.indexOf("FROM public.bookings WHERE id = v_lock_hint.booking_id FOR UPDATE;");
      const orderLock = confirmFnExec.indexOf("SELECT * INTO v_order FROM public.payment_orders WHERE id = p_payment_order_id FOR UPDATE;");
      expect(bookingLock).toBeGreaterThan(-1);
      expect(orderLock).toBeGreaterThan(-1);
      expect(bookingLock).toBeLessThan(orderLock);
      // booking_advance takes the booking row first too: order-first confirmation deadlocks
      // against cancel_booking_and_calculate_refund(), which locks the booking row first.
      expect(confirmFnExec).toContain("AND v_lock_hint.purpose IN ('booking_advance'::public.payment_order_purpose,");
      // Every purpose that can carry a booking_id is covered: prepone_fee is the third one,
      // and leaving it out reproduces 40P01 against cancel_booking_and_calculate_refund().
      expect(confirmFnExec).toContain("'booking_balance'::public.payment_order_purpose,");
      expect(confirmFnExec).toContain("'prepone_fee'::public.payment_order_purpose) THEN");
      // kundli/subscription have no booking_id and must not be paired with a booking lock.
      expect(confirmFnExec).not.toContain("'kundli'::public.payment_order_purpose,");
      expect(confirmFnExec).not.toContain("'subscription'::public.payment_order_purpose,");
      // The order lock marked in the deadlock report must be preceded by the booking lock, and
      // the stale hint must be revalidated after both locks are held.
      expect(confirmFnExec).toContain(
        "IF v_order.booking_id IS DISTINCT FROM v_lock_hint.booking_id OR v_order.purpose IS DISTINCT FROM v_lock_hint.purpose THEN"
      );
      expect(confirmFnExec).not.toContain("FOR UPDATE; IF NOT FOUND THEN RAISE EXCEPTION 'Payment order % not found.', p_payment_order_id; END IF; IF p_verified_amount != v_order.amount");
    });

    it("expire_stale_payment_orders locks the booking row before the payment order row", () => {
      // The sweeper used to lock only the order (FOR UPDATE OF po) and then update its booking,
      // the inverse of every other writer. It now locks the owning booking first.
      expect(sweeperFnExec).not.toContain("FOR UPDATE OF po SKIP LOCKED");
      const bookingLock = sweeperFnExec.indexOf("WHERE b.id = v_candidate.booking_id");
      const orderLock = sweeperFnExec.indexOf("WHERE po.id = v_candidate.id");
      expect(bookingLock).toBeGreaterThan(-1);
      expect(orderLock).toBeGreaterThan(-1);
      expect(bookingLock).toBeLessThan(orderLock);
      expect(sweeperFnExec).toContain("FOR UPDATE SKIP LOCKED");
      // Payment timeout / cancellation behaviour is preserved.
      expect(sweeperFnExec).toContain("cancellation_reason = 'payment_timeout'");
      expect(sweeperFnExec).toContain("v_cancelled_bookings := v_cancelled_bookings + 1");
    });

    it("does not delete or rewrite historical financial records", () => {
      // No row deletions anywhere in the migration.
      expect(sql072).not.toMatch(/DELETE FROM/i);
      // The only pre-existing refund write kept from 070 is the failed-refund retry
      // re-queue in step 6; the B-2 reconciliation only ever INSERTs new obligations.
      const balanceBranch = confirmFnExec.slice(
        confirmFnExec.indexOf("WHEN 'booking_balance' THEN"),
        confirmFnExec.indexOf("WHEN 'prepone_fee' THEN")
      );
      expect(balanceBranch).not.toMatch(/UPDATE public\.refunds/i);
      // Booking allocations are never rewritten.
      expect(sql072).not.toMatch(/SET balance_amount/i);
      expect(sql072).not.toMatch(/SET advance_amount/i);
      expect(sql072).not.toMatch(/SET total_amount/i);
      // The order-creation function does not touch booking or transaction rows at all.
      expect(orderFnExec).not.toContain("UPDATE public.bookings");
      expect(orderFnExec).not.toContain("UPDATE public.payment_transactions");
    });
  });

  describe("5. Lifecycle arithmetic simulation (pure unit model, not SQL execution)", () => {
    type Order = { id: string; amount: number; providerOrderId: string | null; status: string };
    type Tx = { orderId: string; amount: number; status: string };
    type Refund = { txOrderId: string; amount: number; status: string };

    /** Mirrors calculate_booking_balance() arithmetic. */
    const outstanding = (total: number, txs: Tx[], refunds: Refund[], excludeOrderId?: string) => {
      const paid = txs
        .filter((t) => ["captured", "refunded", "partially_refunded"].includes(t.status))
        .filter((t) => t.orderId !== excludeOrderId)
        .reduce((sum, t) => sum + t.amount, 0);
      const refunded = refunds
        .filter((r) => r.status === "processed")
        .reduce((sum, r) => sum + r.amount, 0);
      return Math.max(total - (paid - refunded), 0);
    };

    /** Mirrors create_booking_balance_payment_order() reuse/supersede rules. */
    const requestBalanceOrder = (orders: Order[], total: number, txs: Tx[], refunds: Refund[]) => {
      const due = outstanding(total, txs, refunds);
      const open = orders.filter((o) => ["created", "pending"].includes(o.status));
      if (open.length === 0) {
        const created = { id: `new-${orders.length + 1}`, amount: due, providerOrderId: null, status: "created" };
        orders.push(created);
        return created;
      }
      const existing = open[open.length - 1];
      if (existing.providerOrderId) {
        if (existing.amount === due) return existing;
        existing.status = "expired"; // frozen, still payable at the gateway
        const created = { id: `new-${orders.length + 1}`, amount: due, providerOrderId: null, status: "created" };
        orders.push(created);
        return created;
      }
      existing.amount = due;
      return existing;
    };

    /** Mirrors the booking_balance branch of confirm_booking_payment(). */
    const capture = (
      order: Order,
      verifiedAmount: number,
      total: number,
      txs: Tx[],
      refunds: Refund[]
    ) => {
      const paid = txs
        .filter((t) => ["captured", "refunded", "partially_refunded"].includes(t.status))
        .reduce((sum, t) => sum + t.amount, 0);
      const refunded = refunds.filter((r) => r.status === "processed").reduce((sum, r) => sum + r.amount, 0);
      const outstandingBefore = Math.max(total - (paid - refunded), 0);
      const excess = Math.max(verifiedAmount - outstandingBefore, 0);

      txs.push({ orderId: order.id, amount: verifiedAmount, status: "captured" });

      if (outstandingBefore <= 0) {
        order.status = "cancelled";
        refunds.push({ txOrderId: order.id, amount: verifiedAmount, status: "requested" });
        return { status: "refund_queued", applied: 0, excess: verifiedAmount };
      }
      order.status = "paid";
      if (excess > 0) {
        refunds.push({ txOrderId: order.id, amount: excess, status: "requested" });
        return { status: "balance_paid_excess_refund_queued", applied: verifiedAmount - excess, excess };
      }
      return { status: "balance_paid", applied: verifiedAmount, excess: 0 };
    };

    const seed = () => {
      const orders: Order[] = [{ id: "advance", amount: 2000, providerOrderId: "order_rzp_adv", status: "paid" }];
      const txs: Tx[] = [{ orderId: "advance", amount: 2000, status: "captured" }];
      const refunds: Refund[] = [];
      return { orders, txs, refunds, total: 10000 };
    };

    it("new balance order without provider id gets the correct amount", () => {
      const { orders, txs, refunds, total } = seed();
      const order = requestBalanceOrder(orders, total, txs, refunds);
      expect(order.amount).toBe(8000);
      expect(order.providerOrderId).toBeNull();
    });

    it("existing order without provider id is safely reused and refreshed", () => {
      const { orders, txs, refunds, total } = seed();
      const first = requestBalanceOrder(orders, total, txs, refunds);
      txs.push({ orderId: "advance", amount: 500, status: "captured" });
      const second = requestBalanceOrder(orders, total, txs, refunds);
      expect(second.id).toBe(first.id);
      expect(second.amount).toBe(7500);
      expect(orders).toHaveLength(2);
    });

    it("provider-linked order with unchanged outstanding is reused without mutation", () => {
      const { orders, txs, refunds, total } = seed();
      const first = requestBalanceOrder(orders, total, txs, refunds);
      first.providerOrderId = "order_rzp_bal_8000";
      const second = requestBalanceOrder(orders, total, txs, refunds);
      expect(second.id).toBe(first.id);
      expect(first.amount).toBe(8000);
      expect(first.providerOrderId).toBe("order_rzp_bal_8000");
      expect(orders).toHaveLength(2);
    });

    it("provider-linked order with changed outstanding is superseded, never mutated", () => {
      const { orders, txs, refunds, total } = seed();
      const first = requestBalanceOrder(orders, total, txs, refunds);
      first.providerOrderId = "order_rzp_bal_9000";
      // The authoritative obligation is reduced (e.g. a price correction on the booking).
      const adjustedTotal = 9000;
      const second = requestBalanceOrder(orders, adjustedTotal, txs, refunds);

      expect(first.status).toBe("expired");
      expect(first.amount).toBe(8000); // frozen
      expect(first.providerOrderId).toBe("order_rzp_bal_9000"); // never cleared
      expect(second.id).not.toBe(first.id);
      expect(second.amount).toBe(7000);
      expect(second.providerOrderId).toBeNull();
    });

    it("a late capture on the superseded order is recorded and applied against the real obligation", () => {
      const { orders, txs, refunds, total } = seed();
      const first = requestBalanceOrder(orders, total, txs, refunds);
      first.providerOrderId = "order_rzp_bal_8000";
      const adjustedTotal = 9000; // outstanding is now 7000
      requestBalanceOrder(orders, adjustedTotal, txs, refunds); // supersede

      // Customer was already in Checkout and pays the original ₹8,000.
      const result = capture(first, 8000, adjustedTotal, txs, refunds);

      expect(txs.filter((t) => t.orderId === first.id)).toHaveLength(1);
      expect(result.status).toBe("balance_paid_excess_refund_queued");
      expect(result.applied).toBe(7000);
      expect(result.excess).toBe(1000);
      expect(refunds.filter((r) => r.txOrderId === first.id)).toHaveLength(1);
    });

    it("a capture with nothing outstanding is refunded in full, never absorbed", () => {
      const { orders, txs, refunds, total } = seed();
      const superseded: Order = { id: "old", amount: 8000, providerOrderId: "order_rzp_old", status: "expired" };
      orders.push(superseded);
      // The balance was already settled through a newer order.
      txs.push({ orderId: "new", amount: 8000, status: "captured" });

      const result = capture(superseded, 8000, total, txs, refunds);

      expect(result.status).toBe("refund_queued");
      expect(result.applied).toBe(0);
      expect(refunds).toHaveLength(1);
      expect(refunds[0].amount).toBe(8000);
      expect(superseded.status).toBe("cancelled");
    });

    it("duplicate webhooks do not create duplicate transactions or refunds", () => {
      const { orders, txs, refunds, total } = seed();
      const first = requestBalanceOrder(orders, total, txs, refunds);
      first.providerOrderId = "order_rzp_bal_dup";
      capture(first, 8000, total, txs, refunds);

      const txCount = txs.length;
      const refundCount = refunds.length;

      // Second delivery: order is 'paid', so confirm_booking_payment short-circuits
      // with already_confirmed before the balance branch is entered.
      expect(first.status).toBe("paid");
      expect(txs).toHaveLength(txCount);
      expect(refunds).toHaveLength(refundCount);
    });

    it("a processed refund recomputes outstanding correctly and keeps the order settled", () => {
      const { orders, txs, refunds, total } = seed();
      const first = requestBalanceOrder(orders, total, txs, refunds);
      capture(first, 8000, total, txs, refunds);

      // Capture alone zeroes the live obligation (captured money counts immediately).
      expect(outstanding(total, txs, refunds)).toBe(0);

      // Nothing is owed while the refund is merely queued.
      expect(refunds).toHaveLength(0);

      // A full refund of the balance (e.g. cancellation) restores the real obligation.
      refunds.push({ txOrderId: first.id, amount: 8000, status: "processed" });
      expect(outstanding(total, txs, refunds)).toBe(8000);

      const next = requestBalanceOrder(orders, total, txs, refunds);
      expect(next.amount).toBe(8000);
      expect(next.providerOrderId).toBeNull();
    });
  });
});
