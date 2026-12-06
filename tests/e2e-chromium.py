#!/usr/bin/env python3
"""Run repeated real-browser inventory and overlapping-write smoke tests."""
from html.parser import HTMLParser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading


class ResultParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.in_result = False
        self.parts = []

    def handle_starttag(self, tag, attrs):
        self.in_result = tag == "pre" and dict(attrs).get("id") == "result"

    def handle_endtag(self, tag):
        if tag == "pre":
            self.in_result = False

    def handle_data(self, data):
        if self.in_result:
            self.parts.append(data)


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
REPETITIONS = 3
MODES = ("inventory", "concurrency", "recovery", "count-corrupt", "legacy-count")
try:
    for repetition in range(1, REPETITIONS + 1):
        for mode in MODES:
            with tempfile.TemporaryDirectory(prefix="lumina-chromium-") as profile:
                command = [CHROMIUM, "--headless", "--disable-gpu", "--no-sandbox",
                           "--disable-dev-shm-usage", "--no-first-run", "--no-default-browser-check",
                           "--virtual-time-budget=30000", f"--user-data-dir={profile}", "--dump-dom",
                           f"{base}?mode={mode}"]
                try:
                    result = subprocess.run(command, capture_output=True, text=True, timeout=45)
                except subprocess.TimeoutExpired as error:
                    message = f"run {repetition}/{REPETITIONS} {mode}: Chromium timed out; {error}"
                    print(message, flush=True)
                    failures.append(message)
                    continue

                parser = ResultParser()
                parser.feed(result.stdout)
                marker = " ".join(parser.parts).strip() or "E2E_RESULT: MISSING"
                label = f"run {repetition}/{REPETITIONS} {mode}"
                print(f"{label}: {marker}", flush=True)
                if result.returncode or not marker.startswith("E2E_RESULT: PASS"):
                    failures.append(f"{label}: exit={result.returncode}; result={marker}; stderr={result.stderr[-1200:]}")
finally:
    server.shutdown()
    server.server_close()

if failures:
    raise SystemExit("\n".join(failures))
print(f"All {REPETITIONS * len(MODES)} Chromium E2E runs passed.")
