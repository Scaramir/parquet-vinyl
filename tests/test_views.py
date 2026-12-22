"""Regression tests for the streaming view and native dialog bridge."""

from unittest.mock import Mock

import polars as pl
import pytest

from pv.app import Backend
from pv.engine import ParquetSource, SortSpec
from pv.session import SessionStore


@pytest.fixture
def folder(tmp_path):
    pl.DataFrame({"n": [2, 1], "s": ["a.b", None]}).write_parquet(tmp_path / "b.PQ")
    pl.DataFrame({"n": [3, 4], "s": ["A.B", "abc"]}).write_parquet(tmp_path / "a.parquet")
    (tmp_path / "ignored.txt").write_text("ignored")
    return tmp_path


def test_folder_order_and_search(folder):
    src = ParquetSource(folder)
    assert src.fetch_window(1, 2) == [[4, "abc"], [2, "a.b"]]
    assert src.find(".", 0) == 0
    assert src.find(".", 1) == 2
    assert src.find(".", 3) == 0
    assert src.find(".", -1, True) == 2
    assert src.find("A.b", 1, True) == 0
    assert src.find("missing", 0) is None
    assert src.find("2", 0, column="s") is None
    assert src.find("2", 0, sort=[SortSpec("n")]) == 1


def test_grouped_view(folder):
    backend = Backend()
    assert backend.register_file("tab", str(folder))["info"]["files"] == 2
    rules = [{"logic": "and", "rules": [
        {"column": "n", "op": "gte", "value": "2"},
        {"logic": "or", "rules": [
            {"column": "s", "op": "eq", "value": "a.b"},
            {"column": "n", "op": "eq", "value": "3"},
        ]},
    ]}]
    assert backend.set_filters("tab", rules)["count"] == 2
    assert not backend.set_filters("tab", [{"logic": "or", "rules": []}])["ok"]
    assert backend.count_rows("tab")["count"] == 2
    assert backend.find_row("tab", "2", 0, False, "n", [{"column": "n"}])["row"] == 0
    assert backend.column_stats("tab", ["n"])["stats"]["n"]["min"] == 2


@pytest.mark.parametrize("kind", ["csv", "parquet"])
def test_export_dialog(folder, kind):
    backend = Backend()
    backend.register_file("t", str(folder))
    backend.set_filters("t", [{"column": "n", "op": "gt", "value": "1"}])
    window = Mock()
    backend.attach_window(window)
    window.create_file_dialog.return_value = None
    assert backend.export_dialog("t", kind)["path"] is None
    window.create_file_dialog.return_value = [str(folder / "output")]
    result = backend.export_dialog("t", kind, [{"column": "n"}])
    assert result["ok"], result
    read = pl.read_csv if kind == "csv" else pl.read_parquet
    assert read(result["path"]).rows() == [(2, "a.b"), (3, "A.B"), (4, "abc")]
    assert not backend.export_dialog("t", kind)["ok"]
    assert read(result["path"]).height == 3


def test_export_failure_removes_partial_output(tmp_path):
    source = tmp_path / "nested.pq"
    pl.DataFrame({"nested": [[1, 2]]}).write_parquet(source)
    with pytest.raises(pl.exceptions.PolarsError):
        ParquetSource(source).export(tmp_path / "bad.csv")
    assert not (tmp_path / "bad.csv").exists()


def test_theme_and_folder_dialog(folder):
    store = SessionStore(folder / "session.json")
    backend = Backend(session=store)
    assert backend.set_theme("light")
    assert Backend(session=store).app_info()["info"]["theme"] == "light"
    window = Mock()
    window.create_file_dialog.return_value = [str(folder)]
    backend.attach_window(window)
    assert backend.open_folder_dialog()["paths"] == [str(folder)]


def test_large_stats_skip_median(tmp_path):
    pl.DataFrame({"n": range(100_001)}).write_parquet(tmp_path / "x.parquet")
    src = ParquetSource(tmp_path)
    assert src.column_stats("n") == {"min": 0, "max": 100_000, "mean": 50_000, "median": None}


def test_launcher_limits_cpu_and_accepts_folder(folder):
    """Run separately to leave pytest affinity and the initialized pool alone."""
    import os
    import subprocess
    import sys

    child = """
import sys
from unittest.mock import MagicMock
from pv.cli import main
from pv.cpu import CPUS, _available

app = MagicMock()
sys.modules["pv.app"] = app
main(["--threads", "9999", sys.argv[1]])
import polars as pl
limit = max(1, len(CPUS) // 2)
assert pl.thread_pool_size() == limit
if sys.platform in ("win32", "linux"):
    assert len(_available()) == limit
assert app.ParquetPreviewApp.call_args.args[0] == [sys.argv[1]]
"""
    subprocess.run(
        [sys.executable, "-c", child, str(folder.resolve())],
        env={**os.environ, "POLARS_MAX_THREADS": "9999"},
        check=True,
    )


def test_global_search_returns_column_and_sorted_row(folder):
    backend = Backend()
    backend.register_file("tab", str(folder))
    sort = [{"column": "n"}]
    assert backend.find_row("tab", "A.B", 0, False, None, sort) == {
        "ok": True, "row": 1, "column": "s"
    }
    assert backend.find_row("tab", "2", 0, False, None, sort)["column"] == "n"
    assert backend.find_row("tab", "2", 0, False, "s", sort)["row"] is None
    assert backend.find_row("tab", "missing", 0)["column"] is None


def test_search_totals_count_rows_once_and_follow_filters(tmp_path):
    path = tmp_path / "count.pq"
    pl.DataFrame({
        "first": ["A.B", "a.b a.b", None, "axb"],
        "second": ["a.b", None, "A.B", None],
    }).write_parquet(path)
    backend = Backend()
    backend.register_file("t", str(path))
    assert backend.count_matches("t", "a.b") == {"ok": True, "count": 3}
    assert backend.count_matches("t", "A.B", "first")["count"] == 2
    assert backend.count_matches("t", "missing")["count"] == 0
    assert backend.count_matches("t", "")["count"] == 0
    backend.set_filters("t", [{"column": "first", "op": "isnull"}])
    assert backend.count_matches("t", "a.b")["count"] == 1
    assert backend.count_matches("t", "a.b", "first")["count"] == 0
    assert backend.count_matches("t", "a.b", "second")["count"] == 1
