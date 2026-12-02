import subprocess
import time
import os

exe = r"C:\Users\Sudhanshu\AppData\Local\Programs\DockerDesktop\Docker Desktop.exe"
print("Launching:", exe)
DETACHED_PROCESS = 0x00000008
CREATE_NEW_PROCESS_GROUP = 0x00000200

proc = subprocess.Popen([exe], creationflags=DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP, close_fds=True)
print("Spawned PID:", proc.pid)

for i in range(15):
    time.sleep(2)
    p = subprocess.run('tasklist | findstr /i "docker"', shell=True, text=True, capture_output=True)
    lines = [line.strip() for line in p.stdout.splitlines() if line.strip()]
    print(f"[{i*2}s] Running docker processes: {len(lines)}")
    if len(lines) > 0:
        for l in lines:
            print("  ", l)
    p_dock = subprocess.run('docker ps', shell=True, text=True, capture_output=True)
    if p_dock.returncode == 0:
        print(">>> DOCKER IS RUNNING! <<<")
        print(p_dock.stdout)
        break
    else:
        # print error preview
        err = p_dock.stderr.splitlines()
        first_err = err[0] if err else "no err"
        print("   Docker CLI status:", first_err[:80])
