"""Runs the browser tests from nothing: temporary database, backend and frontend, Playwright, report, clean-up.

    python run.py                  # all tests
    python run.py 02- 03-          # only the files whose names contain these
"""
import datetime
import json
import os
import subprocess
import sys

import stack

HERE = os.path.dirname(os.path.abspath(__file__))


def tests(suite, titles=()):
    for child in suite.get("suites", []):
        inside = titles if child.get("title", "").endswith(".js") else titles + (child.get("title", ""),)
        yield from tests(child, inside)
    for spec in suite.get("specs", []):
        for test in spec["tests"]:
            yield spec["file"], " > ".join(titles + (spec["title"],)), test


def report():
    with open(os.path.join(HERE, "output", "results.json"), encoding="utf-8") as handle:
        data = json.load(handle)
    rows = []
    for suite in data["suites"]:
        for file, title, test in tests(suite):
            last = test["results"][-1] if test["results"] else {}
            status = last.get("status", "skipped") if test.get("status") != "skipped" else "skipped"
            message = ((last.get("error") or {}).get("message") or "").replace("\x1b", "")
            shots = [a.get("path") for a in last.get("attachments", []) if a.get("name") == "screenshot" and a.get("path")]
            rows.append((file, title, status, last.get("duration", 0) / 1000, message, shots))
    count = lambda wanted: sum(1 for r in rows if r[2] == wanted)
    passed, skipped = count("passed"), count("skipped")
    failed = len(rows) - passed - skipped
    cell = lambda text: text.replace("|", "\\|")
    lines = ["# Browser test report (Playwright)", "",
             f"Run on {datetime.datetime.now():%Y-%m-%d %H:%M}, Chromium, temporary database.", "",
             "| Passed | Failed | Not run |", "|---|---|---|", f"| {passed} | {failed} | {skipped} |", ""]
    for file in sorted({r[0] for r in rows}):
        lines += [f"## {file}", "", "| Test | Result | Seconds |", "|---|---|---|"]
        lines += [f"| {cell(t)} | {s} | {d:.1f} |" for f, t, s, d, _, _ in rows if f == file]
        lines.append("")
    if failed:
        lines += ["## Failure details", ""]
        for file, title, status, _, message, shots in rows:
            if status not in ("passed", "skipped"):
                clean = "".join(part.split("m", 1)[-1] if part.startswith("[") else part for part in message.split("\x1b"))
                lines += [f"### {file}: {title}", "", "```", clean[:1500], "```", ""]
                lines += [f"Screenshot: `{os.path.relpath(s, HERE)}`" for s in shots] + [""]
    lines += ["Screenshots, traces of failures and each test's browser log are in `output/html` "
              "(open with `npx playwright show-report output/html`).", ""]
    with open(os.path.join(HERE, "REPORT.md"), "w", encoding="utf-8") as handle:
        handle.write("\n".join(lines))
    print(f"{passed} passed, {failed} failed, {skipped} not run. See REPORT.md")
    return failed + skipped


def main():
    running = stack.start()
    try:
        cli = os.path.join(HERE, "node_modules", "@playwright", "test", "cli.js")
        code = subprocess.run(["node", cli, "test", *sys.argv[1:]], cwd=HERE).returncode
    finally:
        stack.stop(running)
    sys.exit(report() or code)


if __name__ == "__main__":
    main()
