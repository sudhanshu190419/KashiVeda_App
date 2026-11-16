-- =============================================================================
-- Migration: 073_customer_booking_pandit_identity.sql
--
-- Purpose:
--   Let an authenticated customer resolve the public identity (name + avatar) of
--   the Pandit assigned to their own bookings, without widening RLS on the
--   pandit_profiles / profiles tables.
--
-- Problem:
--   The customer booking query embeds the Pandit through
--       bookings.pandit_id -> pandit_profiles.id -> pandit_profiles.user_id -> profiles.id
--   but the only SELECT policies on those two tables are:
--       pandit_profiles_select_own   (user_id = auth.uid())
--       pandit_profiles_select_admin (is_admin())
--       profiles_select_own          (id = auth.uid())
--       profiles_select_admin        (is_admin())
--   A customer therefore reads their booking row (bookings_select_customer) but
--   the embedded Pandit relation is filtered away and comes back as null, so the
--   UI had no name to render and fell back to a fabricated identity label.
--
-- Solution:
--   One read-only, narrowly scoped RPC that returns ONLY the public identity
--   fields (display_name, avatar_url) of the Pandit assigned to bookings the
--   caller owns. It is batched (uuid[]) so booking history resolves every page in
--   a single round trip, and it is safe against IDOR because ownership is
--   re-checked inside the function (b.customer_id = auth.uid()).
--
-- Deliberate behaviour:
--   * LEFT JOINs: a booking is returned even when the Pandit profile or the
--     profiles row is missing, so booking loading never depends on identity data.
--   * No filter on public_status / verification_status: a customer must still be
--     able to identify the Pandit assigned to a historical booking after that
--     Pandit becomes unavailable or unlisted.
--   * No PII: phone, email, bank details, documents and payout data are never
--     selected. Only the four columns in the RETURNS TABLE signature leave the DB.
--
-- Security:
--   * SECURITY DEFINER, owned by the migration role (postgres), which is the
--     owner of public.bookings / public.pandit_profiles / public.profiles. None of
--     those tables use FORCE ROW LEVEL SECURITY (verified: no such clause exists
--     in any migration), so the owner bypasses RLS while the function body runs.
--     The caller's identity is still enforced explicitly through auth.uid().
--   * SET search_path = pg_catalog, public, and every object is schema-qualified,
--     so a malicious search_path or a shadowing relation cannot redirect lookups.
--   * Returns zero rows when auth.uid() IS NULL (no anonymous access at all).
--   * EXECUTE revoked from PUBLIC and anon; granted to authenticated only.
--
-- NOTE: FORWARD-ONLY MIGRATION. DO NOT APPLY AUTOMATICALLY.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.get_customer_booking_pandit_identities(
    p_booking_ids UUID[]
)
RETURNS TABLE (
    booking_id UUID,
    pandit_id UUID,
    display_name TEXT,
    avatar_url TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_caller_id UUID := auth.uid();
BEGIN
    -- Anonymous callers get nothing, regardless of the supplied booking IDs.
    IF v_caller_id IS NULL THEN
        RETURN;
    END IF;

    IF p_booking_ids IS NULL OR cardinality(p_booking_ids) = 0 THEN
        RETURN;
    END IF;

    RETURN QUERY
    SELECT
        b.id AS booking_id,
        b.pandit_id AS pandit_id,
        pr.display_name AS display_name,
        pr.avatar_url AS avatar_url
    FROM public.bookings AS b
    LEFT JOIN public.pandit_profiles AS pp
        ON pp.id = b.pandit_id
    LEFT JOIN public.profiles AS pr
        ON pr.id = pp.user_id
    WHERE b.customer_id = v_caller_id          -- ownership re-checked server side
      AND b.id = ANY (p_booking_ids)           -- supplied IDs are never trusted alone
    ORDER BY b.created_at DESC;
END;
$$;

COMMENT ON FUNCTION public.get_customer_booking_pandit_identities(UUID[]) IS
    'Returns the public identity (display_name, avatar_url) of the Pandit assigned to bookings owned by the calling customer. Batched by booking id; missing profiles yield NULL identity fields; no PII is exposed.';

-- Least privilege: no anonymous or PUBLIC execution.
REVOKE ALL ON FUNCTION public.get_customer_booking_pandit_identities(UUID[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_customer_booking_pandit_identities(UUID[]) FROM anon;
GRANT EXECUTE ON FUNCTION public.get_customer_booking_pandit_identities(UUID[]) TO authenticated;
