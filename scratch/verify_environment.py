import subprocess
import time
import os
import sys

def log(msg):
    print(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] {msg}", flush=True)

SUPABASE_CLI = r"C:\Users\Sudhanshu\scoop\shims\supabase.exe"
DOCKER_EXE = r"C:\Users\Sudhanshu\AppData\Local\Programs\DockerDesktop\Docker Desktop.exe"

def run_cmd(cmd, timeout=120, check=False, cwd=None):
    log(f"Running: {cmd if isinstance(cmd, str) else ' '.join(cmd)}")
    start = time.time()
    try:
        p = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=timeout, shell=isinstance(cmd, str), cwd=cwd)
        elapsed = time.time() - start
        log(f"Finished in {elapsed:.2f}s (code {p.returncode})")
        return p.returncode, p.stdout, p.stderr
    except subprocess.TimeoutExpired:
        log(f"COMMAND TIMED OUT after {timeout}s!")
        return -1, "", "TIMEOUT"
    except Exception as e:
        log(f"COMMAND EXCEPTION: {e}")
        return -1, "", str(e)

# 1. Start Docker Desktop if not running
code, out, err = run_cmd("docker ps", timeout=10)
if code != 0:
    log("Docker daemon not running. Launching Docker Desktop...")
    subprocess.Popen([DOCKER_EXE], creationflags=0x00000008 | 0x00000200, close_fds=True)
    docker_ready = False
    for i in range(24):
        time.sleep(5)
        code, out, err = run_cmd("docker ps", timeout=10)
        if code == 0:
            log(">>> Docker daemon is READY! <<<")
            docker_ready = True
            break
        else:
            log(f"Waiting for Docker... ({(i+1)*5}s)")
    if not docker_ready:
        log("FAILED: Docker did not become ready in time.")
        sys.exit(1)
else:
    log("Docker daemon is already running.")

# 2. Check Supabase CLI version
code, out, err = run_cmd([SUPABASE_CLI, "--version"])
log(f"Supabase CLI version:\n{out}")

# 3. Check Supabase Status or Start Supabase
code, out, err = run_cmd([SUPABASE_CLI, "status"], timeout=60, cwd=r"C:\Projects\KashiVeda")
log(f"Supabase status output (code {code}):\n{out}\n{err}")

if code != 0 or "supabase_db" not in out:
    log("Supabase not running locally. Starting Supabase...")
    code, out, err = run_cmd([SUPABASE_CLI, "start"], timeout=300, cwd=r"C:\Projects\KashiVeda")
    log(f"Supabase start output (code {code}):\n{out}\n{err}")
    if code != 0:
        log("FAILED: Supabase start failed.")
        sys.exit(1)
    # Check status again
    code, out, err = run_cmd([SUPABASE_CLI, "status"], timeout=60, cwd=r"C:\Projects\KashiVeda")
    log(f"Supabase status output after start:\n{out}")

log("Local Supabase environment confirmed up!")
