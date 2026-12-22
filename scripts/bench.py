"""Benchmark on-demand window fetching + row counting on a Parquet file.

Usage:
    micromamba activate pv
    python scripts/bench.py [file.parquet] --repeat 10
"""

from __future__ import annotations

import argparse
import statistics
import sys
import time
from pathlib import Path

from pv.cpu import CPU_LIMIT, limit_process


def timeit(fn):
    t0 = time.perf_counter()
    result = fn()
    return result, (time.perf_counter() - t0) * 1000


def measure(path: Path) -> dict[str, float]:
    """Time one fresh source, including conversion of rows for the UI."""
    from pv.engine import ParquetSource, SortSpec

    src, elapsed = timeit(lambda: ParquetSource(path))
    results = {"Open schema": elapsed}
    count, results["Count rows"] = timeit(lambda: src.row_count)
    for offset in dict.fromkeys([0, 100_000, 1_000_000, max(0, count - 1024)]):
        if offset < count:
            _, results[f"Fetch at {offset:,}"] = timeit(lambda: src.fetch_window(offset, 1024))
    key = "value" if "value" in src.columns else src.columns[min(1, len(src.columns) - 1)]
    _, results[f"Sorted by {key}"] = timeit(
        lambda: src.fetch_window(0, 1024, sort=[SortSpec(key)])
    )
    if len(src.columns) > 12:
        _, results["Project 8 columns"] = timeit(
            lambda: src.fetch_window(0, 1024, columns=src.columns[:8])
        )
    return results


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", type=Path, nargs="?", default=Path("demo_data/big.parquet"))
    parser.add_argument("--repeat", type=int, default=1, help="Timed runs after one warm-up")
    args = parser.parse_args()
    if args.repeat < 1:
        parser.error("--repeat must be positive")
    if not args.path.is_file():
        parser.error(f"Missing {args.path}. Generate demo files with scripts/make_sample_data.py")

    limit_process()
    from pv.engine import ParquetSource

    src = ParquetSource(args.path)
    print(f"{args.path.name} | {src.row_count:,} rows | {len(src.columns)} columns | "
          f"{src.file_size / 1e6:.1f} MB | CPU budget {CPU_LIMIT}")
    print(f"1,024 rows per fetch | 1 warm-up | {args.repeat} timed runs")
    measure(args.path)
    runs = []
    for i in range(args.repeat):
        print(f"Run {i + 1}/{args.repeat}", end="\r", flush=True)
        runs.append(measure(args.path))
    print(f"{'Operation':24} {'Median':>10} {'Min':>10} {'Max':>10}  (ms)")
    for label in runs[0]:
        values = [run[label] for run in runs]
        print(f"{label:24} {statistics.median(values):10.1f} {min(values):10.1f} {max(values):10.1f}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
