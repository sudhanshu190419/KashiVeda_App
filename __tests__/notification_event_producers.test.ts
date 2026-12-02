/**
 * Phase 1B — Server-side in-app notification producers.
 *
 * These tests verify the guarantees of migration 084 and its integration with
 * the existing notification centre. The project has no in-process Postgres
 * harness, so database behaviour is asserted against the authoritative SQL
 * (the same convention used by booking_payment_rpc_remediation.test.ts and
 * automatic_refund_dispatch.test.ts), plus the real TypeScript contracts.
 */
export {};
declare const require: any;
declare const __dirname: string;

const fs = require("fs");
const path = require("path");

import { NOTIFICATION_NAV_MAP } from "../src/features/notifications/types";
import { notificationsService } from "../src/features/notifications/services/notificationsService";

const MIGRATION = path.resolve(
  __dirname,
  "../supabase/migrations/084_notification_event_producers.sql"
);

function readMigration(): string {
  expect(fs.existsSync(MIGRATION)).toBe(true);
  return fs.readFileSync(MIGRATION, "utf8") as string;
}

function functionBody(sql: string, signature: string): string {
  const start = sql.indexOf(signature);
  expect(start).toBeGreaterThan(-1);
  const rest = sql.slice(start);
  const end = rest.indexOf("$$;", rest.indexOf("AS $$"));
  expect(end).toBeGreaterThan(-1);
  return rest.slice(0, end + 3);
}

describe("Phase 1B — notification producers", () => {
  let sql: string;

  beforeAll(() => {
    sql = readMigration();
  });

  /* ---------------------------------------------------------------- */
  /* Single writer, explicit channel, idempotency                      */
  /* ---------------------------------------------------------------- */

  it("11. every notification written by the producers uses channel = 'in_app' explicitly", () => {
    const inserts = sql.match(/INSERT INTO public\.notifications/g) ?? [];
    expect(inserts).toHaveLength(1); // exactly one authoritative writer
    expect(sql).toContain("'in_app'::public.notification_channel");
    // The legacy column default stays 'push' and must not be relied upon.
    expect(sql).not.toMatch(/ALTER TABLE public\.notifications\s+ALTER COLUMN channel SET DEFAULT/i);
  });

  it("uses a durable idempotency key with ON CONFLICT DO NOTHING", () => {
    expect(sql).toContain("ADD COLUMN IF NOT EXISTS event_key TEXT");
    expect(sql).toContain("CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_event_key");
    expect(sql).toContain("ON CONFLICT (event_key) DO NOTHING");
  });

  it("marks in-app rows as delivered in the same statement", () => {
    const helper = functionBody(sql, "CREATE OR REPLACE FUNCTION public.create_in_app_notification");
    expect(helper).toContain("'sent'::public.notification_status");
    expect(helper).toContain("now()");
    expect(helper).toContain("p_related_booking_id");
  });

  it("does not create a second notification table", () => {
    expect(sql).not.toMatch(/CREATE TABLE[^;]*notifications/i);
  });

  /* ---------------------------------------------------------------- */
  /* A + E. Booking confirmation and pandit assignment                */
  /* ---------------------------------------------------------------- */

  it("1. booking confirmation produces exactly one customer notification", () => {
    const fn = functionBody(sql, "CREATE OR REPLACE FUNCTION public.trg_notify_booking_event");
    expect(fn).toContain("'booking.confirmed'");
    expect(fn).toContain("'Puja Booking Confirmed'");
    expect(fn).toContain("'booking.confirmed:' || NEW.id::text");
    // Customer notification is unconditional for confirmed bookings.
    expect(fn).toMatch(/PERFORM public\.create_in_app_notification\(\s*v_customer_user,\s*'booking\.confirmed'/);
  });

  it("6. new pandit assignment notifies the pandit, once per booking", () => {
    const fn = functionBody(sql, "CREATE OR REPLACE FUNCTION public.trg_notify_booking_event");
    expect(fn).toContain("'booking.pandit_assigned'");
    expect(fn).toContain("'booking.pandit_assigned:' || NEW.id::text");
    // Recipient resolved from pandit_profiles -> profiles (auth identity).
    expect(fn).toContain("SELECT pp.user_id INTO v_pandit_user");
    expect(fn).toContain("FROM public.pandit_profiles pp");
  });

  it("does not create a second assignment notification for an unchanged pandit", () => {
    const fn = functionBody(sql, "CREATE OR REPLACE FUNCTION public.trg_notify_booking_event");
    // Fires only on a real status transition...
    expect(sql).toMatch(
      /AFTER UPDATE OF status ON public\.bookings[\s\S]*WHEN \(NEW\.status IS DISTINCT FROM OLD\.status\)/
    );
    // ...and the assignment key is per booking, not per invocation.
    expect(fn).not.toMatch(/pandit_assigned:[\s\S]{0,40}now\(\)/);
  });

  /* ---------------------------------------------------------------- */
  /* C. Cancellation                                                  */
  /* ---------------------------------------------------------------- */

  it("3. customer cancellation notifies the counterparty (pandit)", () => {
    const fn = functionBody(sql, "CREATE OR REPLACE FUNCTION public.trg_notify_booking_event");
    expect(fn).toContain("'booking.cancelled:customer:' || NEW.id::text");
    expect(fn).toContain("'booking.cancelled:pandit:' || NEW.id::text");
    expect(fn).toContain("'A Puja booking assigned to you has been cancelled.'");
  });

  it("4. pandit cancellation notifies the counterparty (customer)", () => {
    const fn = functionBody(sql, "CREATE OR REPLACE FUNCTION public.trg_notify_booking_event");
    expect(fn).toContain("'Your Puja booking has been cancelled.'");
    // Actor is excluded, so the canceller is not notified about their own action.
    expect(fn).toContain("v_actor <> v_customer_user");
    expect(fn).toContain("v_actor <> v_pandit_user");
  });

  it("does not duplicate when cancellation and refund happen in one workflow", () => {
    // Cancellation key and refund key are distinct events → both may fire once.
    expect(sql).toContain("'booking.cancelled:customer:'");
    expect(sql).toContain("'payment.refund_processed:'");
    // Refund notification only fires on the processed transition, not on insert.
    expect(sql).toMatch(/AFTER UPDATE OF status ON public\.refunds/);
  });

  /* ---------------------------------------------------------------- */
  /* D. Reschedule                                                    */
  /* ---------------------------------------------------------------- */

  it("5. rescheduling notifies the correct event, keyed per occurrence", () => {
    const fn = functionBody(sql, "CREATE OR REPLACE FUNCTION public.trg_notify_booking_event");
    expect(fn).toContain("'booking.rescheduled'");
    expect(fn).toContain("NEW.reschedule_count::text");
    expect(fn).toContain("'Your booking schedule has been updated.'");
    expect(fn).toContain("'A booking assigned to you has been rescheduled.'");
  });

  it("does not notify when a reschedule rolls back", () => {
    // The producer is a trigger, so it shares the RPC transaction.
    expect(sql).toMatch(/CREATE TRIGGER trg_notify_booking_event[\s\S]*EXECUTE FUNCTION/);
    expect(sql).not.toMatch(/COMMIT;/i);
    expect(sql).not.toMatch(/PRAGMA autonomous/i);
  });

  /* ---------------------------------------------------------------- */
  /* F. Refund                                                        */
  /* ---------------------------------------------------------------- */

  it("7. refund requested or dispatched does not create a processed notification", () => {
    expect(sql).not.toContain("payment.refund_dispatched");
    expect(sql).toMatch(
      /AFTER UPDATE OF status ON public\.refunds[\s\S]*NEW\.status = 'processed'::public\.refund_status[\s\S]*OLD\.status IS DISTINCT FROM 'processed'::public\.refund_status/
    );
  });

  it("8. successful refund processing notifies the customer with booking context", () => {
    const fn = functionBody(sql, "CREATE OR REPLACE FUNCTION public.trg_notify_refund_processed");
    expect(fn).toContain("'payment.refund_processed'");
    expect(fn).toContain("'Refund Processed'");
    expect(fn).toContain("'Your refund has been successfully processed.'");
    expect(fn).toContain("payment_transactions");
    expect(fn).toContain("payment_orders");
    expect(fn).toContain("v_booking_id");
  });

  /* ---------------------------------------------------------------- */
  /* G. Kundli                                                        */
  /* ---------------------------------------------------------------- */

  it("9. kundli status transitions notify the customer, pre-payment states stay silent", () => {
    const fn = functionBody(sql, "CREATE OR REPLACE FUNCTION public.trg_notify_kundli_status");
    expect(fn).toContain("'kundli.order_status'");
    expect(fn).toContain("'Kundli Order Updated'");
    expect(fn).toContain("document_uploaded");
    expect(fn).toContain("completed");
    expect(fn).toContain("'kundli.order_status:' || NEW.id::text || ':' || NEW.status::text");
    // ELSE NULL => draft / payment_pending produce nothing.
    expect(fn).toMatch(/ELSE NULL/);
    expect(fn).not.toContain("payment_pending'::public.kundli_order_status\n            THEN");
  });

  /* ---------------------------------------------------------------- */
  /* Atomicity and failure isolation                                  */
  /* ---------------------------------------------------------------- */

  it("10. failed transactions cannot leave notification records", () => {
    // Triggers execute in the caller's transaction; no autonomous commits.
    expect(sql).not.toMatch(/dblink|pg_background/i);
    expect(sql).not.toMatch(/^\s*(COMMIT|ROLLBACK)\s*;/im);
    // Every producer is a trigger fired from the authoritative write.
    const triggers = sql.match(/CREATE TRIGGER/g) ?? [];
    expect(triggers).toHaveLength(3);
  });

  it("notification failure can never reverse a completed payment/refund", () => {
    const producers = [
      functionBody(sql, "CREATE OR REPLACE FUNCTION public.trg_notify_booking_event"),
      functionBody(sql, "CREATE OR REPLACE FUNCTION public.trg_notify_refund_processed"),
      functionBody(sql, "CREATE OR REPLACE FUNCTION public.trg_notify_kundli_status"),
    ];
    for (const body of producers) {
      expect(body).toContain("EXCEPTION WHEN OTHERS THEN");
      expect(body).toContain("RAISE WARNING");
      expect(body).not.toContain("RAISE EXCEPTION");
    }
  });

  it("webhook retries cannot duplicate a notification", () => {
    // All three producers pass a deterministic event_key.
    const keys = sql.match(/'[a-z_.:]+:' \|\|/g) ?? [];
    expect(keys.length).toBeGreaterThanOrEqual(6);
    // confirm_booking_payment idempotency is preserved: no function is redefined here.
    expect(sql).not.toMatch(/CREATE OR REPLACE FUNCTION public\.(confirm_booking_payment|cancel_booking_and_calculate_refund|pandit_cancel_booking|request_booking_reschedule|create_or_validate_booking|reconcile_processed_refund)/);
  });

  /* ---------------------------------------------------------------- */
  /* 12. Type vocabulary matches the UI navigation map                */
  /* ---------------------------------------------------------------- */

  it("12. every produced type is understood by the notification centre", () => {
    const known = new Set(Object.keys(NOTIFICATION_NAV_MAP));
    const produced = [
      "booking.confirmed",
      "booking.pandit_assigned",
      "booking.cancelled",
      "booking.rescheduled",
      "payment.refund_processed",
      "kundli.order_status",
    ];
    for (const type of produced) {
      expect(sql).toContain(`'${type}'`);
      expect(known.has(type)).toBe(true);
    }
  });

  /* ---------------------------------------------------------------- */
  /* 13 + security                                                    */
  /* ---------------------------------------------------------------- */

  it("13. does not weaken RLS — no policy changes, existing policies intact", () => {
    expect(sql).not.toMatch(/CREATE POLICY|DROP POLICY|ALTER POLICY|DISABLE ROW LEVEL SECURITY/i);
    // Helpers are not callable by client roles.
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION public\.create_in_app_notification[\s\S]*FROM PUBLIC, anon, authenticated/
    );
    expect(sql).toContain("SECURITY DEFINER");
    // Hardened: empty search_path forces every reference to stay qualified.
    expect(sql).toContain("SET search_path = ''");
    expect(sql).not.toContain("SET search_path = public");
  });

  it("14. requires an event key and never inserts without one", () => {
    const helper = functionBody(sql, "CREATE OR REPLACE FUNCTION public.create_in_app_notification");
    expect(helper).toContain("p_event_key IS NULL");
    expect(helper).toContain("btrim(p_event_key) = ''");
    expect(helper).toContain("RAISE EXCEPTION");
    // The guard must run before the insert statement.
    expect(helper.indexOf("RAISE EXCEPTION")).toBeLessThan(helper.indexOf("INSERT INTO public.notifications"));
    expect(helper).toContain("ON CONFLICT (event_key) DO NOTHING");
  });

  it("15. the guard wraps recipient resolution, not just the insert", () => {
    const booking = functionBody(sql, "CREATE OR REPLACE FUNCTION public.trg_notify_booking_event");
    const refund = functionBody(sql, "CREATE OR REPLACE FUNCTION public.trg_notify_refund_processed");
    const kundli = functionBody(sql, "CREATE OR REPLACE FUNCTION public.trg_notify_kundli_status");

    for (const body of [booking, refund, kundli]) {
      const guard = body.indexOf("BEGIN");
      const handler = body.indexOf("EXCEPTION WHEN OTHERS THEN");
      expect(guard).toBeGreaterThan(-1);
      expect(handler).toBeGreaterThan(guard);
    }

    // Every notification-only operation must appear after the guard opens.
    const bookingGuard = booking.indexOf("BEGIN");
    for (const op of [
      "SELECT pp.user_id INTO v_pandit_user",
      "v_customer_user := NEW.customer_id",
      "v_booking_label :=",
      "PERFORM public.create_in_app_notification",
    ]) {
      const at = booking.indexOf(op);
      expect(at).toBeGreaterThan(bookingGuard);
    }
    expect(booking.indexOf("SELECT pp.user_id INTO v_pandit_user")).toBeLessThan(
      booking.indexOf("EXCEPTION WHEN OTHERS THEN")
    );

    const refundHandler = refund.indexOf("EXCEPTION WHEN OTHERS THEN");
    expect(refund.indexOf("SELECT po.booking_id, b.customer_id")).toBeLessThan(refundHandler);

    const kundliHandler = kundli.indexOf("EXCEPTION WHEN OTHERS THEN");
    expect(kundli.indexOf("CASE NEW.status")).toBeLessThan(kundliHandler);
  });

  it("16. suppresses both cancellation notifications for payment_pending aborts", () => {
    const fn = functionBody(sql, "CREATE OR REPLACE FUNCTION public.trg_notify_booking_event");
    expect(fn).toContain("OLD.status = 'payment_pending'::public.booking_status");
    // The pre-payment guard must be inside the cancelled branch, before the
    // first cancellation insert, so neither recipient is notified.
    const cancelledAt = fn.indexOf("NEW.status = 'cancelled'::public.booking_status");
    const guardAt = fn.indexOf("OLD.status = 'payment_pending'::public.booking_status");
    const firstCancelInsert = fn.indexOf("'booking.cancelled:customer:'");
    expect(guardAt).toBeGreaterThan(cancelledAt);
    expect(guardAt).toBeLessThan(firstCancelInsert);
    // Post-payment cancellations keep notifying both parties.
    expect(fn).toContain("'booking.cancelled:pandit:' || NEW.id::text");
  });

  it("keeps the client read/write surface free of notification inserts", () => {
    const service = notificationsService as unknown as Record<string, unknown>;
    expect(Object.keys(service).sort()).toEqual(
      ["fetchPage", "fetchUnreadCount", "markAsRead", "markManyAsRead"].sort()
    );
  });

  it("performs no historical backfill", () => {
    // No INSERT ... SELECT, no UPDATE of existing notifications.
    expect(sql).not.toMatch(/INSERT INTO public\.notifications[\s\S]{0,400}SELECT/i);
    expect(sql).not.toMatch(/UPDATE public\.notifications/i);
    expect(sql).not.toMatch(/DELETE FROM public\.notifications/i);
  });

  it("scopes recipients to the actual booking/order/customer relationship", () => {
    expect(sql).toContain("v_customer_user := NEW.customer_id");
    expect(sql).toContain("SELECT pp.user_id INTO v_pandit_user");
    expect(sql).toContain("SELECT po.booking_id, b.customer_id");
    expect(sql).toContain("NEW.customer_id"); // kundli recipient
  });
});
