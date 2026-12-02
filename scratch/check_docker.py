import subprocess
import os

print("=== Process List ===")
p = subprocess.run('tasklist | findstr /i "docker"', shell=True, text=True, capture_output=True)
print(p.stdout)

print("=== Docker CLI ===")
p = subprocess.run('docker ps', shell=True, text=True, capture_output=True)
print("Returncode:", p.returncode)
print("Stdout:", p.stdout)
print("Stderr:", p.stderr)
