// __tests__/balance_guard_migration_074.test.ts
//
// VERIFICATION CLASSIFICATION:
//   - Sections 1-4 are STATIC SQL ASSERTIONS over the migration text. They do not execute
//     PostgreSQL and are therefore NOT proof of database behaviour.
//   - Section 5 is a PURE ARITHMETIC SIMULATION of the overpayment rule in JavaScript. It models
//     the intended SQL; it does not run the SQL.
//   - Real behaviour must be verified against a disposable database with migrations applied.
export {};

declare const require: any;
declare const __dirname: string;

const fs = require("fs");
const path = require("path");

const MIGRATIONS_DIR = path.join(__dirname, "..", "supabase", "migrations");
const sql = fs.readFileSync(
  path.join(MIGRATIONS_DIR, "074_balance_checkout_guard_and_overpayment_reconciliation.sql"),
  "utf8"
);

const stripComments = (input: string) =>
  input
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");

const executable = stripComments(sql);

describe("074: checkout lease", () => {
  test("adds the lease columns idempotently", () => {
    expect(executable).toContain("ALTER TABLE public.payment_orders");
    expect(executable).toContain("ADD COLUMN IF NOT EXISTS checkout_lease_expires_at TIMESTAMPTZ");
    expect(executable).toContain("ADD COLUMN IF NOT EXISTS checkout_lease_token UUID");
  });

  test("claims the lease atomically under a row lock", () => {
    expect(executable).toContain("FUNCTION public.claim_balance_checkout_lease");
    expect(executable).toContain("FOR UPDATE");
    expect(executable).toContain("'claimed', false");
    expect(executable).toContain("'claimed', true");
  });

  test("is not executable by anon and requires ownership", () => {
    expect(executable).toMatch(
      /REVOKE ALL ON FUNCTION public\.claim_balance_checkout_lease\([^)]*\) FROM PUBLIC, anon;/
    );
    expect(executable).toContain("public.is_admin(v_caller_id)");
    expect(executable).toContain("booking_balance");
  });
});

describe("074: stale-order housekeeping", () => {
  test("never expires a provider-linked balance order", () => {
    expect(executable).toContain("FUNCTION public.expire_stale_payment_orders");
    expect(executable).toContain("provider_order_id IS NOT NULL");
    expect(executable).toContain("CONTINUE");
    expect(executable).toContain("preserved_provider_linked_balance_orders");
  });

  test("still expires advance and prepone orders and releases their leases", () => {
    expect(executable).toContain("cancellation_reason = 'payment_timeout'");
    expect(executable).toContain("public.booking_reschedule_requests");
    expect(executable).toContain("checkout_lease_expires_at = NULL");
  });

  test("keeps the 072 lock order and in-flight gateway guard", () => {
    // Booking row first, then the payment order with SKIP LOCKED (never the inverse).
    expect(executable).toContain("FOR UPDATE;");
    expect(executable).toContain("FOR UPDATE SKIP LOCKED");
    // H-2: a pending order whose gateway creation may still be running is never expired.
    expect(executable).toContain(
      "AND COALESCE(po.updated_at, po.created_at) > now() - interval '10 minutes'"
    );
    // The candidate query excludes preserved provider-linked balance orders so they cannot
    // consume the batch limit on every run.
    expect(executable).toContain("AND po.provider_order_id IS NOT NULL");
  });
});

describe("074: overpayment refund", () => {
  test("is a deferred constraint trigger on captured transactions", () => {
    expect(executable).toContain("CREATE CONSTRAINT TRIGGER trg_queue_balance_overpayment_refund");
    expect(executable).toContain("DEFERRABLE INITIALLY DEFERRED");
    expect(executable).toContain("AFTER INSERT OR UPDATE OF status, amount ON public.payment_transactions");
  });

  test("skips captures that already have a refund obligation", () => {
    expect(executable.replace(/\s+/g, " ")).toContain(
      "IF EXISTS ( SELECT 1 FROM public.refunds r WHERE r.payment_transaction_id = NEW.id ) THEN"
    );
  });

  test("only applies to booking_balance captures", () => {
    expect(executable).toContain("v_order.purpose != 'booking_balance'::public.payment_order_purpose");
  });

  test("queues the excess through the existing refund workflow", () => {
    expect(executable).toContain("v_excess := LEAST(NEW.amount, GREATEST(NEW.amount - v_outstanding_before, 0))");
    expect(executable).toContain("INSERT INTO public.refunds");
    expect(executable).toContain("'requested'::public.refund_status");
    expect(executable).toContain("exceeded the outstanding booking balance");
  });
});

describe("074: overpayment arithmetic simulation", () => {
  /** Mirrors queue_balance_overpayment_refund()'s arithmetic. */
  const excessFor = (params: {
    totalAmount: number;
    capturedExcludingThis: number;
    processedRefunds: number;
    thisAmount: number;
  }) => {
    const outstandingBefore = Math.max(
      0,
      params.totalAmount - (params.capturedExcludingThis - params.processedRefunds)
    );
    return Math.min(params.thisAmount, Math.max(params.thisAmount - outstandingBefore, 0));
  };

  test("a first payment that settles the balance creates no refund", () => {
    expect(
      excessFor({
        totalAmount: 1011,
        capturedExcludingThis: 255.5,
        processedRefunds: 0,
        thisAmount: 755.5,
      })
    ).toBe(0);
  });

  test("a duplicate capture on a second order refunds the whole second charge", () => {
    expect(
      excessFor({
        totalAmount: 1011,
        capturedExcludingThis: 1011,
        processedRefunds: 0,
        thisAmount: 755.5,
      })
    ).toBe(755.5);
  });

  test("an overpayment larger than the remaining balance refunds only the excess", () => {
    expect(
      excessFor({
        totalAmount: 1011,
        capturedExcludingThis: 900,
        processedRefunds: 0,
        thisAmount: 755.5,
      })
    ).toBe(644.5);
  });

  test("processed refunds free up the balance again", () => {
    expect(
      excessFor({
        totalAmount: 1011,
        capturedExcludingThis: 1011,
        processedRefunds: 755.5,
        thisAmount: 755.5,
      })
    ).toBe(0);
  });
});
