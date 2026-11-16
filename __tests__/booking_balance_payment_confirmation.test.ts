// __tests__/booking_balance_payment_confirmation.test.ts
/**
 * Test Suite: Booking Balance Payment Confirmation Remediation (Migration 070)
 *
 * Incident Context:
 *   - Booking: KV-BK-20261111-DB3798 (9cccfcb2-0257-437e-a491-0089df7ebbcd)
 *   - Payment Order: eea25555-b000-487a-8d39-f2c4c9fa297f (₹45,000 balance payment)
 *   - Initial advance payment of ₹5,100 was confirmed.
 *   - Balance payment produced HTTP 500 from razorpay-webhook and rolled back.
 *
 * Root Cause:
 *   - The deployed function in Migration 062 attempted to decrement bookings.balance_amount to zero.
 *   - This violated chk_bookings_amount_arithmetic (total_amount = advance_amount + balance_amount).
 *   - In Migration 070, bookings.balance_amount remains untouched (representing the static allocation).
 *   - Authoritative live outstanding balance is derived dynamically via calculate_booking_balance().
 */

export {};

declare const require: any;
declare const __dirname: string;
const fs = require("fs");
const path = require("path");

const MIGRATIONS_DIR = path.join(__dirname, "..", "supabase", "migrations");
const TESTS_DIR = path.join(__dirname, "..", "supabase", "tests");
const BOOKING_SERVICE_PATH = path.join(__dirname, "..", "src", "features", "booking", "services", "bookingService.ts");
const PANDIT_SERVICE_PATH = path.join(__dirname, "..", "src", "features", "pandit", "services", "panditService.ts");
const BOOKING_DETAILS_SCREEN_PATH = path.join(__dirname, "..", "src", "features", "booking", "screens", "BookingDetailsScreen.tsx");
const PANDIT_BOOKING_DETAILS_SCREEN_PATH = path.join(__dirname, "..", "src", "features", "pandit", "screens", "PanditBookingDetailsScreen.tsx");

const sql070 = fs.readFileSync(path.join(MIGRATIONS_DIR, "070_fix_booking_balance_payment_confirmation.sql"), "utf8");
const sql062 = fs.readFileSync(path.join(MIGRATIONS_DIR, "062_pandit_controlled_booking_completion.sql"), "utf8");
const integrationTestSql = fs.readFileSync(path.join(TESTS_DIR, "booking_balance_payment_confirmation_test.sql"), "utf8");
const bookingServiceCode = fs.readFileSync(BOOKING_SERVICE_PATH, "utf8");
const panditServiceCode = fs.readFileSync(PANDIT_SERVICE_PATH, "utf8");
const bookingDetailsScreenCode = fs.readFileSync(BOOKING_DETAILS_SCREEN_PATH, "utf8");
const panditBookingDetailsScreenCode = fs.readFileSync(PANDIT_BOOKING_DETAILS_SCREEN_PATH, "utf8");

const flat = (str: string) => str.replace(/\s+/g, " ");
const stripComments = (str: string) =>
  str
    .split("\n")
    .filter((l: string) => !l.trimStart().startsWith("--"))
    .join("\n");

describe("Production Incident Remediation: Booking Balance Payment Confirmation (Migration 070)", () => {
  describe("1. Migration 070 Function Signature & Security Invariants", () => {
    it("preserves exact signature confirm_booking_payment(UUID, TEXT, NUMERIC, TEXT, JSONB)", () => {
      const flat070 = flat(sql070);
      expect(flat070).toContain(
        "CREATE OR REPLACE FUNCTION public.confirm_booking_payment( " +
        "p_payment_order_id UUID, p_provider_payment_id TEXT, p_verified_amount NUMERIC, " +
        "p_provider_signature TEXT DEFAULT NULL, p_raw_response JSONB DEFAULT NULL )"
      );
      expect(flat070).toContain("RETURNS JSONB");
      expect(flat070).toContain("LANGUAGE plpgsql");
      expect(flat070).toContain("SECURITY DEFINER");
      expect(flat070).toContain("SET search_path = public, extensions");
    });

    it("restricts execution strictly to service_role and postgres, revoking from public/anon/authenticated", () => {
      const flat070 = flat(sql070);
      expect(flat070).toContain(
        "REVOKE ALL ON FUNCTION public.confirm_booking_payment( UUID, TEXT, NUMERIC, TEXT, JSONB ) FROM PUBLIC, anon, authenticated;"
      );
      expect(flat070).toContain(
        "GRANT EXECUTE ON FUNCTION public.confirm_booking_payment( UUID, TEXT, NUMERIC, TEXT, JSONB ) TO service_role, postgres;"
      );
    });
  });

  describe("2. Exact Correction in booking_balance Branch", () => {
    it("updates payment_orders.status to paid", () => {
      const flat070 = flat(sql070);
      expect(flat070).toContain(
        "UPDATE public.payment_orders SET status = 'paid'::public.payment_order_status, updated_at = now() WHERE id = v_order.id;"
      );
    });

    it("updates bookings.updated_at WITHOUT mutating bookings.balance_amount in executable SQL", () => {
      const flatCode = flat(stripComments(sql070));
      expect(flatCode).toContain("UPDATE public.bookings SET updated_at = now() WHERE id = v_booking.id;");
      // Must NOT contain the broken mutation from Migration 062 in the executable SQL
      expect(flatCode).not.toContain("balance_amount = GREATEST(0.00, v_booking.balance_amount - p_verified_amount)");
      expect(flatCode).not.toContain("SET balance_amount =");
    });

    it("preserves automatic refund routing if booking was already cancelled or completed", () => {
      const flat070 = flat(sql070);
      // Cancelled booking handling
      expect(flat070).toContain("IF v_booking.status = 'cancelled'::public.booking_status THEN");
      expect(flat070).toContain("'Booking was already cancelled when balance payment arrived: automatic full refund queued.'");
      // Completed booking handling
      expect(flat070).toContain("IF v_booking.status = 'completed'::public.booking_status THEN");
      expect(flat070).toContain("'Booking was already completed when balance payment arrived: automatic full refund queued.'");
    });

    it("preserves active booking-state check", () => {
      const flat070 = flat(sql070);
      expect(flat070).toContain(
        "IF v_booking.status NOT IN ('confirmed', 'upcoming', 'in_progress', 'rescheduled') THEN " +
        "RAISE EXCEPTION 'Booking must be in confirmed/active state to pay balance (current state: %).', v_booking.status;"
      );
    });

    it("preserves balance_paid return structure", () => {
      const flat070 = flat(sql070);
      expect(flat070).toContain(
        "v_result := jsonb_build_object( 'status', 'balance_paid', 'purpose', 'booking_balance', " +
        "'booking_id', v_booking.id, 'booking_number', v_booking.booking_number, " +
        "'amount_paid', p_verified_amount, 'payment_transaction_id', v_transaction_id, 'paid_at', now() );"
      );
    });
  });

  describe("3. Invariant Preservation Across Other Payment Branches", () => {
    it("preserves booking_advance branch with timeout recovery and active confirmation", () => {
      const flat070 = flat(sql070);
      expect(flat070).toContain("WHEN 'booking_advance' THEN");
      expect(flat070).toContain("SET status = 'confirmed'::public.booking_status");
      expect(flat070).toContain("'is_timeout_recovery', v_is_timeout_recovery");
    });

    it("preserves prepone_fee branch with reschedule request approval, approved_at, and balance due-date adjustment", () => {
      const flat070 = flat(sql070);
      expect(flat070).toContain("WHEN 'prepone_fee' THEN");
      expect(flat070).toContain("reschedule_count = v_booking.reschedule_count + 1");
      expect(flat070).toContain("status = 'rescheduled'::public.booking_status");
      expect(flat070).toContain("status = 'approved'::public.reschedule_request_status");
      expect(flat070).toContain("approved_at = now()");
      expect(flat070).toContain("payment_order_id = COALESCE(payment_order_id, v_order.id)");
      // Open balance order due_at adjustment based on 24-hour full-payment policy
      expect(flat070).toContain("WHERE booking_id = v_booking.id AND purpose = 'booking_balance'::public.payment_order_purpose");
      expect(flat070).toContain("v_reschedule.requested_start_at - interval '24 hours'");
    });

    it("strictly preserves production availability rules and unavailability blocks table names", () => {
      const flat070 = flat(sql070);
      expect(flat070).toContain("FROM public.pandit_availability_rules");
      expect(flat070).not.toContain("pandit_availability_schedules");
      expect(flat070).toContain("FROM public.pandit_unavailability_blocks");
      expect(flat070).not.toContain("pandit_unavailability_slots");
    });

    it("preserves kundli branch updating kundli_orders status to paid", () => {
      const flat070 = flat(sql070);
      expect(flat070).toContain("WHEN 'kundli' THEN");
      expect(flat070).toContain("UPDATE public.kundli_orders SET status = 'paid'::public.kundli_order_status");
    });

    it("preserves subscription branch with chaining and cancellation refund queueing", () => {
      const flat070 = flat(sql070);
      expect(flat070).toContain("WHEN 'subscription' THEN");
      expect(flat070).toContain("v_ends_at := v_starts_at + (v_order.duration_days || ' days')::interval;");
      expect(flat070).toContain("'Payment captured after subscription cancellation'");
    });

    it("preserves strict exact amount validation and duplicate payment ID idempotency", () => {
      const flat070 = flat(sql070);
      expect(flat070).toContain(
        "IF p_verified_amount != v_order.amount THEN " +
        "RAISE EXCEPTION 'Verified captured amount (%) does not match payment order obligation amount (%).', " +
        "p_verified_amount, v_order.amount; END IF;"
      );
      expect(flat070).toContain(
        "IF v_existing_tx.id IS NOT NULL AND v_existing_tx.payment_order_id != p_payment_order_id THEN " +
        "RAISE EXCEPTION 'Provider payment ID % is already registered to a different payment order (%).',"
      );
      expect(flat070).toContain("'status', 'already_confirmed'");
    });
  });

  describe("4. Mathematical Financial Invariant & Constraint Simulation", () => {
    it("simulates the incident failure under Migration 062: constraint violation", () => {
      const bookingTotal = 50100;
      const advanceAmount = 5100;
      const balanceAmountOriginal = 45000;
      const verifiedBalanceCapture = 45000;

      // Initial state satisfies check constraint
      const initialConstraintCheck = bookingTotal === advanceAmount + balanceAmountOriginal;
      expect(initialConstraintCheck).toBe(true);

      // Broken logic from Migration 062:
      const mutatedBalanceAmount = Math.max(0, balanceAmountOriginal - verifiedBalanceCapture);
      expect(mutatedBalanceAmount).toBe(0);

      // Check constraint violation!
      const brokenConstraintCheck = bookingTotal === advanceAmount + mutatedBalanceAmount;
      expect(brokenConstraintCheck).toBe(false); // 50100 != 5100 + 0 -> PostgreSQL throws check_violation!
    });

    it("simulates the fix under Migration 070: constraint satisfied and dynamic balance is zero", () => {
      const bookingTotal = 50100;
      const advanceAmount = 5100;
      const balanceAmountOriginal = 45000;
      const verifiedBalanceCapture = 45000;

      // Migration 070 leaves balance_amount intact:
      const preservedBalanceAmount = balanceAmountOriginal;
      expect(preservedBalanceAmount).toBe(45000);

      // Check constraint chk_bookings_amount_arithmetic holds!
      const validConstraintCheck = bookingTotal === advanceAmount + preservedBalanceAmount;
      expect(validConstraintCheck).toBe(true); // 50100 === 5100 + 45000

      // Dynamic calculate_booking_balance() simulation:
      const lineItemsTotal = 50100;
      const capturedTransactions = [5100, verifiedBalanceCapture];
      const totalPaid = capturedTransactions.reduce((a, b) => a + b, 0);
      const totalRefunded = 0;
      const netPaid = totalPaid - totalRefunded;
      const outstandingBalance = Math.max(0, lineItemsTotal - netPaid);

      expect(totalPaid).toBe(50100);
      expect(netPaid).toBe(50100);
      expect(outstandingBalance).toBe(0); // Dynamic outstanding balance is zero!
    });
  });

  describe("5. Frontend Balance Display & Completion Guard Verification", () => {
    it("verifies bookingService.getBookingById calls calculate_booking_balance RPC", () => {
      expect(bookingServiceCode).toMatch(/supabase\s*\.\s*rpc\s*\(\s*["']calculate_booking_balance["']/);
      expect(bookingServiceCode).toContain("outstanding_balance: outstandingBalance");
      expect(bookingServiceCode).toContain("balance_verified: balanceVerified");
      // A missing/malformed amount must stay unknown instead of defaulting to zero.
      expect(bookingServiceCode).not.toContain(
        "outstanding_balance: Number(balanceData.outstanding_balance ?? 0)"
      );
    });

    it("verifies panditService.getBookingById calls calculate_booking_balance RPC", () => {
      expect(panditServiceCode).toMatch(/supabase\s*\.\s*rpc\s*\(\s*["']calculate_booking_balance["']/);
      expect(panditServiceCode).toContain("outstanding_balance: outstandingBalance");
    });

    it("verifies BookingDetailsScreen uses booking.outstanding_balance as authoritative live balance", () => {
      expect(bookingDetailsScreenCode).toContain(
        "const currentOutstandingBalance = parseFiniteAmount(booking.outstanding_balance);"
      );
      expect(bookingDetailsScreenCode).toContain(
        "const isBalanceVerified = currentOutstandingBalance !== null;"
      );
      expect(bookingDetailsScreenCode).toContain("(currentOutstandingBalance ?? 0) > 0");
      // The static allocation columns must never stand in for the authoritative balance.
      expect(bookingDetailsScreenCode).not.toContain(": booking.balance_amount;");
      // The static advance allocation must never be rendered as a received payment.
      expect(bookingDetailsScreenCode).not.toContain('"Advance Paid (Confirmed)"');
    });

    it("verifies PanditBookingDetailsScreen guards ritual completion using live outstanding balance", () => {
      expect(panditBookingDetailsScreenCode).toContain(
        "const rawOutstanding = booking?.outstanding_balance;"
      );
      expect(panditBookingDetailsScreenCode).toContain(
        "const currentOutstandingBalance = isBalanceVerified ? Number(rawOutstanding) : null;"
      );
      expect(panditBookingDetailsScreenCode).toContain(
        "const canSubmitCompletion = isBalanceVerified && !hasOutstandingBalance;"
      );
      expect(panditBookingDetailsScreenCode).toContain("if (hasOutstandingBalance) {");
      expect(panditBookingDetailsScreenCode).toContain("Settlement Required");
    });
  });

  describe("6. SQL Integration Test Suite Assertions", () => {
    it("has a complete, rollback-safe SQL integration test suite in supabase/tests/", () => {
      expect(integrationTestSql).toContain("BEGIN;");
      expect(integrationTestSql).toContain("ROLLBACK;");
      expect(integrationTestSql).toContain("SCENARIO A: Booking Balance Payment Confirmation");
      expect(integrationTestSql).toContain("SCENARIO B: Duplicate Webhook Idempotency");
      expect(integrationTestSql).toContain("SCENARIO C: Strict Amount Mismatch Rejection");
      expect(integrationTestSql).toContain("SCENARIO D: Cancelled Booking Balance Arrival");
      expect(integrationTestSql).toContain("SCENARIO E: Completed Booking Balance Arrival");
      expect(integrationTestSql).toContain("SCENARIO F: Invariant Preservation Across Other Payment Purposes");
      expect(integrationTestSql).toContain("order_Tyy7HKAmq6YZ2j");
      expect(integrationTestSql).toContain("50100.00");
      expect(integrationTestSql).toContain("45000.00");
    });
  });
});
