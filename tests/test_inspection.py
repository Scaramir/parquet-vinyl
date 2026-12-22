"""Regression cases for lossless scalar display and missing-data summaries."""

from datetime import datetime

import polars as pl
import pytest

from pv.app import Backend
from pv.engine import ParquetSource, jsonify


def test_large_identifiers_are_exact_in_preview_and_native_on_disk(tmp_path):
    path = tmp_path / "ids.parquet"
    big = 2**64 - 1
    frame = pl.DataFrame({"id": pl.Series([big, big - 1], dtype=pl.UInt64)})
    frame.write_parquet(path)
    source = ParquetSource(path)
    assert source.fetch_window(0, 2) == [[str(big)], [str(big - 1)]]
    assert source.set_filters([{"column": "id", "op": "eq", "value": str(big)}]) == 1
    assert source.column_stats("id")["max"] == str(big)
    out = tmp_path / "out.parquet"
    source.export(out)
    assert pl.read_parquet(out).equals(frame.head(1))
    assert jsonify({"data": [-(2**63), 2**53 - 1]}) == {"data": [str(-(2**63)), 2**53 - 1]}


@pytest.mark.parametrize("dtype", [pl.Datetime("ns", "UTC"), pl.Datetime("ns"), pl.Time])
def test_nanoseconds_survive_display_search_filter_and_export(tmp_path, dtype):
    path = tmp_path / "times.parquet"
    values = pl.Series("time", [123456788, 123456789]).cast(dtype)
    values.to_frame().write_parquet(path)
    source = ParquetSource(path)
    stamp = source.fetch_window(1, 1)[0][0]
    assert "123456789" in stamp
    assert source.column_stats("time")["max"] == stamp
    assert source.find(stamp, 0) == 1
    assert source.count_matches(stamp) == 1
    assert source.set_filters([{"column": "time", "op": "eq", "value": stamp}]) == 1
    out = tmp_path / "out.pq"
    source.export(out)
    assert pl.read_parquet(out)["time"].cast(pl.Int64).to_list() == [123456789]


def test_filtered_null_counts_for_strings_and_numbers(tmp_path):
    path = tmp_path / "nulls.parquet"
    pl.DataFrame({
        "name": [None, "", "test"], "n": [None, 2, 3],
        "when": [datetime(2025, 1, 1), None, None],
    }).write_parquet(path)
    backend = Backend()
    backend.register_file("tab", str(path))
    names = ["name", "n", "when"]
    stats = backend.column_stats("tab", names)["stats"]
    assert [stats[c]["null_count"] for c in names] == [1, 1, 2]
    backend.set_filters("tab", [{"column": "name", "op": "notnull"}])
    stats = backend.column_stats("tab", names)["stats"]
    assert [stats[c]["null_count"] for c in names] == [0, 0, 2]


@pytest.mark.parametrize("dtype", [pl.Float32, pl.Float64])
def test_nan_and_null_missing_stats_and_filters(tmp_path, dtype):
    path = tmp_path / "missing.pq"
    pl.DataFrame({
        "x": pl.Series([None, float("nan"), 2, float("inf"), float("nan")], dtype=dtype),
        "text": ["NaN", "", None, "inf", "test"],
    }).write_parquet(path)
    backend = Backend()
    backend.register_file("t", str(path))
    stats = backend.column_stats("t", ["x", "text"])["stats"]
    assert stats["x"]["null_count"] == 1
    assert stats["x"]["nan_count"] == 2
    assert stats["x"]["mean"] == 2
    assert stats["text"]["null_count"] == 1
    for op, count in (("ismissing", 3), ("notmissing", 2), ("isnull", 1), ("notnull", 4)):
        assert backend.set_filters("t", [{"column": "x", "op": op}])["count"] == count
    filtered = backend.column_stats("t", ["x"])["stats"]["x"]
    assert filtered["null_count"] == 0 and filtered["nan_count"] == 2
    assert backend.set_filters("t", [{"column": "text", "op": "ismissing"}])["count"] == 1


def test_nan_count_respects_preview_window(tmp_path):
    path = tmp_path / "preview.pq"
    pl.DataFrame({"n": [float("nan")] * 8192 + [None, float("nan")]}).write_parquet(path)
    source = ParquetSource(path)
    preview = source.grid_stats(["n"], preview=True)["n"]
    assert preview["nan_count"] == preview["rows"] == 8192
    assert preview["null_count"] == 0 and "bins" not in preview
    full = source.grid_stats(["n"])["n"]
    assert full["null_count"] == 1 and full["nan_count"] == 8193
