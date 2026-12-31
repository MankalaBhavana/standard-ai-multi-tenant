"""Builds the dedicated environment, loads it in stages with Locust and writes REPORT.md.

    set API_TEST_ADMIN_URL=postgresql://postgres:PASSWORD@127.0.0.1:5432/postgres
    python run.py --profile smoke       # about 3 minutes: checks the scripts work
    python run.py                       # standard: ramp to 150 users, then 10 minutes sustained
    python run.py --profile soak --soak-minutes 60
"""
import argparse
import csv
import datetime
import json
import os
import platform
import subprocess
import sys
import time

import psutil

import capacity
import checks
import races
import report
import stack
from monitor import Monitor

# (name, users, seconds)
PROFILES = {
    "smoke": {"ramp": [(12, 40), (24, 40)], "soak": (15, 60)},
    "standard": {"ramp": [(12, 90), (25, 90), (50, 120), (100, 120), (150, 120), (200, 120)], "soak": (25, 600)},
    "soak": {"ramp": [(12, 60)], "soak": (25, 3600)},
}
STOP_FAILURE_RATE, STOP_P95_MS = 0.10, 20000  # stop ramping once the system is clearly past its limit


def server_stats():
    for _ in range(10):
        try:
            with open(os.path.join(stack.OUTPUT, "server_stats.json"), encoding="utf-8") as handle:
                return json.load(handle)
        except (OSError, ValueError):
            time.sleep(1)
    return {"routes": {}, "statements": {}, "pool": {}, "threads": {}}


def locust(name, users, seconds, monitor):
    prefix = os.path.join(stack.OUTPUT, name)
    command = [sys.executable, "-m", "locust", "-f", os.path.join(stack.HERE, "locustfile.py"), "--headless",
               "-u", str(users), "-r", str(max(1, users // 10)), "-t", f"{seconds}s", "--host", stack.BASE,
               "--csv", prefix, "--csv-full-history", "--html", prefix + ".html", "--stop-timeout", "35",
               "--only-summary", "--exit-code-on-error", "0"]
    monitor.stage = name
    with open(prefix + ".log", "w", encoding="utf-8") as log:
        process = subprocess.Popen(command, stdout=log, stderr=subprocess.STDOUT)
        monitor.load_pid = process.pid
        process.wait(timeout=seconds + 600)
    monitor.load_pid, monitor.stage = None, "idle"
    time.sleep(5)  # let the server write its figures
    try:
        with open(prefix + "_stats.csv", encoding="utf-8") as handle:
            rows = list(csv.DictReader(handle))
        with open(prefix + "_failures.csv", encoding="utf-8") as handle:
            failures = list(csv.DictReader(handle))
        with open(prefix + "_stats_history.csv", encoding="utf-8") as handle:
            history = [r for r in csv.DictReader(handle) if r["Name"] == "Aggregated"]
    except OSError:
        sys.exit(f"Locust produced no results; see output/{name}.log")
    return {"name": name, "users": users, "seconds": seconds, "rows": rows, "failures": failures, "history": history}


def summary(stage):
    total = next(r for r in stage["rows"] if r["Name"] == "Aggregated")
    requests, failed = int(total["Request Count"]), int(total["Failure Count"])
    return requests, failed, float(total["95%"] or 0)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--profile", choices=PROFILES, default="standard")
    parser.add_argument("--scale", type=float, default=1.0, help="multiplier for the synthetic data volume")
    parser.add_argument("--soak-minutes", type=float)
    args = parser.parse_args()
    profile = PROFILES[args.profile]
    soak_users, soak_seconds = profile["soak"]
    if args.soak_minutes:
        soak_seconds = int(args.soak_minutes * 60)

    running = stack.start(args.scale)
    monitor = None
    try:
        monitor = Monitor(running["url"], running["prefix"], running["server"].pid)
        monitor.start()
        cur = running["conn"].cursor()
        cur.execute("SHOW max_connections")
        meta = {"started": datetime.datetime.now().strftime("%Y-%m-%d %H:%M"), "profile": args.profile,
                "max_connections": int(cur.fetchone()[0]), "cores": psutil.cpu_count(),
                "memory_gb": round(psutil.virtual_memory().total / 1e9, 1), "system": platform.system(),
                "python": platform.python_version(),
                "volume": {side: h["volume"] for side, h in running["data"]["hospitals"].items()}}
        stages = []
        for users, seconds in profile["ramp"]:
            before = server_stats()
            stage = locust(f"ramp-{users:03d}", users, seconds, monitor)
            stage["server"] = {"before": before, "after": server_stats()}
            stages.append(stage)
            requests, failed, p95 = summary(stage)
            print(f"{users} users: {requests} requests, {failed} failed, p95 {p95:.0f} ms", flush=True)
            if running["server"].poll() is not None:
                print("The server stopped.")
                break
            if requests and (failed / requests > STOP_FAILURE_RATE or p95 > STOP_P95_MS):
                print("Past the limit; not ramping further.")
                break
        if running["server"].poll() is None:
            before = server_stats()
            stage = locust("sustained", soak_users, soak_seconds, monitor)
            stage["server"] = {"before": before, "after": server_stats()}
            stages.append(stage)
            requests, failed, p95 = summary(stage)
            print(f"sustained {soak_users} users: {requests} requests, {failed} failed, p95 {p95:.0f} ms", flush=True)
        race_results = races.run(running["data"]) if running["server"].poll() is None else []
        monitor.stop()
        integrity, tables = checks.run(running["url"], running["data"]["hospitals"])
        limit = capacity.run(running["url"], running["data"])  # last: it fills hospital B
        with open(os.path.join(stack.OUTPUT, "server.log"), encoding="utf-8", errors="replace") as handle:
            server_log = handle.read()
        report.write(meta, stages, monitor.samples, server_stats(), integrity, tables, server_log,
                     running["server"].poll() is None, race_results, limit)
        print("Report: load-tests/REPORT.md")
    finally:
        if monitor and monitor.is_alive():
            monitor.stop()
        stack.stop(running)


if __name__ == "__main__":
    main()
