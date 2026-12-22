"""Schema inspection and opt-in distributions on real Parquet inputs."""

from unittest.mock import Mock, patch

import polars as pl
import pytest

from pv.app import Backend
from pv.distribution import SAMPLE_LIMIT
from pv.engine import ParquetSource


def test_nested_metadata_and_offline_report(tmp_path):
    path = tmp_path / "nested.pq"
    field = "</code><script>alert(1)</script>"
    pl.DataFrame({field: [[{"x.y": 42, "note": "PRIVATE_VALUE"}]]}).write_parquet(path)
    backend = Backend()
    assert backend.register_file("t", str(path))["ok"]
    window = Mock()
    backend.attach_window(window)
    report = tmp_path / "schema.html"
    window.create_file_dialog.return_value = [str(report)]
    with patch.object(pl.LazyFrame, "collect", side_effect=AssertionError("unexpected data scan")):
        fields = backend.schema_fields("t")["fields"]
        assert fields[0]["kind"] == "List"
        assert fields[0]["children"][0]["children"][0]["name"] == "x.y"
        with patch("pv.app.webbrowser.open", return_value=True) as launch:
            assert backend.save_schema_report("t")["opened"]
            launch.assert_called_once_with(report.as_uri())
            assert not backend.save_schema_report("t")["ok"]
            window.create_file_dialog.return_value = None
            assert backend.save_schema_report("t")["path"] is None
            assert launch.call_count == 1
    text = report.read_text(encoding="utf-8")
    assert "&lt;script&gt;" in text and "<script>" not in text
    assert "PRIVATE_VALUE" not in text and "x.y" in text


def test_numeric_profile_respects_filter_and_nonfinite(tmp_path):
    path = tmp_path / "data.pq"
    pl.DataFrame({"n": [None, float("nan"), float("inf"), -2., 4., 8.],
                  "label": ["x"] * 5 + ["y"]}).write_parquet(path)
    backend = Backend()
    backend.register_file("t", str(path))
    backend.set_filters("t", [{"column": "label", "op": "eq", "value": "x"}])
    profile = backend.profile_column("t", "n")["profile"]
    assert profile["sample"] == profile["rows"] == 5
    assert profile["nulls"] == 1 and profile["nonfinite"] == 2
    assert profile["labels"] == ["-2.0", "-0.5", "1.0", "2.5", "4.0"]
    assert max(profile["curve"]) == 1
    assert not backend.profile_column("t", "label")["ok"]
    assert not backend.profile_column("t", "unknown")["ok"]


def test_uniform_sample_is_bounded_and_repeatable(tmp_path):
    path = tmp_path / "sample.pq"
    pl.DataFrame({"id": range(200_000)}).write_parquet(path)
    src = ParquetSource(path)
    a = src.distribution("id")
    assert a == src.distribution("id")
    assert a["sample"] == SAMPLE_LIMIT < a["rows"]
    assert int(a["labels"][-1]) > 190000
    assert len(a["curve"]) == 129


@pytest.mark.parametrize("values", [[], [None], [4.], [3., 3., 3.]])
def test_no_false_density_for_empty_or_constant_values(tmp_path, values):
    path = tmp_path / "test.pq"
    pl.DataFrame({"n": values}, schema={"n": pl.Float64}).write_parquet(path)
    result = ParquetSource(path).distribution("n")
    assert result["curve"] == []
    assert bool(result["labels"]) == bool(result["finite"])


def test_adjacent_uint64_values_keep_their_scale(tmp_path):
    path = tmp_path / "big.pq"
    n = 2**64 - 1
    pl.DataFrame({"id": [n - 1, n]}, schema={"id": pl.UInt64}).write_parquet(path)
    result = ParquetSource(path).distribution("id")
    assert result["positions"] == [0, .25, .5, .75, 1]
    assert result["labels"][-1] == str(n)

def test_full_column_counts_every_filtered_value(tmp_path):
    path = tmp_path / "large.pq"
    n = 2 * SAMPLE_LIMIT
    pl.DataFrame({
        "x": pl.Series(range(n), dtype=pl.Float64).extend(pl.Series([None, float("nan"), float("-inf")])),
        "keep": [True, True, False, True] * (n // 4) + [True] * 3,
    }).write_parquet(path)
    backend = Backend()
    backend.register_file("t", str(path))
    backend.set_filters("t", [{"column": "keep", "op": "eq", "value": "true"}])
    profile = backend.profile_column("t", "x", True)["profile"]
    assert profile["sample"] == profile["rows"] == n * 3 // 4 + 3
    assert profile["finite"] == n * 3 // 4
    assert profile["nulls"] == 1 and profile["nonfinite"] == 2
    assert profile["estimated"]
    assert float(profile["labels"][2]) == pytest.approx(n / 2, abs=2)
    assert len(profile["curve"]) == 129 and "weights" not in profile


def test_full_profile_numeric_extremes():
    from decimal import Decimal
    from pv.histogram import full_histogram

    for series in [
        pl.Series("n", [-(2**63), 2**63 - 1]),
        pl.Series("n", [2**64 - 2, 2**64 - 1], dtype=pl.UInt64),
        pl.Series("n", [-1.7e308, 1.7e308]),
        pl.Series("n", [Decimal("1000000000000000000.01"), Decimal("1000000000000000000.02")]),
    ]:
        result = full_histogram(series.to_frame().lazy(), "n", 128)
        assert result["positions"] == [0, .25, .5, .75, 1]
        assert sum(result["weights"]) == 2


def test_full_profile_constant_and_missing():
    from pv.histogram import full_histogram

    for values in ([None, float("inf")], [3.0, 3.0, None]):
        result = full_histogram(pl.LazyFrame({"n": values}), "n", 128)
        assert result["curve"] == []
        assert result["nulls"] == 1
        assert result["finite"] == (2 if values[0] else 0)


def test_compare_numeric_scales_with_constants_and_empty_data():
    base = 2**64 - 4
    result = Backend().comparison_scale([
        [str(base), str(base + 2)], [str(base + 1), str(base + 3)],
        [str(base), str(base)], [None, None],
    ])
    assert result["spans"] == [[0, 2/3], [1/3, 1], [0, 0], None]
    assert result["labels"] == [str(base), str(base + 3)]
    assert Backend().comparison_scale([["1", "1"]])["spans"] == [[.5, .5]]
