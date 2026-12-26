"""Short-lived in-process memo for authorization metadata only.

No API response bodies, invoice data, customer data, payment data, or other
business payloads are cached on the backend. Eligible GET response caching is
implemented in each user's browser (IndexedDB) by the frontend compatibility
fetch layer.
"""
from __future__ import annotations

import threading
import time

ACCESS_SECONDS = 30
_lock = threading.Lock()
_access: dict[str, tuple[float, dict]] = {}


def get_access(user_id: str):
    with _lock:
        hit = _access.get(user_id)
        if not hit:
            return None
        if time.monotonic() - hit[0] >= ACCESS_SECONDS:
            _access.pop(user_id, None)
            return None
        return hit[1]


def put_access(user_id: str, verdict: dict) -> None:
    with _lock:
        _access[user_id] = (time.monotonic(), verdict)


def clear_access(user_id: str | None = None) -> None:
    with _lock:
        if user_id is None:
            _access.clear()
        else:
            _access.pop(str(user_id), None)


def clear_local() -> None:
    clear_access()
