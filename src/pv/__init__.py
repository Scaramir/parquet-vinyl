"""Parquet-Viewer (pv) — a lightweight viewer for Parquet and delimited files.

Stack: Polars (lazy API, streaming engine) + pywebview (native window with
a modern HTML/JS UI).

Importing this package caps the Polars thread pool *before* polars itself is
imported.  The pool size is locked at polars import time via the
``POLARS_MAX_THREADS`` environment variable and cannot be changed afterwards,
so the cap has to happen here, at the earliest possible moment.
"""

from __future__ import annotations

import os

from .cpu import CPU_LIMIT

APP_NAME = "Parquet-Viewer"
__version__ = "0.1.0"

MAX_POLARS_THREADS = CPU_LIMIT


def _configure_polars_threads() -> None:
    """Respect smaller positive limits, e.g. POLARS_MAX_THREADS=2."""
    # Limit simultaneous file reads in multi-file streaming scans.
    os.environ.setdefault("POLARS_MAX_CONCURRENT_SCANS", "2")
    os.environ.setdefault("POLARS_NUM_READERS_PRE_INIT", "2")
    os.environ.setdefault("POLARS_ROW_GROUP_PREFETCH_SIZE", "4")
    os.environ.setdefault("POLARS_ROW_GROUP_PREFETCH_KBYTES_BUDGET", "16384")
    for key in ("POLARS_MAX_THREADS", "POLARS_ASYNC_THREAD_COUNT"):
        try:
            requested = int(os.environ.get(key, CPU_LIMIT))
        except ValueError:
            requested = CPU_LIMIT
        os.environ[key] = str(max(1, min(CPU_LIMIT, requested)))


_configure_polars_threads()
