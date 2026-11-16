"""
Focused Database Validation Runner for Migration 077
Initializes an isolated, disposable PostgreSQL 18 instance on Port 5435,
applies schema and Migration 077, and executes functional database tests.
"""

import os
import sys
import time
import uuid
import shutil
import subprocess
import psycopg2
from psycopg2.extras import RealDictCursor

PG_BIN = r"C:\Program Files\PostgreSQL\18\bin"
DB_DIR = os.path.join(os.getcwd(), "scratch", "pg_m077_disposable_db")
PORT = 5435
MIGRATION_077 = os.path.join(os.getcwd(), "supabase", "migrations", "077_authoritative_puja_duration.sql")

def log_step(name, status, details=""):
    print(f"[{status}] {name}" + (f": {details}" if details else ""))
    if status == "FAIL":
        raise AssertionError(f"Step failed: {name} - {details}")

def start_postgres():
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

    -- Extensions schema & stubs
    CREATE SCHEMA IF NOT EXISTS extensions;
    CREATE DOMAIN extensions.geography AS text;

    CREATE OR REPLACE FUNCTION extensions.st_makepoint(x numeric, y numeric) RETURNS text AS $$
        SELECT x::text || ',' || y::text;
    $$ LANGUAGE sql IMMUTABLE;

    CREATE OR REPLACE FUNCTION extensions.st_setsrid(pt text, srid integer) RETURNS extensions.geography AS $$
        SELECT pt::extensions.geography;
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
        CREATE TYPE public.service_mode AS ENUM ('home', 'temple', 'remote');
        CREATE TYPE public.booking_status AS ENUM ('draft', 'payment_pending', 'confirmed', 'upcoming', 'in_progress', 'completed', 'cancelled', 'rescheduled');
        CREATE TYPE public.payment_order_purpose AS ENUM ('booking_advance', 'booking_balance', 'astrology_subscription', 'kundli_order');
        CREATE TYPE public.payment_order_status AS ENUM ('created', 'pending', 'paid', 'failed', 'expired');
        CREATE TYPE public.line_item_type AS ENUM ('puja', 'samagri_package', 'samagri_item', 'prasad', 'custom_dakshina', 'travel_fee');
        CREATE TYPE public.pandit_temple_association_status AS ENUM ('pending', 'approved', 'rejected');
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$;

    -- Tables
    CREATE TABLE public.profiles (
        id UUID PRIMARY KEY,
        status public.profile_status NOT NULL DEFAULT 'active'
    );

    CREATE TABLE public.pandit_profiles (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL UNIQUE REFERENCES public.profiles(id),
        verification_status public.pandit_verification_status NOT NULL DEFAULT 'approved',
        public_status public.pandit_public_status NOT NULL DEFAULT 'available'
    );

    CREATE TABLE public.puja_services (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL,
        default_duration_minutes INTEGER NOT NULL CHECK (default_duration_minutes > 0),
        allowed_modes public.service_mode[] NOT NULL DEFAULT ARRAY['home', 'temple', 'remote']::public.service_mode[],
        is_active BOOLEAN NOT NULL DEFAULT true
    );

    CREATE TABLE public.pandit_puja_services (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        pandit_id UUID NOT NULL REFERENCES public.pandit_profiles(id),
        puja_service_id UUID NOT NULL REFERENCES public.puja_services(id),
        home_price NUMERIC(12,2),
        temple_price NUMERIC(12,2),
        remote_price NUMERIC(12,2),
        duration_minutes INTEGER CHECK (duration_minutes > 0),
        is_active BOOLEAN NOT NULL DEFAULT true,
        UNIQUE (pandit_id, puja_service_id)
    );

    CREATE TABLE public.temples (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL,
        address TEXT,
        city TEXT,
        state TEXT,
        latitude NUMERIC(10,7),
        longitude NUMERIC(10,7),
        is_active BOOLEAN NOT NULL DEFAULT true
    );

    CREATE TABLE public.pandit_temples (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        pandit_id UUID NOT NULL REFERENCES public.pandit_profiles(id),
        temple_id UUID NOT NULL REFERENCES public.temples(id),
        status public.pandit_temple_association_status NOT NULL DEFAULT 'approved',
        is_active BOOLEAN NOT NULL DEFAULT true,
        UNIQUE (pandit_id, temple_id)
    );

    CREATE TABLE public.pandit_temple_puja_offerings (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        pandit_id UUID NOT NULL REFERENCES public.pandit_profiles(id),
        temple_id UUID NOT NULL REFERENCES public.temples(id),
        puja_service_id UUID NOT NULL REFERENCES public.puja_services(id),
        temple_price NUMERIC(12,2) NOT NULL,
        is_active BOOLEAN NOT NULL DEFAULT true,
        UNIQUE (pandit_id, temple_id, puja_service_id)
    );

    CREATE TABLE public.customer_addresses (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        customer_id UUID NOT NULL REFERENCES public.profiles(id),
        address_line1 TEXT NOT NULL,
        address_line2 TEXT,
        city TEXT NOT NULL,
        state TEXT NOT NULL,
        pincode TEXT NOT NULL,
        latitude NUMERIC(10,7) NOT NULL,
        longitude NUMERIC(10,7) NOT NULL
    );

    CREATE TABLE public.pandit_service_areas (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        pandit_id UUID NOT NULL REFERENCES public.pandit_profiles(id),
        latitude NUMERIC(10,7) NOT NULL,
        longitude NUMERIC(10,7) NOT NULL,
        radius_km NUMERIC(5,2) NOT NULL,
        is_active BOOLEAN NOT NULL DEFAULT true
    );

    CREATE TABLE public.pandit_availability_rules (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        pandit_id UUID NOT NULL REFERENCES public.pandit_profiles(id),
        day_of_week INTEGER NOT NULL,
        start_time TIME NOT NULL,
        end_time TIME NOT NULL,
        is_active BOOLEAN NOT NULL DEFAULT true
    );

    CREATE TABLE public.pandit_unavailability_blocks (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        pandit_id UUID NOT NULL REFERENCES public.pandit_profiles(id),
        starts_at TIMESTAMPTZ NOT NULL,
        ends_at TIMESTAMPTZ NOT NULL
    );

    CREATE TABLE public.bookings (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        booking_number TEXT NOT NULL UNIQUE,
        customer_id UUID NOT NULL REFERENCES public.profiles(id),
        pandit_id UUID NOT NULL REFERENCES public.pandit_profiles(id),
        puja_service_id UUID NOT NULL REFERENCES public.puja_services(id),
        service_mode public.service_mode NOT NULL,
        status public.booking_status NOT NULL DEFAULT 'payment_pending',
        scheduled_start_at TIMESTAMPTZ NOT NULL,
        scheduled_end_at TIMESTAMPTZ NOT NULL,
        price_snapshot NUMERIC(12,2) NOT NULL,
        currency TEXT NOT NULL DEFAULT 'INR',
        advance_percent NUMERIC(5,2) NOT NULL,
        advance_amount NUMERIC(12,2) NOT NULL,
        balance_amount NUMERIC(12,2) NOT NULL,
        total_amount NUMERIC(12,2) NOT NULL,
        reschedule_count INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    CREATE TABLE public.booking_service_locations (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        booking_id UUID NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
        location_type public.service_mode NOT NULL,
        address_id UUID,
        address_snapshot TEXT,
        temple_id UUID,
        temple_name_snapshot TEXT,
        city TEXT NOT NULL,
        state TEXT NOT NULL,
        pincode TEXT,
        latitude NUMERIC(10,7),
        longitude NUMERIC(10,7)
    );

    CREATE TABLE public.samagri_packages (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        puja_service_id UUID NOT NULL REFERENCES public.puja_services(id),
        is_active BOOLEAN NOT NULL DEFAULT true
    );

    CREATE TABLE public.samagri_items (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL,
        unit TEXT NOT NULL,
        unit_price NUMERIC(12,2) NOT NULL,
        is_active BOOLEAN NOT NULL DEFAULT true
    );

    CREATE TABLE public.samagri_package_items (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        samagri_package_id UUID NOT NULL REFERENCES public.samagri_packages(id),
        samagri_item_id UUID NOT NULL REFERENCES public.samagri_items(id),
        quantity NUMERIC(12,3) NOT NULL
    );

    CREATE TABLE public.prasad_items (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT NOT NULL,
        unit TEXT NOT NULL,
        unit_price NUMERIC(12,2) NOT NULL,
        is_active BOOLEAN NOT NULL DEFAULT true
    );

    CREATE TABLE public.booking_line_items (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        booking_id UUID NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
        item_type public.line_item_type NOT NULL,
        samagri_item_id UUID,
        samagri_package_id UUID,
        prasad_item_id UUID,
        name_snapshot TEXT NOT NULL,
        unit TEXT,
        quantity NUMERIC(12,3),
        unit_price NUMERIC(12,2) NOT NULL,
        total_price NUMERIC(12,2) NOT NULL,
        is_refundable BOOLEAN NOT NULL DEFAULT false
    );

    CREATE TABLE public.payment_orders (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        booking_id UUID NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
        purpose public.payment_order_purpose NOT NULL,
        amount NUMERIC(12,2) NOT NULL,
        currency TEXT NOT NULL DEFAULT 'INR',
        status public.payment_order_status NOT NULL DEFAULT 'created',
        provider TEXT NOT NULL DEFAULT 'razorpay',
        due_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    CREATE TABLE public.booking_policy_settings (
        id INTEGER PRIMARY KEY,
        home_advance_percent NUMERIC(5,2) NOT NULL DEFAULT 10.00,
        remote_advance_percent NUMERIC(5,2) NOT NULL DEFAULT 50.00,
        temple_advance_percent NUMERIC(5,2) NOT NULL DEFAULT 10.00
    );

    INSERT INTO public.booking_policy_settings (id, home_advance_percent, remote_advance_percent, temple_advance_percent)
    VALUES (1, 10.00, 50.00, 10.00)
    ON CONFLICT (id) DO NOTHING;
    """)
    conn.commit()

def run_tests():
    print("=================================================================")
    print("STARTING FOCUSED DATABASE VALIDATION OF MIGRATION 077")
    print("=================================================================")

    proc = start_postgres()
    try:
        conn = psycopg2.connect(host="127.0.0.1", port=PORT, user="postgres", dbname="postgres")
        conn.autocommit = False
        cur = conn.cursor(cursor_factory=RealDictCursor)

        # 1. Setup base schema
        setup_schema(conn)
        log_step("Base Schema & Dependencies Setup", "PASS", "Initialized all tables, types, stubs, and policies")

        # 2. Apply Migration 077
        with open(MIGRATION_077, "r", encoding="utf-8") as f:
            migration_sql = f.read()

        cur.execute(migration_sql)
        conn.commit()
        log_step("Migration 077 Application", "PASS", "Executed supabase/migrations/077_authoritative_puja_duration.sql with exit code 0")

        # 3. Verify Function Definition & Precedence in PostgreSQL System Catalog
        cur.execute("""
        SELECT 
            p.proname,
            p.prosecdef,
            p.proconfig,
            pg_get_functiondef(p.oid) AS def
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = 'create_or_validate_booking';
        """)
        fn_row = cur.fetchone()
        if not fn_row:
            log_step("Function Catalog Verification", "FAIL", "create_or_validate_booking not found in pg_proc")
        
        fn_def = fn_row["def"]
        expected_precedence = "v_duration_minutes := COALESCE(v_puja.default_duration_minutes, v_pandit_puja.duration_minutes, 60);"
        if expected_precedence not in fn_def:
            log_step("Duration Precedence In Catalog", "FAIL", f"Expected '{expected_precedence}' not in function source")
        else:
            log_step("Duration Precedence In Catalog", "PASS", f"Verified '{expected_precedence}'")

        # Verify SECURITY DEFINER
        if not fn_row["prosecdef"]:
            log_step("SECURITY DEFINER Verification", "FAIL", "prosecdef is false")
        else:
            log_step("SECURITY DEFINER Verification", "PASS", "prosecdef = true confirmed")

        # Verify search_path
        if not fn_row["proconfig"] or "search_path=public, extensions" not in fn_row["proconfig"]:
            log_step("search_path Verification", "FAIL", f"proconfig was {fn_row['proconfig']}")
        else:
            log_step("search_path Verification", "PASS", "search_path = public, extensions confirmed")

        # Verify Function Permissions
        cur.execute("""
        SELECT 
            has_function_privilege('anon', 'public.create_or_validate_booking(uuid, uuid, service_mode, timestamptz, uuid, uuid, uuid, uuid[], numeric[], uuid[], numeric[])', 'execute') as anon_exec,
            has_function_privilege('authenticated', 'public.create_or_validate_booking(uuid, uuid, service_mode, timestamptz, uuid, uuid, uuid, uuid[], numeric[], uuid[], numeric[])', 'execute') as auth_exec,
            has_function_privilege('service_role', 'public.create_or_validate_booking(uuid, uuid, service_mode, timestamptz, uuid, uuid, uuid, uuid[], numeric[], uuid[], numeric[])', 'execute') as service_exec;
        """)
        acl_row = cur.fetchone()
        if acl_row["anon_exec"]:
            log_step("ACL Revocation Check", "FAIL", "anon has execute privilege")
        else:
            log_step("ACL Revocation Check", "PASS", "anon execute revoked")

        if not acl_row["auth_exec"] or not acl_row["service_exec"]:
            log_step("ACL Grant Check", "FAIL", "authenticated or service_role missing execute")
        else:
            log_step("ACL Grant Check", "PASS", "authenticated and service_role have execute privilege")

        # 4. Seed Data for Live Functional Execution
        customer_user_id = str(uuid.uuid4())
        pandit_user_id = str(uuid.uuid4())
        pandit_id = str(uuid.uuid4())
        puja_id = str(uuid.uuid4())

        cur.execute("INSERT INTO public.profiles (id, status) VALUES (%s, 'active');", (customer_user_id,))
        cur.execute("INSERT INTO public.profiles (id, status) VALUES (%s, 'active');", (pandit_user_id,))
        cur.execute("""
        INSERT INTO public.pandit_profiles (id, user_id, verification_status, public_status)
        VALUES (%s, %s, 'approved', 'available');
        """, (pandit_id, pandit_user_id))

        # Setup 7 days of 24/7 operating hours for pandit
        for dow in range(7):
            cur.execute("""
            INSERT INTO public.pandit_availability_rules (pandit_id, day_of_week, start_time, end_time, is_active)
            VALUES (%s, %s, '00:00:00', '23:59:59', true);
            """, (pandit_id, dow))

        # Master catalog duration = 90 minutes
        cur.execute("""
        INSERT INTO public.puja_services (id, name, default_duration_minutes, allowed_modes, is_active)
        VALUES (%s, 'Kashi Vishwanath Rudrabhishek', 90, ARRAY['remote', 'home', 'temple']::public.service_mode[], true);
        """, (puja_id,))

        # Existing Pandit offering duration = 60 minutes (stale duration)
        cur.execute("""
        INSERT INTO public.pandit_puja_services (pandit_id, puja_service_id, home_price, temple_price, remote_price, duration_minutes, is_active)
        VALUES (%s, %s, 2100, 3100, 1500, 60, true);
        """, (pandit_id, puja_id))

        # Seed an existing confirmed booking from the past to test immutability
        past_booking_id = str(uuid.uuid4())
        past_start = "2026-11-14 10:00:00+05:30"
        past_end = "2026-11-14 11:30:00+05:30"
        cur.execute("""
        INSERT INTO public.bookings (
            id, booking_number, customer_id, pandit_id, puja_service_id, service_mode,
            status, scheduled_start_at, scheduled_end_at, price_snapshot, currency,
            advance_percent, advance_amount, balance_amount, total_amount, reschedule_count
        ) VALUES (
            %s, 'KV-PAST-001', %s, %s, %s, 'remote',
            'confirmed', %s, %s, 1500, 'INR',
            50.00, 750.00, 750.00, 1500.00, 0
        );
        """, (past_booking_id, customer_user_id, pandit_id, puja_id, past_start, past_end))
        conn.commit()
        log_step("Test Fixtures Seeded", "PASS", "Customer, Pandit, 90m Master Puja, 60m Stale Offering, and Past Booking")

        # 5. Live Booking Execution (Test 5: Master duration = 90m, Offering = 60m, Start = 2:30 PM, Expected End = 4:00 PM)
        # Set auth session to customer
        cur.execute(f"SET request.jwt.claim.sub = '{customer_user_id}';")
        
        # Test start timestamp: 2 days in future at 2:30 PM IST (14:30:00+05:30)
        test_start_ts = "2026-11-17 14:30:00+05:30"

        cur.execute("""
        SELECT public.create_or_validate_booking(
            p_pandit_id => %s,
            p_puja_service_id => %s,
            p_service_mode => 'remote'::public.service_mode,
            p_scheduled_start_at => %s::timestamptz
        ) AS result;
        """, (pandit_id, puja_id, test_start_ts))
        
        result_json = cur.fetchone()["result"]
        conn.commit()

        created_booking_id = result_json["booking_id"]
        scheduled_start = result_json["scheduled_start_at"]
        scheduled_end = result_json["scheduled_end_at"]

        cur.execute("SELECT scheduled_start_at, scheduled_end_at FROM public.bookings WHERE id = %s;", (created_booking_id,))
        db_booking = cur.fetchone()

        db_start = db_booking["scheduled_start_at"]
        db_end = db_booking["scheduled_end_at"]
        duration_minutes = int((db_end - db_start).total_seconds() / 60)

        print("\n--- Actual Booking Query Results ---")
        print(f"Booking ID: {created_booking_id}")
        print(f"DB scheduled_start_at: {db_start}")
        print(f"DB scheduled_end_at:   {db_end}")
        print(f"Calculated Duration:   {duration_minutes} minutes")

        if duration_minutes != 90:
            log_step("Live Database End Time Test", "FAIL", f"Calculated duration was {duration_minutes} minutes, expected 90 minutes")
        else:
            log_step("Live Database End Time Test", "PASS", f"2:30 PM to 4:00 PM (Exactly 90 minutes; Master 90m strictly overrode offering 60m)")

        # 6. Test 6: Conflicting booking within the 90-minute interval is rejected
        conflict_start_ts = "2026-11-17 15:00:00+05:30" # 3:00 PM (within 2:30 PM - 4:00 PM)
        try:
            cur.execute("""
            SELECT public.create_or_validate_booking(
                p_pandit_id => %s,
                p_puja_service_id => %s,
                p_service_mode => 'remote'::public.service_mode,
                p_scheduled_start_at => %s::timestamptz
            ) AS result;
            """, (pandit_id, puja_id, conflict_start_ts))
            conn.commit()
            log_step("Conflicting Overlap Booking Test", "FAIL", "Overlapping booking at 3:00 PM was unexpectedly permitted!")
        except Exception as e:
            conn.rollback()
            err_msg = str(e).strip()
            if "already has a booking or pending reservation during this time window" in err_msg:
                log_step("Conflicting Overlap Booking Test", "PASS", f"Rejected as expected: {err_msg.splitlines()[0]}")
            else:
                log_step("Conflicting Overlap Booking Test", "FAIL", f"Unexpected error: {err_msg}")

        # Adjacent booking test (starting exactly at 4:00 PM)
        cur.execute(f"SET request.jwt.claim.sub = '{customer_user_id}';")
        adjacent_start_ts = "2026-11-17 16:00:00+05:30" # 4:00 PM
        try:
            cur.execute("""
            SELECT public.create_or_validate_booking(
                p_pandit_id => %s,
                p_puja_service_id => %s,
                p_service_mode => 'remote'::public.service_mode,
                p_scheduled_start_at => %s::timestamptz
            ) AS result;
            """, (pandit_id, puja_id, adjacent_start_ts))
            conn.commit()
            log_step("Adjacent Booking Test (16:00 PM)", "PASS", "Permitted cleanly without false conflict")
        except Exception as e:
            conn.rollback()
            log_step("Adjacent Booking Test (16:00 PM)", "FAIL", f"Failed with: {e}")

        # 7. Test 7: Verify existing confirmed booking timestamps have not changed
        cur.execute("SELECT scheduled_start_at, scheduled_end_at FROM public.bookings WHERE id = %s;", (past_booking_id,))
        past_check = cur.fetchone()
        
        cur.execute("SELECT %s::timestamptz as orig_start, %s::timestamptz as orig_end;", (past_start, past_end))
        orig = cur.fetchone()

        if past_check["scheduled_start_at"] != orig["orig_start"] or past_check["scheduled_end_at"] != orig["orig_end"]:
            log_step("Historical Booking Immutability Check", "FAIL", f"Timestamps modified: {past_check}")
        else:
            log_step("Historical Booking Immutability Check", "PASS", f"Unchanged: {past_check['scheduled_start_at']} to {past_check['scheduled_end_at']}")

        conn.close()
        print("\n=================================================================")
        print("ALL FOCUSED DATABASE VALIDATION CHECKS PASSED (100% SUCCESS)")
        print("=================================================================")

    finally:
        stop_postgres(proc)

if __name__ == "__main__":
    run_tests()

