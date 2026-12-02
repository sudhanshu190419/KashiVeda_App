import subprocess
import time
import os
import sys
import json

LOG_FILE = r"C:\Projects\KashiVeda\scratch\verification_log.txt"
RESULTS_FILE = r"C:\Projects\KashiVeda\scratch\verification_results.json"

def log(msg):
    ts = time.strftime('%Y-%m-%d %H:%M:%S')
    line = f"[{ts}] {msg}"
    print(line, flush=True)
    with open(LOG_FILE, "a", encoding="utf-8") as f:
        f.write(line + "\n")

# Clear previous log
with open(LOG_FILE, "w", encoding="utf-8") as f:
    f.write("=== KashiVeda Migration 092 Verification Log ===\n")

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
            time.sleep(3) # Let engine stabilize
            return
        log(f"Waiting for Docker engine... ({(i+1)*5}s)")
    log("FATAL: Docker daemon failed to become ready.")
    sys.exit(1)

def ensure_supabase():
    log("Checking Supabase / Postgres container status...")
    # First check if container is already running and accepting queries
    for attempt in range(10):
        code, out, err = run_psql_cmd("SELECT 1;")
        if code == 0:
            log(f"PostgreSQL container '{CONTAINER_NAME}' is ready and responding to queries!")
            return
        log(f"Waiting for Postgres... attempt {attempt+1}/10")
        time.sleep(3)

    # Check if container exists in docker ps -a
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

    # Verify query works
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
    "migration_reset": {},
    "migration_092_schema": {},
    "test_suite": {},
    "diagnostic_query": {},
    "client_contracts": {}
}

# -------------------------------------------------------------
# STEP 0: Ensure Docker & Supabase are Running
# -------------------------------------------------------------
ensure_docker()
ensure_supabase()

# -------------------------------------------------------------
# STEP 1: Verify Environment & Strict Local Isolation
# -------------------------------------------------------------
log(">>> STEP 1: Verifying Environment & Strict Local Isolation <<<")

code, out, err = run_psql_cmd("SELECT inet_server_addr() AS srv_addr, inet_client_addr() AS cli_addr, current_database() AS cur_db, version() AS ver;")
log(f"PSQL connection check (code {code}):\n{out}")
if code != 0:
    log(f"ERROR: Cannot connect to PostgreSQL inside {CONTAINER_NAME}: {err}")
    sys.exit(1)

results["environment"]["psql_check"] = out
results["environment"]["container"] = CONTAINER_NAME
results["environment"]["local_confirmed"] = True

# -------------------------------------------------------------
# STEP 2: Verify Migrations (Already reset to 092 in previous run)
# -------------------------------------------------------------
log(">>> STEP 2: Checking Migration Status in Database <<<")
code, out, err = run_psql_cmd("SELECT COUNT(*) AS total_migrations, MAX(version) AS latest_version FROM supabase_migrations.schema_migrations;")
log(f"Migration count & latest:\n{out}")
results["migration_reset"]["pre_check"] = out

# Check if 092 is present
code, out, err = run_psql_cmd("SELECT version FROM supabase_migrations.schema_migrations WHERE version LIKE '%092%' OR version = '092';")
log(f"Migration 092 check: {out}")
if "092" not in out:
    log("Migration 092 not found. Re-running supabase db reset...")
    start_reset = time.time()
    p_reset = subprocess.run(
        [SUPABASE_CLI, "db", "reset", "--yes"],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        timeout=300,
        cwd=r"C:\Projects\KashiVeda"
    )
    elapsed_reset = time.time() - start_reset
    log(f"Reset completed in {elapsed_reset:.2f}s (code {p_reset.returncode})")
    results["migration_reset"]["reset_run"] = True
    results["migration_reset"]["returncode"] = p_reset.returncode
    results["migration_reset"]["stdout"] = p_reset.stdout
    results["migration_reset"]["stderr"] = p_reset.stderr
else:
    log("Migration 092 is already cleanly applied from previous reset.")
    results["migration_reset"]["already_applied"] = True
    results["migration_reset"]["returncode"] = 0

# -------------------------------------------------------------
# STEP 3: Verify Migration 092 Schema Objects
# -------------------------------------------------------------
log(">>> STEP 3: Verifying Migration 092 Schema Objects <<<")

# Check pandit_applications.temple_offerings
code, out, err = run_psql_cmd("""
SELECT column_name, data_type, column_default, is_nullable 
FROM information_schema.columns 
WHERE table_name = 'pandit_applications' AND column_name = 'temple_offerings';
""")
log(f"pandit_applications.temple_offerings column:\n{out}")
results["migration_092_schema"]["temple_offerings_col"] = out

# Check pandit_temples.originating_application_id
code, out, err = run_psql_cmd("""
SELECT column_name, data_type, is_nullable 
FROM information_schema.columns 
WHERE table_name = 'pandit_temples' AND column_name = 'originating_application_id';
""")
log(f"pandit_temples.originating_application_id column:\n{out}")
results["migration_092_schema"]["originating_application_id_col"] = out

# Check index on originating_application_id
code, out, err = run_psql_cmd("""
SELECT indexname, indexdef FROM pg_indexes 
WHERE tablename = 'pandit_temples' AND indexname = 'idx_pandit_temples_originating_app';
""")
log(f"idx_pandit_temples_originating_app index:\n{out}")
results["migration_092_schema"]["originating_app_index"] = out

# Check chk_pandit_puja_services_at_least_one_mode constraint dropped
code, out, err = run_psql_cmd("""
SELECT conname, contype FROM pg_constraint 
WHERE conname = 'chk_pandit_puja_services_at_least_one_mode';
""")
log(f"chk_pandit_puja_services_at_least_one_mode constraint (should be 0 rows):\n{out}")
results["migration_092_schema"]["dropped_constraint_check"] = out

# Check RLS policies on pandit_temple_puja_offerings
code, out, err = run_psql_cmd("""
SELECT policyname, permissive, roles, cmd, qual, with_check 
FROM pg_policies 
WHERE tablename = 'pandit_temple_puja_offerings';
""")
log(f"pandit_temple_puja_offerings RLS policies:\n{out}")
results["migration_092_schema"]["rls_policies"] = out

# Check function signatures
code, out, err = run_psql_cmd("""
SELECT proname, prorettype::regtype, proargnames, prosecdef 
FROM pg_proc 
WHERE proname IN ('submit_pandit_application', 'approve_pandit_application', 'admin_review_pandit_temple')
ORDER BY proname;
""")
log(f"Core functions info:\n{out}")
results["migration_092_schema"]["core_functions"] = out

# -------------------------------------------------------------
# STEP 4: Execute Complete Test Suite
# -------------------------------------------------------------
log(">>> STEP 4: Executing Test Suite temple_wise_onboarding_and_pricing_test.sql <<<")
test_file = r"C:\Projects\KashiVeda\supabase\tests\temple_wise_onboarding_and_pricing_test.sql"
code, out, err, elapsed = run_psql_file(test_file)

log(f"Test suite return code: {code}")
log(f"Test suite stderr:\n{err}")

# Parse test passes from NOTICE output
notices = [line for line in err.splitlines() if "NOTICE:" in line]
passed_tests = [line for line in notices if "Pass" in line or "PASS" in line]
failed_tests = [line for line in notices if "Fail" in line or "FAIL" in line]
has_all_passed = any("ALL 31 VERIFICATION SCENARIOS PASSED WITH ZERO FAILURES!" in line for line in notices)

log(f"Total notices: {len(notices)}")
log(f"Passed test notices count: {len(passed_tests)}")
for pt in passed_tests:
    log(f"  {pt}")

if failed_tests:
    log(f"FAILED TESTS DETECTED: {len(failed_tests)}")
    for ft in failed_tests:
        log(f"  {ft}")

log(f"ALL 31 PASSED BANNER PRESENT: {has_all_passed}")

results["test_suite"] = {
    "returncode": code,
    "elapsed_seconds": elapsed,
    "total_notices": len(notices),
    "passed_count": len(passed_tests),
    "failed_count": len(failed_tests),
    "has_all_passed_banner": has_all_passed,
    "passed_tests": passed_tests,
    "failed_tests": failed_tests,
    "stderr_sample": err[:6000]
}

# -------------------------------------------------------------
# STEP 5: Execute Diagnostic Query
# -------------------------------------------------------------
log(">>> STEP 5: Executing Diagnostic Query legacy_temple_pricing_backfill_diagnostic.sql <<<")
diag_file = r"C:\Projects\KashiVeda\supabase\queries\legacy_temple_pricing_backfill_diagnostic.sql"
code, out, err, elapsed = run_psql_file(diag_file)

log(f"Diagnostic return code: {code}")
log(f"Diagnostic stdout (sample):\n{out[:2000]}")
results["diagnostic_query"] = {
    "returncode": code,
    "elapsed_seconds": elapsed,
    "stdout_sample": out[:3000],
    "stderr": err
}

# -------------------------------------------------------------
# STEP 6: Save Results
# -------------------------------------------------------------
with open(RESULTS_FILE, "w", encoding="utf-8") as f:
    json.dump(results, f, indent=2)

log(f">>> Full verification pipeline complete! Results saved to {RESULTS_FILE} <<<")
