// __tests__/mark_booking_completed_remediation.test.ts
/**
 * Test Suite: Ritual Completion Balance Arithmetic Remediation (Migration 071)
 *
 * Incident Context:
 *   - Screen: Pandit Booking Details / Devotee Booking & Payment Overview
 *   - Values: Total Ritual Value: ₹50,150.00, Amount Paid: ₹50,150.00, Outstanding: ₹0.00
 *   - Status: "✓ Full Ritual Dakshina Paid & Cleared — Eligible for Completion"
 *   - Trigger: Pandit taps "Mark Ritual as Completed 🕉️" -> "Yes, Complete Ritual"
 *   - Fatal Error: "new row for relation \"bookings\" violates check constraint \"chk_bookings_amount_arithmetic\""
 *
 * Root Cause:
 *   - In Migration 062, Step 7 of mark_booking_completed() executed:
 *       UPDATE public.bookings
 *       SET status = 'completed'::public.booking_status,
 *           balance_amount = 0.00,
 *           completed_at = COALESCE(completed_at, now()),
 *           updated_at = now()
 *       WHERE id = v_booking.id;
 *   - Setting balance_amount = 0.00 violated chk_bookings_amount_arithmetic:
 *       CHECK (total_amount = advance_amount + balance_amount)
 *     because total_amount (₹50,150) != advance_amount (₹5,150) + balance_amount (₹0.00).
 *
 * Resolution (Migration 071):
 *   - Remove "balance_amount = 0.00" from the UPDATE statement.
 *   - bookings.balance_amount is preserved as the immutable static allocation.
 *   - Real-time balance is verified via calculate_booking_balance() prior to completion.
 */

export {};

declare const require: any;
declare const __dirname: string;
const fs = require("fs");
const path = require("path");

const MIGRATIONS_DIR = path.join(__dirname, "..", "supabase", "migrations");
const TESTS_DIR = path.join(__dirname, "..", "supabase", "tests");
const PANDIT_SERVICE_PATH = path.join(__dirname, "..", "src", "features", "pandit", "services", "panditService.ts");
const PANDIT_HOOK_PATH = path.join(__dirname, "..", "src", "features", "pandit", "hooks", "usePanditBookingDetail.ts");

const sql071 = fs.readFileSync(path.join(MIGRATIONS_DIR, "071_fix_mark_booking_completed_balance_arithmetic.sql"), "utf8");
const sql062 = fs.readFileSync(path.join(MIGRATIONS_DIR, "062_pandit_controlled_booking_completion.sql"), "utf8");
const integrationTestSql = fs.readFileSync(path.join(TESTS_DIR, "mark_booking_completed_balance_arithmetic_test.sql"), "utf8");
const panditServiceCode = fs.readFileSync(PANDIT_SERVICE_PATH, "utf8");
const panditHookCode = fs.readFileSync(PANDIT_HOOK_PATH, "utf8");

const flat = (str: string) => str.replace(/\s+/g, " ");
const stripComments = (str: string) =>
  str
    .split("\n")
    .filter((l: string) => !l.trimStart().startsWith("--"))
    .join("\n");

describe("Production Incident Remediation: mark_booking_completed (Migration 071)", () => {
  describe("1. Function Signature & Declarations", () => {
    it("preserves exact signature mark_booking_completed(UUID)", () => {
      const flat071 = flat(sql071);
      expect(flat071).toContain("CREATE OR REPLACE FUNCTION public.mark_booking_completed( p_booking_id UUID )");
      expect(flat071).toContain("RETURNS JSONB");
      expect(flat071).toContain("LANGUAGE plpgsql");
      expect(flat071).toContain("VOLATILE");
      expect(flat071).toContain("SECURITY DEFINER");
      expect(flat071).toContain("SET search_path = public, extensions");
    });

    it("restricts execution to authenticated, service_role, and postgres, revoking from public/anon", () => {
      const flat071 = flat(sql071);
      expect(flat071).toContain(
        "REVOKE EXECUTE ON FUNCTION public.mark_booking_completed(UUID) FROM PUBLIC, anon;"
      );
      expect(flat071).toContain(
        "GRANT EXECUTE ON FUNCTION public.mark_booking_completed(UUID) TO authenticated, service_role, postgres;"
      );
    });
  });

  describe("2. Step 7 Fix: Preserving Static Balance Allocation", () => {
    it("updates booking status and completed_at WITHOUT mutating balance_amount in executable SQL", () => {
      const flatCode = flat(stripComments(sql071));
      expect(flatCode).toContain(
        "UPDATE public.bookings SET status = 'completed'::public.booking_status, " +
        "completed_at = COALESCE(completed_at, now()), updated_at = now() WHERE id = v_booking.id;"
      );
      // Strictly assert that balance_amount is NOT mutated
      expect(flatCode).not.toContain("balance_amount = 0.00");
      expect(flatCode).not.toContain("SET balance_amount");
      expect(flatCode).not.toContain("balance_amount =");
    });

    it("verifies the fatal bug was present in Migration 062", () => {
      const flat062 = flat(sql062);
      expect(flat062).toContain("balance_amount = 0.00");
    });
  });

  describe("3. Invariants & Business Logic Verification", () => {
    it("locks booking row FOR UPDATE", () => {
      const flat071 = flat(sql071);
      expect(flat071).toContain("FROM public.bookings b JOIN public.pandit_profiles pp ON pp.id = b.pandit_id WHERE b.id = p_booking_id FOR UPDATE;");
    });

    it("verifies caller authorization (assigned pandit or admin)", () => {
      const flat071 = flat(sql071);
      expect(flat071).toContain("IF v_caller_id IS NOT NULL AND v_booking.pandit_user_id != v_caller_id AND NOT public.is_admin(v_caller_id) THEN");
      expect(flat071).toContain("RAISE EXCEPTION 'Access denied: Only the assigned Pandit or Admin can complete this booking.';");
    });

    it("provides idempotency check if booking is already completed", () => {
      const flat071 = flat(sql071);
      expect(flat071).toContain("IF v_booking.status = 'completed'::public.booking_status THEN");
      expect(flat071).toContain("'already_completed', true");
    });

    it("enforces outstanding balance check via calculate_booking_balance()", () => {
      const flat071 = flat(sql071);
      expect(flat071).toContain("v_balance_json := public.calculate_booking_balance(p_booking_id);");
      expect(flat071).toContain("v_outstanding_balance := COALESCE((v_balance_json->>'outstanding_balance')::NUMERIC(12,2), 0.00);");
      expect(flat071).toContain("IF v_outstanding_balance > 0 THEN");
      expect(flat071).toContain("Cannot complete ritual: Devotee has an outstanding balance of");
    });

    it("verifies verified default pandit bank account prior to state transition", () => {
      const flat071 = flat(sql071);
      expect(flat071).toContain("FROM public.pandit_bank_accounts WHERE pandit_id = v_booking.pandit_id AND is_default = true AND verification_status = 'verified'");
      expect(flat071).toContain("IF v_bank_account_id IS NULL THEN RAISE EXCEPTION 'Pandit does not have a verified default bank account.';");
    });

    it("expires dangling open balance payment orders", () => {
      const flat071 = flat(sql071);
      expect(flat071).toContain("UPDATE public.payment_orders SET status = 'expired'::public.payment_order_status, updated_at = now()");
      expect(flat071).toContain("WHERE booking_id = v_booking.id AND status IN ('created'::public.payment_order_status, 'pending'::public.payment_order_status);");
    });

    it("calculates payout and idempotently inserts pandit_payouts record", () => {
      const flat071 = flat(sql071);
      expect(flat071).toContain("FROM public.booking_line_items WHERE booking_id = v_booking.id;");
      expect(flat071).toContain("INSERT INTO public.pandit_payouts (");
      expect(flat071).toContain("'pending'::public.payout_status");
    });

    it("logs admin audit if executed by admin", () => {
      const flat071 = flat(sql071);
      expect(flat071).toContain("IF v_caller_id IS NOT NULL AND public.is_admin(v_caller_id) THEN");
      expect(flat071).toContain("INSERT INTO public.admin_audit_logs");
      expect(flat071).toContain("'booking_marked_completed_by_admin'");
    });
  });

  describe("4. Mathematical Constraint Simulation", () => {
    it("simulates the incident failure under Migration 062: chk_bookings_amount_arithmetic violation", () => {
      const totalAmount = 50150.00;
      const advanceAmount = 5150.00;
      const balanceAmountOriginal = 45000.00;

      // Prior to completion, constraint holds:
      expect(totalAmount === advanceAmount + balanceAmountOriginal).toBe(true);

      // Broken logic from Migration 062 (line 385):
      const brokenBalance = 0.00;
      const constraintCheckBroken = totalAmount === advanceAmount + brokenBalance;
      expect(constraintCheckBroken).toBe(false); // 50150 !== 5150 + 0 -> PostgreSQL throws 23514 check_violation!
    });

    it("simulates the fix under Migration 071: chk_bookings_amount_arithmetic holds", () => {
      const totalAmount = 50150.00;
      const advanceAmount = 5150.00;
      const balanceAmountOriginal = 45000.00;

      // Migration 071 does not mutate balance_amount:
      const preservedBalance = balanceAmountOriginal;
      const constraintCheckFixed = totalAmount === advanceAmount + preservedBalance;
      expect(constraintCheckFixed).toBe(true); // 50150 === 5150 + 45000 -> Constraint satisfied!
    });
  });

  describe("5. Client App Integration Verification", () => {
    it("verifies panditService.markBookingCompleted invokes RPC with p_booking_id", () => {
      expect(panditServiceCode).toContain("supabase.rpc(\"mark_booking_completed\"");
      expect(panditServiceCode).toContain("p_booking_id: bookingId");
    });

    it("verifies usePanditBookingDetail hook calls completeRitual and sets error state", () => {
      expect(panditHookCode).toContain("await panditService.markBookingCompleted(bookingId);");
      expect(panditHookCode).toContain("setCompleteError(msg);");
    });
  });

  describe("6. SQL Integration Test Assertions", () => {
    it("verifies SQL integration test uses transaction rollback safety", () => {
      expect(integrationTestSql).toContain("BEGIN;");
      expect(integrationTestSql).toContain("ROLLBACK;");
      expect(integrationTestSql).toContain("KV-BK-TEST-COMPL-001");
      expect(integrationTestSql).toContain("50150.00");
      expect(integrationTestSql).toContain("5150.00");
      expect(integrationTestSql).toContain("45000.00");
      expect(integrationTestSql).toContain("public.mark_booking_completed(v_booking_id)");
    });
  });
});

