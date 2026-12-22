"""Generate demo Parquet files under ``demo_data/`` for manual testing.

Usage:
    micromamba run -n pv python scripts/make_sample_data.py
"""

from __future__ import annotations

import time
from datetime import datetime, timedelta
from pathlib import Path

import polars as pl

OUT = Path(__file__).resolve().parent.parent / "demo_data"


def make_small(path: Path) -> None:
    """10k rows, mixed dtypes incl. nulls — good for interaction testing."""
    n = 10_000
    df = pl.DataFrame(
        {
            "id": pl.arange(0, n, eager=True),
            "name": [f"user_{i % 500}" for i in range(n)],
            "email": [f"user_{i % 500}@example.com" for i in range(n)],
            "score": [round((i * 1.5) % 100, 3) for i in range(n)],
            "active": [i % 3 == 0 for i in range(n)],
            "created": [datetime(2024, 1, 1) + timedelta(minutes=i) for i in range(n)],
            "ratio": [None if i % 7 == 0 else round(i / n, 6) for i in range(n)],
            "note": [None if i % 11 else f"note-{i}" for i in range(n)],
        }
    )
    df.write_parquet(path)


def make_wide(path: Path) -> None:
    """2k rows × 200 columns — stresses horizontal scrolling."""
    n = 2_000
    cols: dict = {"id": pl.arange(0, n, eager=True)}
    for c in range(200):
        cols[f"col_{c:03d}"] = [round((i * (c + 1)) % 1000, 3) for i in range(n)]
    pl.DataFrame(cols).write_parquet(path)


def make_big(path: Path) -> None:
    """3M rows in 100k-row groups — stresses on-demand window fetching."""
    n = 3_000_000
    df = pl.DataFrame(
        {
            "id": pl.arange(0, n, eager=True, dtype=pl.Int64),
            "ts": [datetime(2020, 1, 1) + timedelta(seconds=i * 7) for i in range(n)],
            "value": [round((i * 0.7) % 1000, 4) for i in range(n)],
            "category": [f"cat_{i % 50}" for i in range(n)],
            "flag": [i % 2 == 0 for i in range(n)],
        }
    )
    df.write_parquet(path, row_group_size=100_000)


def report(path: Path) -> None:
    size_mb = path.stat().st_size / 1e6
    print(f"  {path.name:<18} {size_mb:8.1f} MB")


def main() -> None:
    OUT.mkdir(exist_ok=True)
    for name, maker in [
        ("small.parquet", make_small),
        ("wide.parquet", make_wide),
        ("big.parquet", make_big),
    ]:
        path = OUT / name
        t0 = time.perf_counter()
        maker(path)
        print(f"wrote {path} in {time.perf_counter() - t0:.1f}s")
    print("\ndemo_data contents:")
    for path in sorted(OUT.glob("*.parquet")):
        report(path)


if __name__ == "__main__":
    main()