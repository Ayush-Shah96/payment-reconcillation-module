"""Compatibility shim: API payload caching is browser-local, not server-side.

The frontend persists eligible GET responses in each user's browser IndexedDB.
These names remain imported by the reconciliation routes to avoid a broad,
risky route rewrite, but intentionally perform no server-side payload caching
or cache-version writes.
"""
from __future__ import annotations


def data_version(db) -> str:
    # Kept for compatibility with any diagnostics that still import this helper.
    return "browser-local"


def bump_version(db) -> None:
    # No server cache exists to invalidate.
    return None


def clear_local() -> None:
    return None


def cached_read(name: str):
    """No-op decorator retained for backward-compatible route imports."""
    def decorate(fn):
        return fn
    return decorate
