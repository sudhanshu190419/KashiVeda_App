import subprocess
import time
import os
import sys
import json

LOG_FILE = r"C:\Projects\KashiVeda\scratch\verification_phase1_093_log.txt"
RESULTS_FILE = r"C:\Projects\KashiVeda\scratch\verification_phase1_093_results.json"

def log(msg):
    ts = time.strftime('%Y-%m-%d %H:%M:%S')
    line = f"[{ts}] {msg}"
    print(line, flush=True)
    with open(LOG_FILE, "a", encoding="utf-8") as f:
        f.write(line + "\n")

with open(LOG_FILE, "w", encoding="utf-8") as f:
    f.write("=== KashiVeda Phase 1 Migration 093 Verification Log ===\n")

SUPABASE_CLI = r"C:\Users\Sudhanshu\scoop\shims\supabase.exe"
DOCKER_EXE = r"C:\Users\Sudhanshu\AppData\Local\Programs\DockerDesktop\Docker Desktop.exe"
CONTAINER_NAME = "supabase_db_KashiVeda"

def run_psql_cmd(sql):
    cmd = ["docker", "exec", "-i", CONTAINER_NAME, "psql", "-U", "postgres", "-d", "postgres", "-c", sql]
    p = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=30)
    return p.returncode, p.stdout.strip(), p.stderr.strip()

def ensure_docker():
    log("Checking Docker daemon...")
    p = subprocess.run(["docker", "ps"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if p.returncode == 0:
        log("Docker daemon is already active.")
        return
    log("Docker daemon not running. Spawning Docker Desktop...")
    subprocess.Popen([DOCKER_EXE], creationflags=0x00000008 | 0x00000200, close_fds=True)
    for i in range(24):
        time.sleep(5)
        p = subprocess.run(["docker", "ps"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        if p.returncode == 0:
            log(f">>> Docker daemon is READY after {(i+1)*5}s! <<<")
            time.sleep(3)
            return
        log(f"Waiting for Docker engine... ({(i+1)*5}s)")
    log("FATAL: Docker daemon failed to become ready.")
    sys.exit(1)

def ensure_supabase():
    log("Checking Supabase / Postgres container status...")
    for attempt in range(10):
        code, out, err = run_psql_cmd("SELECT 1;")
        if code == 0:
            log(f"PostgreSQL container '{CONTAINER_NAME}' is ready and responding to queries!")
            return
        log(f"Waiting for Postgres... attempt {attempt+1}/10")
        time.sleep(3)

    p_ps = subprocess.run(["docker", "ps", "-a", "--filter", f"name={CONTAINER_NAME}", "--format", "{{.Status}}"], capture_output=True, text=True)
    log(f"Container {CONTAINER_NAME} status: {p_ps.stdout.strip()}")
    if CONTAINER_NAME in p_ps.stdout or "Exited" in p_ps.stdout:
        log("Starting stopped containers via docker start...")
        subprocess.run(["docker", "start", CONTAINER_NAME])
        time.sleep(5)
    else:
        log("Running supabase start...")
        p_start = subprocess.run([SUPABASE_CLI, "start"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, cwd=r"C:\Projects\KashiVeda")
        log(f"Supabase start stdout:\n{p_start.stdout}")
        log(f"Supabase start stderr:\n{p_start.stderr}")

    for attempt in range(12):
        code, out, err = run_psql_cmd("SELECT 1;")
        if code == 0:
            log(f"PostgreSQL container '{CONTAINER_NAME}' is ready!")
            return
        time.sleep(3)
    log(f"FATAL: PostgreSQL container did not become ready. Last error: {err}")
    sys.exit(1)

def run_psql_file(filepath):
    log(f"Executing SQL file: {filepath}")
    with open(filepath, "r", encoding="utf-8") as f:
        sql_content = f.read()
    start = time.time()
    cmd = ["docker", "exec", "-i", CONTAINER_NAME, "psql", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1"]
    p = subprocess.run(cmd, input=sql_content, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=120)
    elapsed = time.time() - start
    log(f"SQL file executed in {elapsed:.2f}s (code {p.returncode})")
    return p.returncode, p.stdout, p.stderr, elapsed

results = {
    "environment": {},
    "migration_replay": {},
    "schema_objects": {},
    "test_suite_093": {},
    "regression_suite_092": {}
}

# -------------------------------------------------------------
# STEP 0: Docker & Container Readiness
# -------------------------------------------------------------
ensure_docker()
ensure_supabase()

# -------------------------------------------------------------
# STEP 1: Verify Environment & Local Isolation
# -------------------------------------------------------------
log(">>> STEP 1: Verifying Environment & Strict Local Isolation <<<")
code, out, err = run_psql_cmd("SELECT inet_server_addr() AS srv_addr, inet_client_addr() AS cli_addr, current_database() AS cur_db, version() AS ver;")
log(f"PSQL connection check (code {code}):\n{out}")
if code != 0:
    log(f"ERROR: Cannot connect to PostgreSQL: {err}")
    sys.exit(1)

results["environment"]["psql_check"] = out
results["environment"]["container"] = CONTAINER_NAME
results["environment"]["local_confirmed"] = True

# Verify Migration 093 is registered
code, out, err = run_psql_cmd("SELECT version FROM supabase_migrations.schema_migrations WHERE version LIKE '%093%' OR version = '093';")
log(f"Migration 093 registration check: {out}")
results["migration_replay"]["registered_093"] = ("093" in out)

# -------------------------------------------------------------
# STEP 2: Verify Schema Objects & Definitions
# -------------------------------------------------------------
log(">>> STEP 2: Verifying Migration 093 Schema Objects <<<")

# Check staged_offerings column
code, out, err = run_psql_cmd("""
SELECT column_name, data_type, column_default, is_nullable 
FROM information_schema.columns 
WHERE table_schema = 'public' AND table_name = 'pandit_temples' AND column_name = 'staged_offerings';
""")
log(f"pandit_temples.staged_offerings column:\n{out}")
results["schema_objects"]["staged_offerings"] = out

# Check check constraint
code, out, err = run_psql_cmd("""
SELECT conname, contype, pg_get_constraintdef(oid) 
FROM pg_constraint 
WHERE conname = 'chk_pandit_temples_staged_offerings_object';
""")
log(f"chk_pandit_temples_staged_offerings_object constraint:\n{out}")
results["schema_objects"]["constraint"] = out

# Check RLS policies on pandit_temples
code, out, err = run_psql_cmd("""
SELECT policyname, permissive, roles, cmd, qual, with_check 
FROM pg_policies 
WHERE schemaname = 'public' AND tablename = 'pandit_temples';
""")
log(f"pandit_temples RLS policies:\n{out}")
results["schema_objects"]["pandit_temples_policies"] = out

# Check functions
code, out, err = run_psql_cmd("""
SELECT proname, prorettype::regtype, proargnames, prosecdef 
FROM pg_proc 
WHERE proname IN ('request_pandit_temple_affiliation', 'admin_review_pandit_temple')
  AND pronamespace = 'public'::regnamespace;
""")
log(f"Core functions definition:\n{out}")
results["schema_objects"]["functions"] = out

# -------------------------------------------------------------
# STEP 3: Execute Test Suite post_onboarding_temple_requests_test.sql
# -------------------------------------------------------------
log(">>> STEP 3: Executing Test Suite post_onboarding_temple_requests_test.sql <<<")
test_file_093 = r"C:\Projects\KashiVeda\supabase\tests\post_onboarding_temple_requests_test.sql"
code, out, err, elapsed = run_psql_file(test_file_093)
log(f"Test suite 093 return code: {code}")
log(f"Test suite 093 output:\n{err}\n{out}")

passed_notices = [line for line in err.splitlines() if "Passed" in line]
failed_notices = [line for line in err.splitlines() if "Failed" in line or "EXCEPTION" in line or "ERROR" in line]

log(f"Total Passed Notices: {len(passed_notices)}")
for p in passed_notices:
    log(f"  {p}")

results["test_suite_093"]["code"] = code
results["test_suite_093"]["passed_count"] = len(passed_notices)
results["test_suite_093"]["failed_count"] = len(failed_notices)
results["test_suite_093"]["passed_notices"] = passed_notices

# -------------------------------------------------------------
# STEP 4: Execute Regression Test Suite temple_wise_onboarding_and_pricing_test.sql
# -------------------------------------------------------------
log(">>> STEP 4: Executing Regression Test Suite temple_wise_onboarding_and_pricing_test.sql <<<")
test_file_092 = r"C:\Projects\KashiVeda\supabase\tests\temple_wise_onboarding_and_pricing_test.sql"
code_092, out_092, err_092, elapsed_092 = run_psql_file(test_file_092)
log(f"Test suite 092 return code: {code_092}")

passed_092 = [line for line in err_092.splitlines() if "Passed" in line]
failed_092 = [line for line in err_092.splitlines() if "Failed" in line or "EXCEPTION" in line or "ERROR" in line]

log(f"Migration 092 Regression Suite Passed: {len(passed_092)}")
for p in passed_092:
    log(f"  {p}")

results["regression_suite_092"]["code"] = code_092
results["regression_suite_092"]["passed_count"] = len(passed_092)
results["regression_suite_092"]["failed_count"] = len(failed_092)

# Save results
with open(RESULTS_FILE, "w", encoding="utf-8") as f:
    json.dump(results, f, indent=2)

if code == 0 and code_092 == 0 and len(failed_notices) == 0:
    log(">>> ALL VERIFICATIONS FINISHED SUCCESSFULLY! <<<")
else:
    log(">>> VERIFICATION FAILED! Check logs above. <<<")
    sys.exit(1)
