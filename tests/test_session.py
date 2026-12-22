"""Tests for session persistence (store + Backend API)."""

from pv.app import Backend
from pv.session import SessionStore


def test_store_roundtrip(tmp_path):
    store = SessionStore(tmp_path / "session.json")
    assert store.load() == []
    assert store.save(["a.parquet", "b.pq"])
    assert store.load() == ["a.parquet", "b.pq"]


def test_store_survives_corruption(tmp_path):
    path = tmp_path / "session.json"
    path.write_text("definitely not json", encoding="utf-8")
    assert SessionStore(path).load() == []
    path.write_text('{"paths": "nope"}', encoding="utf-8")
    assert SessionStore(path).load() == []


def test_store_creates_parent_dir(tmp_path):
    store = SessionStore(tmp_path / "deep" / "dir" / "session.json")
    assert store.save(["x.parquet"])
    assert store.load() == ["x.parquet"]


def test_backend_session_roundtrip(monkeypatch, tmp_path, sample_parquet):
    monkeypatch.setenv("PV_SESSION_FILE", str(tmp_path / "s.json"))
    backend = Backend()
    assert backend.get_session_paths() == []
    assert backend.save_session([str(sample_parquet), "gone.parquet"])
    assert backend.get_session_paths() == [str(sample_parquet), "gone.parquet"]


def test_backend_session_keeps_missing_paths(monkeypatch, tmp_path):
    # a path whose file is gone must survive persistence (the UI flags it)
    monkeypatch.setenv("PV_SESSION_FILE", str(tmp_path / "s.json"))
    backend = Backend()
    backend.save_session(["/nope/removed.parquet"])
    assert backend.get_session_paths() == ["/nope/removed.parquet"]


def test_backend_restore_disabled(monkeypatch, tmp_path, sample_parquet):
    monkeypatch.setenv("PV_SESSION_FILE", str(tmp_path / "s.json"))
    Backend().save_session([str(sample_parquet)])
    backend = Backend(restore=False)
    assert backend.get_session_paths() == []
    assert backend.save_session(["other.pq"]) is False  # no-restore never writes
    assert Backend().get_session_paths() == [str(sample_parquet)]


def test_backend_save_session_validates(monkeypatch, tmp_path):
    monkeypatch.setenv("PV_SESSION_FILE", str(tmp_path / "s.json"))
    backend = Backend()
    assert backend.save_session("not-a-list") is False
    assert backend.save_session([1, None, "ok.pq"])
    assert backend.get_session_paths() == ["ok.pq"]

def test_saved_views_survive_relaunch_and_out_of_order_workers(tmp_path):
    store = SessionStore(tmp_path / "session.json")
    paths = ["first.pq", "gone.parquet"]
    views = {
        paths[0]: {"filters": [{"logic": "xor", "rules": [
            {"column": "a", "op": "notnull", "negate": True}]}],
            "plot": {"columns": ["x", "y"], "style": "violin", "coverage": "sample"}},
        paths[1]: {"sort": [{"column": "a", "descending": True}]},
    }
    split = {"axis": "rows", "paths": paths[::-1]}
    settings = {"views": views, "active": paths[1], "pageSize": 4096, "split": split}
    backend = Backend(session=store)
    assert backend.save_session(paths, settings, 5)
    assert backend.save_session(["stale"], {}, 4)
    restored = Backend(session=store).get_session_state()
    assert restored["views"] == views
    assert restored["paths"] == paths
    assert restored["active"] == paths[1]
    assert restored["pageSize"] == 4096
    assert restored["split"] == split
    clean = Backend(session=store, restore=False)
    assert not clean.get_session_state()["views"]
    assert clean.save_session([], {}, 6) is False
    assert store.load_state()["views"] == views
    assert backend.save_session(paths[:1], settings, 6)
    assert "split" not in store.load_state()


def test_read_old_session_and_drop_closed_views(tmp_path):
    store = SessionStore(tmp_path / "session.json")
    store.path.write_text('["a.pq", "b.pq"]')
    assert store.load_state()["views"] == {}
    assert store.load() == ["a.pq", "b.pq"]
    assert store.save(["a.pq"], {"views": {"a.pq": {}, "b.pq": {"filters": []}}})
    assert store.load_state()["views"] == {"a.pq": {}}


def test_appearance_defaults_legacy_and_persistence(tmp_path):
    store = SessionStore(tmp_path / "session.json")
    backend = Backend(session=store)
    assert backend.app_info()["info"]["theme"] == "system"
    assert backend.app_info()["info"]["accent"] == "blue"
    store.path.with_suffix(".theme").write_text("dark")
    assert backend.app_info()["info"]["theme"] == "dark"
    for accent in ("blue", "teal", "green", "amber", "coral", "rose", "violet"):
        assert backend.set_theme("system", accent)
        restored = Backend(session=store).app_info()["info"]
        assert (restored["theme"], restored["accent"]) == ("system", accent)
    assert not backend.set_theme("light", "bogus")
    assert not backend.set_theme("bogus", "blue")
    assert backend.set_theme("light")
    assert backend.app_info()["info"]["accent"] == "violet"
    clean = Backend(session=store, restore=False)
    assert clean.app_info()["info"]["theme"] == "system"
    assert not clean.set_theme("dark", "amber")
    assert backend.app_info()["info"]["theme"] == "light"
