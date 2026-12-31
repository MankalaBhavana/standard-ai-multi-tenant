"""Runs the real backend (one uvicorn worker, as deployed) and records timings. No application code is changed.

Started by run.py inside a temporary copy of backend/. Every few seconds it writes to PERF_STATS_FILE:
per route: requests, time, database time and queries; per SQL statement: calls and time; connection pool
waits and timeouts; and how many of the worker threads are busy.
"""
import contextvars
import json
import os
import re
import sys
import threading
import time

sys.path.insert(0, os.getcwd())

import anyio.to_thread
import uvicorn
from sqlalchemy import event
from sqlalchemy.engine import Engine
from sqlalchemy.pool import QueuePool

import main  # noqa: E402  (the application)

STATS_FILE = os.environ["PERF_STATS_FILE"]
lock = threading.Lock()
routes: dict = {}
statements: dict = {}
pool = {"checkouts": 0, "wait_ms": 0.0, "max_wait_ms": 0.0, "slow_waits": 0, "errors": 0}
threads = {"in_flight": 0, "max_in_flight": 0, "busy": 0, "max_busy": 0, "limit": 0}
current = contextvars.ContextVar("perf_request", default=None)


def normalise(sql):
    sql = re.sub(r"\s+", " ", sql).strip()
    sql = re.sub(r"'[^']*'", "?", sql)
    return re.sub(r"\b\d+\b", "?", sql)[:400]


@event.listens_for(Engine, "before_cursor_execute")
def before(conn, cursor, statement, parameters, context, executemany):
    context._perf_start = time.perf_counter()


@event.listens_for(Engine, "after_cursor_execute")
def after(conn, cursor, statement, parameters, context, executemany):
    ms = (time.perf_counter() - context._perf_start) * 1000
    request = current.get()
    if request is not None:
        request["db_ms"] += ms
        request["queries"] += 1
    key = normalise(statement)
    with lock:
        row = statements.setdefault(key, {"calls": 0, "ms": 0.0, "max_ms": 0.0, "rows": 0})
        row["calls"] += 1
        row["ms"] += ms
        row["max_ms"] = max(row["max_ms"], ms)
        row["rows"] = max(row["rows"], cursor.rowcount or 0)


_do_get = QueuePool._do_get


def timed_do_get(self):
    start = time.perf_counter()
    try:
        return _do_get(self)
    except Exception:
        with lock:
            pool["errors"] += 1
        raise
    finally:
        ms = (time.perf_counter() - start) * 1000
        with lock:
            pool["checkouts"] += 1
            pool["wait_ms"] += ms
            pool["max_wait_ms"] = max(pool["max_wait_ms"], ms)
            pool["slow_waits"] += ms > 100


QueuePool._do_get = timed_do_get


class Timing:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        request = {"db_ms": 0.0, "queries": 0, "status": 0, "bytes": 0}
        token = current.set(request)
        threads["in_flight"] += 1
        threads["max_in_flight"] = max(threads["max_in_flight"], threads["in_flight"])
        limiter = anyio.to_thread.current_default_thread_limiter()
        threads["limit"] = limiter.total_tokens
        threads["busy"] = limiter.borrowed_tokens
        threads["max_busy"] = max(threads["max_busy"], limiter.borrowed_tokens)

        async def record(message):
            if message["type"] == "http.response.start":
                request["status"] = message["status"]
            elif message["type"] == "http.response.body":
                request["bytes"] += len(message.get("body", b""))
            await send(message)

        start = time.perf_counter()
        try:
            await self.app(scope, receive, record)
        finally:
            ms = (time.perf_counter() - start) * 1000
            threads["in_flight"] -= 1
            current.reset(token)
            route = getattr(scope.get("route"), "path", None) or re.sub(r"/\d+", "/{id}", scope["path"])
            with lock:
                row = routes.setdefault(f"{scope['method']} {route}", {"requests": 0, "ms": 0.0, "max_ms": 0.0, "db_ms": 0.0,
                                                                    "queries": 0, "server_errors": 0, "bytes": 0})
                row["requests"] += 1
                row["ms"] += ms
                row["max_ms"] = max(row["max_ms"], ms)
                row["db_ms"] += request["db_ms"]
                row["queries"] += request["queries"]
                row["server_errors"] += request["status"] >= 500
                row["bytes"] += request["bytes"]


def dump():
    while True:
        time.sleep(3)
        with lock:
            text = json.dumps({"routes": routes, "statements": statements, "pool": pool, "threads": threads})
        with open(STATS_FILE + ".tmp", "w", encoding="utf-8") as handle:
            handle.write(text)
        try:
            os.replace(STATS_FILE + ".tmp", STATS_FILE)
        except OSError:
            pass  # being read right now; the next write catches up


if __name__ == "__main__":
    threading.Thread(target=dump, daemon=True).start()
    uvicorn.run(Timing(main.app), host="127.0.0.1", port=int(os.environ["PERF_PORT"]), workers=1, access_log=False)
