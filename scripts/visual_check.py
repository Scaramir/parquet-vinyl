"""Visual iteration helper: launch the app, exercise the UI, capture screenshots.

The window must stay visible and unobscured while this runs.

Usage:
    micromamba run -n pv python scripts/visual_check.py
"""

from __future__ import annotations

import ctypes
import json
import sys
import threading
import time
from ctypes import wintypes
from pathlib import Path

from pv import APP_NAME

import webview

ROOT = Path(__file__).resolve().parent.parent
SHOTS = ROOT / ".shots"
TITLE = APP_NAME


# ------------------------------------------------------------- capture
if sys.platform != "win32":
    sys.exit("visual_check.py capture mode is Windows-only (see scripts/gui_check.py)")
sys.path.insert(0, str(Path(__file__).resolve().parent))
from _capture import capture_window, find_hwnd  # noqa: E402


def capture(name: str) -> None:
    img = capture_window(SHOTS / f"{name}.png", TITLE)
    if img is None:
        print(f"  !! window not found for capture '{name}'")
    else:
        print(f"  captured {name}.png ({img.width}x{img.height})")


# ------------------------------------------------------------- helpers
def evaluate(window, expr: str):
    raw = window.evaluate_js(expr)
    if isinstance(raw, str):
        try:
            return json.loads(raw)
        except json.JSONDecodeError:
            return raw
    return raw


def wait_for(window, expr: str, timeout: float = 30.0) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            if evaluate(window, expr):
                return True
        except Exception:  # noqa: BLE001
            pass
        time.sleep(0.3)
    print(f"  !! timeout waiting for: {expr}")
    return False


def dump(window, label: str) -> None:
    d = evaluate(window, """(() => {
        const t = window.pv.state.tabs.find((x) => x.id === window.pv.state.active);
        const g = t && t.grid;
        if (!g) return null;
        return { scrollTop: g.viewport.scrollTop, windowStart: g.windowStart,
                 range: g._viewportAbsRange(), wins: [...g.windows.keys()].sort((a, b) => a - b),
                 rowCount: g.rowCount, sort: g.sortSpecs };
    })()""")
    print(f"  [{label}] {json.dumps(d)}")


def run(window) -> None:
    print("visual check: waiting for load…")
    if not wait_for(window, "window.pv && window.pv.state.tabs.length === 2"):
        return
    if not wait_for(window, "window.pv.state.tabs.every((t) => t.grid.rowCount !== null)"):
        return
    evaluate(window, "window.pv.activateTab(window.pv.state.tabs[0].id)")
    time.sleep(1.0)
    dump(window, "01")
    capture("01_two_tabs")

    print("  scrolling deep…")
    evaluate(window,
        "const g = window.pv.state.tabs[0].grid; g.viewport.scrollTop = 5000 * 26; g.render();")
    time.sleep(1.5)
    dump(window, "02")
    capture("02_scrolled")

    print("  sorting…")
    evaluate(window, "window.pv.state.tabs[0].grid.cycleSort('score')")
    time.sleep(1.5)
    dump(window, "03")
    capture("03_sorted")

    print("  switching to wide tab…")
    evaluate(window, "window.pv.activateTab(window.pv.state.tabs[1].id)")
    time.sleep(2.0)
    dump(window, "04")
    capture("04_wide_tab")

    print("  closing tabs (welcome state)…")
    evaluate(window, "window.pv.closeTab(window.pv.state.tabs[0].id)")
    evaluate(window, "window.pv.closeTab(window.pv.state.tabs[0].id)")
    time.sleep(0.5)
    capture("05_welcome")

    window.destroy()


def main() -> int:
    small = ROOT / "demo_data" / "small.parquet"
    wide = ROOT / "demo_data" / "wide.parquet"
    if not small.is_file() or not wide.is_file():
        print("run scripts/make_sample_data.py first")
        return 1

    from pv.app import STATIC_DIR, Backend

    backend = Backend([str(small.resolve()), str(wide.resolve())], restore=False)

    window = webview.create_window(
        TITLE,
        url=str(STATIC_DIR / "index.html"),
        js_api=backend,
        width=1280,
        height=800,
        easy_drag=False,
        text_select=True,
        background_color="#16161e",
    )
    backend.attach_window(window)
    window.events.loaded += lambda: threading.Thread(
        target=run, args=(window,), daemon=True
    ).start()
    webview.start()
    return 0


if __name__ == "__main__":
    sys.exit(main())