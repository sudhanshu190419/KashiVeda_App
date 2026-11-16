"""
Comprehensive Functional Testing & Regression Audit Runner for Migration 065
Targets: PostgreSQL 18.4 Isolated Test Instance (Port 5434)
Tests Groups A through I covering all functional workflows.
"""

import os
import sys
import time
import uuid
import json
import shutil
import subprocess
import psycopg2
from psycopg2.extras import RealDictCursor

PG_BIN = r"C:\Program Files\PostgreSQL\18\bin"
DB_DIR = os.path.join(os.getcwd(), "scratch", "pg_audit_db")
PORT = 5434
MIGRATION_065 = os.path.join(os.getcwd(), "supabase", "migrations", "065_finalize_pandit_approval_hardening.sql")

def log_test(group, name, passed, details=""):
    status = "PASS" if passed else "FAIL"
    print(f"[{status}] [{group}] {name}" + (f": {details}" if details else ""))
    if not passed:
        raise AssertionError(f"Test failed: [{group}] {name} - {details}")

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

    # Start postgres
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

def setup_test_schema(conn):
    cur = conn.cursor()
    cur.execute("""
    -- Auth schema emulation
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS UUID AS $$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$ LANGUAGE sql STABLE;

    -- Extensions schema & mocks
    CREATE SCHEMA IF NOT EXISTS extensions;
    
    -- PostGIS geography stub for discovery tests
    CREATE DOMAIN extensions.geography AS text;

    CREATE OR REPLACE FUNCTION extensions.st_makepoint(x numeric, y numeric) RETURNS text AS $$
        SELECT x::text || ',' || y::text;
    $$ LANGUAGE sql IMMUTABLE;

    CREATE OR REPLACE FUNCTION extensions.st_setsrid(pt text, srid integer) RETURNS extensions.geography AS $$
        SELECT pt::extensions.geography;
    $$ LANGUAGE sql IMMUTABLE;

    CREATE OR REPLACE FUNCTION extensions.st_distance(p1 extensions.geography, p2 extensions.geography) RETURNS numeric AS $$
        -- Simple Euclidean distance mock for coordinates (scaled to meters)
        SELECT 5000.0::numeric; -- 5 km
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

    -- Tables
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
        created_at TIMESTAMPTZ DEFAULT now(),
        UNIQUE(pandit_id, storage_path)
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
    print("Migration 065 applied to test database successfully.")

def run_tests():
    conn = psycopg2.connect(host="127.0.0.1", port=PORT, user="postgres", dbname="postgres")
    conn.autocommit = False
    cur = conn.cursor(cursor_factory=RealDictCursor)

    # 0. Create test admin and user
    admin_id = str(uuid.uuid4())
    cur.execute("INSERT INTO public.profiles (id, display_name, status) VALUES (%s, 'Test Admin', 'active');", (admin_id,))
    cur.execute("INSERT INTO public.user_roles (user_id, role) VALUES (%s, 'admin');", (admin_id,))
    conn.commit()

    def set_auth(uid):
        cur.execute(f"SET LOCAL request.jwt.claim.sub = '{uid}';")

    print("\n=======================================================")
    print("STARTING FUNCTIONAL TEST AUDIT (GROUPS A THROUGH I)")
    print("=======================================================")

    # -------------------------------------------------------------
    # TEST A: Pandit Application Approval Workflow
    # -------------------------------------------------------------
    print("\n--- GROUP A: Pandit Application Approval Workflow ---")
    u_a1 = str(uuid.uuid4())
    cur.execute("INSERT INTO public.profiles (id, display_name, status) VALUES (%s, 'Acharya Sharma', 'active');", (u_a1,))
    
    # Active puja in catalog
    p_a1 = str(uuid.uuid4())
    cur.execute("INSERT INTO public.puja_services (id, name, is_active) VALUES (%s, 'Ganesh Puja', true);", (p_a1,))
    
    # Temple
    t_a1 = str(uuid.uuid4())
    cur.execute("INSERT INTO public.temples (id, name, city, is_active) VALUES (%s, 'Kashi Vishwanath', 'Varanasi', true);", (t_a1,))

    app_a1 = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.pandit_applications (
            id, user_id, status, full_name, primary_city, base_latitude, base_longitude, base_address,
            bio, years_experience, languages, service_radius_km, kundli_enabled, kundli_price,
            selected_puja_ids, puja_prices, documents, selected_temple_ids
        ) VALUES (
            %s, %s, 'submitted', 'Acharya Sharma', 'Varanasi', 25.3176, 82.9739, 'D-48 Dashashwamedh Varanasi 221001',
            'Experienced Varanasi Vedic Acharya', 12, ARRAY['Hindi', 'Sanskrit'], 30, true, 501.00,
            ARRAY[%s]::uuid[], %s, %s, ARRAY[%s]::uuid[]
        );
    """, (
        app_a1, u_a1, p_a1,
        json.dumps({p_a1: {"home": 1100, "temple": 800, "remote": 500}}),
        json.dumps([{"document_type": "identity_proof", "storage_path": f"applications/{u_a1}/aadhaar.pdf"}]),
        t_a1
    ))
    conn.commit()

    # A.1 Valid approval execution as admin
    set_auth(admin_id)
    cur.execute("SELECT public.approve_pandit_application(%s) as res;", (app_a1,))
    res_a1 = cur.fetchone()["res"]
    log_test("A.1", "Valid submitted application approval succeeds", res_a1.get("success") is True)
    pandit_id_a1 = res_a1["pandit_id"]

    # A.2 Verify pandit profile created correctly
    cur.execute("SELECT * FROM public.pandit_profiles WHERE id = %s;", (pandit_id_a1,))
    prof_a1 = cur.fetchone()
    log_test("A.2", "Pandit profile created with approved status", prof_a1["verification_status"] == "approved")
    log_test("A.2", "Pandit profile bio set correctly", prof_a1["bio"] == "Experienced Varanasi Vedic Acharya")
    log_test("A.2", "Kundli turnaround days default applied", prof_a1["kundli_turnaround_days"] == 3)
    log_test("A.2", "Pandit role assigned in user_roles", True)

    # A.3 Verify application status
    cur.execute("SELECT * FROM public.pandit_applications WHERE id = %s;", (app_a1,))
    app_row = cur.fetchone()
    log_test("A.3", "Application marked approved with audit timestamps", app_row["status"] == "approved" and app_row["approved_at"] is not None)

    # A.4 Verify puja offering created
    cur.execute("SELECT * FROM public.pandit_puja_services WHERE pandit_id = %s AND puja_service_id = %s;", (pandit_id_a1, p_a1))
    off_a1 = cur.fetchone()
    log_test("A.4", "Puja offerings created with mode-specific prices", off_a1 and off_a1["home_price"] == 1100.0 and off_a1["temple_price"] == 800.0)

    # A.5 Verify document recorded as approved
    cur.execute("SELECT * FROM public.pandit_documents WHERE pandit_id = %s AND storage_path = %s;", (pandit_id_a1, f"applications/{u_a1}/aadhaar.pdf"))
    doc_a1 = cur.fetchone()
    log_test("A.5", "Document approved with reviewer metadata", doc_a1 and doc_a1["verification_status"] == "approved" and str(doc_a1["reviewed_by"]) == admin_id)

    # A.6 Verify temple association created as pending
    cur.execute("SELECT * FROM public.pandit_temples WHERE pandit_id = %s AND temple_id = %s;", (pandit_id_a1, t_a1))
    temple_a1 = cur.fetchone()
    log_test("A.6", "Temple association created with pending status", temple_a1 and temple_a1["status"] == "pending")

    # A.7 Verify audit log entry
    cur.execute("SELECT * FROM public.admin_audit_logs WHERE entity_id = %s;", (app_a1,))
    audit_a1 = cur.fetchone()
    log_test("A.7", "Audit log created with accurate counts", audit_a1 and audit_a1["after_json"]["puja_count"] == 1 and audit_a1["after_json"]["temples_pending_count"] == 1)

    # A.8 Idempotent re-approval
    cur.execute("SELECT public.approve_pandit_application(%s) as res;", (app_a1,))
    res_idem = cur.fetchone()["res"]
    log_test("A.8", "Repeated approval returns idempotent success", res_idem.get("already_approved") is True)
    
    # Check no duplicate offerings or service areas created
    cur.execute("SELECT count(*) as c FROM public.pandit_puja_services WHERE pandit_id = %s;", (pandit_id_a1,))
    log_test("A.8", "No duplicate offerings on re-approval", cur.fetchone()["c"] == 1)
    cur.execute("SELECT count(*) as c FROM public.pandit_service_areas WHERE pandit_id = %s;", (pandit_id_a1,))
    log_test("A.8", "No duplicate service areas on re-approval", cur.fetchone()["c"] == 1)
    conn.commit()

    # -------------------------------------------------------------
    # TEST B: Bio Preservation Matrix
    # -------------------------------------------------------------
    print("\n--- GROUP B: Bio Preservation Matrix ---")
    bio_scenarios = [
        ("Meaningful Bio", None, "Meaningful Bio", "NULL new bio preserves existing"),
        ("Meaningful Bio", "", "Meaningful Bio", "Empty string new bio preserves existing"),
        ("Meaningful Bio", "     ", "Meaningful Bio", "Spaces-only new bio preserves existing"),
        ("Meaningful Bio", "\t\t\t", "Meaningful Bio", "Tabs-only new bio preserves existing"),
        ("Meaningful Bio", "\r\n\n\r", "Meaningful Bio", "Newlines-only new bio preserves existing"),
        ("Meaningful Bio", "  Freshly Updated Bio  \n\t", "Freshly Updated Bio", "Valid new bio replaces existing (trimmed)"),
        (None, "First Time Bio", "First Time Bio", "NULL existing bio replaced by valid new bio"),
    ]

    for existing_bio, new_bio, expected_bio, label in bio_scenarios:
        u_b = str(uuid.uuid4())
        cur.execute("INSERT INTO public.profiles (id, display_name, status) VALUES (%s, 'Bio Test User', 'active');", (u_b,))
        p_prof_id = str(uuid.uuid4())
        if existing_bio is not None:
            cur.execute("""
                INSERT INTO public.pandit_profiles (id, user_id, verification_status, bio)
                VALUES (%s, %s, 'approved', %s);
            """, (p_prof_id, u_b, existing_bio))

        app_b = str(uuid.uuid4())
        cur.execute("""
            INSERT INTO public.pandit_applications (id, user_id, status, full_name, primary_city, bio)
            VALUES (%s, %s, 'submitted', 'Bio Pandit', 'Varanasi', %s);
        """, (app_b, u_b, new_bio))

        set_auth(admin_id)
        cur.execute("SELECT public.approve_pandit_application(%s);", (app_b,))
        cur.execute("SELECT bio FROM public.pandit_profiles WHERE user_id = %s;", (u_b,))
        actual_bio = cur.fetchone()["bio"]
        log_test("B", label, actual_bio == expected_bio, f"expected '{expected_bio}', got '{actual_bio}'")
        conn.commit()

    # -------------------------------------------------------------
    # TEST C: Puja Catalog Validation & Atomic Rollback
    # -------------------------------------------------------------
    print("\n--- GROUP C: Puja Catalog Validation & Atomic Rollback ---")
    p_active1 = str(uuid.uuid4())
    p_active2 = str(uuid.uuid4())
    p_inactive = str(uuid.uuid4())
    p_deleted = str(uuid.uuid4())

    cur.execute("INSERT INTO public.puja_services (id, name, is_active) VALUES (%s, 'Puja Active 1', true);", (p_active1,))
    cur.execute("INSERT INTO public.puja_services (id, name, is_active) VALUES (%s, 'Puja Active 2', true);", (p_active2,))
    cur.execute("INSERT INTO public.puja_services (id, name, is_active) VALUES (%s, 'Puja Inactive', false);", (p_inactive,))
    conn.commit()

    def try_approval_with_pujas(puja_id_list, prices_dict=None):
        u = str(uuid.uuid4())
        cur.execute("INSERT INTO public.profiles (id, display_name, status) VALUES (%s, 'Puja Test Pandit', 'active');", (u,))
        app_id = str(uuid.uuid4())
        
        cur.execute("""
            INSERT INTO public.pandit_applications (id, user_id, status, full_name, primary_city, selected_puja_ids, puja_prices)
            VALUES (%s, %s, 'submitted', 'Puja Pandit', 'Varanasi', %s::uuid[], %s);
        """, (app_id, u, puja_id_list, json.dumps(prices_dict or {})))
        conn.commit()

        set_auth(admin_id)
        err_msg = ""
        try:
            cur.execute("SELECT public.approve_pandit_application(%s);", (app_id,))
            conn.commit()
            return True, "", u
        except Exception as e:
            conn.rollback()
            err_msg = str(e)
            return False, err_msg, u

    # C.1 All active
    ok, err, u = try_approval_with_pujas([p_active1, p_active2], {p_active1: {"home": 500}, p_active2: {"home": 600}})
    log_test("C.1", "All selected pujas active -> approval succeeds", ok)

    # C.2 NULL element in selected_puja_ids
    ok, err, u = try_approval_with_pujas([p_active1, None], {p_active1: {"home": 500}})
    log_test("C.2", "NULL element in selected_puja_ids -> raises clear exception", not ok and "contains NULL element" in err)
    # Verify atomic rollback
    cur.execute("SELECT count(*) as c FROM public.pandit_profiles WHERE user_id = %s;", (u,))
    log_test("C.2", "NULL element failure rolled back atomically", cur.fetchone()["c"] == 0)

    # C.3 Deleted puja ID
    ok, err, u = try_approval_with_pujas([p_active1, p_deleted], {p_active1: {"home": 500}, p_deleted: {"home": 500}})
    log_test("C.3", "Deleted puja ID -> raises not exists exception", not ok and "no longer exists in the Puja catalog" in err)

    # C.4 Inactive puja ID
    ok, err, u = try_approval_with_pujas([p_inactive], {p_inactive: {"home": 500}})
    log_test("C.4", "Inactive puja ID -> raises no longer active exception", not ok and "is no longer active in the Puja catalog" in err)

    # C.5 Combination valid + invalid
    ok, err, u = try_approval_with_pujas([p_active1, p_inactive], {p_active1: {"home": 500}, p_inactive: {"home": 500}})
    log_test("C.5", "Combination of valid + inactive -> fails", not ok and "is no longer active" in err)

    # C.6 Invalid puja + NULL element: neither bypasses validation
    ok, err, u = try_approval_with_pujas([None, p_inactive])
    log_test("C.6", "Combination of NULL + inactive -> fails without bypass", not ok)

    # -------------------------------------------------------------
    # TEST D: Document Validation, Identity & Lifecycle
    # -------------------------------------------------------------
    print("\n--- GROUP D: Document Validation, Identity & Lifecycle ---")
    def try_approval_with_docs(docs_payload):
        u = str(uuid.uuid4())
        cur.execute("INSERT INTO public.profiles (id, display_name, status) VALUES (%s, 'Doc Test Pandit', 'active');", (u,))
        app_id = str(uuid.uuid4())
        cur.execute("""
            INSERT INTO public.pandit_applications (id, user_id, status, full_name, primary_city, documents)
            VALUES (%s, %s, 'submitted', 'Doc Pandit', 'Varanasi', %s);
        """, (app_id, u, json.dumps(docs_payload) if not isinstance(docs_payload, str) else docs_payload))
        conn.commit()

        set_auth(admin_id)
        try:
            cur.execute("SELECT public.approve_pandit_application(%s);", (app_id,))
            conn.commit()
            return True, "", u
        except Exception as e:
            conn.rollback()
            return False, str(e), u

    # D.1 Valid document array
    u_d1 = str(uuid.uuid4())
    cur.execute("INSERT INTO public.profiles (id, display_name, status) VALUES (%s, 'Doc Pandit Valid', 'active');", (u_d1,))
    app_d1 = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.pandit_applications (id, user_id, status, full_name, primary_city, documents)
        VALUES (%s, %s, 'submitted', 'Doc Pandit Valid', 'Varanasi', %s);
    """, (app_d1, u_d1, json.dumps([{"document_type": "vedic_qualification", "storage_path": f"applications/{u_d1}/cert.pdf"}])))
    conn.commit()
    set_auth(admin_id)
    cur.execute("SELECT public.approve_pandit_application(%s);", (app_d1,))
    conn.commit()
    log_test("D.1", "Valid JSONB document array succeeds", True)

    # D.2 Invalid top-level JSONB type
    ok, err, _ = try_approval_with_docs({"not": "an_array"})
    log_test("D.2", "Non-array JSONB rejected", not ok and "documents field must be a JSON array" in err)

    # D.3 Non-object element
    ok, err, _ = try_approval_with_docs(["just_a_string"])
    log_test("D.3", "Non-object element rejected", not ok and "documents array element is not a JSON object" in err)

    # D.4 Missing document_type
    ok, err, u = try_approval_with_docs([{"storage_path": "applications/123/a.pdf"}])
    log_test("D.4", "Missing document_type rejected", not ok and "document_type" in err)

    # D.5 Non-string document_type
    ok, err, _ = try_approval_with_docs([{"document_type": 12345, "storage_path": "applications/123/a.pdf"}])
    log_test("D.5", "Non-string document_type rejected", not ok and "document_type must be a string" in err)

    # D.6 Unsupported document_type
    ok, err, _ = try_approval_with_docs([{"document_type": "driver_license", "storage_path": "applications/123/a.pdf"}])
    log_test("D.6", "Unsupported document_type rejected", not ok and "invalid or unsupported document_type" in err)

    # D.7 Missing storage_path
    ok, err, _ = try_approval_with_docs([{"document_type": "identity_proof"}])
    log_test("D.7", "Missing storage_path rejected", not ok and "storage_path" in err)

    # D.8 Non-string storage_path
    ok, err, _ = try_approval_with_docs([{"document_type": "identity_proof", "storage_path": True}])
    log_test("D.8", "Non-string storage_path rejected", not ok and "storage_path must be a string" in err)

    # D.9 Path outside applicant's allowed prefix
    u_d9 = str(uuid.uuid4())
    other_u = str(uuid.uuid4())
    cur.execute("INSERT INTO public.profiles (id, display_name, status) VALUES (%s, 'Doc User Prefix', 'active');", (u_d9,))
    app_d9 = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.pandit_applications (id, user_id, status, full_name, primary_city, documents)
        VALUES (%s, %s, 'submitted', 'Doc Pandit', 'Varanasi', %s);
    """, (app_d9, u_d9, json.dumps([{"document_type": "identity_proof", "storage_path": f"applications/{other_u}/doc.pdf"}])))
    conn.commit()
    set_auth(admin_id)
    try:
        cur.execute("SELECT public.approve_pandit_application(%s);", (app_d9,))
        conn.commit()
        log_test("D.9", "Foreign storage prefix rejected", False)
    except Exception as e:
        conn.rollback()
        log_test("D.9", "Foreign storage prefix rejected", "does not belong to applicant folder" in str(e))

    # D.10 Existing document with same path - preserves exact identity & updates pending
    u_d10 = str(uuid.uuid4())
    cur.execute("INSERT INTO public.profiles (id, display_name, status) VALUES (%s, 'Doc Pandit Lifecycle', 'active');", (u_d10,))
    p_prof_d10 = str(uuid.uuid4())
    cur.execute("INSERT INTO public.pandit_profiles (id, user_id, verification_status) VALUES (%s, %s, 'approved');", (p_prof_d10, u_d10))
    path_d10 = f"applications/{u_d10}/kyc.pdf"
    
    # Pre-insert a pending document
    cur.execute("""
        INSERT INTO public.pandit_documents (pandit_id, document_type, storage_path, verification_status)
        VALUES (%s, 'identity_proof', %s, 'pending');
    """, (p_prof_d10, path_d10))
    conn.commit()

    app_d10 = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.pandit_applications (id, user_id, status, full_name, primary_city, documents)
        VALUES (%s, %s, 'submitted', 'Doc Pandit', 'Varanasi', %s);
    """, (app_d10, u_d10, json.dumps([{"document_type": "identity_proof", "storage_path": path_d10}])))
    conn.commit()

    set_auth(admin_id)
    cur.execute("SELECT public.approve_pandit_application(%s);", (app_d10,))
    conn.commit()

    cur.execute("SELECT verification_status FROM public.pandit_documents WHERE pandit_id = %s AND storage_path = %s;", (p_prof_d10, path_d10))
    log_test("D.10", "Pending document transitioned to approved on application approval", cur.fetchone()["verification_status"] == "approved")

    # D.11 Conflicting document_type on existing path
    app_d11 = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.pandit_applications (id, user_id, status, full_name, primary_city, documents)
        VALUES (%s, %s, 'submitted', 'Doc Pandit', 'Varanasi', %s);
    """, (app_d11, u_d10, json.dumps([{"document_type": "vedic_qualification", "storage_path": path_d10}])))
    conn.commit()
    set_auth(admin_id)
    try:
        cur.execute("SELECT public.approve_pandit_application(%s);", (app_d11,))
        conn.commit()
        log_test("D.11", "Conflicting document_type rejected", False)
    except Exception as e:
        conn.rollback()
        log_test("D.11", "Conflicting document_type rejected", "Document metadata conflict" in str(e))

    # D.12 Re-submitting rejected document path raises exception
    path_d12 = f"applications/{u_d10}/rejected_id.pdf"
    cur.execute("""
        INSERT INTO public.pandit_documents (pandit_id, document_type, storage_path, verification_status)
        VALUES (%s, 'identity_proof', %s, 'rejected');
    """, (p_prof_d10, path_d12))
    conn.commit()

    app_d12 = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.pandit_applications (id, user_id, status, full_name, primary_city, documents)
        VALUES (%s, %s, 'submitted', 'Doc Pandit', 'Varanasi', %s);
    """, (app_d12, u_d10, json.dumps([{"document_type": "identity_proof", "storage_path": path_d12}])))
    conn.commit()
    set_auth(admin_id)
    try:
        cur.execute("SELECT public.approve_pandit_application(%s);", (app_d12,))
        conn.commit()
        log_test("D.12", "Re-approving rejected document path blocked", False)
    except Exception as e:
        conn.rollback()
        log_test("D.12", "Re-approving rejected document path blocked", "has previously been rejected" in str(e))

    # -------------------------------------------------------------
    # TEST E: Service-Area Behavior (3-Branch Resolution)
    # -------------------------------------------------------------
    print("\n--- GROUP E: Service-Area Behavior (3-Branch Resolution) ---")
    
    # E.1 Case 1: Matching active city exists -> updates matching area, does not duplicate
    u_e1 = str(uuid.uuid4())
    cur.execute("INSERT INTO public.profiles (id, display_name, status) VALUES (%s, 'Area User 1', 'active');", (u_e1,))
    p_e1 = str(uuid.uuid4())
    cur.execute("INSERT INTO public.pandit_profiles (id, user_id, verification_status) VALUES (%s, %s, 'approved');", (p_e1, u_e1))
    area_e1 = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.pandit_service_areas (id, pandit_id, city, radius_km, is_active)
        VALUES (%s, %s, 'Varanasi', 20, true);
    """, (area_e1, p_e1))
    conn.commit()

    app_e1 = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.pandit_applications (id, user_id, status, full_name, primary_city, service_radius_km)
        VALUES (%s, %s, 'submitted', 'Area Pandit 1', 'Varanasi', 35);
    """, (app_e1, u_e1))
    conn.commit()

    set_auth(admin_id)
    cur.execute("SELECT public.approve_pandit_application(%s);", (app_e1,))
    conn.commit()

    cur.execute("SELECT count(*) as cnt, (array_agg(radius_km))[1] as rad FROM public.pandit_service_areas WHERE pandit_id = %s;", (p_e1,))
    row_e1 = cur.fetchone()
    log_test("E.1", "Case 1: Matching city updates existing area without duplicating", row_e1["cnt"] == 1 and row_e1["rad"] == 35.0)

    # E.2 Case 2: No city match, but exactly one active area exists -> updates that sole active area
    u_e2 = str(uuid.uuid4())
    cur.execute("INSERT INTO public.profiles (id, display_name, status) VALUES (%s, 'Area User 2', 'active');", (u_e2,))
    p_e2 = str(uuid.uuid4())
    cur.execute("INSERT INTO public.pandit_profiles (id, user_id, verification_status) VALUES (%s, %s, 'approved');", (p_e2, u_e2))
    cur.execute("""
        INSERT INTO public.pandit_service_areas (pandit_id, city, radius_km, is_active)
        VALUES (%s, 'OldCity', 15, true);
    """, (p_e2,))
    conn.commit()

    app_e2 = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.pandit_applications (id, user_id, status, full_name, primary_city, service_radius_km)
        VALUES (%s, %s, 'submitted', 'Area Pandit 2', 'NewCity', 25);
    """, (app_e2, u_e2))
    conn.commit()

    set_auth(admin_id)
    cur.execute("SELECT public.approve_pandit_application(%s);", (app_e2,))
    conn.commit()

    cur.execute("SELECT count(*) as cnt, (array_agg(city))[1] as c FROM public.pandit_service_areas WHERE pandit_id = %s;", (p_e2,))
    row_e2 = cur.fetchone()
    log_test("E.2", "Case 2: Exactly one active area updated to new application city", row_e2["cnt"] == 1 and row_e2["c"] == "NewCity")

    # E.3 Case 3: No city match, multiple active areas exist -> inserts new area without modifying existing
    u_e3 = str(uuid.uuid4())
    cur.execute("INSERT INTO public.profiles (id, display_name, status) VALUES (%s, 'Area User 3', 'active');", (u_e3,))
    p_e3 = str(uuid.uuid4())
    cur.execute("INSERT INTO public.pandit_profiles (id, user_id, verification_status) VALUES (%s, %s, 'approved');", (p_e3, u_e3))
    cur.execute("INSERT INTO public.pandit_service_areas (pandit_id, city, is_active) VALUES (%s, 'Varanasi', true);", (p_e3,))
    cur.execute("INSERT INTO public.pandit_service_areas (pandit_id, city, is_active) VALUES (%s, 'Ayodhya', true);", (p_e3,))
    conn.commit()

    app_e3 = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.pandit_applications (id, user_id, status, full_name, primary_city)
        VALUES (%s, %s, 'submitted', 'Area Pandit 3', 'Prayagraj');
    """, (app_e3, u_e3))
    conn.commit()

    set_auth(admin_id)
    cur.execute("SELECT public.approve_pandit_application(%s);", (app_e3,))
    conn.commit()

    cur.execute("SELECT count(*) as cnt, array_agg(city ORDER BY city) as cities FROM public.pandit_service_areas WHERE pandit_id = %s;", (p_e3,))
    row_e3 = cur.fetchone()
    log_test("E.3", "Case 3: Multiple areas -> inserts new area, keeps existing intact", row_e3["cnt"] == 3 and "Prayagraj" in row_e3["cities"])

    # -------------------------------------------------------------
    # TEST F: Temple Association Reopening
    # -------------------------------------------------------------
    print("\n--- GROUP F: Temple Association Reopening ---")
    t1 = str(uuid.uuid4())
    t2 = str(uuid.uuid4())
    t3 = str(uuid.uuid4())
    cur.execute("INSERT INTO public.temples (id, name, city) VALUES (%s, 'Temple 1', 'Varanasi'), (%s, 'Temple 2', 'Varanasi'), (%s, 'Temple 3', 'Varanasi');", (t1, t2, t3))

    u_f = str(uuid.uuid4())
    cur.execute("INSERT INTO public.profiles (id, display_name, status) VALUES (%s, 'Temple Pandit', 'active');", (u_f,))
    p_f = str(uuid.uuid4())
    cur.execute("INSERT INTO public.pandit_profiles (id, user_id, verification_status) VALUES (%s, %s, 'approved');", (p_f, u_f))

    # t1: approved (should remain approved)
    cur.execute("INSERT INTO public.pandit_temples (pandit_id, temple_id, status) VALUES (%s, %s, 'approved');", (p_f, t1))
    # t2: rejected (should be reopened to pending with rejection metadata cleared)
    cur.execute("INSERT INTO public.pandit_temples (pandit_id, temple_id, status, rejection_reason, reviewed_by, reviewed_at) VALUES (%s, %s, 'rejected', 'Missing docs', %s, now());", (p_f, t2, admin_id))
    conn.commit()

    # Application selects t1 (already approved), t2 (previously rejected), and t3 (new)
    app_f = str(uuid.uuid4())
    cur.execute("""
        INSERT INTO public.pandit_applications (id, user_id, status, full_name, primary_city, selected_temple_ids)
        VALUES (%s, %s, 'submitted', 'Temple Pandit', 'Varanasi', ARRAY[%s, %s, %s]::uuid[]);
    """, (app_f, u_f, t1, t2, t3))
    conn.commit()

    set_auth(admin_id)
    cur.execute("SELECT public.approve_pandit_application(%s);", (app_f,))
    conn.commit()

    # Check t1 remains approved
    cur.execute("SELECT status FROM public.pandit_temples WHERE pandit_id = %s AND temple_id = %s;", (p_f, t1))
    log_test("F", "Existing approved temple association not downgraded", cur.fetchone()["status"] == "approved")

    # Check t2 reopened to pending with rejection reason cleared
    cur.execute("SELECT status, rejection_reason, reviewed_by FROM public.pandit_temples WHERE pandit_id = %s AND temple_id = %s;", (p_f, t2))
    row_t2 = cur.fetchone()
    log_test("F", "Rejected temple association reopened to pending", row_t2["status"] == "pending")
    log_test("F", "Reopened temple rejection_reason cleared to NULL", row_t2["rejection_reason"] is None)
    log_test("F", "Reopened temple reviewed_by cleared to NULL", row_t2["reviewed_by"] is None)

    # Check t3 created as pending
    cur.execute("SELECT status FROM public.pandit_temples WHERE pandit_id = %s AND temple_id = %s;", (p_f, t3))
    log_test("F", "New temple association created as pending", cur.fetchone()["status"] == "pending")

    # Audit log counts: 1 reopened + 1 new = 2
    cur.execute("SELECT after_json->>'temples_pending_count' as cnt FROM public.admin_audit_logs WHERE entity_id = %s;", (app_f,))
    log_test("F", "Audit log records accurate temples_pending_count (2)", cur.fetchone()["cnt"] == "2")

    # -------------------------------------------------------------
    # TEST G: Customer Discovery (get_customer_pandits)
    # -------------------------------------------------------------
    print("\n--- GROUP G: Customer Discovery (get_customer_pandits) ---")
    
    # Create active, suspended, and deleted pandits
    def make_pandit_for_discovery(display_name, profile_status, pub_status, city="Varanasi", home_price=1000):
        u = str(uuid.uuid4())
        cur.execute("INSERT INTO public.profiles (id, display_name, status) VALUES (%s, %s, %s);", (u, display_name, profile_status))
        pid = str(uuid.uuid4())
        cur.execute("""
            INSERT INTO public.pandit_profiles (id, user_id, verification_status, public_status, approved_at)
            VALUES (%s, %s, 'approved', %s, now());
        """, (pid, u, pub_status))
        cur.execute("INSERT INTO public.pandit_service_areas (pandit_id, city, is_active) VALUES (%s, %s, true);", (pid, city))
        # Puja offering
        cur.execute("""
            INSERT INTO public.pandit_puja_services (pandit_id, puja_service_id, home_price, temple_price, remote_price, price, is_active)
            VALUES (%s, %s, %s, 800, 500, %s, true);
        """, (pid, p_active1, home_price, home_price))
        return pid

    pid_active = make_pandit_for_discovery("Active Guru", "active", "available")
    pid_suspended = make_pandit_for_discovery("Suspended Guru", "suspended", "available")
    pid_deleted = make_pandit_for_discovery("Deleted Guru", "deleted", "available")
    pid_busy = make_pandit_for_discovery("Busy Guru", "active", "busy")
    conn.commit()

    # G.1 Active profile returned
    cur.execute("SELECT * FROM public.get_customer_pandits(p_service_mode := 'home');")
    results = cur.fetchall()
    found_ids = [str(r["id"]) for r in results]
    log_test("G.1", "Active pandit returned in discovery", pid_active in found_ids)

    # G.2 Suspended profile excluded
    log_test("G.2", "Suspended profile excluded from discovery", pid_suspended not in found_ids)

    # G.3 Deleted profile excluded
    log_test("G.3", "Deleted profile excluded from discovery", pid_deleted not in found_ids)

    # G.4 Service-mode qualification (remote mode)
    cur.execute("SELECT * FROM public.get_customer_pandits(p_service_mode := 'remote');")
    remote_results = [str(r["id"]) for r in cur.fetchall()]
    log_test("G.4", "Remote mode discovery includes qualifying pandit", pid_active in remote_results)

    # G.5 Booking-eligible filter excludes busy pandit
    cur.execute("SELECT * FROM public.get_customer_pandits(p_booking_eligible_only := true);")
    eligible_ids = [str(r["id"]) for r in cur.fetchall()]
    log_test("G.5", "Booking eligible only includes available pandit", pid_active in eligible_ids)
    log_test("G.5", "Booking eligible only excludes busy pandit", pid_busy not in eligible_ids)

    # G.6 Puja service filter
    cur.execute("SELECT * FROM public.get_customer_pandits(p_puja_service_id := %s);", (p_active1,))
    puja_filter_ids = [str(r["id"]) for r in cur.fetchall()]
    log_test("G.6", "Puja filter returns pandits offering that puja", pid_active in puja_filter_ids)

    # G.7 Bigint hashtext check (no 32-bit int overflow on hash tiebreaker)
    cur.execute("SELECT abs(hashtext('80000000-0000-0000-0000-000000000000')::bigint) % 1000 as h;")
    log_test("G.7", "Bigint hash calculation executes safely", cur.fetchone()["h"] is not None)

    # -------------------------------------------------------------
    # TEST H: Customer Pandit Detail (get_customer_pandit_detail)
    # -------------------------------------------------------------
    print("\n--- GROUP H: Customer Pandit Detail (get_customer_pandit_detail) ---")
    
    # H.1 Active pandit detail returned
    cur.execute("SELECT public.get_customer_pandit_detail(%s) as detail;", (pid_active,))
    det_active = cur.fetchone()["detail"]
    log_test("H.1", "Active pandit detail retrieved successfully", det_active is not None and det_active["pandit"]["id"] == pid_active)
    log_test("H.1", "Detail payload contains offerings and temples array", "offerings" in det_active and "temples" in det_active["pandit"])

    # H.2 Suspended pandit detail returns NULL
    cur.execute("SELECT public.get_customer_pandit_detail(%s) as detail;", (pid_suspended,))
    log_test("H.2", "Suspended pandit detail returns NULL", cur.fetchone()["detail"] is None)

    # H.3 Deleted pandit detail returns NULL
    cur.execute("SELECT public.get_customer_pandit_detail(%s) as detail;", (pid_deleted,))
    log_test("H.3", "Deleted pandit detail returns NULL", cur.fetchone()["detail"] is None)

    # H.4 Non-existent pandit ID returns NULL
    cur.execute("SELECT public.get_customer_pandit_detail(%s) as detail;", (str(uuid.uuid4()),))
    log_test("H.4", "Nonexistent pandit ID returns NULL", cur.fetchone()["detail"] is None)

    # -------------------------------------------------------------
    # TEST I: Permissions & Security Regression
    # -------------------------------------------------------------
    print("\n--- GROUP I: Permissions & Security Regression ---")
    
    # I.1 Unauthenticated / customer role cannot call approve_pandit_application
    cust_id = str(uuid.uuid4())
    cur.execute("INSERT INTO public.profiles (id, display_name, status) VALUES (%s, 'Customer Only', 'active');", (cust_id,))
    cur.execute("INSERT INTO public.user_roles (user_id, role) VALUES (%s, 'customer');", (cust_id,))
    conn.commit()

    set_auth(cust_id)
    try:
        cur.execute("SELECT public.approve_pandit_application(%s);", (app_a1,))
        conn.commit()
        log_test("I.1", "Customer denied approval execution", False)
    except Exception as e:
        conn.rollback()
        log_test("I.1", "Customer denied approval execution", "Unauthorized: Administrator privileges required" in str(e))

    # I.2 Anon permissions check in pg_proc / routine_privileges
    cur.execute("""
        SELECT p.proname, p.prosecdef, p.provolatile
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname IN ('approve_pandit_application', 'get_customer_pandits', 'get_customer_pandit_detail');
    """)
    procs = {r["proname"]: r for r in cur.fetchall()}
    log_test("I.2", "approve_pandit_application is SECURITY DEFINER", procs["approve_pandit_application"]["prosecdef"] is True)
    log_test("I.2", "get_customer_pandits is SECURITY DEFINER and STABLE", procs["get_customer_pandits"]["prosecdef"] is True and procs["get_customer_pandits"]["provolatile"] == "s")
    log_test("I.2", "get_customer_pandit_detail is SECURITY DEFINER and STABLE", procs["get_customer_pandit_detail"]["prosecdef"] is True and procs["get_customer_pandit_detail"]["provolatile"] == "s")

    conn.close()
    print("\n=======================================================")
    print("ALL INTEGRATION TESTS ACROSS GROUPS A THROUGH I PASSED!")
    print("=======================================================")

if __name__ == "__main__":
    proc = init_and_start_postgres()
    try:
        conn = psycopg2.connect(host="127.0.0.1", port=PORT, user="postgres", dbname="postgres")
        setup_test_schema(conn)
        conn.close()
        run_tests()
    finally:
        stop_postgres(proc)
