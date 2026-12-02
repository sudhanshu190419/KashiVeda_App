import subprocess
import time

CONTAINER_NAME = "supabase_db_KashiVeda"

for i in range(10):
    p = subprocess.run(["docker", "exec", "-i", CONTAINER_NAME, "psql", "-U", "postgres", "-d", "postgres", "-c", "SELECT 1;"], capture_output=True, text=True)
    if p.returncode == 0:
        break
    time.sleep(2)

sql = """
BEGIN;
SELECT current_user AS before_switch;
SELECT set_config('role', 'authenticated', true);
SELECT current_user AS after_switch;
SELECT set_config('role', 'postgres', true);
SELECT current_user AS reset_back;
ROLLBACK;
"""
cmd = ["docker", "exec", "-i", CONTAINER_NAME, "psql", "-U", "postgres", "-d", "postgres"]
p = subprocess.run(cmd, input=sql, capture_output=True, text=True)
print("STDOUT:\n", p.stdout)
print("STDERR:\n", p.stderr)
