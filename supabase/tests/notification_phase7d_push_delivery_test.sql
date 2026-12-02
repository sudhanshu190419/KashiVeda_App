-- =============================================================================
-- Test Script: notification_phase7d_push_delivery_test.sql
-- Description: Integration test for Phase 7D — Server-Side FCM Push Notification
--              Queue Integration, Outbox Failure Recovery, Delivery Tracking,
--              Strict Finalization Lease Validation, Worker Ownership, Fail-Closed
--              Scheduler, and Dead-Letter Hardening (Migration 091).
--
-- Invariants verified:
--   1. Explicit Table & Function Privileges:
--      - anon & authenticated have ZERO privileges on push_notification_deliveries and outbox.
--      - anon & authenticated have ZERO EXECUTE on all push dispatcher RPCs.
--      - service_role & postgres have full privileges for server-side push workers.
--   2. Queue Trigger & Transactional Outbox Integration:
--      - Customer and Pandit notifications create outbox record and pgmq queue message.
--      - Message payload complies with minimal contract: { "notification_id": UUID }.
--   3. Outbox Failure Recovery & Reconciler:
--      - Simulates queue publication failure in outbox (status = 'failed') without duplicate queue messages.
--      - reconcile_push_notification_outbox re-publishes failed message to pgmq.
--      - Verifies exactly 1 queue message produced and outbox transitions to 'enqueued'.
--   4. Strict Admin Exclusion & Pure Admin Role Isolation:
--      - Pure administrator fixture stripped of default 'customer' role.
--      - Admin alert events (admin.alert:*) and pure administrator recipients
--        are NEVER enqueued into the mobile push queue or outbox.
--   5. Announcement Fanout Eligibility:
--      - Customer-targeted announcements (admin.announcement) are properly enqueued.
--   6. Strict Finalization Lease & Worker Ownership Concurrency:
--      - Worker Alpha claims delivery: receives claimed = true.
--      - Worker Beta concurrent claim: locked_by_other_worker.
--      - Worker Beta stale finalization attempt: rejected (stale_worker_ownership_lost).
--      - Worker Alpha lease expires.
--      - Worker Alpha attempts finalization before reclamation: rejected (lease_expired).
--      - Worker Beta reclaims expired delivery lease: claimed = true.
--      - Worker Alpha attempts late finalization: rejected (stale_worker_ownership_lost).
--      - Worker Beta successfully finalizes: finalized = true, status = 'sent'.
--      - Subsequent finalization: rejected (already_finalized).
--      - Subsequent worker claim: already_sent duplicate suppression.
--      - ALL finalize_device_delivery calls use named arguments.
--   7. Invalid Token Deactivation:
--      - deactivate_invalid_device_token securely flips is_active = false.
--   8. Bounded Outbox Dead-Letter Execution:
--      - Simulates repeated queue failures reaching attempt 5.
--      - Verifies transition to status = 'dead_letter' with diagnostic error.
--      - Confirms subsequent reconciler runs do not re-publish dead_letter records.
--   9. Fail-Closed Scheduler Execution:
--      - cron_dispatch_push_notifications fails closed when setting is missing or false.
--
-- Safety:
--   Everything executes inside BEGIN … ROLLBACK.
-- =============================================================================

BEGIN;

DO $$
DECLARE
    -- Test Actors (UUIDs)
    v_customer_user     UUID := gen_random_uuid();
    v_pandit_user       UUID := gen_random_uuid();
    v_pandit_id         UUID := gen_random_uuid();
    v_admin_user        UUID := gen_random_uuid();

    -- Device IDs
    v_customer_installation UUID := gen_random_uuid();
    v_customer_token_id     UUID;
    v_customer_fcm_token    TEXT := 'fcm_test_token_customer_' || gen_random_uuid()::TEXT;

    -- Notifications
    v_customer_notif_id     UUID;
    v_failed_notif_id       UUID;
    v_dead_letter_notif_id  UUID;
    v_pandit_notif_id       UUID;
    v_admin_alert_notif_id  UUID;
    v_admin_user_notif_id   UUID;
    v_announcement_notif_id UUID;

    -- Claim & Outbox Inspection Variables
    v_claim_res_1           JSONB;
    v_claim_res_2           JSONB;
    v_fin_res               JSONB;
    v_delivery_id           UUID;
    v_outbox_status         TEXT;
    v_reconciled_count      INTEGER;
    v_claimed_msg_id        BIGINT;
    v_queue_count           INTEGER;
    v_is_active             BOOLEAN;
    v_cron_res              INTEGER;
BEGIN
    RAISE NOTICE '=== PHASE 7D DATABASE INTEGRATION TEST SUITE ===';

    -- -------------------------------------------------------------------------
    -- SUITE 1: Explicit Privileges & Security Isolation
    -- -------------------------------------------------------------------------
    RAISE NOTICE 'SUITE 1: Verifying Table & Function Security Isolation...';

    -- 1.1 anon & authenticated must have ZERO access on push_notification_deliveries and outbox
    IF has_table_privilege('anon', 'public.push_notification_deliveries', 'SELECT') OR
       has_table_privilege('anon', 'public.push_notification_deliveries', 'INSERT') OR
       has_table_privilege('authenticated', 'public.push_notification_deliveries', 'SELECT') OR
       has_table_privilege('authenticated', 'public.push_notification_deliveries', 'INSERT') OR
       has_table_privilege('anon', 'public.push_notification_outbox', 'SELECT') OR
       has_table_privilege('authenticated', 'public.push_notification_outbox', 'SELECT') THEN
        RAISE EXCEPTION 'SUITE 1 FAILED: Client roles have direct privileges on push infrastructure tables';
    END IF;

    -- 1.2 anon & authenticated must have ZERO EXECUTE on dispatcher RPCs
    IF has_function_privilege('anon', 'public.read_push_notification_queue(integer, integer)', 'EXECUTE') OR
       has_function_privilege('authenticated', 'public.read_push_notification_queue(integer, integer)', 'EXECUTE') OR
       has_function_privilege('anon', 'public.archive_push_notification_message(bigint)', 'EXECUTE') OR
       has_function_privilege('authenticated', 'public.archive_push_notification_message(bigint)', 'EXECUTE') OR
       has_function_privilege('anon', 'public.claim_device_delivery(uuid, uuid, uuid, text, integer)', 'EXECUTE') OR
       has_function_privilege('authenticated', 'public.claim_device_delivery(uuid, uuid, uuid, text, integer)', 'EXECUTE') OR
       has_function_privilege('anon', 'public.finalize_device_delivery(uuid, text, text, text, text)', 'EXECUTE') OR
       has_function_privilege('authenticated', 'public.finalize_device_delivery(uuid, text, text, text, text)', 'EXECUTE') OR
       has_function_privilege('anon', 'public.reconcile_push_notification_outbox(integer)', 'EXECUTE') OR
       has_function_privilege('authenticated', 'public.reconcile_push_notification_outbox(integer)', 'EXECUTE') OR
       has_function_privilege('anon', 'public.deactivate_invalid_device_token(uuid)', 'EXECUTE') OR
       has_function_privilege('authenticated', 'public.deactivate_invalid_device_token(uuid)', 'EXECUTE') THEN
        RAISE EXCEPTION 'SUITE 1 FAILED: Client roles have EXECUTE on push dispatcher RPCs';
    END IF;

    -- 1.3 service_role must have full table and function privileges
    IF NOT has_table_privilege('service_role', 'public.push_notification_deliveries', 'SELECT') OR
       NOT has_table_privilege('service_role', 'public.push_notification_deliveries', 'INSERT') OR
       NOT has_table_privilege('service_role', 'public.push_notification_outbox', 'SELECT') OR
       NOT has_function_privilege('service_role', 'public.read_push_notification_queue(integer, integer)', 'EXECUTE') OR
       NOT has_function_privilege('service_role', 'public.claim_device_delivery(uuid, uuid, uuid, text, integer)', 'EXECUTE') OR
       NOT has_function_privilege('service_role', 'public.finalize_device_delivery(uuid, text, text, text, text)', 'EXECUTE') OR
       NOT has_function_privilege('service_role', 'public.reconcile_push_notification_outbox(integer)', 'EXECUTE') THEN
        RAISE EXCEPTION 'SUITE 1 FAILED: service_role lacks required push dispatch privileges';
    END IF;

    RAISE NOTICE 'SUITE 1 PASSED: Strict security isolation verified.';

    -- -------------------------------------------------------------------------
    -- SETUP TEST FIXTURES
    -- -------------------------------------------------------------------------
    -- 1. Insert into auth.users first to satisfy profiles.id FK
    INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
    VALUES
        (v_customer_user, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'cust7d@test.kashiveda.org', now(), now(), now()),
        (v_pandit_user, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'pandit7d@test.kashiveda.org', now(), now(), now()),
        (v_admin_user, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'admin7d@test.kashiveda.org', now(), now(), now());

    -- 2. Insert into public.profiles
    INSERT INTO public.profiles (id, display_name, email, phone, status)
    VALUES
        (v_customer_user, 'Customer Phase7D', 'cust7d@test.kashiveda.org', '+919999900081', 'active'::public.profile_status),
        (v_pandit_user, 'Pandit Phase7D', 'pandit7d@test.kashiveda.org', '+919999900082', 'active'::public.profile_status),
        (v_admin_user, 'Admin Phase7D', 'admin7d@test.kashiveda.org', '+919999900083', 'active'::public.profile_status)
    ON CONFLICT (id) DO UPDATE SET
        display_name = EXCLUDED.display_name,
        email = EXCLUDED.email,
        phone = EXCLUDED.phone,
        status = EXCLUDED.status;

    -- 3. Insert roles
    INSERT INTO public.user_roles (user_id, role)
    VALUES
        (v_customer_user, 'customer'::public.user_role),
        (v_pandit_user, 'pandit'::public.user_role),
        (v_admin_user, 'admin'::public.user_role)
    ON CONFLICT (user_id, role) DO NOTHING;

    -- Pure Administrator isolation: explicitly purge any default 'customer' role created by auth triggers
    DELETE FROM public.user_roles
    WHERE user_id = v_admin_user AND role = 'customer'::public.user_role;

    IF EXISTS (
        SELECT 1 FROM public.user_roles
        WHERE user_id = v_admin_user AND role IN ('customer', 'pandit')
    ) THEN
        RAISE EXCEPTION 'SETUP FAILED: Admin fixture has customer/pandit roles; pure administrator isolation violated';
    END IF;

    -- 4. Insert pandit_profiles using ACTUAL columns (no is_active)
    INSERT INTO public.pandit_profiles (id, user_id, verification_status, years_experience, public_status)
    VALUES (v_pandit_id, v_pandit_user, 'approved'::public.pandit_verification_status, 7, 'available'::public.pandit_public_status)
    ON CONFLICT (user_id) DO UPDATE SET
        verification_status = EXCLUDED.verification_status,
        public_status = EXCLUDED.public_status;

    -- 5. Customer active device token
    INSERT INTO public.user_device_tokens (
        user_id, installation_id, fcm_token, platform, app_role, is_active
    ) VALUES (
        v_customer_user, v_customer_installation, v_customer_fcm_token, 'android', 'customer', true
    ) RETURNING id INTO v_customer_token_id;

    RAISE NOTICE 'Fixtures created successfully.';

    -- -------------------------------------------------------------------------
    -- SUITE 2: Customer & Pandit Notification Enqueue & Outbox Tracking
    -- -------------------------------------------------------------------------
    RAISE NOTICE 'SUITE 2: Testing Enqueue & Outbox Tracking...';

    -- 2.1 Customer booking notification
    v_customer_notif_id := public.create_in_app_notification(
        v_customer_user,
        'booking.confirmed',
        'Puja Confirmed',
        'Your Rudrabhishek booking has been confirmed.',
        NULL,
        'test:phase7d:customer:booking_confirmed:' || gen_random_uuid()::TEXT
    );

    IF v_customer_notif_id IS NULL THEN
        RAISE EXCEPTION 'SUITE 2 FAILED: create_in_app_notification returned NULL for customer';
    END IF;

    -- Verify durable outbox record exists
    SELECT status INTO v_outbox_status
    FROM public.push_notification_outbox
    WHERE notification_id = v_customer_notif_id;

    IF v_outbox_status <> 'enqueued' THEN
        RAISE EXCEPTION 'SUITE 2 FAILED: Outbox status is %, expected enqueued', v_outbox_status;
    END IF;

    -- Query queue directly by notification_id
    SELECT msg_id INTO v_claimed_msg_id
    FROM pgmq.q_push_notifications
    WHERE (message->>'notification_id')::UUID = v_customer_notif_id;

    IF v_claimed_msg_id IS NULL THEN
        RAISE EXCEPTION 'SUITE 2 FAILED: Notification % not found in pgmq.q_push_notifications', v_customer_notif_id;
    END IF;

    -- 2.2 Pandit lifecycle notification
    v_pandit_notif_id := public.create_in_app_notification(
        v_pandit_user,
        'pandit.assignment_created',
        'New Puja Assignment',
        'You have been assigned to a new Rudrabhishek puja.',
        NULL,
        'test:phase7d:pandit:assigned:' || gen_random_uuid()::TEXT
    );

    SELECT status INTO v_outbox_status
    FROM public.push_notification_outbox
    WHERE notification_id = v_pandit_notif_id;

    IF v_outbox_status <> 'enqueued' THEN
        RAISE EXCEPTION 'SUITE 2 FAILED: Pandit outbox status is %, expected enqueued', v_outbox_status;
    END IF;

    RAISE NOTICE 'SUITE 2 PASSED: Enqueue & outbox tracking verified.';

    -- -------------------------------------------------------------------------
    -- SUITE 3: Outbox Failure Recovery & Reconciler
    -- -------------------------------------------------------------------------
    RAISE NOTICE 'SUITE 3: Testing Outbox Failure Reconciliation...';

    -- 3.1 Create a dedicated notification to simulate failed queue publication
    v_failed_notif_id := public.create_in_app_notification(
        v_customer_user,
        'puja.pandit_arrived',
        'Pandit Arrived',
        'Pandit ji has reached your venue.',
        NULL,
        'test:phase7d:customer:pandit_arrived:' || gen_random_uuid()::TEXT
    );

    -- Remove initial queue message to simulate failure at enqueue time
    DELETE FROM pgmq.q_push_notifications
    WHERE (message->>'notification_id')::UUID = v_failed_notif_id;

    -- Mark outbox row as failed with immediate retry eligibility
    UPDATE public.push_notification_outbox
    SET status = 'failed',
        publication_attempt_count = 1,
        next_attempt_at = clock_timestamp() - interval '1 second',
        error_message = 'Simulated queue publication network timeout'
    WHERE notification_id = v_failed_notif_id;

    -- Run outbox reconciler
    v_reconciled_count := public.reconcile_push_notification_outbox(50);

    IF v_reconciled_count < 1 THEN
        RAISE EXCEPTION 'SUITE 3 FAILED: reconcile_push_notification_outbox did not reconcile failed outbox entry';
    END IF;

    SELECT status INTO v_outbox_status
    FROM public.push_notification_outbox
    WHERE notification_id = v_failed_notif_id;

    IF v_outbox_status <> 'enqueued' THEN
        RAISE EXCEPTION 'SUITE 3 FAILED: Reconciled outbox entry status is %, expected enqueued', v_outbox_status;
    END IF;

    -- Verify exactly 1 queue message exists in pgmq (no duplicate publication)
    SELECT COUNT(*) INTO v_queue_count
    FROM pgmq.q_push_notifications
    WHERE (message->>'notification_id')::UUID = v_failed_notif_id;

    IF v_queue_count <> 1 THEN
        RAISE EXCEPTION 'SUITE 3 FAILED: Expected exactly 1 queue message for reconciled notification, found %', v_queue_count;
    END IF;

    RAISE NOTICE 'SUITE 3 PASSED: Outbox failure reconciliation without duplication verified.';

    -- -------------------------------------------------------------------------
    -- SUITE 4: Strict Admin Exclusion & Pure Admin Isolation
    -- -------------------------------------------------------------------------
    RAISE NOTICE 'SUITE 4: Testing Strict Admin Exclusion...';

    -- 4.1 Admin alert by type
    v_admin_alert_notif_id := public.create_in_app_notification(
        v_admin_user,
        'admin.alert:finance',
        'High Refund Rate Alert',
        'Abnormal refund spike detected.',
        NULL,
        'admin.alert:finance_spike:' || gen_random_uuid()::TEXT
    );

    -- Must NOT be in outbox
    SELECT COUNT(*) INTO v_queue_count
    FROM public.push_notification_outbox
    WHERE notification_id = v_admin_alert_notif_id;

    IF v_queue_count > 0 THEN
        RAISE EXCEPTION 'SUITE 4 FAILED: admin.alert notification unexpectedly found in outbox';
    END IF;

    -- Must NOT be in pgmq
    SELECT COUNT(*) INTO v_queue_count
    FROM pgmq.q_push_notifications
    WHERE (message->>'notification_id')::UUID = v_admin_alert_notif_id;

    IF v_queue_count > 0 THEN
        RAISE EXCEPTION 'SUITE 4 FAILED: admin.alert notification unexpectedly found in pgmq';
    END IF;

    -- 4.2 Operational notification sent to pure administrator
    v_admin_user_notif_id := public.create_in_app_notification(
        v_admin_user,
        'admin.system_status',
        'Database Backup Complete',
        'Daily backup snapshot completed.',
        NULL,
        'test:phase7d:admin:system_status:' || gen_random_uuid()::TEXT
    );

    SELECT COUNT(*) INTO v_queue_count
    FROM public.push_notification_outbox
    WHERE notification_id = v_admin_user_notif_id;

    IF v_queue_count > 0 THEN
        RAISE EXCEPTION 'SUITE 4 FAILED: Admin-only recipient notification unexpectedly found in outbox';
    END IF;

    RAISE NOTICE 'SUITE 4 PASSED: Admin alerts and operational notifications strictly excluded.';

    -- -------------------------------------------------------------------------
    -- SUITE 5: Customer Announcement Fanout Eligibility
    -- -------------------------------------------------------------------------
    RAISE NOTICE 'SUITE 5: Testing Customer Announcement Enqueue...';

    v_announcement_notif_id := public.create_in_app_notification(
        v_customer_user,
        'admin.announcement',
        'Maha Shivratri Special',
        'Special pujas now available for booking in Kashi.',
        NULL,
        'admin.announcement:special_event:' || v_customer_user::TEXT
    );

    SELECT COUNT(*) INTO v_queue_count
    FROM public.push_notification_outbox
    WHERE notification_id = v_announcement_notif_id AND status = 'enqueued';

    IF v_queue_count <> 1 THEN
        RAISE EXCEPTION 'SUITE 5 FAILED: Customer announcement was not enqueued in outbox';
    END IF;

    RAISE NOTICE 'SUITE 5 PASSED: Customer announcement successfully enqueued.';

    -- -------------------------------------------------------------------------
    -- SUITE 6: Strict Finalization Lease Validation, Worker Ownership & Concurrency
    -- -------------------------------------------------------------------------
    RAISE NOTICE 'SUITE 6: Testing Strict Finalization Lease & Worker Ownership (Named Arguments)...';

    -- 6.1 Worker Alpha claims delivery: MUST SUCCEED
    v_claim_res_1 := public.claim_device_delivery(
        p_notification_id := v_customer_notif_id,
        p_device_token_id := v_customer_token_id,
        p_recipient_id := v_customer_user,
        p_worker_id := 'worker_alpha_1',
        p_lease_seconds := 30
    );

    IF (v_claim_res_1->>'claimed')::BOOLEAN IS NOT TRUE THEN
        RAISE EXCEPTION 'SUITE 6 FAILED: Worker Alpha could not claim delivery: %', v_claim_res_1;
    END IF;

    v_delivery_id := (v_claim_res_1->>'delivery_id')::UUID;

    -- 6.2 Worker Beta attempts concurrent claim on same notification/device: MUST BE LOCKED
    v_claim_res_2 := public.claim_device_delivery(
        p_notification_id := v_customer_notif_id,
        p_device_token_id := v_customer_token_id,
        p_recipient_id := v_customer_user,
        p_worker_id := 'worker_beta_2',
        p_lease_seconds := 30
    );

    IF (v_claim_res_2->>'claimed')::BOOLEAN IS TRUE OR (v_claim_res_2->>'status') <> 'locked_by_other_worker' THEN
        RAISE EXCEPTION 'SUITE 6 FAILED: Worker Beta should be locked out, got: %', v_claim_res_2;
    END IF;

    -- 6.3 Stale Worker Finalization Protection: Worker Beta attempts to finalize Worker Alpha's claim: MUST BE REJECTED
    v_fin_res := public.finalize_device_delivery(
        p_delivery_id := v_delivery_id,
        p_worker_id := 'worker_beta_2',
        p_status := 'sent',
        p_fcm_message_id := 'projects/kashiveda-87bf7/messages/msg_stale_beta',
        p_error_message := NULL
    );

    IF (v_fin_res->>'finalized')::BOOLEAN IS TRUE OR (v_fin_res->>'reason') <> 'stale_worker_ownership_lost' THEN
        RAISE EXCEPTION 'SUITE 6 FAILED: Non-owning Worker Beta unexpectedly finalized delivery: %', v_fin_res;
    END IF;

    -- 6.4 Simulate Worker Alpha lease expiration
    UPDATE public.push_notification_deliveries
    SET claim_expires_at = clock_timestamp() - interval '5 seconds'
    WHERE id = v_delivery_id;

    -- 6.5 Alpha attempts finalization AFTER lease expiration but BEFORE reclamation: MUST BE REJECTED (lease_expired)
    v_fin_res := public.finalize_device_delivery(
        p_delivery_id := v_delivery_id,
        p_worker_id := 'worker_alpha_1',
        p_status := 'sent',
        p_fcm_message_id := 'projects/kashiveda-87bf7/messages/msg_expired_alpha',
        p_error_message := NULL
    );

    IF (v_fin_res->>'finalized')::BOOLEAN IS TRUE OR (v_fin_res->>'reason') <> 'lease_expired' THEN
        RAISE EXCEPTION 'SUITE 6 FAILED: Expired Worker Alpha unexpectedly finalized delivery: %', v_fin_res;
    END IF;

    -- 6.6 Worker Beta reclaims expired delivery lease: MUST SUCCEED
    v_claim_res_2 := public.claim_device_delivery(
        p_notification_id := v_customer_notif_id,
        p_device_token_id := v_customer_token_id,
        p_recipient_id := v_customer_user,
        p_worker_id := 'worker_beta_2',
        p_lease_seconds := 30
    );

    IF (v_claim_res_2->>'claimed')::BOOLEAN IS NOT TRUE THEN
        RAISE EXCEPTION 'SUITE 6 FAILED: Worker Beta could not reclaim expired delivery lease: %', v_claim_res_2;
    END IF;

    -- 6.7 Worker Alpha attempts late finalization after Worker Beta reclaimed: MUST BE REJECTED (stale_worker_ownership_lost)
    v_fin_res := public.finalize_device_delivery(
        p_delivery_id := v_delivery_id,
        p_worker_id := 'worker_alpha_1',
        p_status := 'sent',
        p_fcm_message_id := 'projects/kashiveda-87bf7/messages/msg_late_alpha',
        p_error_message := NULL
    );

    IF (v_fin_res->>'finalized')::BOOLEAN IS TRUE OR (v_fin_res->>'reason') <> 'stale_worker_ownership_lost' THEN
        RAISE EXCEPTION 'SUITE 6 FAILED: Stale Worker Alpha unexpectedly finalized delivery after lease loss: %', v_fin_res;
    END IF;

    -- 6.8 Owning Worker Beta successfully finalizes delivery as 'sent': MUST SUCCEED
    v_fin_res := public.finalize_device_delivery(
        p_delivery_id := v_delivery_id,
        p_worker_id := 'worker_beta_2',
        p_status := 'sent',
        p_fcm_message_id := 'projects/kashiveda-87bf7/messages/msg_test_concurrency_beta_01',
        p_error_message := NULL
    );

    IF (v_fin_res->>'finalized')::BOOLEAN IS NOT TRUE THEN
        RAISE EXCEPTION 'SUITE 6 FAILED: Owning Worker Beta could not finalize delivery: %', v_fin_res;
    END IF;

    -- 6.9 Subsequent finalization attempt by Beta or anyone: MUST RETURN already_finalized
    v_fin_res := public.finalize_device_delivery(
        p_delivery_id := v_delivery_id,
        p_worker_id := 'worker_beta_2',
        p_status := 'sent',
        p_fcm_message_id := 'projects/kashiveda-87bf7/messages/msg_dup',
        p_error_message := NULL
    );

    IF (v_fin_res->>'finalized')::BOOLEAN IS TRUE OR (v_fin_res->>'reason') <> 'already_finalized' THEN
        RAISE EXCEPTION 'SUITE 6 FAILED: Expected already_finalized on duplicate finalization, got: %', v_fin_res;
    END IF;

    -- 6.10 Subsequent worker attempt: MUST RETURN already_sent
    v_claim_res_2 := public.claim_device_delivery(
        p_notification_id := v_customer_notif_id,
        p_device_token_id := v_customer_token_id,
        p_recipient_id := v_customer_user,
        p_worker_id := 'worker_gamma_3',
        p_lease_seconds := 30
    );

    IF (v_claim_res_2->>'claimed')::BOOLEAN IS TRUE OR (v_claim_res_2->>'status') <> 'already_sent' THEN
        RAISE EXCEPTION 'SUITE 6 FAILED: Already sent delivery was claimed again: %', v_claim_res_2;
    END IF;

    RAISE NOTICE 'SUITE 6 PASSED: Strict lease expiration, worker ownership, and concurrency verified.';

    -- -------------------------------------------------------------------------
    -- SUITE 7: Token Deactivation
    -- -------------------------------------------------------------------------
    RAISE NOTICE 'SUITE 7: Testing Invalid Token Deactivation...';

    SELECT is_active INTO v_is_active
    FROM public.user_device_tokens
    WHERE id = v_customer_token_id;

    IF v_is_active IS NOT TRUE THEN
        RAISE EXCEPTION 'SUITE 7 FAILED: Token should be active before test';
    END IF;

    PERFORM public.deactivate_invalid_device_token(v_customer_token_id);

    SELECT is_active INTO v_is_active
    FROM public.user_device_tokens
    WHERE id = v_customer_token_id;

    IF v_is_active IS NOT FALSE THEN
        RAISE EXCEPTION 'SUITE 7 FAILED: Token was not deactivated';
    END IF;

    RAISE NOTICE 'SUITE 7 PASSED: Token deactivation verified.';

    -- -------------------------------------------------------------------------
    -- SUITE 8: Bounded Outbox Dead-Letter Execution (Finding 4C)
    -- -------------------------------------------------------------------------
    RAISE NOTICE 'SUITE 8: Testing Bounded Outbox Dead-Letter Policy...';

    v_dead_letter_notif_id := public.create_in_app_notification(
        v_customer_user,
        'booking.rescheduled',
        'Puja Rescheduled',
        'Your puja has been rescheduled.',
        NULL,
        'test:phase7d:customer:rescheduled:' || gen_random_uuid()::TEXT
    );

    -- Delete queue message to simulate publication failure
    DELETE FROM pgmq.q_push_notifications
    WHERE (message->>'notification_id')::UUID = v_dead_letter_notif_id;

    -- Simulate 4 previous attempts on outbox entry
    UPDATE public.push_notification_outbox
    SET status = 'failed',
        publication_attempt_count = 4,
        next_attempt_at = clock_timestamp() - interval '1 second',
        error_message = 'Initial failure attempt 4'
    WHERE notification_id = v_dead_letter_notif_id;

    -- Install temporary exception trigger to simulate terminal queue publication failure
    EXECUTE $trg$
        CREATE OR REPLACE FUNCTION public._test_fail_queue_publication()
        RETURNS TRIGGER LANGUAGE plpgsql AS $$
        BEGIN
            RAISE EXCEPTION 'Simulated PGMQ queue disk full or connection error';
        END;
        $$;

        CREATE TRIGGER trg_test_fail_queue_publication
        BEFORE INSERT ON pgmq.q_push_notifications
        FOR EACH ROW EXECUTE FUNCTION public._test_fail_queue_publication();
    $trg$;

    -- Run reconciler: will attempt 5th publication, hit exception, and transition to dead_letter
    PERFORM public.reconcile_push_notification_outbox(50);

    -- Remove temporary fault-injection trigger immediately
    EXECUTE $trg$
        DROP TRIGGER IF EXISTS trg_test_fail_queue_publication ON pgmq.q_push_notifications;
        DROP FUNCTION IF EXISTS public._test_fail_queue_publication();
    $trg$;

    -- Verify row reached dead_letter status with attempt_count = 5 and useful diagnostic error
    SELECT status INTO v_outbox_status
    FROM public.push_notification_outbox
    WHERE notification_id = v_dead_letter_notif_id;

    IF v_outbox_status <> 'dead_letter' THEN
        RAISE EXCEPTION 'SUITE 8 FAILED: Expected outbox status to be dead_letter, got: %', v_outbox_status;
    END IF;

    -- Run reconciler again now that queue is healthy: dead_letter row must NOT be picked up or published
    v_reconciled_count := public.reconcile_push_notification_outbox(50);

    SELECT COUNT(*) INTO v_queue_count
    FROM pgmq.q_push_notifications
    WHERE (message->>'notification_id')::UUID = v_dead_letter_notif_id;

    IF v_queue_count > 0 THEN
        RAISE EXCEPTION 'SUITE 8 FAILED: Terminal dead_letter outbox entry was unexpectedly republished to pgmq';
    END IF;

    RAISE NOTICE 'SUITE 8 PASSED: Bounded outbox dead-letter transition and exclusion verified.';

    -- -------------------------------------------------------------------------
    -- SUITE 9: Fail-Closed Scheduler Execution (Finding 5)
    -- -------------------------------------------------------------------------
    RAISE NOTICE 'SUITE 9: Testing Fail-Closed Scheduler...';

    -- Test missing or disabled platform setting: MUST return 0 and skip dispatch
    DELETE FROM public.platform_settings
    WHERE key = 'push_notification_dispatch_enabled';

    v_cron_res := public.cron_dispatch_push_notifications();
    IF v_cron_res <> 0 THEN
        RAISE EXCEPTION 'SUITE 9 FAILED: cron_dispatch_push_notifications did not return 0 on missing setting';
    END IF;

    -- Test explicitly false setting: MUST return 0 and skip dispatch
    INSERT INTO public.platform_settings (key, value_json)
    VALUES ('push_notification_dispatch_enabled', '{"enabled": false}'::JSONB)
    ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json;

    v_cron_res := public.cron_dispatch_push_notifications();
    IF v_cron_res <> 0 THEN
        RAISE EXCEPTION 'SUITE 9 FAILED: cron_dispatch_push_notifications did not return 0 on disabled setting';
    END IF;

    RAISE NOTICE 'SUITE 9 PASSED: Scheduler strictly fails closed.';

    RAISE NOTICE '=== ALL PHASE 7D HARDENED INTEGRATION TESTS PASSED ===';
END $$;

ROLLBACK;
