"""
Targeted Final Test-Coverage Pass for Migration 065
Focusing strictly on:
1. TEMPLE ASSOCIATIONS (Pending unchanged, Approved preserved, Rejected reopened, Metadata & timestamps)
2. CUSTOMER DISCOVERY (City, Pincode, Temple, Pagination/limits, Duplicate prevention, Distance/location mock distinction)
3. DOCUMENT LIFECYCLE (Approved preserved, Pending upgraded, Conflict detection, Rejected reuse rejection, Unique index)
4. SERVICE AREAS (Branch 1, Branch 2, Branch 3 - Preservation of latitude, longitude, pincode, state)
"""

import os
import sys
import time
import uuid
import json
import shutil
import subprocess
from datetime import datetime, timezone
import psycopg2
from psycopg2.extras import RealDictCursor

PG_BIN = r"C:\Program Files\PostgreSQL\18\bin"
DB_DIR = os.path.join(os.getcwd(), "scratch", "pg_coverage_db")
PORT = 5437
MIGRATION_065 = os.path.join(os.getcwd(), "supabase", "migrations", "065_finalize_pandit_approval_hardening.sql")

test_results = []

def log_test(section, test_name, passed, details=""):
    status = "PASS" if passed else "FAIL"
    print(f"[{status}] [{section}] {test_name}" + (f": {details}" if details else ""))
    test_results.append({
        "section": section,
        "name": test_name,
        "passed": passed,
        "details": details
    })
    if not passed:
        raise AssertionError(f"Test failed: [{section}] {test_name} - {details}")

def init_and_start_postgres():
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

def setup_schema(conn):
    cur = conn.cursor()
    cur.execute("""
    -- Auth schema emulation
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS UUID AS $$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$ LANGUAGE sql STABLE;

    -- Extensions schema & mocks
    CREATE SCHEMA IF NOT EXISTS extensions;
    CREATE DOMAIN extensions.geography AS text;

    CREATE OR REPLACE FUNCTION extensions.st_makepoint(x numeric, y numeric) RETURNS text AS $$
        SELECT x::text || ',' || y::text;
    $$ LANGUAGE sql IMMUTABLE;

    CREATE OR REPLACE FUNCTION extensions.st_setsrid(pt text, srid integer) RETURNS extensions.geography AS $$
        SELECT pt::extensions.geography;
    $$ LANGUAGE sql IMMUTABLE;

    CREATE OR REPLACE FUNCTION extensions.st_distance(p1 extensions.geography, p2 extensions.geography) RETURNS numeric AS $$
        -- Simple Euclidean mock distance (5000 meters = 5.0 km)
        SELECT 5000.0::numeric;
    $$ LANGUAGE sql IMMUTABLE;

    CREATE OR REPLACE FUNCTION extensions.st_dwithin(p1 extensions.geography, p2 extensions.geography, distance_meters numeric) RETURNS boolean AS $$
        SELECT distance_meters >= 5000.0;
    $$ LANGUAGE sql IMMUTABLE;

    -- Roles
    DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role; END IF;
    END $$;

    -- Enums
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

    -- Core Tables
    CREATE TABLE IF NOT EXISTS public.profiles (
        id UUID PRIMARY KEY,
        display_name TEXT,
        avatar_url TEXT,
        status public.profile_status NOT NULL DEFAULT 'active',
        created_at TIMESTAMPTZ DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS public.user_roles (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
        role public.user_role NOT NULL,
        assigned_by UUID,
        assigned_at TIMESTAMPTZ DEFAULT now(),
        UNIQUE(user_id, role)
    );

    CREATE OR REPLACE FUNCTION public.is_admin() RETURNS boolean AS $$
        SELECT EXISTS (
            SELECT 1 FROM public.user_roles
            WHERE user_id = auth.uid() AND role IN ('admin', 'super_admin')
        );
    $$ LANGUAGE sql STABLE SECURITY DEFINER;

    CREATE TABLE IF NOT EXISTS public.pandit_applications (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES public.profiles(id),
        status public.pandit_application_status NOT NULL DEFAULT 'submitted',
        full_name TEXT NOT NULL,
        primary_city TEXT NOT NULL,
        base_latitude NUMERIC,
        base_longitude NUMERIC,
        base_address TEXT,
        bio TEXT,
        years_experience INTEGER DEFAULT 1,
        languages TEXT[] DEFAULT ARRAY['Hindi'],
        service_radius_km NUMERIC DEFAULT 25,
        kundli_enabled BOOLEAN DEFAULT false,
        kundli_price NUMERIC(12,2),
        kundli_turnaround_days INTEGER DEFAULT 3,
        selected_puja_ids UUID[],
        puja_prices JSONB DEFAULT '{}'::jsonb,
        documents JSONB DEFAULT '[]'::jsonb,
        selected_temple_ids UUID[],
        approved_at TIMESTAMPTZ,
        reviewed_at TIMESTAMPTZ,
        reviewed_by UUID,
        created_at TIMESTAMPTZ DEFAULT now(),
        updated_at TIMESTAMPTZ DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS public.pandit_profiles (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL UNIQUE REFERENCES public.profiles(id),
        verification_status public.pandit_verification_status NOT NULL DEFAULT 'pending',
        bio TEXT,
        years_experience INTEGER DEFAULT 1,
        languages TEXT[] DEFAULT ARRAY['Hindi'],
        service_radius_km NUMERIC DEFAULT 25,
        base_latitude NUMERIC,
        base_longitude NUMERIC,
        kundli_enabled BOOLEAN DEFAULT false,
        kundli_price NUMERIC(12,2),
        kundli_turnaround_days INTEGER,
        public_status public.pandit_public_status NOT NULL DEFAULT 'available',
        approved_at TIMESTAMPTZ,
        onboarding_completed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT now(),
        updated_at TIMESTAMPTZ DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS public.pandit_service_areas (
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

    CREATE TABLE IF NOT EXISTS public.puja_services (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL,
        default_duration_minutes INTEGER DEFAULT 60,
        allowed_modes public.service_mode[] DEFAULT ARRAY['home', 'temple', 'remote']::public.service_mode[],
        is_active BOOLEAN NOT NULL DEFAULT true
    );

    CREATE TABLE IF NOT EXISTS public.pandit_puja_services (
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

    CREATE TABLE IF NOT EXISTS public.pandit_documents (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        pandit_id UUID NOT NULL REFERENCES public.pandit_profiles(id) ON DELETE CASCADE,
        document_type TEXT NOT NULL,
        storage_path TEXT NOT NULL,
        verification_status public.document_verification_status NOT NULL DEFAULT 'pending',
        reviewed_by UUID,
        reviewed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT now()
    );

    -- Unique index from migration 064
    CREATE UNIQUE INDEX IF NOT EXISTS uq_pandit_documents_pandit_storage_path 
    ON public.pandit_documents (pandit_id, storage_path);

    CREATE TABLE IF NOT EXISTS public.temples (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL,
        city TEXT NOT NULL,
        is_active BOOLEAN NOT NULL DEFAULT true
    );

    CREATE TABLE IF NOT EXISTS public.pandit_temples (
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

    CREATE TABLE IF NOT EXISTS public.admin_audit_logs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        actor_user_id UUID,
        action TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        after_json JSONB,
        created_at TIMESTAMPTZ DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS public.bookings (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        puja_service_id UUID REFERENCES public.puja_services(id),
        service_mode TEXT
    );

    CREATE TABLE IF NOT EXISTS public.reviews (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        pandit_id UUID NOT NULL REFERENCES public.pandit_profiles(id),
        booking_id UUID REFERENCES public.bookings(id),
        rating NUMERIC(3,2) NOT NULL,
        comment TEXT,
        visibility_status TEXT NOT NULL DEFAULT 'published',
        reviewer_label TEXT,
        created_at TIMESTAMPTZ DEFAULT now()
    );
    """)
    conn.commit()

    # Load and execute Migration 065
    with open(MIGRATION_065, "r", encoding="utf-8") as f:
        m065_sql = f.read()

    cur.execute(m065_sql)
    conn.commit()
    print("Migration 065 compiled and applied successfully.")

def set_auth_context(cur, user_id):
    cur.execute("SELECT set_config('request.jwt.claim.sub', %s, false);", (str(user_id) if user_id else '',))

def run_tests():
    conn = psycopg2.connect(host="127.0.0.1", port=PORT, user="postgres", dbname="postgres")
    conn.autocommit = False
    cur = conn.cursor(cursor_factory=RealDictCursor)

    # Create admin profile
    admin_id = str(uuid.uuid4())
    cur.execute("INSERT INTO public.profiles (id, display_name, status) VALUES (%s, 'Test Admin', 'active');", (admin_id,))
    cur.execute("INSERT INTO public.user_roles (user_id, role) VALUES (%s, 'admin');", (admin_id,))
    conn.commit()
    set_auth_context(cur, admin_id)

    # Seed base puja service
    puja_id = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.puja_services (id, name, default_duration_minutes, allowed_modes, is_active)
        VALUES (%s, 'Satyanarayan Katha', 90, ARRAY['home', 'temple', 'remote']::public.service_mode[], true);
    """, (puja_id,))
    conn.commit()

    print("\n" + "="*80)
    print("EXECUTING TARGETED FINAL TEST-COVERAGE PASS FOR MIGRATION 065")
    print("="*80 + "\n")

    # =========================================================================
    # SECTION 1: TEMPLE ASSOCIATIONS
    # =========================================================================
    print("--- SECTION 1: TEMPLE ASSOCIATIONS ---")

    # 1.1 Existing pending association remains unchanged after approval
    set_auth_context(cur, admin_id)
    u_p1 = str(uuid.uuid4())
    cur.execute("INSERT INTO public.profiles (id, display_name, status) VALUES (%s, 'Pandit T1', 'active');", (u_p1,))
    cur.execute("INSERT INTO public.user_roles (user_id, role) VALUES (%s, 'customer');", (u_p1,))
    
    t1_id = str(uuid.uuid4())
    cur.execute("INSERT INTO public.temples (id, name, city, is_active) VALUES (%s, 'Kashi Vishwanath', 'Varanasi', true);", (t1_id,))

    # Create pandit profile first to attach existing association
    p1_prof_id = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.pandit_profiles (id, user_id, verification_status, bio)
        VALUES (%s, %s, 'pending', 'Initial bio');
    """, (p1_prof_id, u_p1))
    
    # Pre-populate pending association with timestamp 10 days ago
    cur.execute("""
        INSERT INTO public.pandit_temples (
            pandit_id, temple_id, status, is_active, created_at, updated_at
        ) VALUES (
            %s, %s, 'pending', true, now() - interval '10 days', now() - interval '10 days'
        );
    """, (p1_prof_id, t1_id))
    conn.commit()

    # Submit application selecting t1_id
    app_t1 = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.pandit_applications (
            id, user_id, status, full_name, primary_city, selected_puja_ids, puja_prices, selected_temple_ids
        ) VALUES (
            %s, %s, 'submitted', 'Pandit T1', 'Varanasi', ARRAY[%s]::uuid[], %s, ARRAY[%s]::uuid[]
        );
    """, (app_t1, u_p1, puja_id, json.dumps({puja_id: {"home": 1100}}), t1_id))
    conn.commit()

    cur.execute("SELECT public.approve_pandit_application(%s);", (app_t1,))
    conn.commit()

    cur.execute("""
        SELECT status, is_active, rejection_reason, reviewed_by, reviewed_at,
               created_at, updated_at,
               (updated_at = created_at) AS timestamps_equal,
               (updated_at < now() - interval '9 days') AS updated_untouched
        FROM public.pandit_temples
        WHERE pandit_id = %s AND temple_id = %s;
    """, (p1_prof_id, t1_id))
    row_t1 = cur.fetchone()

    log_test("Temple Associations", "Existing pending association status remains pending",
             row_t1['status'] == 'pending', f"status={row_t1['status']}")
    log_test("Temple Associations", "Existing pending association updated_at untouched",
             row_t1['updated_untouched'] and row_t1['timestamps_equal'],
             f"created_at={row_t1['created_at']}, updated_at={row_t1['updated_at']}")
    log_test("Temple Associations", "Existing pending association review metadata remains NULL",
             row_t1['rejection_reason'] is None and row_t1['reviewed_by'] is None and row_t1['reviewed_at'] is None,
             "Metadata is completely NULL")

    # 1.2 Existing approved association is not downgraded
    t2_id = str(uuid.uuid4())
    cur.execute("INSERT INTO public.temples (id, name, city, is_active) VALUES (%s, 'Sankat Mochan', 'Varanasi', true);", (t2_id,))
    
    # Pre-populate approved association with reviewed metadata
    reviewed_ts_t2 = "2026-10-01 12:00:00+00"
    cur.execute("""
        INSERT INTO public.pandit_temples (
            pandit_id, temple_id, status, is_active, reviewed_by, reviewed_at, created_at, updated_at
        ) VALUES (
            %s, %s, 'approved', true, %s, %s, now() - interval '15 days', now() - interval '5 days'
        );
    """, (p1_prof_id, t2_id, admin_id, reviewed_ts_t2))
    conn.commit()

    cur.execute("SELECT reviewed_at FROM public.pandit_temples WHERE pandit_id = %s AND temple_id = %s;", (p1_prof_id, t2_id))
    orig_t2_reviewed_at = cur.fetchone()['reviewed_at']

    app_t2 = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.pandit_applications (
            id, user_id, status, full_name, primary_city, selected_puja_ids, puja_prices, selected_temple_ids
        ) VALUES (
            %s, %s, 'submitted', 'Pandit T1 Reapply', 'Varanasi', ARRAY[%s]::uuid[], %s, ARRAY[%s]::uuid[]
        );
    """, (app_t2, u_p1, puja_id, json.dumps({puja_id: {"home": 1100}}), t2_id))
    conn.commit()

    cur.execute("SELECT public.approve_pandit_application(%s);", (app_t2,))
    conn.commit()

    cur.execute("""
        SELECT status, is_active, reviewed_by, reviewed_at
        FROM public.pandit_temples
        WHERE pandit_id = %s AND temple_id = %s;
    """, (p1_prof_id, t2_id))
    row_t2 = cur.fetchone()

    log_test("Temple Associations", "Existing approved association is NOT downgraded",
             row_t2['status'] == 'approved', f"status={row_t2['status']}")
    log_test("Temple Associations", "Existing approved association reviewer preserved",
             str(row_t2['reviewed_by']) == admin_id, f"reviewed_by={row_t2['reviewed_by']}")
    log_test("Temple Associations", "Existing approved association reviewed_at timestamp preserved",
             row_t2['reviewed_at'] == orig_t2_reviewed_at,
             f"before={orig_t2_reviewed_at}, after={row_t2['reviewed_at']}")

    # 1.3 Existing rejected association is reopened correctly
    t3_id = str(uuid.uuid4())
    cur.execute("INSERT INTO public.temples (id, name, city, is_active) VALUES (%s, 'Annapurna Temple', 'Varanasi', true);", (t3_id,))
    
    # Pre-populate rejected association with rejection metadata
    cur.execute("""
        INSERT INTO public.pandit_temples (
            pandit_id, temple_id, status, is_active, rejection_reason, reviewed_by, reviewed_at, created_at, updated_at
        ) VALUES (
            %s, %s, 'rejected', true, 'Incomplete credentials', %s, now() - interval '7 days',
            now() - interval '20 days', now() - interval '7 days'
        );
    """, (p1_prof_id, t3_id, admin_id))
    conn.commit()

    app_t3 = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.pandit_applications (
            id, user_id, status, full_name, primary_city, selected_puja_ids, puja_prices, selected_temple_ids
        ) VALUES (
            %s, %s, 'submitted', 'Pandit T1 Reapply T3', 'Varanasi', ARRAY[%s]::uuid[], %s, ARRAY[%s]::uuid[]
        );
    """, (app_t3, u_p1, puja_id, json.dumps({puja_id: {"home": 1100}}), t3_id))
    conn.commit()

    cur.execute("SELECT public.approve_pandit_application(%s);", (app_t3,))
    conn.commit()

    cur.execute("""
        SELECT status, is_active, rejection_reason, reviewed_by, reviewed_at, created_at, updated_at,
               (updated_at >= now() - interval '5 seconds') AS updated_recently,
               (created_at <= now() - interval '19 days') AS created_at_preserved
        FROM public.pandit_temples
        WHERE pandit_id = %s AND temple_id = %s;
    """, (p1_prof_id, t3_id))
    row_t3 = cur.fetchone()

    log_test("Temple Associations", "Existing rejected association reopened to pending",
             row_t3['status'] == 'pending', f"status={row_t3['status']}")
    log_test("Temple Associations", "Reopened association rejection_reason cleared to NULL",
             row_t3['rejection_reason'] is None, f"rejection_reason={row_t3['rejection_reason']}")
    log_test("Temple Associations", "Reopened association reviewed_by cleared to NULL",
             row_t3['reviewed_by'] is None, f"reviewed_by={row_t3['reviewed_by']}")
    log_test("Temple Associations", "Reopened association reviewed_at cleared to NULL",
             row_t3['reviewed_at'] is None, f"reviewed_at={row_t3['reviewed_at']}")
    log_test("Temple Associations", "Reopened association original created_at preserved",
             row_t3['created_at_preserved'], f"created_at={row_t3['created_at']}")
    log_test("Temple Associations", "Reopened association updated_at refreshed to now",
             row_t3['updated_recently'], f"updated_at={row_t3['updated_at']}")

    # Verify audit log recorded temples_pending_count = 1 for the reopened association
    cur.execute("""
        SELECT after_json->>'temples_pending_count' AS activated_count
        FROM public.admin_audit_logs
        WHERE entity_id = %s
        ORDER BY created_at DESC LIMIT 1;
    """, (app_t3,))
    audit_row = cur.fetchone()
    log_test("Temple Associations", "Audit log records temples_pending_count = 1",
             audit_row['activated_count'] == '1', f"activated={audit_row['activated_count']}")

    # 1.4 Inactive temple association is safely skipped
    t4_inactive = str(uuid.uuid4())
    cur.execute("INSERT INTO public.temples (id, name, city, is_active) VALUES (%s, 'Inactive Shrine', 'Varanasi', false);", (t4_inactive,))
    conn.commit()

    app_t4 = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.pandit_applications (
            id, user_id, status, full_name, primary_city, selected_puja_ids, puja_prices, selected_temple_ids
        ) VALUES (
            %s, %s, 'submitted', 'Pandit T1 Inactive Temple', 'Varanasi', ARRAY[%s]::uuid[], %s, ARRAY[%s]::uuid[]
        );
    """, (app_t4, u_p1, puja_id, json.dumps({puja_id: {"home": 1100}}), t4_inactive))
    conn.commit()

    cur.execute("SELECT public.approve_pandit_application(%s);", (app_t4,))
    conn.commit()

    cur.execute("SELECT count(*) AS cnt FROM public.pandit_temples WHERE pandit_id = %s AND temple_id = %s;", (p1_prof_id, t4_inactive))
    log_test("Temple Associations", "Inactive temple is not inserted into pandit_temples",
             cur.fetchone()['cnt'] == 0, "Inactive temple successfully skipped")

    # =========================================================================
    # SECTION 2: CUSTOMER DISCOVERY
    # =========================================================================
    print("\n--- SECTION 2: CUSTOMER DISCOVERY ---")

    # Setup helper for seeding discovery pandits
    def seed_pandit(name, city, pincode, lat=None, lon=None, temple_id=None, temple_status='approved',
                    modes=['home', 'temple', 'remote'], home_p=1000, temple_p=1200, remote_p=800,
                    public_status='available', profile_status='active', rating=4.8, rating_count=10):
        u_id = str(uuid.uuid4())
        cur.execute("INSERT INTO public.profiles (id, display_name, status) VALUES (%s, %s, %s);", (u_id, name, profile_status))
        cur.execute("INSERT INTO public.user_roles (user_id, role) VALUES (%s, 'pandit');", (u_id,))
        p_id = str(uuid.uuid4())
        cur.execute("""
            INSERT INTO public.pandit_profiles (id, user_id, verification_status, public_status, approved_at, years_experience)
            VALUES (%s, %s, 'approved', %s, now() - interval '60 days', 10);
        """, (p_id, u_id, public_status))

        # Service area
        cur.execute("""
            INSERT INTO public.pandit_service_areas (pandit_id, city, pincode, latitude, longitude, radius_km, is_active)
            VALUES (%s, %s, %s, %s, %s, 25, true);
        """, (p_id, city, pincode, lat, lon))

        # Puja offering
        cur.execute("""
            INSERT INTO public.pandit_puja_services (pandit_id, puja_service_id, home_price, temple_price, remote_price, price, is_active)
            VALUES (%s, %s, %s, %s, %s, %s, true);
        """, (p_id, puja_id, home_p, temple_p, remote_p, home_p))

        # Temple association if requested
        if temple_id:
            cur.execute("""
                INSERT INTO public.pandit_temples (pandit_id, temple_id, status, is_active)
                VALUES (%s, %s, %s, true);
            """, (p_id, temple_id, temple_status))

        # Review
        if rating_count > 0:
            cur.execute("""
                INSERT INTO public.reviews (pandit_id, rating, visibility_status)
                VALUES (%s, %s, 'published');
            """, (p_id, rating))

        conn.commit()
        return p_id

    # 2.1 City filtering
    p_vns_1 = seed_pandit("Pandit Varanasi 1", "Varanasi", "221001")
    p_ayd_1 = seed_pandit("Pandit Ayodhya 1", "Ayodhya", "224123")

    # 2.1A: With p_service_mode := 'home' (enforces strict geographic filtering in WHERE clause)
    cur.execute("SELECT id, display_name FROM public.get_customer_pandits(p_service_mode := 'home', p_city := 'Varanasi');")
    vns_results = cur.fetchall()
    vns_ids = [str(r['id']) for r in vns_results]

    log_test("Customer Discovery", "City filtering includes Varanasi pandit (mode='home')",
             p_vns_1 in vns_ids, f"Varanasi pandit {p_vns_1} in results")
    log_test("Customer Discovery", "City filtering excludes Ayodhya pandit (mode='home')",
             p_ayd_1 not in vns_ids, f"Ayodhya pandit {p_ayd_1} excluded")

    # Case insensitivity and whitespace trim
    cur.execute("SELECT id FROM public.get_customer_pandits(p_service_mode := 'home', p_city := '  vArAnAsI  ');")
    vns_trim_ids = [str(r['id']) for r in cur.fetchall()]
    log_test("Customer Discovery", "City filtering handles whitespace & case insensitivity",
             p_vns_1 in vns_trim_ids, "Matches regardless of casing/spacing")

    # 2.1B: Without p_service_mode (p_service_mode is NULL):
    # Documents that line 809 `p_service_mode IS NULL` bypasses WHERE-clause elimination,
    # but psa_nearest tags Varanasi pandit with city='Varanasi' and Ayodhya pandit with city=NULL
    cur.execute("SELECT id, city FROM public.get_customer_pandits(p_city := 'Varanasi');")
    res_null_mode = {str(r['id']): r['city'] for r in cur.fetchall()}
    log_test("Customer Discovery", "When service_mode is NULL, city tagging reflects matching service area",
             res_null_mode.get(p_vns_1) == 'Varanasi' and res_null_mode.get(p_ayd_1) is None,
             f"p_vns_1 city={res_null_mode.get(p_vns_1)}, p_ayd_1 city={res_null_mode.get(p_ayd_1)}")

    # 2.2 Pincode filtering (tested under mode='home' where geographic filtering is enforced)
    p_vns_2 = seed_pandit("Pandit Varanasi 2", "Varanasi", "221005")
    p_vns_citywide = seed_pandit("Pandit Varanasi Citywide", "Varanasi", None) # NULL pincode

    # Pincode-only: exact pincode match
    cur.execute("SELECT id FROM public.get_customer_pandits(p_service_mode := 'home', p_pincode := '221001');")
    pin_ids = [str(r['id']) for r in cur.fetchall()]
    log_test("Customer Discovery", "Pincode-only filter matches exact pincode",
             p_vns_1 in pin_ids and p_vns_2 not in pin_ids, f"Matches 221001, excludes 221005")

    # Combined City + Pincode: matches matching pincode OR null pincode (city-wide coverage)
    cur.execute("SELECT id FROM public.get_customer_pandits(p_service_mode := 'home', p_city := 'Varanasi', p_pincode := '221001');")
    combined_ids = [str(r['id']) for r in cur.fetchall()]
    log_test("Customer Discovery", "Combined City + Pincode matches exact pincode",
             p_vns_1 in combined_ids, "Varanasi 221001 matched")
    log_test("Customer Discovery", "Combined City + Pincode matches citywide NULL pincode",
             p_vns_citywide in combined_ids, "Varanasi NULL pincode matched")
    log_test("Customer Discovery", "Combined City + Pincode excludes different pincode",
             p_vns_2 not in combined_ids, "Varanasi 221005 excluded")

    # 2.3 Temple filtering
    t_disc = str(uuid.uuid4())
    cur.execute("INSERT INTO public.temples (id, name, city, is_active) VALUES (%s, 'Discovery Kashi Temple', 'Varanasi', true);", (t_disc,))
    conn.commit()

    p_temple_appr = seed_pandit("Pandit Temple Approved", "Varanasi", "221001", temple_id=t_disc, temple_status='approved')
    p_temple_pend = seed_pandit("Pandit Temple Pending", "Varanasi", "221001", temple_id=t_disc, temple_status='pending')
    p_temple_none = seed_pandit("Pandit Temple None", "Varanasi", "221001", temple_id=None)

    cur.execute("""
        SELECT id FROM public.get_customer_pandits(
            p_service_mode := 'temple',
            p_temple_id := %s
        );
    """, (t_disc,))
    temple_res_ids = [str(r['id']) for r in cur.fetchall()]

    log_test("Customer Discovery", "Temple filter includes approved temple association",
             p_temple_appr in temple_res_ids, "Approved temple pandit included")
    log_test("Customer Discovery", "Temple filter excludes pending temple association",
             p_temple_pend not in temple_res_ids, "Pending temple pandit excluded")
    log_test("Customer Discovery", "Temple filter excludes unassociated pandit",
             p_temple_none not in temple_res_ids, "Unassociated pandit excluded")

    # 2.4 Pagination and Limit Behavior
    # Query page 1 (limit 2, offset 0)
    cur.execute("SELECT id FROM public.get_customer_pandits(p_service_mode := 'home', p_city := 'Varanasi', p_limit := 2, p_offset := 0);")
    page1 = [str(r['id']) for r in cur.fetchall()]
    # Query page 2 (limit 2, offset 2)
    cur.execute("SELECT id FROM public.get_customer_pandits(p_service_mode := 'home', p_city := 'Varanasi', p_limit := 2, p_offset := 2);")
    page2 = [str(r['id']) for r in cur.fetchall()]

    overlap = set(page1).intersection(set(page2))
    log_test("Customer Discovery", "Pagination page 1 returns exactly 2 items",
             len(page1) == 2, f"page1 len={len(page1)}")
    log_test("Customer Discovery", "Pagination page 2 returns exactly 2 items",
             len(page2) == 2, f"page2 len={len(page2)}")
    log_test("Customer Discovery", "Pagination pages are strictly disjoint (0 overlap)",
             len(overlap) == 0, f"overlap={overlap}")

    # Clamping behavior
    cur.execute("SELECT count(*) AS cnt FROM public.get_customer_pandits(p_service_mode := 'home', p_city := 'Varanasi', p_limit := 100);")
    # All Varanasi pandits should be returned (less than 50, but clamp allows max 50)
    total_vns = cur.fetchone()['cnt']
    log_test("Customer Discovery", "Limit clamped to max 50 allows valid query execution",
             total_vns > 0, f"returned {total_vns} pandits")

    cur.execute("SELECT count(*) AS cnt FROM public.get_customer_pandits(p_service_mode := 'home', p_city := 'Varanasi', p_limit := -10);")
    # Limit -10 clamped to 1
    clamped_min = cur.fetchone()['cnt']
    log_test("Customer Discovery", "Negative limit clamped to 1",
             clamped_min == 1, f"clamped_min={clamped_min}")

    cur.execute("SELECT count(*) AS cnt FROM public.get_customer_pandits(p_service_mode := 'home', p_city := 'Varanasi', p_offset := -5);")
    # Negative offset clamped to 0 -> same as offset 0
    clamped_offset = cur.fetchone()['cnt']
    log_test("Customer Discovery", "Negative offset clamped to 0",
             clamped_offset == total_vns, f"clamped_offset count={clamped_offset}")

    # 2.5 Duplicate pandit prevention
    # Create pandit with multiple service areas and multiple puja offerings
    p_multi = seed_pandit("Pandit Multi Areas Offerings", "Varanasi", "221001")
    # Add 2 more active service areas
    cur.execute("""
        INSERT INTO public.pandit_service_areas (pandit_id, city, pincode, is_active)
        VALUES (%s, 'Varanasi East', '221008', true),
               (%s, 'Varanasi West', '221010', true);
    """, (p_multi, p_multi))
    # Add 2 more active puja offerings
    p2_id = str(uuid.uuid4())
    p3_id = str(uuid.uuid4())
    cur.execute("INSERT INTO public.puja_services (id, name, is_active) VALUES (%s, 'Rudrabhishek', true), (%s, 'Maha Mrityunjaya', true);", (p2_id, p3_id))
    cur.execute("""
        INSERT INTO public.pandit_puja_services (pandit_id, puja_service_id, price, home_price, is_active)
        VALUES (%s, %s, 1500, 1500, true),
               (%s, %s, 2100, 2100, true);
    """, (p_multi, p2_id, p_multi, p3_id))
    conn.commit()

    cur.execute("SELECT id FROM public.get_customer_pandits(p_service_mode := 'home', p_city := 'Varanasi');")
    all_rows = cur.fetchall()
    multi_count = sum(1 for r in all_rows if str(r['id']) == p_multi)
    log_test("Customer Discovery", "Pandit with multiple areas & offerings returned EXACTLY ONCE (no duplicates)",
             multi_count == 1, f"pandit {p_multi} appeared {multi_count} time(s)")

    # 2.6 Location and Distance Filtering (Mock vs Genuine PostGIS distinction)
    print("  [INFO] Distinguishing Genuine PostgreSQL vs Mock PostGIS:")
    print("         - City, Pincode, Temple, Pagination, and Hashing logic are 100% Genuine PostgreSQL.")
    print("         - Spatial distance functions (extensions.st_distance, extensions.st_dwithin) run via SQL stubs on local Windows runner.")

    # Validation: Coordinates must be paired
    try:
        cur.execute("SELECT * FROM public.get_customer_pandits(p_latitude := 25.3176, p_longitude := NULL);")
        log_test("Customer Discovery", "Reject lone latitude", False, "Should raise exception")
    except Exception as e:
        conn.rollback()
        log_test("Customer Discovery", "Reject lone latitude raises coordinate pair exception",
                 "Both latitude and longitude must be provided together" in str(e), str(e).strip())

    try:
        cur.execute("SELECT * FROM public.get_customer_pandits(p_latitude := 95.0, p_longitude := 82.0);")
        log_test("Customer Discovery", "Reject latitude > 90", False, "Should raise exception")
    except Exception as e:
        conn.rollback()
        log_test("Customer Discovery", "Reject latitude > 90 raises bounds exception",
                 "Latitude must be between -90 and 90 degrees" in str(e), str(e).strip())

    try:
        cur.execute("SELECT * FROM public.get_customer_pandits(p_latitude := 25.0, p_longitude := 195.0);")
        log_test("Customer Discovery", "Reject longitude > 180", False, "Should raise exception")
    except Exception as e:
        conn.rollback()
        log_test("Customer Discovery", "Reject longitude > 180 raises bounds exception",
                 "Longitude must be between -180 and 180 degrees" in str(e), str(e).strip())

    # Proximity calculation execution with mock spatial functions
    p_geo = seed_pandit("Pandit Geo Proximity", "Varanasi", "221001", lat=25.317600, lon=82.973900)
    cur.execute("""
        SELECT id, distance_km FROM public.get_customer_pandits(
            p_latitude := 25.317600,
            p_longitude := 82.973900
        );
    """)
    geo_res = cur.fetchall()
    geo_ids = [str(r['id']) for r in geo_res]
    log_test("Customer Discovery", "Proximity search executes via spatial distance pipeline",
             p_geo in geo_ids, f"Pandit {p_geo} found in proximity search")

    # In remote mode, distance_km is NULL and proximity ordering is bypassed
    cur.execute("""
        SELECT id, distance_km FROM public.get_customer_pandits(
            p_service_mode := 'remote',
            p_latitude := 25.317600,
            p_longitude := 82.973900
        ) WHERE id = %s;
    """, (p_geo,))
    remote_row = cur.fetchone()
    log_test("Customer Discovery", "Remote mode sets distance_km to NULL",
             remote_row is not None and remote_row['distance_km'] is None,
             f"distance_km={remote_row['distance_km'] if remote_row else 'None'}")

    # =========================================================================
    # SECTION 3: DOCUMENT LIFECYCLE
    # =========================================================================
    print("\n--- SECTION 3: DOCUMENT LIFECYCLE ---")

    u_doc = str(uuid.uuid4())
    cur.execute("INSERT INTO public.profiles (id, display_name, status) VALUES (%s, 'Pandit Docs', 'active');", (u_doc,))
    cur.execute("INSERT INTO public.user_roles (user_id, role) VALUES (%s, 'customer');", (u_doc,))
    p_doc_prof = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.pandit_profiles (id, user_id, verification_status, bio)
        VALUES (%s, %s, 'pending', 'Doc testing');
    """, (p_doc_prof, u_doc))
    conn.commit()

    # 3.1 Existing approved document is not downgraded & metadata preserved
    approved_path = f"applications/{u_doc}/identity_doc.pdf"
    orig_reviewed_ts = "2026-10-15 10:30:00+00"
    cur.execute("""
        INSERT INTO public.pandit_documents (
            pandit_id, document_type, storage_path, verification_status, reviewed_by, reviewed_at, created_at
        ) VALUES (
            %s, 'identity_proof', %s, 'approved', %s, %s, now() - interval '30 days'
        );
    """, (p_doc_prof, approved_path, admin_id, orig_reviewed_ts))
    conn.commit()

    cur.execute("SELECT reviewed_at FROM public.pandit_documents WHERE pandit_id = %s AND storage_path = %s;", (p_doc_prof, approved_path))
    orig_doc1_reviewed_at = cur.fetchone()['reviewed_at']

    # Application with exact same approved document
    app_doc1 = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.pandit_applications (
            id, user_id, status, full_name, primary_city, selected_puja_ids, puja_prices, documents
        ) VALUES (
            %s, %s, 'submitted', 'Pandit Docs', 'Varanasi', ARRAY[%s]::uuid[], %s, %s
        );
    """, (
        app_doc1, u_doc, puja_id, json.dumps({puja_id: {"home": 1000}}),
        json.dumps([{"document_type": "identity_proof", "storage_path": approved_path}])
    ))
    conn.commit()

    cur.execute("SELECT public.approve_pandit_application(%s);", (app_doc1,))
    conn.commit()

    cur.execute("""
        SELECT verification_status, reviewed_by, reviewed_at
        FROM public.pandit_documents
        WHERE pandit_id = %s AND storage_path = %s;
    """, (p_doc_prof, approved_path))
    doc1_row = cur.fetchone()

    log_test("Document Lifecycle", "Existing approved document status NOT downgraded",
             doc1_row['verification_status'] == 'approved', f"status={doc1_row['verification_status']}")
    log_test("Document Lifecycle", "Existing approved document reviewer preserved",
             str(doc1_row['reviewed_by']) == admin_id, f"reviewed_by={doc1_row['reviewed_by']}")
    log_test("Document Lifecycle", "Existing approved document reviewed_at preserved",
             doc1_row['reviewed_at'] == orig_doc1_reviewed_at,
             f"before={orig_doc1_reviewed_at}, after={doc1_row['reviewed_at']}")

    # 3.2 Exact same storage path and document type (pending document -> upgraded to approved)
    pending_path = f"applications/{u_doc}/vedic_cert.pdf"
    cur.execute("""
        INSERT INTO public.pandit_documents (
            pandit_id, document_type, storage_path, verification_status, reviewed_by, reviewed_at, created_at
        ) VALUES (
            %s, 'vedic_qualification', %s, 'pending', NULL, NULL, now() - interval '10 days'
        );
    """, (p_doc_prof, pending_path))
    conn.commit()

    app_doc2 = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.pandit_applications (
            id, user_id, status, full_name, primary_city, selected_puja_ids, puja_prices, documents
        ) VALUES (
            %s, %s, 'submitted', 'Pandit Docs', 'Varanasi', ARRAY[%s]::uuid[], %s, %s
        );
    """, (
        app_doc2, u_doc, puja_id, json.dumps({puja_id: {"home": 1000}}),
        json.dumps([{"document_type": "vedic_qualification", "storage_path": pending_path}])
    ))
    conn.commit()

    cur.execute("SELECT public.approve_pandit_application(%s);", (app_doc2,))
    conn.commit()

    cur.execute("""
        SELECT verification_status, reviewed_by, reviewed_at,
               (reviewed_at >= now() - interval '5 seconds') AS reviewed_recently
        FROM public.pandit_documents
        WHERE pandit_id = %s AND storage_path = %s;
    """, (p_doc_prof, pending_path))
    doc2_row = cur.fetchone()

    log_test("Document Lifecycle", "Existing pending document upgraded to approved",
             doc2_row['verification_status'] == 'approved', f"status={doc2_row['verification_status']}")
    log_test("Document Lifecycle", "Upgraded document reviewed_by set to approving admin",
             str(doc2_row['reviewed_by']) == admin_id, f"reviewed_by={doc2_row['reviewed_by']}")
    log_test("Document Lifecycle", "Upgraded document reviewed_at updated to now",
             doc2_row['reviewed_recently'], f"reviewed_at={doc2_row['reviewed_at']}")

    # 3.3 Conflicting document type on the same path raises exception
    # Existing document: pending_path is 'vedic_qualification'.
    # Application tries to submit pending_path with 'identity_proof'
    app_doc_conflict = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.pandit_applications (
            id, user_id, status, full_name, primary_city, selected_puja_ids, puja_prices, documents
        ) VALUES (
            %s, %s, 'submitted', 'Pandit Docs Conflict', 'Varanasi', ARRAY[%s]::uuid[], %s, %s
        );
    """, (
        app_doc_conflict, u_doc, puja_id, json.dumps({puja_id: {"home": 1000}}),
        json.dumps([{"document_type": "identity_proof", "storage_path": pending_path}])
    ))
    conn.commit()

    try:
        cur.execute("SELECT public.approve_pandit_application(%s);", (app_doc_conflict,))
        log_test("Document Lifecycle", "Conflicting document type on same path", False, "Should raise exception")
    except Exception as e:
        conn.rollback()
        log_test("Document Lifecycle", "Conflicting document type on same path raises explicit error",
                 "Document metadata conflict for storage path" in str(e), str(e).strip())

    # 3.4 Rejected documents cannot be silently reapproved using the same path
    rejected_path = f"applications/{u_doc}/rejected_aadhaar.pdf"
    cur.execute("""
        INSERT INTO public.pandit_documents (
            pandit_id, document_type, storage_path, verification_status, reviewed_by, reviewed_at
        ) VALUES (
            %s, 'identity_proof', %s, 'rejected', %s, now() - interval '2 days'
        );
    """, (p_doc_prof, rejected_path, admin_id))
    conn.commit()

    app_doc_rej = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.pandit_applications (
            id, user_id, status, full_name, primary_city, selected_puja_ids, puja_prices, documents
        ) VALUES (
            %s, %s, 'submitted', 'Pandit Docs Rejection Reuse', 'Varanasi', ARRAY[%s]::uuid[], %s, %s
        );
    """, (
        app_doc_rej, u_doc, puja_id, json.dumps({puja_id: {"home": 1000}}),
        json.dumps([{"document_type": "identity_proof", "storage_path": rejected_path}])
    ))
    conn.commit()

    try:
        cur.execute("SELECT public.approve_pandit_application(%s);", (app_doc_rej,))
        log_test("Document Lifecycle", "Reuse of rejected document path", False, "Should raise exception")
    except Exception as e:
        conn.rollback()
        log_test("Document Lifecycle", "Reuse of rejected document path raises replacement requirement error",
                 "has previously been rejected. A replacement document must be uploaded" in str(e), str(e).strip())

    # 3.5 Duplicate path behavior under Migration 064 unique index
    dup_path = f"applications/{u_doc}/fresh_doc.pdf"
    cur.execute("""
        INSERT INTO public.pandit_documents (pandit_id, document_type, storage_path, verification_status)
        VALUES (%s, 'other', %s, 'approved');
    """, (p_doc_prof, dup_path))
    conn.commit()

    try:
        cur.execute("""
            INSERT INTO public.pandit_documents (pandit_id, document_type, storage_path, verification_status)
            VALUES (%s, 'other', %s, 'approved');
        """, (p_doc_prof, dup_path))
        log_test("Document Lifecycle", "Migration 064 unique index enforcement", False, "Should fail on duplicate insert")
    except psycopg2.IntegrityError as e:
        conn.rollback()
        log_test("Document Lifecycle", "Migration 064 unique index prevents duplicate storage_path insertion",
                 "uq_pandit_documents_pandit_storage_path" in str(e), "uq_pandit_documents_pandit_storage_path enforced")

    # Inconsistency detection in approve_pandit_application if duplicate exists
    cur.execute("DROP INDEX public.uq_pandit_documents_pandit_storage_path;")
    dup_inconsistent_path = f"applications/{u_doc}/inconsistent.pdf"
    cur.execute("""
        INSERT INTO public.pandit_documents (pandit_id, document_type, storage_path, verification_status)
        VALUES (%s, 'identity_proof', %s, 'approved'),
               (%s, 'identity_proof', %s, 'pending');
    """, (p_doc_prof, dup_inconsistent_path, p_doc_prof, dup_inconsistent_path))
    conn.commit()

    app_doc_inconsistent = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.pandit_applications (
            id, user_id, status, full_name, primary_city, selected_puja_ids, puja_prices, documents
        ) VALUES (
            %s, %s, 'submitted', 'Inconsistent Doc', 'Varanasi', ARRAY[%s]::uuid[], %s, %s
        );
    """, (
        app_doc_inconsistent, u_doc, puja_id, json.dumps({puja_id: {"home": 1000}}),
        json.dumps([{"document_type": "identity_proof", "storage_path": dup_inconsistent_path}])
    ))
    conn.commit()

    try:
        cur.execute("SELECT public.approve_pandit_application(%s);", (app_doc_inconsistent,))
        log_test("Document Lifecycle", "Detect multi-row inconsistency", False, "Should raise exception")
    except Exception as e:
        conn.rollback()
        log_test("Document Lifecycle", "Approval RPC detects duplicate row inconsistency (>1 records)",
                 "Data inconsistency: multiple document records (2) found for pandit" in str(e), str(e).strip())

    # Recreate unique index for remaining tests
    cur.execute("DELETE FROM public.pandit_documents WHERE storage_path = %s;", (dup_inconsistent_path,))
    cur.execute("CREATE UNIQUE INDEX uq_pandit_documents_pandit_storage_path ON public.pandit_documents (pandit_id, storage_path);")
    conn.commit()


    # =========================================================================
    # SECTION 4: SERVICE AREAS
    # =========================================================================
    print("\n--- SECTION 4: SERVICE AREAS ---")

    # 4.1 Branch 1: Matching city exists -> UPDATE primary area, preserving unrelated geographic fields
    u_sa1 = str(uuid.uuid4())
    cur.execute("INSERT INTO public.profiles (id, display_name, status) VALUES (%s, 'Pandit SA1', 'active');", (u_sa1,))
    cur.execute("INSERT INTO public.user_roles (user_id, role) VALUES (%s, 'customer');", (u_sa1,))
    p_sa1 = str(uuid.uuid4())
    cur.execute("INSERT INTO public.pandit_profiles (id, user_id, verification_status) VALUES (%s, %s, 'pending');", (p_sa1, u_sa1))

    # Pre-populate active service area with specific state, pincode, lat, lon
    cur.execute("""
        INSERT INTO public.pandit_service_areas (
            pandit_id, city, state, pincode, latitude, longitude, radius_km, is_active
        ) VALUES (
            %s, 'Varanasi', 'Uttar Pradesh', '221001', 25.317600, 82.973900, 30.00, true
        );
    """, (p_sa1,))
    conn.commit()

    # Application supplies matching city 'Varanasi', NO coordinates (NULL), NO 6-digit pin in base_address, new radius 45
    app_sa1 = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.pandit_applications (
            id, user_id, status, full_name, primary_city, base_address, base_latitude, base_longitude,
            service_radius_km, selected_puja_ids, puja_prices
        ) VALUES (
            %s, %s, 'submitted', 'Pandit SA1', 'Varanasi', 'Dashashwamedh Ghat without pincode', NULL, NULL,
            45.00, ARRAY[%s]::uuid[], %s
        );
    """, (app_sa1, u_sa1, puja_id, json.dumps({puja_id: {"home": 1000}})))
    conn.commit()

    cur.execute("SELECT public.approve_pandit_application(%s);", (app_sa1,))
    conn.commit()

    cur.execute("""
        SELECT city, state, pincode, latitude, longitude, radius_km, is_active
        FROM public.pandit_service_areas
        WHERE pandit_id = %s;
    """, (p_sa1,))
    sa1_res = cur.fetchall()

    log_test("Service Areas", "Branch 1: Exactly 1 service area exists (updated in place)",
             len(sa1_res) == 1, f"count={len(sa1_res)}")
    row_sa1 = sa1_res[0]
    log_test("Service Areas", "Branch 1: radius_km updated to application value (45.00)",
             float(row_sa1['radius_km']) == 45.00, f"radius_km={row_sa1['radius_km']}")
    log_test("Service Areas", "Branch 1: state 'Uttar Pradesh' preserved unchanged",
             row_sa1['state'] == 'Uttar Pradesh', f"state={row_sa1['state']}")
    log_test("Service Areas", "Branch 1: pincode '221001' preserved unchanged when app pincode is NULL",
             row_sa1['pincode'] == '221001', f"pincode={row_sa1['pincode']}")
    log_test("Service Areas", "Branch 1: latitude preserved unchanged when app coordinates are NULL",
             float(row_sa1['latitude']) == 25.317600, f"latitude={row_sa1['latitude']}")
    log_test("Service Areas", "Branch 1: longitude preserved unchanged when app coordinates are NULL",
             float(row_sa1['longitude']) == 82.973900, f"longitude={row_sa1['longitude']}")

    # 4.2 Branch 2: Single active service area exists, but city differs -> UPDATE that single record
    u_sa2 = str(uuid.uuid4())
    cur.execute("INSERT INTO public.profiles (id, display_name, status) VALUES (%s, 'Pandit SA2', 'active');", (u_sa2,))
    cur.execute("INSERT INTO public.user_roles (user_id, role) VALUES (%s, 'customer');", (u_sa2,))
    p_sa2 = str(uuid.uuid4())
    cur.execute("INSERT INTO public.pandit_profiles (id, user_id, verification_status) VALUES (%s, %s, 'pending');", (p_sa2, u_sa2))

    # Pre-populate single active service area in Prayagraj
    cur.execute("""
        INSERT INTO public.pandit_service_areas (
            pandit_id, city, state, pincode, latitude, longitude, radius_km, is_active
        ) VALUES (
            %s, 'Prayagraj', 'Uttar Pradesh', '211001', 25.435800, 81.846300, 20.00, true
        );
    """, (p_sa2,))
    conn.commit()

    # Application supplies new city 'Varanasi', NO coordinates (NULL), address with NO 6-digit pin, radius 25
    app_sa2 = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.pandit_applications (
            id, user_id, status, full_name, primary_city, base_address, base_latitude, base_longitude,
            service_radius_km, selected_puja_ids, puja_prices
        ) VALUES (
            %s, %s, 'submitted', 'Pandit SA2 Relocated', 'Varanasi', 'Kashi Ghats', NULL, NULL,
            25.00, ARRAY[%s]::uuid[], %s
        );
    """, (app_sa2, u_sa2, puja_id, json.dumps({puja_id: {"home": 1000}})))
    conn.commit()

    cur.execute("SELECT public.approve_pandit_application(%s);", (app_sa2,))
    conn.commit()

    cur.execute("""
        SELECT city, state, pincode, latitude, longitude, radius_km, is_active
        FROM public.pandit_service_areas
        WHERE pandit_id = %s;
    """, (p_sa2,))
    sa2_res = cur.fetchall()

    log_test("Service Areas", "Branch 2: Exactly 1 service area exists (single active area updated)",
             len(sa2_res) == 1, f"count={len(sa2_res)}")
    row_sa2 = sa2_res[0]
    log_test("Service Areas", "Branch 2: city updated from Prayagraj to Varanasi",
             row_sa2['city'] == 'Varanasi', f"city={row_sa2['city']}")
    log_test("Service Areas", "Branch 2: radius_km updated to 25.00",
             float(row_sa2['radius_km']) == 25.00, f"radius_km={row_sa2['radius_km']}")
    log_test("Service Areas", "Branch 2: state 'Uttar Pradesh' preserved unchanged",
             row_sa2['state'] == 'Uttar Pradesh', f"state={row_sa2['state']}")
    log_test("Service Areas", "Branch 2: pincode '211001' preserved unchanged",
             row_sa2['pincode'] == '211001', f"pincode={row_sa2['pincode']}")
    log_test("Service Areas", "Branch 2: latitude preserved unchanged when app coordinates are NULL",
             float(row_sa2['latitude']) == 25.435800, f"latitude={row_sa2['latitude']}")
    log_test("Service Areas", "Branch 2: longitude preserved unchanged when app coordinates are NULL",
             float(row_sa2['longitude']) == 81.846300, f"longitude={row_sa2['longitude']}")

    # 4.3 Branch 3: Multiple active service areas exist, none matches primary_city -> INSERT new area without modifying existing areas
    u_sa3 = str(uuid.uuid4())
    cur.execute("INSERT INTO public.profiles (id, display_name, status) VALUES (%s, 'Pandit SA3', 'active');", (u_sa3,))
    cur.execute("INSERT INTO public.user_roles (user_id, role) VALUES (%s, 'customer');", (u_sa3,))
    p_sa3 = str(uuid.uuid4())
    cur.execute("INSERT INTO public.pandit_profiles (id, user_id, verification_status) VALUES (%s, %s, 'pending');", (p_sa3, u_sa3))

    # Pre-populate TWO active service areas (Delhi and Noida)
    sa3_d_id = str(uuid.uuid4())
    sa3_n_id = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.pandit_service_areas (
            id, pandit_id, city, state, pincode, latitude, longitude, radius_km, is_active
        ) VALUES (
            %s, %s, 'Delhi', 'Delhi NCR', '110001', 28.613900, 77.209000, 15.00, true
        ), (
            %s, %s, 'Noida', 'Uttar Pradesh', '201301', 28.535500, 77.391000, 10.00, true
        );
    """, (sa3_d_id, p_sa3, sa3_n_id, p_sa3))
    conn.commit()

    # Application supplies third city 'Varanasi', coordinates (25.3176, 82.9739), 6-digit pin in address, radius 25
    app_sa3 = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.pandit_applications (
            id, user_id, status, full_name, primary_city, base_address, base_latitude, base_longitude,
            service_radius_km, selected_puja_ids, puja_prices
        ) VALUES (
            %s, %s, 'submitted', 'Pandit SA3 Multi', 'Varanasi', 'Assi Ghat, Varanasi 221005', 25.317600, 82.973900,
            25.00, ARRAY[%s]::uuid[], %s
        );
    """, (app_sa3, u_sa3, puja_id, json.dumps({puja_id: {"home": 1000}})))
    conn.commit()

    cur.execute("SELECT public.approve_pandit_application(%s);", (app_sa3,))
    conn.commit()

    cur.execute("""
        SELECT id, city, state, pincode, latitude, longitude, radius_km, is_active
        FROM public.pandit_service_areas
        WHERE pandit_id = %s
        ORDER BY created_at ASC;
    """, (p_sa3,))
    sa3_all = cur.fetchall()

    log_test("Service Areas", "Branch 3: Total active service areas increased to 3",
             len(sa3_all) == 3, f"count={len(sa3_all)}")

    delhi_row = next((r for r in sa3_all if str(r['id']) == sa3_d_id), None)
    noida_row = next((r for r in sa3_all if str(r['id']) == sa3_n_id), None)
    vns_new_row = next((r for r in sa3_all if str(r['id']) not in [sa3_d_id, sa3_n_id]), None)

    # Assert preexisting Delhi area is 100% UNTOUCHED
    log_test("Service Areas", "Branch 3: Existing Delhi area city unchanged",
             delhi_row['city'] == 'Delhi', f"city={delhi_row['city']}")
    log_test("Service Areas", "Branch 3: Existing Delhi area state 'Delhi NCR' unchanged",
             delhi_row['state'] == 'Delhi NCR', f"state={delhi_row['state']}")
    log_test("Service Areas", "Branch 3: Existing Delhi area pincode '110001' unchanged",
             delhi_row['pincode'] == '110001', f"pincode={delhi_row['pincode']}")
    log_test("Service Areas", "Branch 3: Existing Delhi area coords unchanged",
             float(delhi_row['latitude']) == 28.613900 and float(delhi_row['longitude']) == 77.209000,
             f"coords=({delhi_row['latitude']}, {delhi_row['longitude']})")
    log_test("Service Areas", "Branch 3: Existing Delhi area radius 15.00 unchanged",
             float(delhi_row['radius_km']) == 15.00, f"radius={delhi_row['radius_km']}")

    # Assert preexisting Noida area is 100% UNTOUCHED
    log_test("Service Areas", "Branch 3: Existing Noida area city unchanged",
             noida_row['city'] == 'Noida', f"city={noida_row['city']}")
    log_test("Service Areas", "Branch 3: Existing Noida area state 'Uttar Pradesh' unchanged",
             noida_row['state'] == 'Uttar Pradesh', f"state={noida_row['state']}")
    log_test("Service Areas", "Branch 3: Existing Noida area pincode '201301' unchanged",
             noida_row['pincode'] == '201301', f"pincode={noida_row['pincode']}")
    log_test("Service Areas", "Branch 3: Existing Noida area coords unchanged",
             float(noida_row['latitude']) == 28.535500 and float(noida_row['longitude']) == 77.391000,
             f"coords=({noida_row['latitude']}, {noida_row['longitude']})")
    log_test("Service Areas", "Branch 3: Existing Noida area radius 10.00 unchanged",
             float(noida_row['radius_km']) == 10.00, f"radius={noida_row['radius_km']}")

    # Assert new Varanasi area inserted properly
    log_test("Service Areas", "Branch 3: New service area created for primary city Varanasi",
             vns_new_row['city'] == 'Varanasi', f"city={vns_new_row['city']}")
    log_test("Service Areas", "Branch 3: New service area pincode extracted from address (221005)",
             vns_new_row['pincode'] == '221005', f"pincode={vns_new_row['pincode']}")
    log_test("Service Areas", "Branch 3: New service area coords set from application",
             float(vns_new_row['latitude']) == 25.317600 and float(vns_new_row['longitude']) == 82.973900,
             f"coords=({vns_new_row['latitude']}, {vns_new_row['longitude']})")
    log_test("Service Areas", "Branch 3: New service area radius set to 25.00",
             float(vns_new_row['radius_km']) == 25.00, f"radius={vns_new_row['radius_km']}")

    conn.close()

    print("\n" + "="*80)
    print(f"FINAL AUDIT RESULTS: ALL {len(test_results)} TARGETED INTEGRATION ASSERTIONS PASSED (0 FAILURES)")
    print("="*80 + "\n")

if __name__ == "__main__":
    proc = None
    try:
        proc = init_and_start_postgres()
        conn = psycopg2.connect(host="127.0.0.1", port=PORT, user="postgres", dbname="postgres")
        setup_schema(conn)
        conn.close()
        run_tests()
    except Exception as e:
        print(f"\nFATAL ERROR DURING AUDIT: {e}")
        import traceback
        traceback.print_exc()
        sys.exit(1)
    finally:
        if proc:
            stop_postgres(proc)

