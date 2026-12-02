-- =============================================================================
-- Migration: 086_pandit_lifecycle_notification_producers.sql
-- Description: Coverage Phase 2 — Pandit lifecycle, onboarding, verification,
--              Kundli assignment, payout and review notification producers.
--
-- Reuses the 084 writer (public.create_in_app_notification) and the 084/085
-- conventions verbatim:
--   * channel is always written as 'in_app' by the writer itself
--   * every row carries a required, globally unique event_key
--   * recipient_id is resolved from the real relationship, never from the client
--   * the acting user is excluded where the actor could be the recipient
--   * SECURITY DEFINER + SET search_path = '' with fully qualified references
--   * EXECUTE revoked from PUBLIC, anon and authenticated on every new function
--   * every notification-only operation (recipient lookup, copy selection, the
--     insert) sits inside a BEGIN … EXCEPTION guard, so a notification defect
--     raises a WARNING and can never roll back the business transaction
--
-- No existing table, column, policy, grant, index or migration is modified. This
-- file is purely additive: nine new functions and nine new triggers.
--
-- Business transitions that are DELIBERATELY silent (documented in the report):
--   * pandit application submitted — the applicant is the actor, and the wizard
--     already shows the submitted state
--   * pandit documents approved automatically during application approval — that
--     is internal bookkeeping, not a Pandit decision
--   * temple association created in 'pending' state
--   * Kundli order created while still unpaid
--   * payout queued / approved / processing (only the authoritative paid state
--     notifies)
--   * booking completion — the Pandit performs that action themselves
--
-- Status: UNRELEASED. Apply manually through the Supabase SQL Editor after 085.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. Pre-execution verification (read-only)
-- -----------------------------------------------------------------------------
-- Every row must read true on a schema that is at migration 085. If any row
-- reads false, STOP: the schema is not the one this migration was validated
-- against. Nothing here writes data and nothing here can block the DDL below.
SELECT 'table public.notifications exists' AS check_name,
       to_regclass('public.notifications') IS NOT NULL AS ok
UNION ALL
SELECT 'notifications.event_key exists (084 applied)',
       EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'notifications'
             AND column_name = 'event_key'
       )
UNION ALL
SELECT 'writer public.create_in_app_notification exists',
       to_regprocedure('public.create_in_app_notification(uuid,text,text,text,uuid,text)') IS NOT NULL
UNION ALL
SELECT 'table public.pandit_applications exists',
       to_regclass('public.pandit_applications') IS NOT NULL
UNION ALL
SELECT 'table public.pandit_documents exists',
       to_regclass('public.pandit_documents') IS NOT NULL
UNION ALL
SELECT 'table public.pandit_bank_accounts exists',
       to_regclass('public.pandit_bank_accounts') IS NOT NULL
UNION ALL
SELECT 'table public.pandit_temples exists',
       to_regclass('public.pandit_temples') IS NOT NULL
UNION ALL
SELECT 'table public.temple_addition_requests exists',
       to_regclass('public.temple_addition_requests') IS NOT NULL
UNION ALL
SELECT 'table public.pandit_profiles exists',
       to_regclass('public.pandit_profiles') IS NOT NULL
UNION ALL
SELECT 'table public.kundli_orders exists',
       to_regclass('public.kundli_orders') IS NOT NULL
UNION ALL
SELECT 'table public.pandit_payouts exists',
       to_regclass('public.pandit_payouts') IS NOT NULL
UNION ALL
SELECT 'table public.reviews exists',
       to_regclass('public.reviews') IS NOT NULL
UNION ALL
SELECT 'enum pandit_application_status has approved/rejected',
       (SELECT count(*) = 2 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
        WHERE t.typname = 'pandit_application_status'
          AND e.enumlabel IN ('approved', 'rejected'))
UNION ALL
SELECT 'enum document_verification_status has rejected',
       EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
               WHERE t.typname = 'document_verification_status' AND e.enumlabel = 'rejected')
UNION ALL
SELECT 'enum bank_account_verification_status has verified/rejected',
       (SELECT count(*) = 2 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
        WHERE t.typname = 'bank_account_verification_status'
          AND e.enumlabel IN ('verified', 'rejected'))
UNION ALL
SELECT 'enum pandit_temple_association_status has approved/rejected',
       (SELECT count(*) = 2 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
        WHERE t.typname = 'pandit_temple_association_status'
          AND e.enumlabel IN ('approved', 'rejected'))
UNION ALL
SELECT 'enum pandit_verification_status has suspended',
       EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
               WHERE t.typname = 'pandit_verification_status' AND e.enumlabel = 'suspended')
UNION ALL
SELECT 'enum payout_status has paid',
       EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
               WHERE t.typname = 'payout_status' AND e.enumlabel = 'paid')
UNION ALL
SELECT 'RLS enabled on public.notifications',
       COALESCE((
           SELECT c.relrowsecurity FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relname = 'notifications'
       ), false)
UNION ALL
SELECT 'no 086 producer already installed (expected true)',
       NOT EXISTS (
           SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND p.proname = 'trg_notify_pandit_application_reviewed'
       );

-- -----------------------------------------------------------------------------
-- 1. Pandit application approved / rejected
-- -----------------------------------------------------------------------------
-- A rejected applicant is still a customer, so the recipient is the applicant's
-- profile id (pandit_applications.user_id), not a pandit_profiles row.
-- The admin-authored rejection reason is included (truncated) because it is the
-- only actionable information the applicant has; no other admin data is exposed.
-- The event key includes the review timestamp so a resubmission that is decided
-- again produces a new, genuine notification instead of being deduplicated away.
CREATE OR REPLACE FUNCTION public.trg_notify_pandit_application_reviewed()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor  UUID;
    v_reason TEXT;
BEGIN
    BEGIN
        IF NEW.user_id IS NULL THEN
            RETURN NEW;
        END IF;

        BEGIN
            v_actor := auth.uid();
        EXCEPTION WHEN OTHERS THEN
            v_actor := NULL;
        END;

        -- Actor exclusion: an applicant reviewing their own application is
        -- impossible in the product, but the rule is kept consistent with 084.
        IF v_actor IS NOT NULL AND v_actor = NEW.user_id THEN
            RETURN NEW;
        END IF;

        IF NEW.status = 'approved'::public.pandit_application_status THEN
            PERFORM public.create_in_app_notification(
                NEW.user_id,
                'pandit.application_approved',
                'Application Approved',
                'Congratulations! Your Pandit application has been approved.',
                NULL,
                'pandit.application_approved:' || NEW.id::text
                    || ':' || COALESCE(EXTRACT(EPOCH FROM NEW.approved_at)::bigint, 0)::text
            );

        ELSIF NEW.status = 'rejected'::public.pandit_application_status THEN
            v_reason := NULLIF(btrim(COALESCE(NEW.rejection_reason, '')), '');

            PERFORM public.create_in_app_notification(
                NEW.user_id,
                'pandit.application_rejected',
                'Application Not Approved',
                'Your Pandit application was not approved.'
                    || CASE
                           WHEN v_reason IS NULL THEN ''
                           ELSE ' Reason: ' || left(v_reason, 200)
                       END,
                NULL,
                'pandit.application_rejected:' || NEW.id::text
                    || ':' || COALESCE(EXTRACT(EPOCH FROM NEW.reviewed_at)::bigint, 0)::text
            );
        END IF;

    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'in-app notification skipped for pandit application %: %', NEW.id, SQLERRM;
    END;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_notify_pandit_application_reviewed() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_notify_pandit_application_reviewed ON public.pandit_applications;
CREATE TRIGGER trg_notify_pandit_application_reviewed
    AFTER UPDATE OF status ON public.pandit_applications
    FOR EACH ROW
    WHEN (NEW.status IN ('approved'::public.pandit_application_status,
                         'rejected'::public.pandit_application_status)
          AND OLD.status IS DISTINCT FROM NEW.status)
    EXECUTE FUNCTION public.trg_notify_pandit_application_reviewed();

-- -----------------------------------------------------------------------------
-- 2. Document rejected / more information required
-- -----------------------------------------------------------------------------
-- No current RPC writes document_verification_status='rejected': documents are
-- only auto-approved inside approve_pandit_application. This producer is
-- therefore dormant until an admin document-review RPC exists, and is written
-- against the authoritative transition so it starts working the moment one does.
-- The copy never names the document type or storage path.
CREATE OR REPLACE FUNCTION public.trg_notify_pandit_document_rejected()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user UUID;
BEGIN
    BEGIN
        SELECT pp.user_id INTO v_user
        FROM public.pandit_profiles pp
        WHERE pp.id = NEW.pandit_id;

        IF v_user IS NULL THEN
            RETURN NEW;
        END IF;

        PERFORM public.create_in_app_notification(
            v_user,
            'pandit.documents_action_required',
            'Document Action Required',
            'One of your submitted documents needs attention. Please review and upload it again.',
            NULL,
            'pandit.documents_action_required:' || NEW.id::text
                || ':' || COALESCE(EXTRACT(EPOCH FROM NEW.reviewed_at)::bigint, 0)::text
        );
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'in-app notification skipped for pandit document %: %', NEW.id, SQLERRM;
    END;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_notify_pandit_document_rejected() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_notify_pandit_document_rejected ON public.pandit_documents;
CREATE TRIGGER trg_notify_pandit_document_rejected
    AFTER UPDATE OF verification_status ON public.pandit_documents
    FOR EACH ROW
    WHEN (NEW.verification_status = 'rejected'::public.document_verification_status
          AND OLD.verification_status IS DISTINCT FROM 'rejected'::public.document_verification_status)
    EXECUTE FUNCTION public.trg_notify_pandit_document_rejected();

-- -----------------------------------------------------------------------------
-- 3. Bank account verified / rejected
-- -----------------------------------------------------------------------------
-- Only the authoritative committed decision notifies. The copy states the
-- outcome only: no account number, IFSC, UPI id or admin identity is included.
CREATE OR REPLACE FUNCTION public.trg_notify_pandit_bank_reviewed()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user UUID;
BEGIN
    BEGIN
        SELECT pp.user_id INTO v_user
        FROM public.pandit_profiles pp
        WHERE pp.id = NEW.pandit_id;

        IF v_user IS NULL THEN
            RETURN NEW;
        END IF;

        IF NEW.verification_status = 'verified'::public.bank_account_verification_status THEN
            PERFORM public.create_in_app_notification(
                v_user,
                'pandit.bank_verified',
                'Bank Account Verified',
                'Your payout bank account has been verified. You can now receive payouts.',
                NULL,
                'pandit.bank_verified:' || NEW.id::text
                    || ':' || COALESCE(EXTRACT(EPOCH FROM NEW.verified_at)::bigint, 0)::text
            );
        ELSE
            PERFORM public.create_in_app_notification(
                v_user,
                'pandit.bank_rejected',
                'Bank Verification Failed',
                'Your payout bank account could not be verified. Please update your bank details and try again.',
                NULL,
                'pandit.bank_rejected:' || NEW.id::text
                    || ':' || COALESCE(EXTRACT(EPOCH FROM NEW.verified_at)::bigint, 0)::text
            );
        END IF;
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'in-app notification skipped for pandit bank account %: %', NEW.id, SQLERRM;
    END;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_notify_pandit_bank_reviewed() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_notify_pandit_bank_reviewed ON public.pandit_bank_accounts;
CREATE TRIGGER trg_notify_pandit_bank_reviewed
    AFTER UPDATE OF verification_status ON public.pandit_bank_accounts
    FOR EACH ROW
    WHEN (NEW.verification_status IN ('verified'::public.bank_account_verification_status,
                                      'rejected'::public.bank_account_verification_status)
          AND OLD.verification_status IS DISTINCT FROM NEW.verification_status)
    EXECUTE FUNCTION public.trg_notify_pandit_bank_reviewed();

-- -----------------------------------------------------------------------------
-- 4. Temple association approved / rejected
-- -----------------------------------------------------------------------------
-- Covers both review paths without double-notifying:
--   * admin_review_temple_request(approve) inserts/updates pandit_temples to
--     'approved' -> this trigger fires once (the request row itself is silent on
--     approval, see section 5)
--   * admin_review_pandit_temple flips an existing association -> this trigger
-- A pending association creation notifies nobody.
CREATE OR REPLACE FUNCTION public.trg_notify_pandit_temple_reviewed()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user  UUID;
    v_temple TEXT;
BEGIN
    BEGIN
        -- The transition filter lives in the body, not the WHEN clause: an
        -- INSERT trigger's WHEN condition may not reference OLD.
        IF TG_OP = 'UPDATE' AND OLD.status IS NOT DISTINCT FROM NEW.status THEN
            RETURN NEW;
        END IF;

        SELECT pp.user_id INTO v_user
        FROM public.pandit_profiles pp
        WHERE pp.id = NEW.pandit_id;

        SELECT t.name INTO v_temple
        FROM public.temples t
        WHERE t.id = NEW.temple_id;

        IF v_user IS NULL THEN
            RETURN NEW;
        END IF;

        v_temple := COALESCE(NULLIF(btrim(v_temple), ''), 'temple');

        IF NEW.status = 'approved'::public.pandit_temple_association_status THEN
            PERFORM public.create_in_app_notification(
                v_user,
                'pandit.temple_approved',
                'Temple Association Approved',
                'Temple association approved: ' || v_temple || '.',
                NULL,
                'pandit.temple_approved:' || NEW.pandit_id::text
                    || ':' || NEW.temple_id::text
                    || ':' || COALESCE(EXTRACT(EPOCH FROM NEW.reviewed_at)::bigint, 0)::text
            );
        ELSE
            PERFORM public.create_in_app_notification(
                v_user,
                'pandit.temple_rejected',
                'Temple Association Not Approved',
                'Temple association not approved: ' || v_temple || '.',
                NULL,
                'pandit.temple_rejected:' || NEW.pandit_id::text
                    || ':' || NEW.temple_id::text
                    || ':' || COALESCE(EXTRACT(EPOCH FROM NEW.reviewed_at)::bigint, 0)::text
            );
        END IF;
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'in-app notification skipped for pandit temple association %: %', NEW.id, SQLERRM;
    END;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_notify_pandit_temple_reviewed() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_notify_pandit_temple_reviewed ON public.pandit_temples;
CREATE TRIGGER trg_notify_pandit_temple_reviewed
    AFTER INSERT OR UPDATE OF status ON public.pandit_temples
    FOR EACH ROW
    WHEN (NEW.status IN ('approved'::public.pandit_temple_association_status,
                         'rejected'::public.pandit_temple_association_status))
    EXECUTE FUNCTION public.trg_notify_pandit_temple_reviewed();

-- -----------------------------------------------------------------------------
-- 5. Temple addition request rejected
-- -----------------------------------------------------------------------------
-- A rejected request creates no association, so the rejection would otherwise
-- be invisible. Approval is handled by section 4 and is deliberately not
-- duplicated here.
CREATE OR REPLACE FUNCTION public.trg_notify_temple_request_rejected()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user  UUID;
    v_temple TEXT;
BEGIN
    BEGIN
        SELECT pp.user_id INTO v_user
        FROM public.pandit_profiles pp
        WHERE pp.id = NEW.pandit_id;

        IF v_user IS NULL THEN
            RETURN NEW;
        END IF;

        v_temple := COALESCE(NULLIF(btrim(NEW.name), ''), 'temple');

        PERFORM public.create_in_app_notification(
            v_user,
            'pandit.temple_rejected',
            'Temple Association Not Approved',
            'Temple association not approved: ' || v_temple || '.',
            NULL,
            'pandit.temple_rejected:request:' || NEW.id::text
        );
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'in-app notification skipped for temple request %: %', NEW.id, SQLERRM;
    END;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_notify_temple_request_rejected() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_notify_temple_request_rejected ON public.temple_addition_requests;
CREATE TRIGGER trg_notify_temple_request_rejected
    AFTER UPDATE OF status ON public.temple_addition_requests
    FOR EACH ROW
    WHEN (NEW.status = 'rejected'::public.pandit_temple_association_status
          AND OLD.status IS DISTINCT FROM 'rejected'::public.pandit_temple_association_status)
    EXECUTE FUNCTION public.trg_notify_temple_request_rejected();

-- -----------------------------------------------------------------------------
-- 6. Account suspended / reactivated
-- -----------------------------------------------------------------------------
-- Driven by the authoritative verification_status transition written by
-- admin_suspend_pandit / admin_reactivate_pandit. The admin's reason is never
-- copied into the notification: it is internal moderation context.
CREATE OR REPLACE FUNCTION public.trg_notify_pandit_verification_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    BEGIN
        IF NEW.user_id IS NULL THEN
            RETURN NEW;
        END IF;

        IF NEW.verification_status = 'suspended'::public.pandit_verification_status THEN
            PERFORM public.create_in_app_notification(
                NEW.user_id,
                'pandit.account_suspended',
                'Account Suspended',
                'Your Pandit account has been suspended. Please contact Kashi Veda support for details.',
                NULL,
                'pandit.account_suspended:' || NEW.id::text
                    || ':' || COALESCE(EXTRACT(EPOCH FROM NEW.updated_at)::bigint, 0)::text
            );
        ELSIF NEW.verification_status = 'approved'::public.pandit_verification_status
              AND OLD.verification_status = 'suspended'::public.pandit_verification_status THEN
            PERFORM public.create_in_app_notification(
                NEW.user_id,
                'pandit.account_reactivated',
                'Account Reactivated',
                'Your Pandit account has been reactivated. You can receive bookings again.',
                NULL,
                'pandit.account_reactivated:' || NEW.id::text
                    || ':' || COALESCE(EXTRACT(EPOCH FROM NEW.updated_at)::bigint, 0)::text
            );
        END IF;
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'in-app notification skipped for pandit profile %: %', NEW.id, SQLERRM;
    END;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_notify_pandit_verification_change() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_notify_pandit_verification_change ON public.pandit_profiles;
CREATE TRIGGER trg_notify_pandit_verification_change
    AFTER UPDATE OF verification_status ON public.pandit_profiles
    FOR EACH ROW
    WHEN (NEW.verification_status = 'suspended'::public.pandit_verification_status
          OR (OLD.verification_status = 'suspended'::public.pandit_verification_status
              AND NEW.verification_status = 'approved'::public.pandit_verification_status))
    EXECUTE FUNCTION public.trg_notify_pandit_verification_change();

-- -----------------------------------------------------------------------------
-- 7. Kundli order assigned / reassigned
-- -----------------------------------------------------------------------------
-- The customer-facing kundli.order_status producer from 084 is untouched.
--
-- Assignment becomes real when the order is paid (or later in its lifecycle).
-- An unpaid order is silent, so an abandoned Kundli checkout never tells a
-- Pandit about work that does not exist. The notification therefore fires on:
--   * a new order that is already past payment (INSERT, test/backfill paths)
--   * payment_pending -> paid while a Pandit is assigned
--   * a genuine reassignment of an already-active order (new Pandit only)
-- The previous Pandit is never notified as if they had been newly assigned.
CREATE OR REPLACE FUNCTION public.trg_notify_kundli_assigned()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user             UUID;
    v_new_assignment   BOOLEAN;
    v_became_active    BOOLEAN;
BEGIN
    BEGIN
        IF NEW.pandit_id IS NULL THEN
            RETURN NEW;
        END IF;

        -- Unpaid and cancelled orders are not work yet.
        IF NEW.status IN ('payment_pending'::public.kundli_order_status,
                          'cancelled'::public.kundli_order_status) THEN
            RETURN NEW;
        END IF;

        SELECT pp.user_id INTO v_user
        FROM public.pandit_profiles pp
        WHERE pp.id = NEW.pandit_id;

        IF v_user IS NULL THEN
            RETURN NEW;
        END IF;

        v_new_assignment := (TG_OP = 'INSERT')
            OR (OLD.pandit_id IS DISTINCT FROM NEW.pandit_id);

        v_became_active := (TG_OP = 'UPDATE')
            AND OLD.status = 'payment_pending'::public.kundli_order_status
            AND NEW.status IS DISTINCT FROM OLD.status;

        IF NOT (v_new_assignment OR v_became_active) THEN
            RETURN NEW;
        END IF;

        PERFORM public.create_in_app_notification(
            v_user,
            'kundli.assigned',
            'New Kundli Assigned',
            'A new Kundli order has been assigned to you. Open your Kundli queue to review it.',
            NULL, -- related_booking_id references bookings, not kundli orders
            'kundli.assigned:' || NEW.id::text
                || ':' || NEW.pandit_id::text
                || ':' || COALESCE(EXTRACT(EPOCH FROM NEW.updated_at)::bigint, 0)::text
        );
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'in-app notification skipped for kundli order %: %', NEW.id, SQLERRM;
    END;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_notify_kundli_assigned() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_notify_kundli_assigned ON public.kundli_orders;
CREATE TRIGGER trg_notify_kundli_assigned
    AFTER INSERT OR UPDATE OF pandit_id, status ON public.kundli_orders
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_notify_kundli_assigned();

-- -----------------------------------------------------------------------------
-- 8. Payout marked paid
-- -----------------------------------------------------------------------------
-- record_manual_pandit_payout settles every eligible payout in ONE statement, so
-- a row-level producer would send a Pandit a dozen notifications for a single
-- bank transfer. This is a statement-level trigger with a transition table: it
-- aggregates per Pandit and per settlement instant, producing exactly one
-- notification carrying the total amount.
--
-- Queued, approved and processing payouts notify nobody. No bank detail,
-- transaction reference or admin identity is exposed.
CREATE OR REPLACE FUNCTION public.trg_notify_payout_paid()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    r      RECORD;
    v_user UUID;
BEGIN
    BEGIN
        FOR r IN
            SELECT np.pandit_id,
                   COALESCE(np.confirmed_at, now()) AS paid_at,
                   SUM(np.net_amount) AS total_amount
            FROM new_payouts np
            WHERE np.status = 'paid'::public.payout_status
            GROUP BY np.pandit_id, COALESCE(np.confirmed_at, now())
        LOOP
            SELECT pp.user_id INTO v_user
            FROM public.pandit_profiles pp
            WHERE pp.id = r.pandit_id;

            IF v_user IS NULL THEN
                CONTINUE;
            END IF;

            PERFORM public.create_in_app_notification(
                v_user,
                'pandit.payout_paid',
                'Payout Marked Paid',
                'Your payout has been marked as paid: ₹'
                    || to_char(r.total_amount, 'FM999999990.00'),
                NULL,
                'pandit.payout_paid:' || r.pandit_id::text
                    || ':' || EXTRACT(EPOCH FROM r.paid_at)::bigint::text
            );
        END LOOP;
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'in-app notification skipped for pandit payouts: %', SQLERRM;
    END;

    RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_notify_payout_paid() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_notify_payout_paid ON public.pandit_payouts;
CREATE TRIGGER trg_notify_payout_paid
    AFTER UPDATE ON public.pandit_payouts
    REFERENCING NEW TABLE AS new_payouts
    FOR EACH STATEMENT
    EXECUTE FUNCTION public.trg_notify_payout_paid();

-- -----------------------------------------------------------------------------
-- 9. New customer review
-- -----------------------------------------------------------------------------
-- The customer is the actor, so the reviewer's identity and the review text are
-- never copied into the notification. Only published reviews notify.
CREATE OR REPLACE FUNCTION public.trg_notify_review_received()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user UUID;
BEGIN
    BEGIN
        SELECT pp.user_id INTO v_user
        FROM public.pandit_profiles pp
        WHERE pp.id = NEW.pandit_id;

        IF v_user IS NULL THEN
            RETURN NEW;
        END IF;

        PERFORM public.create_in_app_notification(
            v_user,
            'pandit.review_received',
            'New Customer Review',
            'You received a new customer review. Open your profile to read it.',
            NULL,
            'pandit.review_received:' || NEW.id::text
        );
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'in-app notification skipped for review %: %', NEW.id, SQLERRM;
    END;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_notify_review_received() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_notify_review_received ON public.reviews;
CREATE TRIGGER trg_notify_review_received
    AFTER INSERT ON public.reviews
    FOR EACH ROW
    WHEN (NEW.visibility_status = 'published'::public.review_visibility_status)
    EXECUTE FUNCTION public.trg_notify_review_received();

-- -----------------------------------------------------------------------------
-- 10. Post-execution verification (read-only, cannot fail the migration)
-- -----------------------------------------------------------------------------
-- Emits NOTICE/WARNING only; it never raises, so it cannot undo a committed
-- migration. Expected: eleven OK notices and no FAIL warnings.
DO $verify$
DECLARE
    v_ok    BOOLEAN;
    v_n     INTEGER;
    v_names TEXT[] := ARRAY[
        'trg_notify_pandit_application_reviewed',
        'trg_notify_pandit_document_rejected',
        'trg_notify_pandit_bank_reviewed',
        'trg_notify_pandit_temple_reviewed',
        'trg_notify_temple_request_rejected',
        'trg_notify_pandit_verification_change',
        'trg_notify_kundli_assigned',
        'trg_notify_payout_paid',
        'trg_notify_review_received'
    ];
    v_fn    TEXT;
    v_msg   TEXT;
BEGIN
    FOREACH v_fn IN ARRAY v_names LOOP
        SELECT count(*) INTO v_n
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = v_fn
          AND p.prosecdef
          AND 'search_path=""' = ANY (COALESCE(p.proconfig, ARRAY[]::TEXT[]));

        v_msg := format('function public.%s is SECURITY DEFINER with search_path=''''', v_fn);
        IF v_n = 1 THEN RAISE NOTICE 'OK   %', v_msg;
        ELSE RAISE WARNING 'FAIL % (matches=%)', v_msg, v_n; END IF;

        SELECT count(*) INTO v_n
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = v_fn
          AND (has_function_privilege('anon', p.oid, 'EXECUTE')
               OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));

        v_msg := format('public.%s is not executable by anon/authenticated', v_fn);
        IF v_n = 0 THEN RAISE NOTICE 'OK   %', v_msg;
        ELSE RAISE WARNING 'FAIL % (granted=%)', v_msg, v_n; END IF;
    END LOOP;

    SELECT count(*) INTO v_n
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace ns ON ns.oid = c.relnamespace
    WHERE ns.nspname = 'public' AND NOT t.tgisinternal
      AND t.tgname = ANY (v_names);
    v_msg := 'all nine Phase 2 triggers attached';
    IF v_n = 9 THEN RAISE NOTICE 'OK   %', v_msg;
    ELSE RAISE WARNING 'FAIL % (attached=%)', v_msg, v_n; END IF;

    -- 084 and 085 producers must still be attached (3 + 4).
    SELECT count(*) INTO v_n
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace ns ON ns.oid = c.relnamespace
    WHERE ns.nspname = 'public' AND NOT t.tgisinternal
      AND t.tgname IN (
          'trg_notify_booking_event',
          'trg_notify_refund_processed',
          'trg_notify_kundli_status',
          'trg_notify_payment_order_event',
          'trg_notify_refund_initiated',
          'trg_notify_refund_failed',
          'trg_notify_booking_completed'
      );
    v_msg := '084 and 085 producers are still attached';
    IF v_n = 7 THEN RAISE NOTICE 'OK   %', v_msg;
    ELSE RAISE WARNING 'FAIL % (attached=%)', v_msg, v_n; END IF;

    SELECT COALESCE(c.relrowsecurity, false) INTO v_ok
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'notifications';
    IF COALESCE(v_ok, false) THEN RAISE NOTICE 'OK   RLS still enabled on public.notifications';
    ELSE RAISE WARNING 'FAIL RLS is disabled on public.notifications'; END IF;

    SELECT count(*) INTO v_n
    FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'notifications';
    IF v_n = 3 THEN RAISE NOTICE 'OK   notifications still has 3 RLS policies';
    ELSE RAISE WARNING 'FAIL notifications policy count is %, expected 3', v_n; END IF;

    IF NOT has_table_privilege('authenticated', 'public.notifications', 'INSERT') THEN
        RAISE NOTICE 'OK   authenticated still cannot insert notifications directly';
    ELSE
        RAISE WARNING 'FAIL authenticated can insert notifications directly';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'public' AND tablename = 'notifications' AND cmd = 'INSERT'
    ) THEN
        RAISE NOTICE 'OK   notifications still has no INSERT policy';
    ELSE
        RAISE WARNING 'FAIL notifications now has an INSERT policy';
    END IF;

    SELECT count(*) INTO v_n FROM public.notifications;
    RAISE NOTICE 'INFO notification row count after migration: % (unchanged by 086)', v_n;
END;
$verify$;

-- -----------------------------------------------------------------------------
-- 11. Recovery plan
-- -----------------------------------------------------------------------------
-- Migration 086 is object-only and additive: no DML, no backfill, no historical
-- notification is read or written. Every statement is re-runnable
-- (CREATE OR REPLACE FUNCTION, DROP TRIGGER IF EXISTS + CREATE TRIGGER), and the
-- Supabase SQL Editor runs the script in one transaction, so a mid-script error
-- leaves the schema exactly as it was before 086.
--
-- If the script errors:
--   1. Read the failing statement from the editor output.
--   2. Fix nothing by hand. The transaction rolled back; the schema is still at
--      085 state. Re-paste the corrected file in a NEW query tab and run it.
--
-- If post-execution verification emitted a WARNING, the migration committed but
-- a check failed. Inspect with:
--   SELECT p.proname, p.prosecdef, p.proconfig
--   FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--   WHERE n.nspname = 'public' AND p.proname LIKE 'trg_notify_%'
--   ORDER BY p.proname;
--
-- To disable Phase 2 without touching data or earlier phases:
--   DROP TRIGGER IF EXISTS trg_notify_pandit_application_reviewed ON public.pandit_applications;
--   DROP TRIGGER IF EXISTS trg_notify_pandit_document_rejected   ON public.pandit_documents;
--   DROP TRIGGER IF EXISTS trg_notify_pandit_bank_reviewed       ON public.pandit_bank_accounts;
--   DROP TRIGGER IF EXISTS trg_notify_pandit_temple_reviewed     ON public.pandit_temples;
--   DROP TRIGGER IF EXISTS trg_notify_temple_request_rejected    ON public.temple_addition_requests;
--   DROP TRIGGER IF EXISTS trg_notify_pandit_verification_change ON public.pandit_profiles;
--   DROP TRIGGER IF EXISTS trg_notify_kundli_assigned            ON public.kundli_orders;
--   DROP TRIGGER IF EXISTS trg_notify_payout_paid                ON public.pandit_payouts;
--   DROP TRIGGER IF EXISTS trg_notify_review_received            ON public.reviews;
-- Re-running this migration re-creates them. No notification row is ever
-- deleted by any step above.
-- -----------------------------------------------------------------------------
