"""A throwaway HospAI for browser tests: temporary database, backend on 8010, frontend on 5199.

    python run.py            # start, run Playwright, remove everything
    python stack.py          # start and leave running (for writing tests); Ctrl+C removes it

Needs API_TEST_ADMIN_URL: a LOCAL PostgreSQL login that may create databases (see README.md).
"""
import json
import os
import secrets
import shutil
import subprocess
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "api-tests"))
import run as api_stack  # noqa: E402  (the server start, seeding and clean-up are shared with the API tests)

WEB_PORT = 5199
WEB = f"http://127.0.0.1:{WEB_PORT}"
OUTPUT = os.path.join(HERE, "output")


def start():
    admin_url = os.environ.get("API_TEST_ADMIN_URL")
    if not admin_url:
        sys.exit("Set API_TEST_ADMIN_URL (a local PostgreSQL login that can create databases); see README.md.")
    os.makedirs(OUTPUT, exist_ok=True)
    api_stack.OUTPUT = OUTPUT  # server.log goes here
    url, conn = api_stack.connect(admin_url)
    stack = {"prefix": f"apit_{secrets.token_hex(3)}_", "conn": conn, "server": None, "web": None, "work": None}
    try:
        # as on a real install: the portal only accepts requests from the site's own address
        api_stack.SHELL_ENV["CORS_ALLOWED_ORIGINS"] = WEB
        stack["server"], stack["work"] = api_stack.start_server(url, conn, stack["prefix"])
        data = api_stack.seed(secrets.token_hex(3))
        data = {k: v for k, v in data.items() if k not in ("platform", "boss", "bossB", "front", "doctorA", "doctorB")}
        data.update({"baseUrl": WEB, "apiUrl": api_stack.BASE, "platformUser": "apiroot",
                     "platformPassword": api_stack.PASSWORD + "-platform"})
        with open(os.path.join(OUTPUT, "stack.json"), "w", encoding="utf-8") as handle:
            json.dump(data, handle, indent=1)
        log = open(os.path.join(OUTPUT, "frontend.log"), "w", encoding="utf-8")
        vite = os.path.join(HERE, "..", "frontend", "node_modules", "vite", "bin", "vite.js")
        stack["web"] = subprocess.Popen(["node", vite, "--host", "127.0.0.1", "--port", str(WEB_PORT), "--strictPort"],
                                        cwd=os.path.join(HERE, "..", "frontend"), stdout=log, stderr=subprocess.STDOUT,
                                        env={**api_stack.SHELL_ENV, "API_TARGET": api_stack.BASE})
        for _ in range(120):
            time.sleep(1)
            try:
                urllib.request.urlopen(WEB, timeout=5)
                return stack
            except OSError:
                pass
        raise SystemExit("The frontend did not start; see output/frontend.log")
    except BaseException:
        stop(stack)
        raise


def stop(stack):
    for name in ("web", "server"):
        if stack.get(name):
            stack[name].terminate()
            stack[name].wait(timeout=30)
    api_stack.drop_test_objects(stack["conn"], stack["prefix"])
    if stack.get("work"):
        shutil.rmtree(stack["work"], ignore_errors=True)


if __name__ == "__main__":
    running = start()
    print("Running. Frontend", WEB, "- create output/stop to remove it.", flush=True)
    flag = os.path.join(OUTPUT, "stop")
    try:
        while not os.path.exists(flag):
            time.sleep(2)
    finally:
        if os.path.exists(flag):
            os.remove(flag)
        stop(running)
