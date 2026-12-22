"""Atomic JSON session storage with support for legacy path-only sessions."""

from __future__ import annotations

import json
import logging
import os
import sys
from pathlib import Path
from tempfile import NamedTemporaryFile

logger = logging.getLogger(__name__)

ENV_VAR = "PV_SESSION_FILE"


def session_path() -> Path:
    """Per-user session file location (platform-appropriate)."""
    override = os.environ.get(ENV_VAR)
    if override:
        return Path(override)
    if sys.platform == "win32":
        base = Path(os.environ.get("APPDATA", str(Path.home())))
    elif sys.platform == "darwin":
        base = Path.home() / "Library" / "Application Support"
    else:
        base = Path(os.environ.get("XDG_CONFIG_HOME", str(Path.home() / ".config")))
    return base / "pv" / "session.json"


def _saved_split(value: object, paths: list[str]) -> dict | None:
    """Keep a two-pane arrangement only when both distinct paths are saved."""
    if not isinstance(value, dict) or value.get("axis") not in ("columns", "rows"):
        return None
    tabs = value.get("paths")
    if (not isinstance(tabs, list) or len(tabs) != 2 or tabs[0] == tabs[1]
            or any(not isinstance(path, str) or path not in paths for path in tabs)):
        return None
    return {"axis": value["axis"], "paths": tabs}


class SessionStore:
    """Store tab settings separately from row data and computed profiles."""

    def __init__(self, path: Path | None = None) -> None:
        self.path = Path(path) if path is not None else session_path()

    def load(self) -> list[str]:
        return self.load_state()["paths"]

    def load_state(self) -> dict:
        """Read v2, {"paths": [...]} or the original list of paths."""
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            data = {}
        except (OSError, ValueError):
            logger.exception("Could not read session %s", self.path)
            data = {}
        if not isinstance(data, dict):
            data = {"paths": data}
        paths = data.get("paths")
        paths = [p for p in paths if isinstance(p, str)] if isinstance(paths, list) else []
        views = data.get("views")
        views = views if isinstance(views, dict) else {}
        state = {
            "paths": paths,
            "views": {p: views[p] for p in paths if isinstance(views.get(p), dict)},
            "active": data.get("active") if data.get("active") in paths else None,
            "pageSize": data.get("pageSize", 1024),
        }

        split = _saved_split(data.get("split"), paths)
        if split:
            state["split"] = split
        return state

    def save(self, paths: list[str], settings: dict | None = None) -> bool:
        settings = settings or {}
        views = settings.get("views", {})
        payload = {
            "version": 2, "paths": paths,
            "views": {p: views[p] for p in paths if isinstance(views.get(p), dict)},
            "active": settings.get("active"), "pageSize": settings.get("pageSize", 1024),
        }
        split = _saved_split(settings.get("split"), paths)
        if split:
            payload["split"] = split
        temp = None
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with NamedTemporaryFile("w", dir=self.path.parent, delete=False, encoding="utf-8") as file:
                temp = Path(file.name)
                json.dump(payload, file, ensure_ascii=False, indent=1)
            temp.replace(self.path)
            return True
        except (OSError, ValueError, TypeError):
            logger.exception("Could not save session %s", self.path)
            if temp is not None:
                temp.unlink(missing_ok=True)
            return False
