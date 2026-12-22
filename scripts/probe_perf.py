"""Measure scroll frame cadence and render cost (stutter diagnosis).

Scrolls the grid programmatically inside a rAF loop (so the real scroll ->
render pipeline runs) and reports median / p95 / max frame deltas, plus the
average cost of grid.render() in isolation.

Usage: micromamba run -n pv python scripts/probe_perf.py
"""

from __future__ import annotations

import sys
import time
from pathlib import Path

from pv import APP_NAME

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import webview  # noqa: E402
from _capture import bring_to_front, find_hwnd  # noqa: E402
from pv.app import STATIC_DIR, Backend  # noqa: E402

WHICH = sys.argv[1] if len(sys.argv) > 1 else "small"
AXIS = sys.argv[2] if len(sys.argv) > 2 else "v"
path = ROOT / "demo_data" / ("wide.parquet" if WHICH == "wide" else "small.parquet")
backend = Backend([str(path)], restore=False)
window = webview.create_window(
    APP_NAME, url=str(STATIC_DIR / "index.html"), js_api=backend,
    width=1280, height=800, easy_drag=False, text_select=True,
    background_color="#16161e",
)
backend.attach_window(window)


def evaluate(js: str):
    raw = window.evaluate_js(js)
    if isinstance(raw, str):
        import json
        try:
            return json.loads(raw)
        except ValueError:
            return raw
    return raw


def wait_loaded() -> bool:
    deadline = time.time() + 30
    while time.time() < deadline:
        try:
            if evaluate("window.pv && window.pv.state.tabs[0]?.grid?.rowCount !== null"):
                return True
        except Exception:  # noqa: BLE001
            pass
        time.sleep(0.3)
    return False


def main() -> int:
    window.events.loaded += lambda: threading_start()
    webview.start()
    return 0


def threading_start() -> None:
    import threading
    threading.Thread(target=run, daemon=True).start()


def run() -> None:
    try:
        if not wait_loaded():
            print("never loaded")
            return
        time.sleep(1.0)
        hwnd = find_hwnd()
        if hwnd:
            bring_to_front(hwnd)
        # isolated render cost
        render_ms = evaluate(
            "(() => { const g = window.pv.state.tabs[0].grid;"
            " const t0 = performance.now();"
            " for (let i = 0; i < 40; i++) g.render();"
            " return (performance.now() - t0) / 40; })()")
        # real scroll cadence: 1.4 rows (or 60px sideways) per frame
        evaluate(f"""(() => {{
            const g = window.pv.state.tabs[0].grid;
            window.__perf = null;
            const ts = [];
            let i = 0;
            function step(t) {{
                ts.push(t);
                if ("{AXIS}" === "h") g.viewport.scrollLeft += 60;
                else g.viewport.scrollTop += 37;
                i += 1;
                if (i < 400) requestAnimationFrame(step);
                else {{
                    const d = [];
                    for (let k = 1; k < ts.length; k++) d.push(ts[k] - ts[k - 1]);
                    d.sort((a, b) => a - b);
                    window.__perf = {{
                        med: d[d.length >> 1],
                        p95: d[Math.floor(d.length * 0.95)],
                        max: d[d.length - 1],
                        spikes: d.filter((x) => x > d[d.length >> 1] + 8).length,
                        n: d.length,
                    }};
                }}
            }}
            requestAnimationFrame(step);
            return true;
        }})()""")
        perf = None
        deadline = time.time() + 30
        while time.time() < deadline and not perf:
            try:
                perf = evaluate("window.__perf")
            except Exception:  # noqa: BLE001
                pass
            time.sleep(0.2)
        print(f"file={path.name} axis={AXIS}  render() avg: {render_ms:.2f} ms")
        if perf:
            print(f"frame deltas:  med {perf['med']:.1f} ms  "
                  f"p95 {perf['p95']:.1f} ms  max {perf['max']:.1f} ms  "
                  f"spikes>{perf['med']:.0f}+8ms: {perf['spikes']}  (n={perf['n']})")
        else:
            print("no perf result")
    finally:
        window.destroy()


if __name__ == "__main__":
    sys.exit(main())