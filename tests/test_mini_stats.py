"""Regression cases for the lightweight, viewport-driven histograms."""

from decimal import Decimal

import polars as pl

from pv.app import Backend
from pv.engine import ParquetSource
from pv.histogram import MINI_BINS, PREVIEW_ROWS


def test_bins_cover_endpoints_once_and_ignore_nonfinite(tmp_path):
    path = tmp_path / "finite.pq"
    values = [float(i) for i in range(17)] + [None, float("inf"), -float("inf"), float("nan")]
    pl.DataFrame({"n": values, "label": ["x"] * len(values)}).write_parquet(path)
    stats = ParquetSource(path).grid_stats(["n", "label"])
    assert stats["n"]["bins"] == [1] * 15 + [2]
    assert stats["n"]["min"] == 0 and stats["n"]["max"] == 16
    assert stats["n"]["null_count"] == 1
    assert "bins" not in stats["label"]


def test_constant_empty_uint64_and_decimal(tmp_path):
    path = tmp_path / "edge.pq"
    n = 2**64 - 1
    pl.DataFrame({
        "id": pl.Series([n - 1, n, None], dtype=pl.UInt64),
        "price": [Decimal("1000000000000000000.01"), Decimal("1000000000000000000.02"), None],
        "same": [5, None, 5],
        "absent": pl.Series([None, None, None], dtype=pl.Float64),
    }).write_parquet(path)
    source = ParquetSource(path)
    result = source.grid_stats(source.columns)
    for name in ("id", "price"):
        assert result[name]["bins"] == [1] + [0] * (MINI_BINS - 2) + [1]
    assert result["same"]["bins"][MINI_BINS // 2] == 2
    assert sum(result["same"]["bins"]) == 2
    assert "bins" not in result["absent"]
    source.set_filters([{"column":"same", "op":"gt", "value":"9"}])
    assert "bins" not in source.grid_stats(["id"])["id"]


def test_preview_full_and_filter_caches_are_separate(sample_parquet):
    backend = Backend()
    backend.register_file("t", str(sample_parquet))
    preview = backend.column_stats("t", ["id"], True)["stats"]["id"]
    assert preview["rows"] == PREVIEW_ROWS
    assert preview["max"] == PREVIEW_ROWS - 1
    assert sum(preview["bins"]) == PREVIEW_ROWS
    full = backend.column_stats("t", ["id"], False)["stats"]["id"]
    assert sum(full["bins"]) == full["rows"] == 20_000
    assert backend.column_stats("t", ["id"], True)["stats"]["id"] is preview
    backend.set_filters("t", [{"column": "id", "op": "gte", "value": "19999"}])
    for mode in (True, False):
        stats = backend.column_stats("t", ["id"], mode)["stats"]["id"]
        assert stats["min"] == 19999
        assert sum(stats["bins"]) == 1


def test_grid_median_exact_preview_estimated_full_and_filtered(tmp_path):
    path = tmp_path / "numbers.pq"
    pl.DataFrame({"n": range(200_001)}).write_parquet(path)
    backend = Backend()
    backend.register_file("t", str(path))
    preview = backend.column_stats("t", ["n"], True)["stats"]["n"]
    assert preview["median"] == (PREVIEW_ROWS - 1) / 2
    assert not preview.get("median_estimated")
    full = backend.column_stats("t", ["n"])["stats"]["n"]
    assert full["median_estimated"]
    assert abs(full["median"] - 100_000) < 2000
    backend.set_filters("t", [{"column": "n", "op": "lt", "value": "100000"}])
    filtered = backend.column_stats("t", ["n"])["stats"]["n"]
    assert filtered["median"] == 49999.5
    assert not filtered.get("median_estimated")
