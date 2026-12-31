"""Turns the measurements into REPORT.md plus CSV files."""
import csv
import os
import re
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))


def table(header, rows):
    cell = lambda v: str(v).replace("|", "\\|").replace("\n", " ")
    return ["| " + " | ".join(header) + " |", "|" + "---|" * len(header)] + ["| " + " | ".join(cell(v) for v in r) + " |" for r in rows] + [""]


def num(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return 0.0


def aggregated(stage):
    return next(r for r in stage["rows"] if r["Name"] == "Aggregated")


def peak(samples, key):
    return max((s[key] for s in samples), default=0)


def average(samples, key):
    return round(sum(s[key] for s in samples) / len(samples), 1) if samples else 0


def write(meta, stages, samples, server, integrity, tables, server_log, server_alive, race_results, limit):
    if samples:
        with open(os.path.join(HERE, "output", "resources.csv"), "w", newline="", encoding="utf-8") as handle:
            writer = csv.DictWriter(handle, fieldnames=list(samples[0]))
            writer.writeheader()
            writer.writerows(samples)

    lines = ["# HospAI load test report", "",
             f"Run {meta['started']}, profile `{meta['profile']}`. One uvicorn worker, PostgreSQL with max_connections "
             f"{meta['max_connections']}, on one {meta['system']} machine ({meta['cores']} logical cores, {meta['memory_gb']} GB, "
             f"Python {meta['python']}). The load generator runs on the same machine.", "",
             "Synthetic data per hospital: " + "; ".join(f"{side}: " + ", ".join(f"{v:,} {k}" for k, v in vol.items())
                                                          for side, vol in meta["volume"].items()) + ".", "",
             "## Load stages", ""]
    rows = []
    for s in stages:
        t = aggregated(s)
        requests, failed = int(t["Request Count"]), int(t["Failure Count"])
        window = [x for x in samples if x["stage"] == s["name"]]
        rows.append([s["name"], s["users"], f"{s['seconds']}s", requests, f"{num(t['Requests/s']):.1f}",
                     f"{100 * failed / requests:.2f}%" if requests else "-", f"{num(t['50%']):.0f}", f"{num(t['95%']):.0f}",
                     f"{num(t['99%']):.0f}", f"{num(t['Max Response Time']):.0f}",
                     average(window, "server_cpu"), average(window, "postgres_cpu"), average(window, "locust_cpu"),
                     peak(window, "server_mem_mb"), peak(window, "db_conns"), peak(window, "db_lock_waits")])
    lines += table(["Stage", "Users", "Length", "Requests", "Req/s", "Failed", "p50 ms", "p95 ms", "p99 ms", "Max ms",
                    "API CPU %", "Postgres CPU %", "Locust CPU %", "API MB (peak)", "DB conns (peak)", "Lock waits (peak)"], rows)
    lines += ["CPU is per core: 100% means one core fully used. Per-stage HTML reports with charts are in `output/`.", ""]

    # the busiest ramp stage describes behaviour under load; stage 1 describes each API with no contention
    alone, busy = stages[0], max(stages, key=lambda s: s["users"])
    base = {r["Name"]: r for r in alone["rows"]}
    routes = sorted((r for r in busy["rows"] if r["Name"] != "Aggregated" and int(r["Request Count"])),
                    key=lambda r: -num(r["95%"]))
    lines += [f"## Response times by API ({busy['users']} users, slowest first)", ""]
    lines += table(["API", "Requests", "Failed", "p50 ms", "p95 ms", "p99 ms", f"p50 ms with {alone['users']} user", "Avg KB"],
                   [[r["Name"], r["Request Count"], r["Failure Count"], f"{num(r['50%']):.0f}", f"{num(r['95%']):.0f}",
                     f"{num(r['99%']):.0f}", f"{num(base[r['Name']]['50%']):.0f}" if r["Name"] in base else "-",
                     f"{num(r['Average Content Size']) / 1024:,.0f}"] for r in routes])

    lines += ["## Where each request spends its time (whole run)", "",
              "Measured inside the server. `Outside database` is Python work plus waiting for a thread, a connection or the CPU.", ""]
    measured = sorted(server["routes"].items(), key=lambda kv: -kv[1]["ms"])[:20]
    lines += table(["Route", "Requests", "Avg ms", "Avg database ms", "Outside database ms", "Queries per request", "Total time s", "5xx"],
                   [[k, v["requests"], f"{v['ms'] / v['requests']:.0f}", f"{v['db_ms'] / v['requests']:.0f}",
                     f"{(v['ms'] - v['db_ms']) / v['requests']:.0f}", f"{v['queries'] / v['requests']:.1f}",
                     f"{v['ms'] / 1000:.0f}", v["server_errors"]] for k, v in measured])

    lines += ["## SQL statements using the most database time (whole run)", ""]
    statements = sorted(server["statements"].items(), key=lambda kv: -kv[1]["ms"])[:12]
    total_ms = sum(v["ms"] for v in server["statements"].values()) or 1
    lines += table(["Share", "Calls", "Avg ms", "Max ms", "Most rows", "Statement"],
                   [[f"{100 * v['ms'] / total_ms:.1f}%", v["calls"], f"{v['ms'] / v['calls']:.1f}", f"{v['max_ms']:.0f}", v["rows"],
                     "`" + re.sub(r"\s+", " ", k)[:170].replace("`", "'") + "`"] for k, v in statements])

    lines += ["## Tables read by full scan", ""]
    lines += table(["Hospital", "Table", "Full scans", "Rows read by full scans", "Index scans", "Rows in table"],
                   [[side, name, f"{a:,}", f"{b:,}", f"{c:,}", f"{d:,}"] for side, name, a, b, c, d in tables]) if tables else ["None.", ""]

    pool, threads = server.get("pool", {}), server.get("threads", {})
    errors = Counter(re.findall(r"(QueuePool limit[^\n]{0,60}|remaining connection slots[^\n]{0,40}|too many clients[^\n]{0,20}|"
                                r"deadlock detected|statement timeout|[A-Za-z]+(?:Error|Violation): [^\n]{0,90})", server_log))
    lines += ["## Resources and limits", ""]
    lines += table(["Measure", "Value"], [
        ["Server still running at the end", "yes" if server_alive else "NO"],
        ["Worker threads busy at once (peak / limit)", f"{threads.get('max_busy', 0)} / {int(threads.get('limit', 0))}"],
        ["Requests in progress at once (peak)", threads.get("max_in_flight", 0)],
        ["Database connections to the test databases (peak)", peak(samples, "db_conns")],
        [f"Database connections on the whole server (peak / {meta['max_connections']})", peak(samples, "db_conns_whole_server")],
        ["Connection pool checkouts", f"{pool.get('checkouts', 0):,}"],
        ["Checkouts that waited over 100 ms", f"{pool.get('slow_waits', 0):,}"],
        ["Longest wait for a connection", f"{pool.get('max_wait_ms', 0):.0f} ms"],
        ["Failed checkouts (pool or server exhausted)", pool.get("errors", 0)],
        ["Longest single query seen", f"{peak(samples, 'longest_query_s')} s"],
        ["System memory used (peak)", f"{peak(samples, 'system_mem')}%"],
    ])

    soak = stages[-1]
    if soak["name"] == "sustained" and len(soak["history"]) > 20:
        window = [x for x in samples if x["stage"] == "sustained"]
        history = soak["history"][len(soak["history"]) // 10:]  # skip the ramp-up
        half = len(history) // 2
        first, second = history[:half], history[half:]
        mean = lambda part, key: sum(num(r[key]) for r in part) / len(part)
        w = len(window) // 2
        lines += ["## Sustained use: first half against second half", ""]
        lines += table(["Measure", "First half", "Second half"], [
            ["Requests per second", f"{mean(first, 'Requests/s'):.1f}", f"{mean(second, 'Requests/s'):.1f}"],
            ["p95 ms (10 s window)", f"{mean(first, '95%'):.0f}", f"{mean(second, '95%'):.0f}"],
            ["API memory MB", average(window[:w], "server_mem_mb"), average(window[w:], "server_mem_mb")],
            ["API threads", average(window[:w], "server_threads"), average(window[w:], "server_threads")],
            ["Database connections", average(window[:w], "db_conns"), average(window[w:], "db_conns")],
            ["Idle in transaction", average(window[:w], "db_idle_in_tx"), average(window[w:], "db_idle_in_tx")],
        ])

    lines += ["## Failures", ""]
    failures = Counter()
    for s in stages:
        for f in s["failures"]:
            failures[(f["Name"], re.sub(r"PAT-[\w-]+|\b\d+\b", "#", f["Error"])[:160])] += int(f["Occurrences"])
    lines += table(["API", "Error", "Times"], [[n, e, c] for (n, e), c in failures.most_common(25)]) if failures else ["None.", ""]
    if errors:
        lines += ["Errors in the server log:", ""] + table(["Message", "Times"], [[m, c] for m, c in errors.most_common(12)])

    leaks = sum(c for (n, e), c in failures.items() if "TENANT LEAK" in e)
    probes = sum(int(r["Request Count"]) for s in stages for r in s["rows"] if r["Name"].startswith("PROBE"))
    refused = sum(int(r["Failure Count"]) for s in stages for r in s["rows"] if r["Name"].startswith("PROBE"))
    lines += ["## Multi-tenant isolation under load", "",
              f"Every response was checked for the other hospital's data: **{leaks} leaks**. Deliberate cross-hospital "
              f"attempts: {probes:,}, of which {refused} got an unexpected answer.", "",
              "## Data integrity after the load", ""]
    lines += table(["Check", "Hospital A", "Hospital B"],
                   [[name, *[next(v for s, n, v in integrity if s == side and n == name) for side in "AB"]]
                    for name in dict.fromkeys(n for _, n, _ in integrity)])

    lines += ["## Same record, same instant", "",
              "Run once after the load stages: all requests in a row are released together.", ""]
    lines += table(["Collision", "Expected", "What happened", "Response codes", "Result"],
                   [[r["name"], r["expected"], r["actual"], r["codes"], "pass" if r["ok"] else "**FAIL**"] for r in race_results])

    lines += ["## Patient capacity of one hospital", "",
              f"With the small hospital filled to {limit['patients']:,} patients, registering one more answered "
              f"**HTTP {limit['status']}**: `{limit['answer']}`", ""]

    lines += ["## Limits of this test", "",
              "* One laptop-class machine runs the database, the API and the load generator, so absolute times are not what a "
              "server would give. Compare APIs and stages with each other.",
              "* The deployment uses Linux containers, Python 3.12 and nginx; none of those is in this test.",
              "* Outside services (WhatsApp, online payment, OCR, AI assist) and file uploads are not loaded.", ""]
    with open(os.path.join(HERE, "REPORT.md"), "w", encoding="utf-8") as handle:
        handle.write("\n".join(lines))
