"""Time-based document numbers (invoice, GRN, indent, encounter...).

The system clock alone is not unique: on Windows it advances in steps of several milliseconds, so two bills made
close together can read the same time and the second one is rejected by the unique index on its number.
"""
import secrets
import threading
from datetime import datetime, timedelta

_lock = threading.Lock()
_last = datetime.min


def stamp() -> str:
    """'YYYYMMDDHHMMSSffffff' (20 digits), never the same twice in one server process.

    A small random offset keeps separate server processes apart when they read the same clock tick.
    """
    global _last
    with _lock:
        value = datetime.now() + timedelta(microseconds=secrets.randbelow(10000))
        if value <= _last:
            value = _last + timedelta(microseconds=1)
        _last = value
    return value.strftime("%Y%m%d%H%M%S%f")
