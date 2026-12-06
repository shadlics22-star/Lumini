#!/usr/bin/env python3
"""Run real-browser FEFO and overlapping-write smoke tests with local Chromium."""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading

ROOT = Path(__file__).resolve().parents[1]
CHROMIUM = shutil.which("chromium")
if not CHROMIUM:
    raise SystemExit("Chromium not found on PATH")

class QuietHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)
    def log_message(self, *_args):
        pass

server = ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
threading.Thread(target=server.serve_forever, daemon=True).start()
base = f"http://127.0.0.1:{server.server_port}/tests/e2e-runner.html"
failures = []
try:
    for mode in ("fefo", "concurrency"):
        with tempfile.TemporaryDirectory(prefix="lumina-chromium-") as profile:
            command = [CHROMIUM, "--headless", "--disable-gpu", "--no-sandbox",
                      "--disable-dev-shm-usage", "--no-first-run", "--no-default-browser-check",
                      "--virtual-time-budget=30000", f"--user-data-dir={profile}", "--dump-dom",
                      f"{base}?mode={mode}"]
            try:
                result = subprocess.run(command, capture_output=True, text=True, timeout=45)
            except subprocess.TimeoutExpired as error:
                failures.append(f"{mode}: Chromium timed out; {error}")
                continue
            marker = next((line.strip() for line in result.stdout.splitlines() if "E2E_RESULT:" in line), "E2E_RESULT: MISSING")
            print(f"{mode}: {marker}")
            if result.returncode or "E2E_RESULT: PASS" not in marker:
                failures.append(f"{mode}: exit={result.returncode}; {marker}; stderr={result.stderr[-1200:]}")
finally:
    server.shutdown()
if failures:
    raise SystemExit("\n".join(failures))
