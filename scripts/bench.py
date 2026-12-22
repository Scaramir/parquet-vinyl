"""Benchmark on-demand window fetching + row counting on a Parquet file.

Usage:
    micromamba run -n pv python scripts/bench.py [file.parquet]
"""

from __future__ import annotations

import sys
import time
from pathlib import Path

from pv.engine import ParquetSource, SortSpec


def timeit(fn):
    t0 = time.perf_counter()
    result = fn()
    return result, (time.perf_counter() - t0) * 1000


def main() -> int:
    path = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("demo_data/big.parquet")
    if not path.is_file():
        print(f"not found: {path} (run scripts/make_sample_data.py first)")
        return 1

    t0 = time.perf_counter()
    src = ParquetSource(path)
    open_ms = (time.perf_counter() - t0) * 1000
    print(f"file: {src.path.name}  cols={len(src.columns)}  size={src.file_size / 1e6:.1f} MB")
    print(f"open (schema only):        {open_ms:8.1f} ms")

    count, ms = timeit(lambda: src.row_count)
    print(f"row_count:                 {ms:8.1f} ms  ({count:,} rows)")

    for offset in [0, 100_000, 1_000_000, max(0, count - 1024)]:
        rows, ms = timeit(lambda o=offset: src.fetch_window(o, 1024))
        print(f"fetch_window({offset:>9,}, 1024): {ms:8.1f} ms  ({len(rows)} rows)")

    sort_col = "value" if "value" in src.columns else src.columns[1]
    rows, ms = timeit(lambda: src.fetch_window(0, 1024, sort=[SortSpec(sort_col)]))
    print(f"fetch_window sorted top:   {ms:8.1f} ms  ({len(rows)} rows)")

    if len(src.columns) > 12:
        subset = src.columns[:8]
        rows, ms = timeit(lambda: src.fetch_window(0, 1024, columns=subset))
        print(f"fetch_window 8/{len(src.columns)} cols: {ms:8.1f} ms  (projection)")
    return 0


if __name__ == "__main__":
    sys.exit(main())