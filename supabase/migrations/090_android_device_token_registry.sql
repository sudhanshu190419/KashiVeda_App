-- =============================================================================
-- Migration: 090_android_device_token_registry.sql
-- Description: Phase 7C — Supabase Android Device Token Registry & Secure RPCs
--
-- Design invariants enforced here:
--   * ANDROID ONLY: Constrained strictly to platform = 'android'. No iOS/APNs.
--   * STRICT SECURITY ISOLATION: Mobile clients receive ZERO direct SELECT,
--     INSERT, UPDATE, or DELETE grants on public.user_device_tokens. All operations
--     are mediated exclusively through SECURITY DEFINER RPCs with search_path = ''.
--   * AUTHORITATIVE IDENTITY: user_id is derived strictly from auth.uid(). A client-
--     supplied user_id is NEVER accepted or trusted.
--   * ANONYMOUS APP-INSTALLATION UUID: Uses a random client-generated UUID per app
--     installation. Hardware serials, IMEIs, MAC addresses, and advertising IDs
--     are strictly forbidden in compliance with Google Play Store privacy rules.
--   * ROLE AUTHORIZATION GUARD: Validates requested app_role ('customer' vs 'pandit')
--     against actual membership in public.user_roles or approved status in
--     public.pandit_profiles. Privilege escalation attempts are strictly rejected.
--   * ACCOUNT SWITCHING & MULTI-USER ISOLATION: When the same installation UUID or
--     FCM token is registered by User B on a shared Android device, any prior active
--     registrations for User A are immediately deactivated (is_active = false).
--   * TOKEN ROTATION & IDEMPOTENCY: Old tokens for the same installation are
--     deactivated atomically upon token refresh. Duplicate calls are completely
--     harmless and return the same successful state.
--   * PUSH OUTBOX REUSE: Creates optimized partial indexes so the Phase 7D push
--     dispatch worker can resolve active tokens with maximum efficiency.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Table: public.user_device_tokens
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.user_device_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    installation_id UUID NOT NULL,               -- Client-generated random installation UUID
    fcm_token TEXT NOT NULL,                     -- FCM registration token
    platform TEXT NOT NULL DEFAULT 'android' CHECK (platform = 'android'),
    app_role TEXT NOT NULL DEFAULT 'customer' CHECK (app_role IN ('customer', 'pandit')),
    device_name TEXT,                            -- Diagnostic hardware model (e.g., "Pixel 8 Pro")
    app_version TEXT,                            -- Mobile app semver (e.g., "1.0.0")
    os_version TEXT,                             -- Android API level / release (e.g., "Android 14")
    is_active BOOLEAN NOT NULL DEFAULT true,     -- Deactivated on logout, account switch, or token rotation
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Trigger to automatically maintain updated_at
DROP TRIGGER IF EXISTS trg_user_device_tokens_updated_at ON public.user_device_tokens;
CREATE TRIGGER trg_user_device_tokens_updated_at
    BEFORE UPDATE ON public.user_device_tokens
    FOR EACH ROW
    EXECUTE FUNCTION public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 2. Indexes & Uniqueness Constraints
-- -----------------------------------------------------------------------------

-- Ensure at most ONE active registration exists per installation UUID to eliminate duplicate deliveries
CREATE UNIQUE INDEX IF NOT EXISTS uq_user_device_tokens_active_installation
    ON public.user_device_tokens (installation_id)
    WHERE is_active = true;

-- Ensure an FCM token can never be actively registered to multiple installations or accounts simultaneously
CREATE UNIQUE INDEX IF NOT EXISTS uq_user_device_tokens_active_token
    ON public.user_device_tokens (fcm_token)
    WHERE is_active = true;

-- High-performance partial index for Phase 7D push delivery worker resolution
CREATE INDEX IF NOT EXISTS idx_user_device_tokens_active_android
    ON public.user_device_tokens (user_id)
    WHERE is_active = true AND platform = 'android';

-- Foreign key lookup and installation queries
CREATE INDEX IF NOT EXISTS idx_user_device_tokens_user_id
    ON public.user_device_tokens (user_id);

CREATE INDEX IF NOT EXISTS idx_user_device_tokens_installation_id
    ON public.user_device_tokens (installation_id);

CREATE INDEX IF NOT EXISTS idx_user_device_tokens_fcm_token
    ON public.user_device_tokens (fcm_token);

-- -----------------------------------------------------------------------------
-- 3. Row Level Security & Table Privileges
-- -----------------------------------------------------------------------------

ALTER TABLE public.user_device_tokens ENABLE ROW LEVEL SECURITY;

-- Revoke all direct privileges on raw table from client roles
REVOKE ALL ON TABLE public.user_device_tokens FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.user_device_tokens TO service_role, postgres;

-- Service role bypass policy for server-side push dispatchers and background workers
DROP POLICY IF EXISTS "service_role_manage_device_tokens" ON public.user_device_tokens;
CREATE POLICY "service_role_manage_device_tokens"
    ON public.user_device_tokens
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

-- -----------------------------------------------------------------------------
-- 4. Registration RPC: register_android_fcm_token
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.register_android_fcm_token(
    p_installation_id UUID,
    p_fcm_token TEXT,
    p_app_role TEXT DEFAULT 'customer',
    p_device_name TEXT DEFAULT NULL,
    p_app_version TEXT DEFAULT NULL,
    p_os_version TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id UUID;
    v_token_id UUID;
    v_trimmed_token TEXT;
    v_clean_role TEXT;
    v_has_role BOOLEAN;
BEGIN
    -- 1. Require authenticated caller
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required to register device token'
            USING ERRCODE = '28000';
    END IF;

    -- 2. Validate installation_id
    IF p_installation_id IS NULL THEN
        RAISE EXCEPTION 'p_installation_id cannot be null'
            USING ERRCODE = '22004';
    END IF;

    -- 3. Validate FCM token
    v_trimmed_token := trim(p_fcm_token);
    IF v_trimmed_token IS NULL OR length(v_trimmed_token) < 10 THEN
        RAISE EXCEPTION 'p_fcm_token is invalid or too short'
            USING ERRCODE = '22023';
    END IF;

    -- 4. Validate requested app_role
    v_clean_role := lower(trim(coalesce(p_app_role, 'customer')));
    IF v_clean_role NOT IN ('customer', 'pandit') THEN
        RAISE EXCEPTION 'Invalid app_role: % (must be customer or pandit)', p_app_role
            USING ERRCODE = '22023';
    END IF;

    -- 5. Authorize requested role against database authoritative tables
    IF v_clean_role = 'pandit' THEN
        -- Hardened authorization guard: A user is authorized to operate in Pandit mode
        -- only if they possess an active 'pandit' role in public.user_roles AND an
        -- administratively approved profile in public.pandit_profiles.
        -- Unapproved, pending, rejected, or suspended profiles are strictly rejected.
        SELECT EXISTS (
            SELECT 1 
            FROM public.user_roles ur
            JOIN public.pandit_profiles pp ON pp.user_id = ur.user_id
            WHERE ur.user_id = v_user_id 
              AND ur.role = 'pandit'::public.user_role
              AND pp.verification_status = 'approved'::public.pandit_verification_status
        ) INTO v_has_role;

        IF NOT v_has_role THEN
            RAISE EXCEPTION 'User % is not authorized to register device token as pandit', v_user_id
                USING ERRCODE = '42501';
        END IF;
    ELSE
        -- Verify customer profile exists
        SELECT EXISTS (
            SELECT 1 FROM public.profiles p
            WHERE p.id = v_user_id
        ) INTO v_has_role;

        IF NOT v_has_role THEN
            RAISE EXCEPTION 'User profile % not found', v_user_id
                USING ERRCODE = '23503';
        END IF;
    END IF;

    -- 6. Atomic isolation: Deactivate previous accounts / stale tokens
    -- A. If another user was active on this installation (shared device account switch), deactivate them
    UPDATE public.user_device_tokens
    SET is_active = false,
        updated_at = now()
    WHERE installation_id = p_installation_id
      AND user_id != v_user_id
      AND is_active = true;

    -- B. If this FCM token was actively registered to another user/installation, deactivate it
    UPDATE public.user_device_tokens
    SET is_active = false,
        updated_at = now()
    WHERE fcm_token = v_trimmed_token
      AND (user_id != v_user_id OR installation_id != p_installation_id)
      AND is_active = true;

    -- C. If this user had a different token on this installation (token rotation), deactivate old token
    UPDATE public.user_device_tokens
    SET is_active = false,
        updated_at = now()
    WHERE user_id = v_user_id
      AND installation_id = p_installation_id
      AND fcm_token != v_trimmed_token
      AND is_active = true;

    -- 7. Upsert active registration for this (user_id, installation_id, fcm_token)
    SELECT id INTO v_token_id
    FROM public.user_device_tokens
    WHERE user_id = v_user_id
      AND installation_id = p_installation_id
      AND fcm_token = v_trimmed_token;

    IF v_token_id IS NOT NULL THEN
        UPDATE public.user_device_tokens
        SET is_active = true,
            app_role = v_clean_role,
            device_name = coalesce(p_device_name, device_name),
            app_version = coalesce(p_app_version, app_version),
            os_version = coalesce(p_os_version, os_version),
            last_seen_at = now(),
            updated_at = now()
        WHERE id = v_token_id;
    ELSE
        INSERT INTO public.user_device_tokens (
            user_id,
            installation_id,
            fcm_token,
            platform,
            app_role,
            device_name,
            app_version,
            os_version,
            is_active,
            created_at,
            updated_at,
            last_seen_at
        ) VALUES (
            v_user_id,
            p_installation_id,
            v_trimmed_token,
            'android',
            v_clean_role,
            p_device_name,
            p_app_version,
            p_os_version,
            true,
            now(),
            now(),
            now()
        )
        RETURNING id INTO v_token_id;
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'token_id', v_token_id,
        'app_role', v_clean_role
    );
END;
$$;

-- -----------------------------------------------------------------------------
-- 5. Revocation RPC: revoke_android_fcm_token
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.revoke_android_fcm_token(
    p_installation_id UUID,
    p_fcm_token TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_id UUID;
    v_revoked_count INTEGER;
BEGIN
    -- 1. Require authenticated caller
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required to revoke device token'
            USING ERRCODE = '28000';
    END IF;

    IF p_installation_id IS NULL THEN
        RAISE EXCEPTION 'p_installation_id cannot be null'
            USING ERRCODE = '22004';
    END IF;

    -- 2. Revoke active tokens matching this user and installation
    UPDATE public.user_device_tokens
    SET is_active = false,
        updated_at = now()
    WHERE user_id = v_user_id
      AND installation_id = p_installation_id
      AND (p_fcm_token IS NULL OR fcm_token = trim(p_fcm_token))
      AND is_active = true;

    GET DIAGNOSTICS v_revoked_count = ROW_COUNT;

    RETURN jsonb_build_object(
        'success', true,
        'revoked_count', v_revoked_count
    );
END;
$$;

-- -----------------------------------------------------------------------------
-- 6. Permissions on RPC Functions
-- -----------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.register_android_fcm_token(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.register_android_fcm_token(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.revoke_android_fcm_token(UUID, TEXT) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.revoke_android_fcm_token(UUID, TEXT) TO authenticated, service_role;

-- End of Migration 090

