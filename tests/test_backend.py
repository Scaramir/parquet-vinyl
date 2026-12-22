"""Tests for the JS API bridge (app.Backend) — no window required."""

from pv.app import Backend


def test_register_and_fetch(sample_parquet):
    backend = Backend()
    res = backend.register_file("t1", str(sample_parquet))
    assert res["ok"]
    info = res["info"]
    assert info["name"] == "sample.parquet"
    assert len(info["columns"]) == 6
    assert info["size"] > 0

    assert backend.count_rows("t1") == {"ok": True, "count": 20_000}

    win = backend.fetch_window("t1", 0, 10)
    assert win["ok"]
    assert len(win["rows"]) == 10
    assert win["rows"][0][0] == 0
    assert win["start"] == 0

    win = backend.fetch_window(
        "t1", 5, 3, sort=[{"column": "score", "descending": True}]
    )
    assert win["ok"]
    assert len(win["rows"]) == 3


def test_register_missing_file():
    backend = Backend()
    res = backend.register_file("t1", "does_not_exist.parquet")
    assert not res["ok"]
    assert "not found" in res["error"]


def test_register_unsupported_file(tmp_path):
    path = tmp_path / "notes.txt"
    path.write_text("hello", encoding="utf-8")
    backend = Backend()
    res = backend.register_file("t1", str(path))
    assert not res["ok"]
    assert "Unsupported file type" in res["error"]


def test_register_invalid_parquet(tmp_path):
    path = tmp_path / "broken.parquet"
    path.write_bytes(b"this is not a parquet file")
    backend = Backend()
    res = backend.register_file("t1", str(path))
    assert not res["ok"]
    assert "error" in res


def test_unknown_tab():
    backend = Backend()
    assert backend.count_rows("nope")["ok"] is False
    assert backend.fetch_window("nope", 0, 10)["ok"] is False


def test_fetch_unknown_sort_column(sample_parquet):
    backend = Backend()
    backend.register_file("t1", str(sample_parquet))
    res = backend.fetch_window("t1", 0, 10, sort=[{"column": "nope"}])
    assert not res["ok"]
    assert "unknown column" in res["error"]


def test_close_tab(sample_parquet):
    backend = Backend()
    backend.register_file("t1", str(sample_parquet))
    assert backend.close_tab("t1")["ok"]
    assert backend.count_rows("t1")["ok"] is False


def test_initial_paths():
    backend = Backend(initial_paths=["a.parquet", "b.pq"])
    assert backend.get_initial_paths() == ["a.parquet", "b.pq"]


def test_app_info():
    res = Backend().app_info()
    assert res["ok"]
    assert res["info"]["polars"]
    assert res["info"]["threads"] == "4" or res["info"]["threads"].isdigit()

def test_backend_fetch_window_columns(sample_parquet):
    backend = Backend()
    res = backend.register_file("t1", str(sample_parquet))
    names = [c["name"] for c in res["info"]["columns"]]
    win = backend.fetch_window("t1", 0, 10, columns=[names[1], names[0]])
    assert win["ok"]
    assert all(len(r) == 2 for r in win["rows"])
    full = backend.fetch_window("t1", 0, 10)
    assert win["rows"][0][0] == full["rows"][0][1]
    assert win["rows"][0][1] == full["rows"][0][0]
    bad = backend.fetch_window("t1", 0, 10, columns=["missing_col"])
    assert not bad["ok"] and "missing_col" in bad["error"]


def test_backend_set_filters(sample_parquet):
    backend = Backend()
    res = backend.register_file("t1", str(sample_parquet))
    total = res["info"]["row_count"] if "row_count" in res["info"] else None
    win = backend.fetch_window("t1", 0, 100000)
    total = len(win["rows"]) if win["ok"] and total is None else total
    out = backend.set_filters("t1", [{"column": "score", "op": "gt", "value": "50"}])
    assert out["ok"]
    win2 = backend.fetch_window("t1", 0, 100000)
    assert len(win2["rows"]) == out["count"]
    bad = backend.set_filters("t1", [{"column": "score", "op": "gt", "value": "abc"}])
    assert not bad["ok"]
    assert backend.set_filters("nope", [])["ok"] is False


def test_backend_column_stats(sample_parquet):
    backend = Backend()
    backend.register_file("t1", str(sample_parquet))
    res = backend.column_stats("t1", ["id", "score"])
    assert res["ok"]
    assert res["stats"]["id"]["min"] == 0
    cached = backend.column_stats("t1", ["id"])
    assert cached["stats"]["id"] is res["stats"]["id"]  # cache hit, same object
    backend.set_filters("t1", [{"column": "id", "op": "lt", "value": "100"}])
    res2 = backend.column_stats("t1", ["id"])
    assert res2["stats"]["id"]["max"] == 99  # cache invalidated by filters
    bad = backend.column_stats("t1", ["nope"])
    assert not bad["ok"] and "nope" in bad["error"]
