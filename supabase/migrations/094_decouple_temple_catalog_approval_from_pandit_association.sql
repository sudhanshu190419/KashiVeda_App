-- =============================================================================
-- Migration: 094_decouple_temple_catalog_approval_from_pandit_association.sql
-- Description: Decouple Master Temple Suggestion Approval (Approval 1) from
--              Pandit-Temple Service Association Approval (Approval 2).
--
-- Business Context:
--   Previously in Migration 043, when an administrator approved a suggested temple
--   in public.temple_addition_requests, public.admin_review_temple_request()
--   performed two conflated operations:
--     1. Inserted the physical temple into public.temples (Approval 1).
--     2. Automatically inserted an approved row into public.pandit_temples
--        for the Pandit who suggested it (Approval 2).
--
--   This premature auto-approval bypassed the Pandit's opportunity to configure
--   Pujas and Dakshina prices, left the association with empty staged offerings,
--   and blocked the newly approved temple from the mobile "+ Add Another Temple"
--   wizard selection (since the temple was already marked 'approved' in pandit_temples).
--
-- Architecture Correction:
--   1. public.admin_review_temple_request() is updated to ONLY perform Approval 1:
--      - Inserts the physical temple into public.temples with is_active = true.
--      - Updates public.temple_addition_requests to status = 'approved' with created_temple_id.
--      - Records review metadata (reviewed_by, reviewed_at) and writes admin_audit_logs.
--      - Strictly REMOVES the premature INSERT INTO public.pandit_temples.
--
--   2. Approval 2 (Pandit Association) follows the standard Migration 093 flow:
--      - The suggester (or any qualified Pandit) sees the approved temple in the catalog.
--      - The Pandit selects eligible Pujas and sets independent Dakshina fees.
--      - The Pandit submits via public.request_pandit_temple_affiliation(temple_id, staged_offerings).
--      - Admin separately reviews and approves the association via public.admin_review_pandit_temple().
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Update public.admin_review_temple_request RPC
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.admin_review_temple_request(
    p_request_id UUID,
    p_action TEXT,
    p_rejection_reason TEXT DEFAULT NULL,
    p_latitude NUMERIC DEFAULT NULL,
    p_longitude NUMERIC DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_req RECORD;
    v_caller_id UUID;
    v_created_temple_id UUID;
BEGIN
    -- 1. Administrator Authorization Check
    IF NOT public.is_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Administrator privileges required.';
    END IF;

    v_caller_id := auth.uid();

    IF p_action NOT IN ('approve', 'reject') THEN
        RAISE EXCEPTION 'Invalid review action. Must be "approve" or "reject".';
    END IF;

    SELECT * INTO v_req
    FROM public.temple_addition_requests
    WHERE id = p_request_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Temple addition request not found with id: %', p_request_id;
    END IF;

    IF v_req.status != 'pending' THEN
        RAISE EXCEPTION 'Only pending temple addition requests can be reviewed (current status: %).', v_req.status;
    END IF;

    IF p_action = 'approve' THEN
        -- Create the temple in the master temples catalog (Approval 1 only)
        INSERT INTO public.temples (
            name,
            address,
            city,
            state,
            latitude,
            longitude,
            is_active
        ) VALUES (
            v_req.name,
            v_req.address,
            v_req.city,
            v_req.state,
            p_latitude,
            p_longitude,
            true
        ) RETURNING id INTO v_created_temple_id;

        -- Update request to approved and link created_temple_id
        -- NOTE: We strictly DO NOT insert into public.pandit_temples.
        -- Registering a master temple is strictly Approval 1.
        -- Pandit service association (Approval 2) must be requested via
        -- public.request_pandit_temple_affiliation() with staged Puja offerings and Dakshina.
        UPDATE public.temple_addition_requests
        SET status = 'approved'::public.pandit_temple_association_status,
            created_temple_id = v_created_temple_id,
            reviewed_by = v_caller_id,
            reviewed_at = now(),
            updated_at = now()
        WHERE id = p_request_id;

    ELSE
        IF p_rejection_reason IS NULL OR trim(p_rejection_reason) = '' THEN
            RAISE EXCEPTION 'Rejection reason is required when rejecting a temple addition request.';
        END IF;

        UPDATE public.temple_addition_requests
        SET status = 'rejected'::public.pandit_temple_association_status,
            rejection_reason = trim(p_rejection_reason),
            reviewed_by = v_caller_id,
            reviewed_at = now(),
            updated_at = now()
        WHERE id = p_request_id;
    END IF;

    -- Audit Log: Preserve immutable admin audit record
    INSERT INTO public.admin_audit_logs (
        actor_user_id,
        action,
        entity_type,
        entity_id,
        after_json
    ) VALUES (
        v_caller_id,
        'temple_addition_request_reviewed',
        'temple_addition_requests',
        p_request_id,
        jsonb_build_object(
            'pandit_id', v_req.pandit_id,
            'temple_name', v_req.name,
            'action', p_action,
            'created_temple_id', v_created_temple_id,
            'rejection_reason', p_rejection_reason
        )
    );

    RETURN jsonb_build_object(
        'success', true,
        'request_id', p_request_id,
        'action', p_action,
        'created_temple_id', v_created_temple_id
    );
END;
$$;

COMMENT ON FUNCTION public.admin_review_temple_request(UUID, TEXT, TEXT, NUMERIC, NUMERIC) IS
    'Reviews a Pandit-suggested temple addition request (Approval 1). Registers the physical temple into public.temples without prematurely creating Pandit associations.';

REVOKE ALL ON FUNCTION public.admin_review_temple_request(UUID, TEXT, TEXT, NUMERIC, NUMERIC) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_review_temple_request(UUID, TEXT, TEXT, NUMERIC, NUMERIC) TO authenticated, service_role;
