"""End-to-end probe for session persistence.

Writes a session file containing one *missing* path and one existing file,
launches the app with restore enabled, and verifies:

1. both tabs reopen (missing one as a placeholder),
2. activating the missing tab notifies via toast,
3. Retry fails while the file is gone (tab stays),
4. after the file reappears, Retry revives the tab in place,
5. closing a tab updates the persisted session file.

Captures .shots/10_missing_tab.png and .shots/11_revived.png.

Usage: micromamba run -n pv python scripts/probe_session.py
"""

from __future__ import annotations

import json
import os
import shutil
import sys
import threading
import time
from pathlib import Path

from pv import APP_NAME

ROOT = Path(__file__).resolve().parent.parent
SHOTS = ROOT / ".shots"
SESSION_FILE = ROOT / "demo_data" / "_probe_session.json"
MISSING = ROOT / "demo_data" / "_probe_missing.parquet"

sys.path.insert(0, str(Path(__file__).resolve().parent))
from _capture import capture_window  # noqa: E402

ok = True


def step(name: str, cond, detail: str = "") -> None:
    global ok
    ok = ok and bool(cond)
    print(f"  {'ok  ' if cond else 'FAIL'} {name} {detail}")


def evaluate(window, expr: str):
    raw = window.evaluate_js(expr)
    if isinstance(raw, str):
        try:
            return json.loads(raw)
        except json.JSONDecodeError:
            return raw
    return raw


def wait_for(window, expr: str, timeout: float = 25.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            value = evaluate(window, expr)
            if value:
                return value
        except Exception:  # noqa: BLE001
            pass
        time.sleep(0.3)
    return None


def run(window) -> None:
    try:
        _run(window)
    finally:
        window.destroy()


def _run(window) -> None:
    small = ROOT / "demo_data" / "small.parquet"
    assert not MISSING.exists(), "probe missing-file must not exist yet"

    if not wait_for(window, "window.pv && window.pv.state.tabs.length === 2"):
        step("session tabs restored", False, "tabs never reached 2")
        return
    step("session tabs restored", True)

    missing_tab = wait_for(window,
        "window.pv.state.tabs.find((t) => t.missing)?.id || null")
    step("missing file became a placeholder tab", bool(missing_tab))

    evaluate(window, f"window.pv.activateTab('{missing_tab}')")
    time.sleep(0.5)
    toast = evaluate(window,
        "[...document.querySelectorAll('#toasts .toast')].map((n) => n.textContent).join(' | ')")
    step("activating missing tab notifies", "not available" in (toast or ""), toast)
    capture_window(SHOTS / "10_missing_tab.png")

    # retry while the file is still gone
    evaluate(window, "document.querySelector('.pane.active [data-act=\"retry\"]').click()")
    time.sleep(0.8)
    step("retry while missing keeps tab",
         evaluate(window, f"!!window.pv.state.tabs.find((t) => t.id === '{missing_tab}' && t.missing)"))

    # bring the file back, then retry revives the tab in place
    shutil.copyfile(small, MISSING)
    evaluate(window, "document.querySelector('.pane.active [data-act=\"retry\"]').click()")
    wait_for(window, f"(window.pv.state.tabs.find((t) => t.id === '{missing_tab}')?.grid?.rowCount ?? null)")
    step("retry revives tab in place",
         not evaluate(window, f"window.pv.state.tabs.find((t) => t.id === '{missing_tab}')?.missing"))
    time.sleep(0.5)
    capture_window(SHOTS / "11_revived.png")

    # closing a tab updates the persisted session
    evaluate(window, f"window.pv.closeTab('{missing_tab}')")
    time.sleep(0.5)
    saved = json.loads(SESSION_FILE.read_text(encoding="utf-8"))["paths"]
    step("closed tab removed from session", str(MISSING) not in saved, str(saved))
    step("other tab still in session", str(small) in saved)


def main() -> int:
    os.environ["PV_SESSION_FILE"] = str(SESSION_FILE)  # before pv imports
    SESSION_FILE.write_text(json.dumps({"paths": [str(MISSING), str((ROOT / "demo_data" / "small.parquet").resolve())]}), encoding="utf-8")

    import webview

    from pv.app import STATIC_DIR, Backend

    backend = Backend()  # restore enabled (default)
    window = webview.create_window(
        APP_NAME,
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

    MISSING.unlink(missing_ok=True)
    SESSION_FILE.unlink(missing_ok=True)
    print("SESSION PROBE:", "PASS" if ok else "FAIL")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())