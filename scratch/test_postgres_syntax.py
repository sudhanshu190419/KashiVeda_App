import psycopg2

conn = psycopg2.connect(host='127.0.0.1', port=5433, user='postgres', dbname='postgres')
cur = conn.cursor()

enums = [
    ('public.pandit_verification_status', ['pending', 'approved', 'rejected']),
    ('public.pandit_public_status', ['available', 'busy', 'offline']),
    ('public.pandit_application_status', ['submitted', 'under_review', 'approved', 'rejected']),
    ('public.user_role', ['customer', 'pandit', 'admin', 'super_admin']),
    ('public.service_mode', ['home', 'temple', 'remote']),
    ('public.document_verification_status', ['pending', 'approved', 'rejected']),
    ('public.pandit_temple_association_status', ['pending', 'approved', 'rejected']),
    ('public.profile_status', ['active', 'suspended', 'deleted'])
]

cur.execute('CREATE SCHEMA IF NOT EXISTS extensions;')
for name, vals in enums:
    val_str = ', '.join("'" + v + "'" for v in vals)
    try:
        cur.execute(f"CREATE TYPE {name} AS ENUM ({val_str});")
        conn.commit()
    except Exception as e:
        conn.rollback()

cur.execute("""
CREATE TABLE IF NOT EXISTS public.profiles (id uuid primary key, status public.profile_status, display_name text, avatar_url text);
CREATE TABLE IF NOT EXISTS public.pandit_applications (id uuid primary key, user_id uuid, status public.pandit_application_status, approved_at timestamptz, reviewed_at timestamptz, reviewed_by uuid, updated_at timestamptz, full_name text, primary_city text, base_latitude numeric, base_longitude numeric, base_address text, bio text, years_experience int, languages text[], service_radius_km numeric, kundli_enabled boolean, kundli_price numeric, kundli_turnaround_days int, selected_puja_ids uuid[], puja_prices jsonb, documents jsonb, selected_temple_ids uuid[]);
CREATE TABLE IF NOT EXISTS public.pandit_profiles (id uuid primary key, user_id uuid unique, verification_status public.pandit_verification_status, bio text, years_experience int, languages text[], service_radius_km numeric, base_latitude numeric, base_longitude numeric, kundli_enabled boolean, kundli_price numeric, kundli_turnaround_days int, public_status public.pandit_public_status, approved_at timestamptz, onboarding_completed_at timestamptz, updated_at timestamptz);
CREATE TABLE IF NOT EXISTS public.user_roles (id uuid default gen_random_uuid(), user_id uuid, role public.user_role, assigned_by uuid, assigned_at timestamptz, unique(user_id, role));
CREATE TABLE IF NOT EXISTS public.pandit_service_areas (id uuid primary key, pandit_id uuid, city text, state text, pincode text, radius_km numeric, latitude numeric, longitude numeric, is_active boolean, created_at timestamptz default now());
CREATE TABLE IF NOT EXISTS public.puja_services (id uuid primary key, name text, default_duration_minutes int, allowed_modes public.service_mode[], is_active boolean);
CREATE TABLE IF NOT EXISTS public.pandit_puja_services (id uuid primary key default gen_random_uuid(), pandit_id uuid, puja_service_id uuid, price numeric, home_price numeric, temple_price numeric, remote_price numeric, duration_minutes int, is_active boolean, currency text, unique(pandit_id, puja_service_id));
CREATE TABLE IF NOT EXISTS public.pandit_documents (id uuid primary key default gen_random_uuid(), pandit_id uuid, document_type text, storage_path text, verification_status public.document_verification_status, reviewed_by uuid, reviewed_at timestamptz, unique(pandit_id, storage_path));
CREATE TABLE IF NOT EXISTS public.temples (id uuid primary key, name text, city text, is_active boolean);
CREATE TABLE IF NOT EXISTS public.pandit_temples (id uuid primary key default gen_random_uuid(), pandit_id uuid, temple_id uuid, status public.pandit_temple_association_status, is_active boolean, rejection_reason text, reviewed_by uuid, reviewed_at timestamptz, created_at timestamptz, updated_at timestamptz, unique(pandit_id, temple_id));
CREATE TABLE IF NOT EXISTS public.admin_audit_logs (id uuid primary key default gen_random_uuid(), actor_user_id uuid, action text, entity_type text, entity_id text, after_json jsonb, created_at timestamptz default now());
CREATE TABLE IF NOT EXISTS public.bookings (id uuid primary key, puja_service_id uuid, service_mode text);
CREATE TABLE IF NOT EXISTS public.reviews (id uuid primary key, pandit_id uuid, booking_id uuid, rating numeric, comment text, visibility_status text, reviewer_label text, created_at timestamptz default now());

CREATE OR REPLACE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql AS 'SELECT true;';
""")
conn.commit()
print("Mock schema initialized successfully!")

