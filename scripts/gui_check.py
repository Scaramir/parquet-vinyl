"""Automated end-to-end check: launch the real app, drive the UI via JS.

Opens a real window on the desktop; after the checks complete it is closed
automatically.  Useful for verifying the full stack (Polars backend → bridge
→ virtualised grid) without manual interaction.

Usage:
    micromamba run -n pv python scripts/gui_check.py [file.parquet]
"""

from __future__ import annotations

import json
import logging
import sys
import threading
import time
from pathlib import Path

from pv import APP_NAME

from _split_check import check_split

ROOT = Path(__file__).resolve().parent.parent


def evaluate(window, expr: str):
    raw = window.evaluate_js(expr)
    if isinstance(raw, str):
        try:
            return json.loads(raw)
        except json.JSONDecodeError:
            return raw
    return raw


def check(window, path, passed: threading.Event) -> None:
    try:
        if _check(window, path):
            passed.set()
    except Exception:
        logging.exception("GUI smoke test failed for %s", path)
    finally:
        try:
            window.destroy()
        except Exception:
            logging.exception("Could not close the GUI smoke-test window")


def _check(window, path) -> bool:
    results: dict = {"steps": [], "pass": True}

    def step(name, ok, detail=""):
        results["steps"].append({"name": name, "ok": bool(ok), "detail": str(detail)})
        if not ok:
            results["pass"] = False

    def wait_for(expr, timeout=20.0):
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                value = evaluate(window, expr)
            except Exception:  # noqa: BLE001 — window may be busy
                value = None
            if value:
                return value
            time.sleep(0.3)
        return None

    grid = "window.pv.state.tabs[0].grid"

    step("tab opened from CLI path", wait_for("window.pv && window.pv.state.tabs.length === 1"))
    step("row count arrived", wait_for(f"({grid}.rowCount ?? null)", timeout=30))
    step("first window loaded", wait_for(f"({grid}.windows.size > 0)"))
    step("first cell value correct", evaluate(window, f"{grid}.valueAt(0, 0)") == 0)

    # deep scroll → on-demand load
    evaluate(window, f"{grid}.viewport.scrollTop = 9000 * 26; {grid}.render();")
    step(
        "deep scroll loads on demand",
        wait_for(f"({grid}.valueAt(9000, 0) ?? null) === 9000"),
    )

    # sorting
    evaluate(window, f"{grid}.cycleSort('score', false);")
    time.sleep(1.5)
    mono = evaluate(
        window,
        f"""(() => {{
            const g = {grid};
            const pos = g.posInFetch[g.colIndex['score']];
            if (pos === undefined) return 'score-not-fetched';
            const win = g.windowFor(0);
            if (!win) return 'no-window';
            const scores = win.rows.map((r) => r[pos]);
            return scores.every((v, i) => i === 0 || scores[i - 1] <= v) ? 'ok' : 'unsorted';
        }})()""",
    )
    step("sort ascending", mono == "ok", mono)

    step("status bar populated", wait_for(
        "document.getElementById('status-left').textContent.includes('rows')"
    ))

    # 6b. filter pushdown: filtered count + values, then clear
    rc0 = evaluate(window, f"{grid}.rowCount")
    evaluate(window, f"""(() => {{
        const g = {grid};
        g.filters = [{{column: 'score', op: 'gt', value: '50'}}];
        g.applyFilters();
        return true;
    }})()""")
    filt = wait_for(f"""(() => {{
        const g = {grid};
        if (g.rowCount === null || g.rowCount >= {rc0}) return null;
        const pos = g.posInFetch[g.colIndex['score']];
        const win = g.windowFor(0);
        if (!win || !win.rows.length || pos === undefined) return null;
        return win.rows[0][pos] > 50 ? g.rowCount : null;
    }})()""")
    step("filter pushdown narrows view", bool(filt), f"rows {rc0} -> {filt}")
    evaluate(window, f"{grid}.clearFilters()")
    step("clear filter restores count", wait_for(f"{grid}.rowCount === {rc0}"))

    # 6c. per-column stats summary row (id column: min 0, max N-1)
    stats_ok = wait_for(
        f"(() => {{ const el = {grid}.statsEl.children[1]; "
        f"return el && /min/.test(el.textContent) && /9999/.test(el.textContent); }})()",
        timeout=20)
    step("column stats summary", bool(stats_ok))

    # 7. JS-side drop path (native OS drag & drop verified in the spike).
    # Drop a *different* file — openPath() de-duplicates by path.
    other = path.with_name("wide.parquet")
    if not other.is_file():
        other = path
    evaluate(window, f"window.pvDropFiles({json.dumps([str(other.resolve())])})")
    if other != path:
        step("drop path opens a tab", wait_for("window.pv.state.tabs.length === 2"))
    else:
        step("drop path de-duplicates", wait_for(
            "window.pv.state.tabs.length === 1"), "same file re-activates")

    wait_for("(!!window.pv.state.tabs[window.pv.state.tabs.length - 1].grid)")
    grid2 = "window.pv.state.tabs[window.pv.state.tabs.length - 1].grid"

    # 7b. column projection: wide file fetches only a window of columns
    step("projection limits fetch set", wait_for(
        f"(() => {{ const g = {grid2}; return !!g.fetchRange && "
        f"(g.fetchRange[1] - g.fetchRange[0] + 1) < g.colOrder.length && "
        f"Object.keys(g.posInFetch).length === g.fetchRange[1] - g.fetchRange[0] + 1; }})()"
    ))

    # 8. column reorder via synthetic drag
    before = evaluate(window, f"[...{grid2}.colOrder]")
    evaluate(window, f"""(() => {{
        const g = {grid2};
        const cell = g.header.querySelectorAll('.hcell')[0];
        const r = cell.getBoundingClientRect();
        cell.dispatchEvent(new MouseEvent('mousedown', {{bubbles: true, clientX: r.left + 20, clientY: r.top + 10}}));
        window.dispatchEvent(new MouseEvent('mousemove', {{bubbles: true, clientX: r.left + 420, clientY: r.top + 10}}));
        window.dispatchEvent(new MouseEvent('mouseup', {{bubbles: true, clientX: r.left + 420, clientY: r.top + 10}}));
        return true;
    }})()""")
    after = evaluate(window, f"[...{grid2}.colOrder]")
    step("column drag reorders", before != after, f"{before[:6]} -> {after[:6]}")

    # 9. column resize via synthetic drag at the right edge
    w_before = evaluate(window, f"{grid2}.colWidths[{grid2}.colOrder[0]]")
    evaluate(window, f"""(() => {{
        const g = {grid2};
        const cell = g.header.querySelectorAll('.hcell')[0];
        const r = cell.getBoundingClientRect();
        const x = r.right - 2;
        cell.dispatchEvent(new MouseEvent('mousedown', {{bubbles: true, clientX: x, clientY: r.top + 10}}));
        window.dispatchEvent(new MouseEvent('mousemove', {{bubbles: true, clientX: x + 60, clientY: r.top + 10}}));
        window.dispatchEvent(new MouseEvent('mouseup', {{bubbles: true, clientX: x + 60, clientY: r.top + 10}}));
        return true;
    }})()""")
    w_after = evaluate(window, f"{grid2}.colWidths[{grid2}.colOrder[0]]")
    step("column resize", w_after > w_before, f"{w_before} -> {w_after}")

    # 9a. live resize (mid-drag, before mouseup) keeps the stats row aligned
    evaluate(window, f"""(() => {{
        const g = {grid2};
        const cell = g.header.querySelectorAll('.hcell')[1];
        const grip = cell.querySelector('.grip');
        const r = cell.getBoundingClientRect();
        grip.dispatchEvent(new MouseEvent('mousedown', {{bubbles: true, clientX: r.right - 2, clientY: r.top + 10}}));
        window.dispatchEvent(new MouseEvent('mousemove', {{bubbles: true, clientX: r.right + 40, clientY: r.top + 10}}));
        return true;
    }})()""")
    time.sleep(0.2)
    aligned = evaluate(window, f"""(() => {{
        const g = {grid2};
        const h = g.header.querySelectorAll('.hcell')[1];
        const s = g.statsEl.children[2];
        return !!h && !!s && Math.abs(h.offsetWidth - s.offsetWidth) < 1.5;
    }})()""")
    step("live resize keeps stats aligned", bool(aligned))
    evaluate(window, "window.dispatchEvent(new MouseEvent('mouseup', {bubbles: true}))")
    time.sleep(0.3)

    # 9b. horizontal scroll widens/shifts the fetch set (projection prefetch)
    range_before = evaluate(window, f"[{grid2}.fetchRange]")
    evaluate(window, f"{grid2}.viewport.scrollLeft = 40000;")
    time.sleep(1.2)
    range_after = evaluate(window, f"[{grid2}.fetchRange]")
    data_ok = wait_for(
        f"(() => {{ const g = {grid2}; const d = g.colOrder[g.fetchRange[0]]; "
        f"return g.valueAt(g.windowStart, d) !== undefined; }})()",
        timeout=15,
    )
    step("horizontal scroll shifts fetch set",
         range_after and range_before and range_after[0] > range_before[0],
         f"{range_before} -> {range_after}")
    step("scrolled columns load on demand", bool(data_ok))
    step("rolling buffer keeps old range", wait_for(
        f"{grid2}.windows.size >= 2"), "old-range windows stay cached")
    evaluate(window, f"{grid2}.viewport.scrollLeft = 0;")

    # 10. go to row
    wait_for(f"({grid2}.rowCount !== null)")
    rc = evaluate(window, f"{grid2}.rowCount") or 10_000
    # mid-file row: a row near EOF can never sit at the viewport top (browser clamps)
    row = max(1, min(4000, rc // 2 - 1))
    evaluate(window, "document.dispatchEvent(new KeyboardEvent('keydown', {key: 'g', ctrlKey: true, bubbles: true}))")
    time.sleep(0.3)
    evaluate(window, f"const i = document.getElementById('modal-input'); "
                     f"i.value = '{row}'; "
                     "i.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true}));")
    # goToRow centers the row in the viewport
    step("goto row scrolls", wait_for(
        f"Math.abs({grid2}.viewport.scrollTop - ({row} * 26 - {grid2}.viewport.clientHeight / 2)) < 30"),
        f"row {row}")

    # 11. page size switch
    evaluate(window, "const s = document.getElementById('page-size'); "
                     "s.value = '256'; s.dispatchEvent(new Event('change', {bubbles: true}));")
    step("page size switch", wait_for(f"({grid2}.pageSize === 256)"))

    # 12. double-click grip auto-fits the column to loaded data
    ci = evaluate(window, f"{grid2}.colOrder[0]")
    w_before = evaluate(window, f"{grid2}.colWidths[{ci}]")
    evaluate(window, f"""(() => {{
        const g = {grid2};
        const grip = g.header.querySelectorAll('.hcell')[0].querySelector('.grip');
        grip.dispatchEvent(new MouseEvent('dblclick', {{bubbles: true}}));
        return true;
    }})()""")
    w_after = evaluate(window, f"{grid2}.colWidths[{ci}]")
    step("dblclick auto-fit", w_after != w_before and w_after < 160,
         f"{w_before} -> {w_after}")

    if other != path:
        check_split(lambda js: evaluate(window, js), wait_for, step)

    # 13. reset view restores order, widths, sorting and scroll
    evaluate(window, "document.getElementById('btn-reset').click()")
    time.sleep(0.5)
    step("reset view: order", evaluate(window,
        f"JSON.stringify({grid2}.colOrder) === JSON.stringify({grid2}.columns.map((_, i) => i))"))
    step("reset view: widths", evaluate(window,
        f"{grid2}.colWidths.every((w) => w === 160)"))
    step("reset view: sort cleared", evaluate(window, f"{grid2}.sortSpecs.length === 0"))
    step("reset view: scroll reset", evaluate(window, f"{grid2}.viewport.scrollTop === 0"))

    step("reset view exits split", evaluate(window,
        "state.split === null && document.querySelectorAll('.pane.active').length === 1"))
    print("GUI CHECK:", json.dumps(results, indent=2), flush=True)
    return results["pass"]


def main() -> int:
    default = ROOT / "demo_data" / "small.parquet"
    path = Path(sys.argv[1]) if len(sys.argv) > 1 else default
    if not path.is_file():
        print(f"file not found: {path} (run scripts/make_sample_data.py first)")
        return 1

    import webview

    from pv.app import STATIC_DIR, Backend

    backend = Backend([str(path.resolve())], restore=False)
    window = webview.create_window(
        APP_NAME,
        url=str(STATIC_DIR / "index.html"),
        js_api=backend,
        width=1100,
        height=700,
        easy_drag=False,
        text_select=True,
        background_color="#16161e",
    )
    backend.attach_window(window)
    passed = threading.Event()
    window.events.loaded += lambda: threading.Thread(
        target=check, args=(window, path, passed), daemon=True
    ).start()
    webview.start()
    return 0 if passed.is_set() else 1


if __name__ == "__main__":
    sys.exit(main())