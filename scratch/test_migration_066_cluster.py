"""
Verification script for Migration 066
Demonstrating:
1. Migration 065 failure when public.reviews has no reviewer_label column (PostgreSQL error 42703)
2. Migration 066 cleanly fixes this runtime error by using 'Verified Devotee'::text
3. Comprehensive functional tests on get_customer_pandit_detail
"""

import os
import sys
import time
import subprocess
import shutil
import psycopg2
from psycopg2.extras import RealDictCursor

PG_BIN = r"C:\Program Files\PostgreSQL\18\bin"
DB_DIR = os.path.join(os.getcwd(), "scratch", "pg_m66_test_db")
PORT = 5439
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

    # Emulate Supabase schema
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
        pandit_id UUID NOT NULL REFERENCES public.pandit_profiles(id),
        booking_id UUID REFERENCES public.bookings(id),
        rating NUMERIC(3,2) NOT NULL,
        comment TEXT,
        visibility_status TEXT NOT NULL DEFAULT 'published',
        created_at TIMESTAMPTZ DEFAULT now()
    );
    """)
    conn.commit()

    # Populate Test Fixtures
    user_id = 'a0000001-0000-0000-0000-000000000001'
    pandit_id = 'b0000001-0000-0000-0000-000000000001'
    puja_id = 'c0000001-0000-0000-0000-000000000001'
    booking_id = 'd0000001-0000-0000-0000-000000000001'
    review_id = 'e0000001-0000-0000-0000-000000000001'
    temple_id = 'f0000001-0000-0000-0000-000000000001'

    cur.execute("""
        INSERT INTO public.profiles (id, display_name, status, avatar_url)
        VALUES (%s, 'Pt. Kashi Nath', 'active', 'https://avatar.png');

        INSERT INTO public.pandit_profiles (id, user_id, verification_status, bio, years_experience, languages, service_radius_km, kundli_enabled, kundli_price, public_status)
        VALUES (%s, %s, 'approved', 'Vedic scholar with 15 years experience in Kashi rituals', 15, ARRAY['Sanskrit', 'Hindi'], 25, true, 501, 'available');

        INSERT INTO public.pandit_service_areas (id, pandit_id, city, state, pincode, radius_km, latitude, longitude, is_active)
        VALUES (gen_random_uuid(), %s, 'Varanasi', 'Uttar Pradesh', '221001', 25, 25.3176, 82.9739, true);

        INSERT INTO public.puja_services (id, name, default_duration_minutes, allowed_modes, is_active)
        VALUES (%s, 'Maha Mrityunjaya Puja', 120, ARRAY['home', 'temple', 'remote']::public.service_mode[], true);

        INSERT INTO public.pandit_puja_services (pandit_id, puja_service_id, price, home_price, duration_minutes, is_active, currency)
        VALUES (%s, %s, 2100, 2500, 120, true, 'INR');

        INSERT INTO public.bookings (id, puja_service_id, service_mode)
        VALUES (%s, %s, 'home');

        INSERT INTO public.reviews (id, pandit_id, booking_id, rating, comment, visibility_status)
        VALUES (%s, %s, %s, 5.0, 'Very authentic and spiritually uplifting ceremony.', 'published');

        INSERT INTO public.temples (id, name, city, is_active)
        VALUES (%s, 'Kashi Vishwanath Temple', 'Varanasi', true);

        INSERT INTO public.pandit_temples (pandit_id, temple_id, status, is_active)
        VALUES (%s, %s, 'approved', true);
    """, (user_id, pandit_id, user_id, pandit_id, puja_id, pandit_id, puja_id, booking_id, puja_id, review_id, pandit_id, booking_id, temple_id, pandit_id, temple_id))
    conn.commit()
    print("Fixtures loaded successfully.")

    # 1. TEST PRE-FIX DEFECT: Apply Migration 065 definition of get_customer_pandit_detail
    with open(MIGRATION_065, "r", encoding="utf-8") as f:
        m065_content = f.read()

    # Extract get_customer_pandit_detail from 065
    fn_start = m065_content.find("CREATE OR REPLACE FUNCTION public.get_customer_pandit_detail")
    fn_end = m065_content.find("GRANT EXECUTE ON FUNCTION public.get_customer_pandit_detail(UUID)", fn_start) + len("GRANT EXECUTE ON FUNCTION public.get_customer_pandit_detail(UUID) TO anon, authenticated, service_role;")
    m065_fn = m065_content[fn_start:fn_end]

    cur.execute(m065_fn)
    conn.commit()
    print("Installed Migration 065 get_customer_pandit_detail function.")

    # Execute it with reviews present: should fail with error 42703
    try:
        cur.execute("SELECT public.get_customer_pandit_detail(%s);", (pandit_id,))
        res = cur.fetchone()
        print("UNEXPECTED SUCCESS under 065:", res)
        raise AssertionError("Expected error 42703 did not occur!")
    except psycopg2.Error as e:
        conn.rollback()
        print(f"CONFIRMED DEFECT UNDER 065: SQL State = {e.pgcode}, Message = {e.pgerror.strip()}")
        assert e.pgcode == '42703', f"Expected pgcode 42703, got {e.pgcode}"
        assert 'column r.reviewer_label does not exist' in e.pgerror, f"Expected reviewer_label error, got {e.pgerror}"
        print(">>> Defect reproduced exactly: column r.reviewer_label does not exist (SQL 42703)")

    # 2. APPLY MIGRATION 066
    with open(MIGRATION_066, "r", encoding="utf-8") as f:
        m066_sql = f.read()

    cur.execute(m066_sql)
    conn.commit()
    print("\nApplied Migration 066 successfully.")

    # 3. VERIFY EXECUTION UNDER MIGRATION 066
    cur.execute("SELECT public.get_customer_pandit_detail(%s);", (pandit_id,))
    res = cur.fetchone()[0]
    print("\n--- TEST: Migration 066 Function Output ---")
    assert res is not None, "Expected non-null response"
    assert res['pandit']['id'] == pandit_id
    assert res['pandit']['display_name'] == 'Pt. Kashi Nath'
    assert res['pandit']['rating_avg'] == 5.0
    assert res['pandit']['rating_count'] == 1
    assert len(res['offerings']) == 1
    assert res['offerings'][0]['puja_service']['name'] == 'Maha Mrityunjaya Puja'
    assert len(res['reviews']) == 1

    review_item = res['reviews'][0]
    print("Verified Review Object:", review_item)
    assert review_item['reviewer_label'] == 'Verified Devotee'
    assert review_item['rating'] == 5.0
    assert review_item['comment'] == 'Very authentic and spiritually uplifting ceremony.'
    assert review_item['service_mode'] == 'home'
    assert review_item['puja_name'] == 'Maha Mrityunjaya Puja'
    assert len(res['pandit']['temples']) == 1
    assert res['pandit']['temples'][0]['temple_name'] == 'Kashi Vishwanath Temple'
    print(">>> PASS: Test with reviews passed with reviewer_label = 'Verified Devotee'")

    # 4. VERIFY PANDIT WITHOUT REVIEWS
    cur.execute("DELETE FROM public.reviews WHERE pandit_id = %s", (pandit_id,))
    conn.commit()
    cur.execute("SELECT public.get_customer_pandit_detail(%s);", (pandit_id,))
    res_no_rev = cur.fetchone()[0]
    assert res_no_rev['reviews'] == []
    assert res_no_rev['pandit']['rating_count'] == 0
    assert res_no_rev['pandit']['rating_avg'] is None
    print(">>> PASS: Test without reviews passed: returns empty array []")

    # 5. VERIFY SECURITY: SUSPENDED DEVOTEE PROFILE RETURNS NULL
    cur.execute("UPDATE public.profiles SET status = 'suspended' WHERE id = %s", (user_id,))
    conn.commit()
    cur.execute("SELECT public.get_customer_pandit_detail(%s);", (pandit_id,))
    res_suspended = cur.fetchone()[0]
    assert res_suspended is None, f"Expected NULL for suspended profile, got {res_suspended}"
    print(">>> PASS: Security check passed: suspended profile returns NULL")

    # 6. VERIFY SECURITY: UNAPPROVED PANDIT PROFILE RETURNS NULL
    cur.execute("UPDATE public.profiles SET status = 'active' WHERE id = %s", (user_id,))
    cur.execute("UPDATE public.pandit_profiles SET verification_status = 'pending' WHERE id = %s", (pandit_id,))
    conn.commit()
    cur.execute("SELECT public.get_customer_pandit_detail(%s);", (pandit_id,))
    res_unapproved = cur.fetchone()[0]
    assert res_unapproved is None, f"Expected NULL for pending pandit, got {res_unapproved}"
    print(">>> PASS: Security check passed: unapproved pandit returns NULL")

    # 7. VERIFY SECURITY DEFINER AND SEARCH PATH
    cur.execute("""
        SELECT provolatile, prosecdef, proconfig
        FROM pg_proc
        WHERE proname = 'get_customer_pandit_detail';
    """)
    proc_meta = cur.fetchone()
    print(f"\nFunction metadata: volatile={proc_meta[0]} ('s' = STABLE), secdef={proc_meta[1]}, config={proc_meta[2]}")
    assert proc_meta[0] == 's', "Function should be STABLE"
    assert proc_meta[1] is True, "Function should be SECURITY DEFINER"
    assert 'search_path=public, extensions' in proc_meta[2], f"Expected search_path, got {proc_meta[2]}"
    print(">>> PASS: STABLE, SECURITY DEFINER, search_path verified")

    print("\nALL POSTGRESQL VERIFICATION CHECKS FOR MIGRATION 066 PASSED!")

finally:
    try:
        conn.close()
    except Exception:
        pass
    stop_postgres(proc)

