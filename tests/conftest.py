"""Shared fixtures: a sample Parquet file with mixed dtypes."""

from datetime import datetime, timedelta
from pathlib import Path

import polars as pl
import pytest

N_ROWS = 20_000


@pytest.fixture(scope="session")
def sample_parquet(tmp_path_factory) -> Path:
    path = tmp_path_factory.mktemp("data") / "sample.parquet"
    n = N_ROWS
    df = pl.DataFrame(
        {
            "id": pl.arange(0, n, eager=True, dtype=pl.Int64),
            "name": [f"user_{i % 997}" for i in range(n)],
            "score": [round((i * 1.5) % 100, 3) for i in range(n)],
            "active": [i % 3 == 0 for i in range(n)],
            "created": [datetime(2024, 1, 1) + timedelta(minutes=i) for i in range(n)],
            "ratio": [None if i % 7 == 0 else round(i / n, 6) for i in range(n)],
        }
    )
    df.write_parquet(path)
    return path