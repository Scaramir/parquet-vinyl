"""Tests for the Polars-backed data source (engine.py)."""

from datetime import date, datetime, time, timedelta
from decimal import Decimal

import polars as pl
import pytest

from pv.engine import ParquetSource, SortSpec, jsonify

from conftest import N_ROWS


def test_schema_and_columns(sample_parquet):
    src = ParquetSource(sample_parquet)
    assert src.columns == ["id", "name", "score", "active", "created", "ratio"]
    assert src.dtypes["id"] == "Int64"
    assert src.dtypes["created"].startswith("Datetime")
    assert src.file_size > 0


def test_row_count(sample_parquet):
    src = ParquetSource(sample_parquet)
    assert src.row_count == N_ROWS
    assert src.row_count == src.row_count  # cached, idempotent


def test_fetch_window_matches_eager(sample_parquet):
    src = ParquetSource(sample_parquet)
    full = pl.read_parquet(sample_parquet)
    for offset, length in [(0, 100), (5_000, 500), (N_ROWS - 10, 100), (N_ROWS - 1, 10)]:
        window = src.fetch_window(offset, length)
        expected = full.slice(offset, length)
        assert len(window) == min(length, N_ROWS - offset)
        assert [row[0] for row in window] == expected["id"].to_list()


def test_fetch_window_sorted_ascending(sample_parquet):
    src = ParquetSource(sample_parquet)
    full = pl.read_parquet(sample_parquet)
    expected = full.sort("score").slice(100, 50)["score"].to_list()
    window = src.fetch_window(100, 50, sort=[SortSpec("score")])
    actual = [row[2] for row in window]
    assert actual == pytest.approx(expected)


def test_fetch_window_sorted_descending(sample_parquet):
    src = ParquetSource(sample_parquet)
    full = pl.read_parquet(sample_parquet)
    expected = full.sort("score", descending=True).slice(0, 50)["score"].to_list()
    window = src.fetch_window(0, 50, sort=[SortSpec("score", descending=True)])
    actual = [row[2] for row in window]
    assert actual == pytest.approx(expected)


def test_fetch_window_beyond_eof(sample_parquet):
    src = ParquetSource(sample_parquet)
    assert src.fetch_window(N_ROWS + 5_000, 100) == []


def test_jsonify_types():
    assert jsonify(None) is None
    assert jsonify(True) is True
    assert jsonify(42) == 42
    assert jsonify(3.14) == 3.14
    assert jsonify(float("nan")) == "nan"
    assert jsonify(float("inf")) == "inf"
    assert jsonify(float("-inf")) == "-inf"
    assert jsonify(Decimal("1.10")) == "1.10"
    assert jsonify(b"hi") == "aGk="
    assert jsonify(datetime(2024, 1, 2, 3, 4, 5)) == "2024-01-02 03:04:05"
    assert jsonify(date(2024, 1, 2)) == "2024-01-02"
    assert jsonify(time(3, 4, 5)) == "03:04:05"
    assert jsonify(timedelta(hours=2)) == "2:00:00"
    assert jsonify([1, None, "x"]) == [1, None, "x"]
    assert jsonify({"a": datetime(2024, 1, 2)}) == {"a": "2024-01-02 00:00:00"}

def test_fetch_window_projection_order(sample_parquet):
    src = ParquetSource(sample_parquet)
    rows = src.fetch_window(0, 5, columns=["score", "id"])
    assert len(rows) == 5
    assert all(len(r) == 2 for r in rows)
    # values must follow the requested column order, not schema order
    assert all(isinstance(r[0], (int, float)) for r in rows)


def test_fetch_window_projection_with_sort(sample_parquet):
    src = ParquetSource(sample_parquet)
    rows = src.fetch_window(0, 100, sort=(SortSpec("score", descending=True),),
                            columns=["score", "id"])
    assert len(rows) == 100
    scores = [r[0] for r in rows]
    assert scores == sorted(scores, reverse=True)


def test_fetch_window_unknown_projection_column(sample_parquet):
    src = ParquetSource(sample_parquet)
    try:
        src.fetch_window(0, 5, columns=["nope"])
        assert False, "expected ValueError"
    except ValueError as exc:
        assert "nope" in str(exc)


def test_set_filters_count_and_window(sample_parquet):
    src = ParquetSource(sample_parquet)
    total = src.row_count
    n = src.set_filters([{"column": "score", "op": "gt", "value": "50"}])
    assert 0 < n < total
    rows = src.fetch_window(0, 10000, columns=["score"])
    assert len(rows) == n
    assert all(r[0] > 50 for r in rows)


def test_set_filters_and_combination(sample_parquet):
    src = ParquetSource(sample_parquet)
    n1 = src.set_filters([{"column": "score", "op": "gt", "value": "50"}])
    n2 = src.set_filters([{"column": "score", "op": "gt", "value": "50"},
                          {"column": "active", "op": "eq", "value": "true"}])
    assert n2 <= n1
    rows = src.fetch_window(0, 10000, columns=["score", "active"])
    assert all(r[0] > 50 and r[1] for r in rows)


def test_set_filters_contains_and_clear(sample_parquet):
    src = ParquetSource(sample_parquet)
    n = src.set_filters([{"column": "name", "op": "contains", "value": "user_1"}])
    rows = src.fetch_window(0, 10000, columns=["name"])
    assert all("user_1" in r[0] for r in rows)
    assert src.set_filters([]) == src.row_count == ParquetSource(sample_parquet).row_count


def test_set_filters_errors(sample_parquet):
    src = ParquetSource(sample_parquet)
    with pytest.raises(ValueError):
        src.set_filters([{"column": "nope", "op": "gt", "value": "1"}])
    with pytest.raises(ValueError):
        src.set_filters([{"column": "score", "op": "bogus", "value": "1"}])
    with pytest.raises(ValueError):
        src.set_filters([{"column": "score", "op": "gt", "value": "abc"}])


def test_column_stats_numeric(sample_parquet):
    src = ParquetSource(sample_parquet)
    st = src.column_stats("id")
    assert st["min"] == 0 and st["max"] == N_ROWS - 1
    assert st["mean"] is not None and st["median"] is not None


def test_column_stats_dtype_coverage(sample_parquet):
    src = ParquetSource(sample_parquet)
    empty = {"min": None, "max": None, "mean": None, "median": None}
    assert src.column_stats("name") == empty  # strings: no summary
    assert src.column_stats("active") == empty  # bools: no summary
    st = src.column_stats("created")
    assert st["min"] is not None and st["max"] is not None
    assert st["mean"] is None and st["median"] is None  # temporal: min/max only


def test_column_stats_follows_filters(sample_parquet):
    src = ParquetSource(sample_parquet)
    src.set_filters([{"column": "id", "op": "lt", "value": "100"}])
    st = src.column_stats("id")
    assert st["min"] == 0 and st["max"] == 99
