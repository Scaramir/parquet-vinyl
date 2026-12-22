"""pywebview application: native window, JS API bridge, native file drag & drop.

The web UI (``pv/static``) owns all presentation state (tabs, sort, column
order, cached windows); this module is the data service behind it.  Every
exposed method returns an envelope ``{"ok": True, ...}`` or
``{"ok": False, "error": "..."}`` — pywebview only propagates the exception
*type* (not the message) to JavaScript, so failures are reported as data.

pywebview executes each JS API call on its own worker thread, so slow
operations (row counting, window fetching on large files) never block the UI.
"""

from __future__ import annotations

from copy import copy
import json
import logging
import webbrowser
from pathlib import Path
from threading import Lock
from typing import Any

import polars as pl
import webview
from webview.dom import DOMEventHandler

from . import __version__
from .distribution import comparison_scale
from .engine import ParquetSource, SortSpec
from .formats import SUPPORTED
from .schema import save_report
from .session import SessionStore

logger = logging.getLogger(__name__)

STATIC_DIR = Path(__file__).parent / "static"
THEMES = ("system", "light", "dark")
ACCENTS = ("blue", "teal", "green", "amber", "coral", "rose", "violet")


def _sort_specs(sort):
    return tuple(SortSpec(item["column"], bool(item.get("descending"))) for item in sort or [])


class Backend:
    """JS API surface exposed to the web UI as ``window.pywebview.api.*``."""

    def __init__(
        self,
        initial_paths: list[str] | None = None,
        restore: bool = True,
        session: SessionStore | None = None,
    ) -> None:
        self._sources: dict[str, ParquetSource] = {}
        self._initial_paths = list(initial_paths or [])
        self._window: webview.Window | None = None
        self._restore = restore
        self._session = session if session is not None else SessionStore()
        self._save_lock = Lock()
        self._saved_revision = 0
        self._stats: dict[str, dict[bool, dict[str, dict]]] = {}

    # ------------------------------------------------------------- window
    def attach_window(self, window: webview.Window) -> None:
        self._window = window

    # ---------------------------------------------------------------- tabs
    def get_session_paths(self) -> list[str]:
        """Tab paths persisted from the previous session (empty if disabled)."""
        if not self._restore:
            return []
        return self._session.load()

    def get_session_state(self) -> dict:
        if not self._restore:
            return {"paths": [], "views": {}, "enabled": False}
        return {**self._session.load_state(), "revision": self._saved_revision}

    def save_session(self, paths: list[str], settings=None, revision=None) -> bool:
        """Replace the persisted session with the current tab list.

        A no-op under ``restore=False`` so a clean run never clobbers the
        user's saved session.
        """
        if not self._restore:
            return False
        if not isinstance(paths, list):
            return False
        if settings is not None and (not isinstance(settings, dict)
                                     or not isinstance(settings.get("views", {}), dict)):
            return False
        with self._save_lock:
            if revision is not None and revision <= self._saved_revision:
                return True  # A newer bridge worker has already committed.
            saved = self._session.save([p for p in paths if isinstance(p, str)], settings)
            if saved and revision is not None:
                self._saved_revision = revision
            return saved

    def get_initial_paths(self) -> list[str]:
        """Paths given on the command line; the UI opens them as tabs."""
        return self._initial_paths

    def register_file(self, tab_id: str, path: str) -> dict:
        """Validate a path and create the lazy data source for a tab."""
        try:
            candidate = Path(path)
            if not candidate.is_file() and not candidate.is_dir():
                return {"ok": False, "error": f"file not found: {path}"}
            if candidate.is_file() and candidate.suffix.lower() not in SUPPORTED:
                return {"ok": False, "error": f"Unsupported file type: {candidate.name}"}
            source = ParquetSource(candidate)
            self._sources[tab_id] = source
            return {
                "ok": True,
                "info": {
                    "name": candidate.name or str(candidate),
                    "files": len(source.files),
                    "path": str(candidate),
                    "size": source.file_size,
                    "columns": [
                        {"name": name, "dtype": dtype}
                        for name, dtype in source.dtypes.items()
                    ],
                },
            }
        except Exception as exc:  # noqa: BLE001 — reported to the UI
            logger.exception("register_file failed for %s", path)
            return {"ok": False, "error": f"{type(exc).__name__}: {exc}"}

    def close_tab(self, tab_id: str) -> dict:
        self._sources.pop(tab_id, None)
        self._stats.pop(tab_id, None)
        return {"ok": True}

    def count_rows(self, tab_id: str) -> dict:
        source = self._sources.get(tab_id)
        if source is None:
            return {"ok": False, "error": "unknown tab"}
        try:
            return {"ok": True, "count": source.row_count}
        except Exception as exc:  # noqa: BLE001
            logger.exception("count_rows failed")
            return {"ok": False, "error": f"{type(exc).__name__}: {exc}"}

    def fetch_window(
        self,
        tab_id: str,
        start: int,
        length: int,
        sort: list[dict] | None = None,
        columns: list[str] | None = None,
    ) -> dict:
        """Fetch one page-aligned window of rows (optionally sorted)."""
        source = self._sources.get(tab_id)
        if source is None:
            return {"ok": False, "error": "unknown tab"}
        try:
            specs = _sort_specs(sort)
            known = set(source.columns)
            for spec in specs:
                if spec.column not in known:
                    return {"ok": False, "error": f"unknown column: {spec.column}"}
            cols = None
            if columns:
                for name in columns:
                    if str(name) not in known:
                        return {"ok": False, "error": f"unknown column: {name}"}
                cols = [str(name) for name in columns]
            rows = source.fetch_window(int(start), int(length), sort=specs, columns=cols)
            return {"ok": True, "start": int(start), "rows": rows}
        except Exception as exc:  # noqa: BLE001
            logger.exception("fetch_window failed")
            return {"ok": False, "error": f"{type(exc).__name__}: {exc}"}

    def column_stats(self, tab_id: str, columns: list[str], preview=False) -> dict:
        """Per-column min/max/mean/median summary (cached per tab)."""
        source = self._sources.get(tab_id)
        if source is None:
            return {"ok": False, "error": "unknown tab"}
        try:
            known = set(source.columns)
            cache = self._stats.setdefault(tab_id, {}).setdefault(bool(preview), {})
            if not known.issuperset(columns):
                raise ValueError(f"unknown column: {next(c for c in columns if c not in known)}")
            missing = [c for c in columns if c not in cache]
            if missing:
                cache.update(source.grid_stats(missing, preview=preview))
            return {"ok": True, "stats": {c: cache[c] for c in columns}}
        except Exception as exc:  # noqa: BLE001
            logger.exception("column_stats failed")
            return {"ok": False, "error": f"{type(exc).__name__}: {exc}"}

    def set_filters(self, tab_id: str, filters: list[dict] | None = None) -> dict:
        """Replace the tab's filter tree; returns the filtered row count."""
        source = self._sources.get(tab_id)
        if source is None:
            return {"ok": False, "error": "unknown tab"}
        try:
            updated = copy(source)
            count = updated.set_filters(filters or [])
            if self._sources.get(tab_id) is not source:
                raise ValueError("Tab closed or changed during filtering")
            self._sources[tab_id] = updated
            self._stats.pop(tab_id, None)  # stats follow the filtered rows
            return {"ok": True, "count": int(count)}
        except Exception as exc:  # noqa: BLE001
            logger.exception("set_filters failed")
            return {"ok": False, "error": f"{type(exc).__name__}: {exc}"}

    def count_matches(self, tab_id: str, query: str, column=None) -> dict:
        """Separate bridge request so navigation can proceed during a full scan."""
        try:
            count = self._sources[tab_id].count_matches(query, column)
            return {"ok": True, "count": count}
        except Exception as exc:
            logger.exception("Search count failed in tab %s", tab_id)
            return {"ok": False, "error": str(exc)}

    def find_row(self, tab_id, query, start, backwards=False, column=None, sort=None):
        """Return just one index in the filtered, sorted view."""
        try:
            source = self._sources[tab_id]
            row, name = source.find_cell(query, int(start), backwards, column, _sort_specs(sort))
            return {"ok": True, "row": row, "column": name}
        except Exception as exc:
            logger.exception("Search failed in tab %s", tab_id)
            return {"ok": False, "error": str(exc)}

    def schema_fields(self, tab_id: str) -> dict:
        try:
            return {"ok": True, "fields": self._sources[tab_id].describe_schema()}
        except Exception as exc:
            logger.exception("Could not read schema for tab %s", tab_id)
            return {"ok": False, "error": str(exc)}

    def comparison_scale(self, ranges: list) -> dict:
        """Align cached series without re-reading their columns."""
        try:
            return {"ok": True, **comparison_scale(ranges)}
        except Exception as exc:
            logger.exception("Could not align distribution ranges")
            return {"ok": False, "error": str(exc)}

    def profile_column(self, tab_id: str, column: str, full=False) -> dict:
        try:
            profile = self._sources[tab_id].distribution(column, full)
            return {"ok": True, "profile": profile}
        except Exception as exc:
            logger.exception("Profile failed for %r in tab %s", column, tab_id)
            return {"ok": False, "error": str(exc)}

    def save_schema_report(self, tab_id: str) -> dict:
        """Save and open only the user-selected standalone report."""
        try:
            source = self._sources[tab_id]
            if self._window is None:
                raise ValueError("No window attached")
            result = self._window.create_file_dialog(
                webview.FileDialog.SAVE,
                save_filename=f"{source.path.stem}-schema.html",
                file_types=("HTML report (*.html)",),
            )
            if not result:
                return {"ok": True, "path": None}
            path = Path(result if isinstance(result, str) else result[0])
            if not path.suffix:
                path = path.with_suffix(".html")
            if path.suffix.lower() != ".html":
                raise ValueError("Choose a .html filename")
            save_report(path, source.path.name, source.describe_schema())
        except FileExistsError:
            return {"ok": False, "error": "Choose a new filename to avoid overwriting a file."}
        except Exception as exc:
            logger.exception("Schema export failed for tab %s", tab_id)
            return {"ok": False, "error": str(exc)}
        try:
            opened = webbrowser.open(path.resolve().as_uri())
        except Exception:
            logger.exception("Could not open saved report %s", path)
            opened = False
        return {"ok": True, "path": str(path), "opened": opened}

    def export_dialog(self, tab_id: str, kind: str, sort=None) -> dict:
        """Save the full filtered view using a native destination picker."""
        try:
            if kind not in ("csv", "parquet") or self._window is None:
                raise ValueError("Select CSV or Parquet in an open window")
            source = self._sources[tab_id]
            result = self._window.create_file_dialog(
                webview.FileDialog.SAVE,
                save_filename=f"{source.path.stem}-filtered.{kind}",
                file_types=(f"{kind.upper()} (*.{kind})",),
            )
            if not result:
                return {"ok": True, "path": None}
            path = Path(result if isinstance(result, str) else result[0])
            if not path.suffix:
                path = path.with_suffix("." + kind)
            if path.suffix.lower() != "." + kind:
                raise ValueError(f"Choose a .{kind} filename")
            source.export(path, _sort_specs(sort))
            return {"ok": True, "path": str(path)}
        except FileExistsError:
            return {"ok": False, "error": "File already exists. Choose a new filename."}
        except Exception as exc:
            logger.exception("Export failed in tab %s", tab_id)
            return {"ok": False, "error": str(exc)}

    def open_folder_dialog(self) -> dict:
        try:
            if self._window is None:
                raise ValueError("No window attached")
            result = self._window.create_file_dialog(webview.FileDialog.FOLDER)
            return {"ok": True, "paths": list(result or [])}
        except Exception as exc:
            logger.exception("Folder selection failed")
            return {"ok": False, "error": str(exc)}

    # -------------------------------------------------------------- misc
    def set_theme(self, theme: str, accent: str | None = None) -> bool:
        """Save the user's preference, never the transient OS color scheme."""
        if not self._restore or theme not in THEMES:
            return False
        if accent is None:
            accent = self._appearance()[1]
        if accent not in ACCENTS:
            return False
        path = self._session.path.with_suffix(".theme")
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps({"theme": theme, "accent": accent}), encoding="utf-8")
            return True
        except OSError:
            logger.exception("Could not save appearance to %s", path)
            return False

    def _appearance(self) -> tuple[str, str]:
        defaults = ("system", "blue")
        if not self._restore:
            return defaults
        try:
            raw = self._session.path.with_suffix(".theme").read_text(encoding="utf-8").strip()
            if raw in THEMES:  # Previous versions saved the explicit theme as plain text.
                return raw, "blue"
            data = json.loads(raw)
            if isinstance(data, dict):
                theme, accent = data.get("theme"), data.get("accent")
                return (theme if theme in THEMES else "system", accent if accent in ACCENTS else "blue")
        except FileNotFoundError:
            pass
        except (OSError, ValueError):
            logger.exception("Failed to load appearance for %s", self._session.path)
        return defaults

    def app_info(self) -> dict:
        theme, accent = self._appearance()
        return {
            "ok": True,
            "info": {
                "pv": __version__,
                "theme": theme,
                "accent": accent,
                "polars": pl.__version__,
                "threads": __import__("os").environ.get("POLARS_MAX_THREADS", "?"),
            },
        }

    def open_file_dialog(self) -> dict:
        """Native open dialog; returns the selected paths (may be empty)."""
        if self._window is None:
            return {"ok": False, "error": "no window attached"}
        try:
            result = self._window.create_file_dialog(
                webview.FileDialog.OPEN,
                allow_multiple=True,
                file_types=(
                    "Data files (*.parquet;*.pq;*.csv;*.tsv;*.tab;*.psv)",
                    "Parquet files (*.parquet;*.pq)",
                    "Delimited files (*.csv;*.tsv;*.tab;*.psv)",
                    "All files (*)",
                ),
            )
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": f"{type(exc).__name__}: {exc}"}
        return {"ok": True, "paths": list(result or [])}


class ParquetPreviewApp:
    """Creates the native window, wires drag & drop and runs the event loop."""

    def __init__(
        self, paths: list[str] | None = None, restore: bool = True
    ) -> None:
        self.backend = Backend(paths, restore=restore)
        self.window: webview.Window | None = None

    def run(self) -> None:
        index = STATIC_DIR / "index.html"
        self.window = webview.create_window(
            "pv — Data preview",
            url=str(index),
            js_api=self.backend,
            width=1280,
            height=800,
            min_size=(880, 560),
            easy_drag=False,  # real mouse interaction inside the page
            text_select=True,  # cell values stay selectable
            background_color="#16161e",  # match the theme, avoid white flash
        )
        self.backend.attach_window(self.window)
        self.window.events.loaded += self._on_loaded
        webview.start()

    # ------------------------------------------------------------- events
    def _on_loaded(self) -> None:
        # Registering a DOM drop listener makes the platform webview deliver
        # dropped files *with their full paths* (pywebviewFullPath): natively
        # on WebView2, via drag-data-received on GTK/WebKitGTK.  If a platform
        # lacks DOM event support the app still works — Open… and CLI paths
        # remain — so degrade gracefully instead of dying on load.
        try:
            self.window.dom.document.events.drop += DOMEventHandler(
                self._on_drop, prevent_default=True
            )
        except Exception:  # noqa: BLE001
            logger.warning(
                "drag & drop bridge unavailable; use Open… (Ctrl+O) instead",
                exc_info=True,
            )

    def _on_drop(self, event: dict) -> None:
        files = (event.get("dataTransfer") or {}).get("files") or []
        paths = []
        for dropped in files:
            path = dropped.get("pywebviewFullPath") or dropped.get("path")
            if path:
                paths.append(str(path))
        if not paths or self.window is None:
            return
        payload = json.dumps(paths)
        self.window.evaluate_js(
            f"window.pvDropFiles && window.pvDropFiles({payload});"
        )