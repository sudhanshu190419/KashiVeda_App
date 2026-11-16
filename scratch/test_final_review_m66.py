"""
Independent Review & Verification Suite for Migration 066
Testing:
1. Exact error reproduction under Migration 065 (SQL State 42703)
2. Flawless execution under Migration 066
3. Active pandit with multiple reviews
4. Active pandit without reviews
5. Devotee anonymity & privacy preservation
6. Suspended devotee profile returns NULL
7. Deleted devotee profile returns NULL
8. Pending verification pandit returns NULL
9. Rejected verification pandit returns NULL
10. Non-existent pandit returns NULL
11. Complete JSON structure & nested field validation
12. STABLE, SECURITY DEFINER, search_path, and ACL grants verification
"""

import os
import sys
import time
import subprocess
import shutil
import psycopg2
from psycopg2.extras import RealDictCursor

PG_BIN = r"C:\Program Files\PostgreSQL\18\bin"
DB_DIR = os.path.join(os.getcwd(), "scratch", "pg_m66_final_review_db")
PORT = 5441
MIGRATION_065 = os.path.join(os.getcwd(), "supabase", "migrations", "065_finalize_pandit_approval_hardening.sql")
MIGRATION_066 = os.path.join(os.getcwd(), "supabase", "migrations", "066_fix_pandit_detail_reviewer_label.sql")

def init_postgres():
    if os.path.exists(DB_DIR):
        try:
            subprocess.run([os.path.join(PG_BIN, "pg_ctl.exe"), "-D", DB_DIR, "-m", "immediate", "stop"], capture_output=True)
        except Exception:
            pass
        time.sleep(1)
        shutil.rmtree(DB_DIR, ignore_errors=True)

    os.makedirs(DB_DIR, exist_ok=True)
    init_res = subprocess.run(
        [os.path.join(PG_BIN, "initdb.exe"), "-D", DB_DIR, "-U", "postgres", "-A", "trust"],
        capture_output=True, text=True
    )
    if init_res.returncode != 0:
        print("initdb failed:", init_res.stderr)
        sys.exit(1)

    proc = subprocess.Popen(
        [os.path.join(PG_BIN, "postgres.exe"), "-D", DB_DIR, "-p", str(PORT)],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
    )
    time.sleep(2)
    return proc

def stop_postgres(proc):
    try:
        subprocess.run([os.path.join(PG_BIN, "pg_ctl.exe"), "-D", DB_DIR, "-m", "immediate", "stop"], capture_output=True)
    except Exception:
        pass
    if proc:
        proc.poll()
        if proc.returncode is None:
            proc.terminate()
            proc.wait(timeout=5)
    time.sleep(1)
    shutil.rmtree(DB_DIR, ignore_errors=True)

proc = init_postgres()
try:
    conn = psycopg2.connect(host='127.0.0.1', port=PORT, user='postgres', dbname='postgres')
    conn.autocommit = False
    cur = conn.cursor()

    # Schema setup matching Supabase production
    cur.execute("""
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE SCHEMA IF NOT EXISTS extensions;
    CREATE DOMAIN extensions.geography AS text;

    CREATE OR REPLACE FUNCTION extensions.st_makepoint(x numeric, y numeric) RETURNS text AS $$
        SELECT x::text || ',' || y::text;
    $$ LANGUAGE sql IMMUTABLE;

    CREATE OR REPLACE FUNCTION extensions.st_setsrid(pt text, srid integer) RETURNS extensions.geography AS $$
        SELECT pt::extensions.geography;
    $$ LANGUAGE sql IMMUTABLE;

    CREATE OR REPLACE FUNCTION extensions.st_distance(p1 extensions.geography, p2 extensions.geography) RETURNS numeric AS $$
        SELECT 5000.0::numeric;
    $$ LANGUAGE sql IMMUTABLE;

    CREATE OR REPLACE FUNCTION extensions.st_dwithin(p1 extensions.geography, p2 extensions.geography, distance_meters numeric) RETURNS boolean AS $$
        SELECT distance_meters >= 5000.0;
    $$ LANGUAGE sql IMMUTABLE;

    DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role; END IF;
    END $$;

    DO $$ BEGIN
        CREATE TYPE public.user_role AS ENUM ('customer', 'pandit', 'admin', 'super_admin');
        CREATE TYPE public.profile_status AS ENUM ('active', 'suspended', 'deleted');
        CREATE TYPE public.pandit_verification_status AS ENUM ('pending', 'approved', 'rejected');
        CREATE TYPE public.pandit_public_status AS ENUM ('available', 'busy', 'offline');
        CREATE TYPE public.pandit_application_status AS ENUM ('submitted', 'under_review', 'approved', 'rejected');
        CREATE TYPE public.service_mode AS ENUM ('home', 'temple', 'remote');
        CREATE TYPE public.document_verification_status AS ENUM ('pending', 'approved', 'rejected');
        CREATE TYPE public.pandit_temple_association_status AS ENUM ('pending', 'approved', 'rejected');
        CREATE TYPE public.review_visibility_status AS ENUM ('published', 'hidden', 'flagged');
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$;

    CREATE TABLE public.profiles (
        id UUID PRIMARY KEY,
        display_name TEXT,
        avatar_url TEXT,
        status public.profile_status NOT NULL DEFAULT 'active',
        created_at TIMESTAMPTZ DEFAULT now()
    );

    CREATE TABLE public.pandit_profiles (
        id UUID PRIMARY KEY,
        user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE UNIQUE,
        verification_status public.pandit_verification_status NOT NULL DEFAULT 'pending',
        bio TEXT,
        years_experience INTEGER DEFAULT 0,
        languages TEXT[] DEFAULT '{}',
        service_radius_km NUMERIC NOT NULL DEFAULT 25,
        base_latitude NUMERIC,
        base_longitude NUMERIC,
        kundli_enabled BOOLEAN NOT NULL DEFAULT false,
        kundli_price NUMERIC(12,2),
        kundli_turnaround_days INTEGER DEFAULT 1,
        public_status public.pandit_public_status NOT NULL DEFAULT 'offline',
        approved_at TIMESTAMPTZ,
        onboarding_completed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT now(),
        updated_at TIMESTAMPTZ DEFAULT now()
    );

    CREATE TABLE public.pandit_service_areas (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        pandit_id UUID NOT NULL REFERENCES public.pandit_profiles(id) ON DELETE CASCADE,
        city TEXT NOT NULL,
        state TEXT,
        pincode TEXT,
        latitude NUMERIC,
        longitude NUMERIC,
        radius_km NUMERIC NOT NULL DEFAULT 25,
        is_active BOOLEAN NOT NULL DEFAULT true,
        created_at TIMESTAMPTZ DEFAULT now()
    );

    CREATE TABLE public.puja_services (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL,
        default_duration_minutes INTEGER DEFAULT 60,
        allowed_modes public.service_mode[] DEFAULT ARRAY['home', 'temple', 'remote']::public.service_mode[],
        is_active BOOLEAN NOT NULL DEFAULT true
    );

    CREATE TABLE public.pandit_puja_services (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        pandit_id UUID NOT NULL REFERENCES public.pandit_profiles(id) ON DELETE CASCADE,
        puja_service_id UUID NOT NULL REFERENCES public.puja_services(id) ON DELETE CASCADE,
        price NUMERIC(12,2),
        home_price NUMERIC(12,2),
        temple_price NUMERIC(12,2),
        remote_price NUMERIC(12,2),
        currency TEXT DEFAULT 'INR',
        duration_minutes INTEGER DEFAULT 60,
        is_active BOOLEAN NOT NULL DEFAULT true,
        created_at TIMESTAMPTZ DEFAULT now(),
        UNIQUE(pandit_id, puja_service_id)
    );

    CREATE TABLE public.temples (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL,
        city TEXT NOT NULL,
        is_active BOOLEAN NOT NULL DEFAULT true
    );

    CREATE TABLE public.pandit_temples (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        pandit_id UUID NOT NULL REFERENCES public.pandit_profiles(id) ON DELETE CASCADE,
        temple_id UUID NOT NULL REFERENCES public.temples(id) ON DELETE CASCADE,
        status public.pandit_temple_association_status NOT NULL DEFAULT 'pending',
        rejection_reason TEXT,
        reviewed_by UUID,
        reviewed_at TIMESTAMPTZ,
        is_active BOOLEAN NOT NULL DEFAULT true,
        created_at TIMESTAMPTZ DEFAULT now(),
        updated_at TIMESTAMPTZ DEFAULT now(),
        UNIQUE(pandit_id, temple_id)
    );

    CREATE TABLE public.bookings (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        puja_service_id UUID REFERENCES public.puja_services(id),
        service_mode TEXT
    );

    -- Authoritative schema for public.reviews as defined in 010_engagement.sql (NO reviewer_label column)
    CREATE TABLE public.reviews (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        booking_id UUID NOT NULL UNIQUE REFERENCES public.bookings(id) ON DELETE RESTRICT,
        customer_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
        pandit_id UUID NOT NULL REFERENCES public.pandit_profiles(id) ON DELETE RESTRICT,
        rating SMALLINT NOT NULL CHECK (rating >= 1 AND rating <= 5),
        comment TEXT,
        visibility_status public.review_visibility_status NOT NULL DEFAULT 'published'::public.review_visibility_status,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    """)
    conn.commit()

    # Populate Test Fixtures
    pandit_user_id = 'a0000001-0000-0000-0000-000000000001'
    pandit_id = 'b0000001-0000-0000-0000-000000000001'

    customer1_id = 'a0000002-0000-0000-0000-000000000002'
    customer2_id = 'a0000003-0000-0000-0000-000000000003'
    customer3_id = 'a0000004-0000-0000-0000-000000000004'

    puja1_id = 'c0000001-0000-0000-0000-000000000001'
    puja2_id = 'c0000002-0000-0000-0000-000000000002'

    booking1_id = 'd0000001-0000-0000-0000-000000000001'
    booking2_id = 'd0000002-0000-0000-0000-000000000002'
    booking3_id = 'd0000003-0000-0000-0000-000000000003'

    review1_id = 'e0000001-0000-0000-0000-000000000001'
    review2_id = 'e0000002-0000-0000-0000-000000000002'
    review3_id = 'e0000003-0000-0000-0000-000000000003'

    temple_id = 'f0000001-0000-0000-0000-000000000001'

    cur.execute("""
        -- Profiles
        INSERT INTO public.profiles (id, display_name, status, avatar_url)
        VALUES 
            (%s, 'Pt. Kashi Nath Shastri', 'active', 'https://avatar.png'),
            (%s, 'Devotee Sharma', 'active', NULL),
            (%s, 'Devotee Verma', 'active', NULL),
            (%s, 'Devotee Gupta', 'active', NULL);

        -- Pandit profile
        INSERT INTO public.pandit_profiles (id, user_id, verification_status, bio, years_experience, languages, service_radius_km, kundli_enabled, kundli_price, public_status)
        VALUES (%s, %s, 'approved', 'Vedic scholar with 15 years experience in Kashi rituals', 15, ARRAY['Sanskrit', 'Hindi'], 25, true, 501, 'available');

        -- Service Area
        INSERT INTO public.pandit_service_areas (id, pandit_id, city, state, pincode, radius_km, latitude, longitude, is_active)
        VALUES (gen_random_uuid(), %s, 'Varanasi', 'Uttar Pradesh', '221001', 25, 25.3176, 82.9739, true);

        -- Puja services
        INSERT INTO public.puja_services (id, name, default_duration_minutes, allowed_modes, is_active)
        VALUES 
            (%s, 'Maha Mrityunjaya Puja', 120, ARRAY['home', 'temple', 'remote']::public.service_mode[], true),
            (%s, 'Rudrabhishek', 90, ARRAY['home', 'temple']::public.service_mode[], true);

        -- Offerings
        INSERT INTO public.pandit_puja_services (pandit_id, puja_service_id, price, home_price, duration_minutes, is_active, currency)
        VALUES 
            (%s, %s, 2100, 2500, 120, true, 'INR'),
            (%s, %s, 1500, 1800, 90, true, 'INR');

        -- Bookings
        INSERT INTO public.bookings (id, puja_service_id, service_mode)
        VALUES 
            (%s, %s, 'home'),
            (%s, %s, 'temple'),
            (%s, %s, 'remote');

        -- Reviews (Multiple reviews from different customers)
        INSERT INTO public.reviews (id, booking_id, customer_id, pandit_id, rating, comment, visibility_status, created_at)
        VALUES 
            (%s, %s, %s, %s, 5, 'Exceptional chanting and divine experience.', 'published', now() - interval '2 hours'),
            (%s, %s, %s, %s, 4, 'Very punctually conducted ceremony.', 'published', now() - interval '1 day'),
            (%s, %s, %s, %s, 5, 'Highly authentic Vedic priest.', 'published', now() - interval '2 days');

        -- Temple
        INSERT INTO public.temples (id, name, city, is_active)
        VALUES (%s, 'Kashi Vishwanath Temple', 'Varanasi', true);

        INSERT INTO public.pandit_temples (pandit_id, temple_id, status, is_active)
        VALUES (%s, %s, 'approved', true);
    """, (
        pandit_user_id, customer1_id, customer2_id, customer3_id,
        pandit_id, pandit_user_id,
        pandit_id,
        puja1_id, puja2_id,
        pandit_id, puja1_id, pandit_id, puja2_id,
        booking1_id, puja1_id, booking2_id, puja2_id, booking3_id, puja1_id,
        review1_id, booking1_id, customer1_id, pandit_id,
        review2_id, booking2_id, customer2_id, pandit_id,
        review3_id, booking3_id, customer3_id, pandit_id,
        temple_id,
        pandit_id, temple_id
    ))
    conn.commit()
    print("Fixtures loaded successfully.")

    # 1. TEST DEFECT UNDER MIGRATION 065
    with open(MIGRATION_065, "r", encoding="utf-8") as f:
        m065_content = f.read()

    fn_start = m065_content.find("CREATE OR REPLACE FUNCTION public.get_customer_pandit_detail")
    fn_end = m065_content.find("GRANT EXECUTE ON FUNCTION public.get_customer_pandit_detail(UUID)", fn_start) + len("GRANT EXECUTE ON FUNCTION public.get_customer_pandit_detail(UUID) TO anon, authenticated, service_role;")
    m065_fn = m065_content[fn_start:fn_end]

    cur.execute(m065_fn)
    conn.commit()

    try:
        cur.execute("SELECT public.get_customer_pandit_detail(%s);", (pandit_id,))
        cur.fetchone()
        raise AssertionError("Expected error 42703 did not occur under Migration 065!")
    except psycopg2.Error as e:
        conn.rollback()
        assert e.pgcode == '42703', f"Expected pgcode 42703, got {e.pgcode}"
        assert 'column r.reviewer_label does not exist' in e.pgerror, f"Expected reviewer_label error, got {e.pgerror}"
        print(f"VERIFIED: Migration 065 fails with expected SQL State {e.pgcode}: {e.pgerror.strip()}")

    # 2. APPLY MIGRATION 066
    with open(MIGRATION_066, "r", encoding="utf-8") as f:
        m066_sql = f.read()

    cur.execute(m066_sql)
    conn.commit()
    print("VERIFIED: Migration 066 applied successfully.")

    # 3. TEST ACTIVE PANDIT WITH MULTIPLE REVIEWS
    cur.execute("SELECT public.get_customer_pandit_detail(%s);", (pandit_id,))
    res = cur.fetchone()[0]
    print("\n--- TEST: Active Pandit with Multiple Reviews ---")
    assert res is not None, "Response must not be NULL"
    assert res['pandit']['id'] == pandit_id
    assert res['pandit']['display_name'] == 'Pt. Kashi Nath Shastri'
    assert res['pandit']['rating_count'] == 3
    # Average rating: (5 + 4 + 5) / 3 = 4.67
    assert float(res['pandit']['rating_avg']) == 4.67, f"Expected 4.67, got {res['pandit']['rating_avg']}"
    assert len(res['reviews']) == 3, f"Expected 3 reviews, got {len(res['reviews'])}"

    for idx, r in enumerate(res['reviews']):
        print(f"  Review {idx+1}: rating={r['rating']}, reviewer_label={r['reviewer_label']}, puja_name={r['puja_name']}, mode={r['service_mode']}")
        assert r['reviewer_label'] == 'Verified Devotee', f"Expected 'Verified Devotee', got {r.get('reviewer_label')}"
        assert r['rating'] in (4, 5)
        assert r['visibility_status'] == 'published'
        assert r['puja_name'] in ('Maha Mrityunjaya Puja', 'Rudrabhishek')
        assert r['service_mode'] in ('home', 'temple', 'remote')
        # Crucial privacy assertion: Devotee customer PII (such as full name 'Devotee Sharma') must NOT be present
        for key, val in r.items():
            assert 'Sharma' not in str(val) and 'Verma' not in str(val) and 'Gupta' not in str(val), f"PII leaked in review: {key}={val}"

    # Verify order: newest first
    assert res['reviews'][0]['id'] == review1_id
    assert res['reviews'][1]['id'] == review2_id
    assert res['reviews'][2]['id'] == review3_id
    print(">>> PASS: Multiple reviews returned in correct descending order with strict devotee privacy.")

    # 4. TEST ACTIVE PANDIT WITHOUT REVIEWS
    cur.execute("DELETE FROM public.reviews WHERE pandit_id = %s;", (pandit_id,))
    conn.commit()

    cur.execute("SELECT public.get_customer_pandit_detail(%s);", (pandit_id,))
    res_no_reviews = cur.fetchone()[0]
    print("\n--- TEST: Active Pandit without Reviews ---")
    assert res_no_reviews is not None
    assert res_no_reviews['reviews'] == []
    assert res_no_reviews['pandit']['rating_count'] == 0
    assert res_no_reviews['pandit']['rating_avg'] is None
    print(">>> PASS: Empty reviews array and null rating_avg verified.")

    # 5. TEST SUSPENDED DEVOTEE PROFILE RETURNS NULL
    cur.execute("UPDATE public.profiles SET status = 'suspended' WHERE id = %s;", (pandit_user_id,))
    conn.commit()

    cur.execute("SELECT public.get_customer_pandit_detail(%s);", (pandit_id,))
    res_suspended = cur.fetchone()[0]
    print("\n--- TEST: Suspended Devotee Profile ---")
    assert res_suspended is None, f"Expected NULL for suspended profile, got {res_suspended}"
    print(">>> PASS: Suspended devotee profile returns NULL.")

    # 6. TEST DELETED DEVOTEE PROFILE RETURNS NULL
    cur.execute("UPDATE public.profiles SET status = 'deleted' WHERE id = %s;", (pandit_user_id,))
    conn.commit()

    cur.execute("SELECT public.get_customer_pandit_detail(%s);", (pandit_id,))
    res_deleted = cur.fetchone()[0]
    print("\n--- TEST: Deleted Devotee Profile ---")
    assert res_deleted is None, f"Expected NULL for deleted profile, got {res_deleted}"
    print(">>> PASS: Deleted devotee profile returns NULL.")

    # Restore profile
    cur.execute("UPDATE public.profiles SET status = 'active' WHERE id = %s;", (pandit_user_id,))
    conn.commit()

    # 7. TEST UNAPPROVED PANDIT - PENDING VERIFICATION
    cur.execute("UPDATE public.pandit_profiles SET verification_status = 'pending' WHERE id = %s;", (pandit_id,))
    conn.commit()

    cur.execute("SELECT public.get_customer_pandit_detail(%s);", (pandit_id,))
    res_pending = cur.fetchone()[0]
    print("\n--- TEST: Pending Pandit Verification ---")
    assert res_pending is None, f"Expected NULL for pending pandit, got {res_pending}"
    print(">>> PASS: Pending verification pandit returns NULL.")

    # 8. TEST UNAPPROVED PANDIT - REJECTED VERIFICATION
    cur.execute("UPDATE public.pandit_profiles SET verification_status = 'rejected' WHERE id = %s;", (pandit_id,))
    conn.commit()

    cur.execute("SELECT public.get_customer_pandit_detail(%s);", (pandit_id,))
    res_rejected = cur.fetchone()[0]
    print("\n--- TEST: Rejected Pandit Verification ---")
    assert res_rejected is None, f"Expected NULL for rejected pandit, got {res_rejected}"
    print(">>> PASS: Rejected verification pandit returns NULL.")

    # 9. TEST NON-EXISTENT PANDIT UUID
    random_uuid = '99999999-9999-9999-9999-999999999999'
    cur.execute("SELECT public.get_customer_pandit_detail(%s);", (random_uuid,))
    res_non_existent = cur.fetchone()[0]
    print("\n--- TEST: Non-Existent Pandit UUID ---")
    assert res_non_existent is None, f"Expected NULL for non-existent pandit, got {res_non_existent}"
    print(">>> PASS: Non-existent pandit returns NULL.")

    # 10. RESTORE TO APPROVED AND VALIDATE FULL RESPONSE SCHEMA
    cur.execute("UPDATE public.pandit_profiles SET verification_status = 'approved' WHERE id = %s;", (pandit_id,))
    # Re-insert one review
    cur.execute("""
        INSERT INTO public.reviews (id, booking_id, customer_id, pandit_id, rating, comment, visibility_status, created_at)
        VALUES (%s, %s, %s, %s, 5, 'Exceptional experience.', 'published', now());
    """, (review1_id, booking1_id, customer1_id, pandit_id))
    conn.commit()

    cur.execute("SELECT public.get_customer_pandit_detail(%s);", (pandit_id,))
    full_res = cur.fetchone()[0]
    print("\n--- TEST: Full Response Schema Validation ---")
    expected_top_keys = {'pandit', 'offerings', 'reviews'}
    assert set(full_res.keys()) == expected_top_keys, f"Top level keys mismatch: {set(full_res.keys())}"

    pandit_obj = full_res['pandit']
    expected_pandit_keys = {
        'id', 'display_name', 'avatar_url', 'bio', 'years_experience', 'languages',
        'public_status', 'verification_status', 'service_radius_km', 'kundli_enabled',
        'kundli_price', 'city', 'service_areas', 'rating_avg', 'rating_count', 'temples'
    }
    assert expected_pandit_keys.issubset(set(pandit_obj.keys())), f"Pandit keys missing: {expected_pandit_keys - set(pandit_obj.keys())}"

    offerings_list = full_res['offerings']
    assert len(offerings_list) == 2
    offering_obj = offerings_list[0]
    expected_offering_keys = {
        'id', 'pandit_id', 'puja_service_id', 'price', 'home_price', 'temple_price',
        'remote_price', 'currency', 'duration_minutes', 'is_active', 'puja_service'
    }
    assert expected_offering_keys.issubset(set(offering_obj.keys())), f"Offering keys missing: {expected_offering_keys - set(offering_obj.keys())}"
    assert 'name' in offering_obj['puja_service']

    review_obj = full_res['reviews'][0]
    expected_review_keys = {
        'id', 'rating', 'comment', 'visibility_status', 'created_at',
        'reviewer_label', 'service_mode', 'puja_name'
    }
    assert expected_review_keys.issubset(set(review_obj.keys())), f"Review keys missing: {expected_review_keys - set(review_obj.keys())}"

    temple_obj = pandit_obj['temples'][0]
    expected_temple_keys = {'temple_id', 'temple_name', 'city'}
    assert expected_temple_keys.issubset(set(temple_obj.keys())), f"Temple keys missing: {expected_temple_keys - set(temple_obj.keys())}"

    print(">>> PASS: Complete JSON response structure matches authoritative contract exactly.")

    # 11. VERIFY FUNCTION ATTRIBUTES & PERMISSIONS
    cur.execute("""
        SELECT provolatile, prosecdef, proconfig, proacl
        FROM pg_proc
        WHERE proname = 'get_customer_pandit_detail';
    """)
    provolatile, prosecdef, proconfig, proacl = cur.fetchone()
    print(f"\nFunction Attributes: volatile='{provolatile}', secdef={prosecdef}, config={proconfig}")
    print(f"Function ACL: {proacl}")
    assert provolatile == 's', "Function must be STABLE"
    assert prosecdef is True, "Function must be SECURITY DEFINER"
    assert 'search_path=public, extensions' in proconfig, f"Expected search_path, got {proconfig}"

    # Use PostgreSQL authoritative has_function_privilege
    cur.execute("SELECT has_function_privilege('anon', 'public.get_customer_pandit_detail(uuid)', 'EXECUTE');")
    anon_can_exec = cur.fetchone()[0]

    cur.execute("SELECT has_function_privilege('authenticated', 'public.get_customer_pandit_detail(uuid)', 'EXECUTE');")
    auth_can_exec = cur.fetchone()[0]

    cur.execute("SELECT has_function_privilege('service_role', 'public.get_customer_pandit_detail(uuid)', 'EXECUTE');")
    service_can_exec = cur.fetchone()[0]

    cur.execute("SELECT has_function_privilege('public', 'public.get_customer_pandit_detail(uuid)', 'EXECUTE');")
    public_can_exec = cur.fetchone()[0]

    print(f"Privilege Check: anon={anon_can_exec}, authenticated={auth_can_exec}, service_role={service_can_exec}, public={public_can_exec}")
    assert anon_can_exec is True, "anon must have EXECUTE privilege"
    assert auth_can_exec is True, "authenticated must have EXECUTE privilege"
    assert service_can_exec is True, "service_role must have EXECUTE privilege"
    assert public_can_exec is False, "PUBLIC must NOT have EXECUTE privilege"
    print(">>> PASS: Permissions verified via has_function_privilege(): anon, authenticated, service_role have EXECUTE; PUBLIC does NOT.")

    print("\n=======================================================")
    print("ALL 11 RUNTIME & CONTRACT CHECKS PASSED WITH ZERO ERRORS")
    print("=======================================================")

finally:
    try:
        conn.close()
    except Exception:
        pass
    stop_postgres(proc)
