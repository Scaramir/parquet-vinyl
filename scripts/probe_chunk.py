"""Check automatic scroll window shifts and memory on the 3M-row fixture."""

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

if sys.platform != "win32":
    sys.exit("probe_chunk.py memory probe is Windows-only (psapi); rest is portable")

ROOT = Path(__file__).resolve().parent.parent


class PMC(ctypes.Structure):
    _fields_ = [
        ("cb", wintypes.DWORD),
        ("PageFaultCount", wintypes.DWORD),
        ("PeakWorkingSetSize", ctypes.c_size_t),
        ("WorkingSetSize", ctypes.c_size_t),
        ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
        ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
        ("PagefileUsage", ctypes.c_size_t),
        ("PeakPagefileUsage", ctypes.c_size_t),
    ]


def rss_mb() -> float:
    pmc = PMC()
    pmc.cb = ctypes.sizeof(PMC)
    kernel32 = ctypes.windll.kernel32
    kernel32.GetCurrentProcess.restype = wintypes.HANDLE
    psapi = ctypes.windll.psapi
    psapi.GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD]
    psapi.GetProcessMemoryInfo.restype = wintypes.BOOL
    ok = psapi.GetProcessMemoryInfo(kernel32.GetCurrentProcess(), ctypes.byref(pmc), pmc.cb)
    if not ok:
        return -1.0
    return pmc.WorkingSetSize / 1e6


def evaluate(window, expr: str):
    raw = window.evaluate_js(expr)
    if isinstance(raw, str):
        try:
            return json.loads(raw)
        except json.JSONDecodeError:
            return raw
    return raw


def wait_for(window, expr, timeout=30.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            if evaluate(window, expr):
                return True
        except Exception:  # noqa: BLE001
            pass
        time.sleep(0.3)
    return False


GRID = "window.pv.state.tabs[0].grid"


def run(window) -> None:
    ok = True

    def step(name, cond, detail=""):
        nonlocal ok
        ok = ok and bool(cond)
        print(f"  {'ok  ' if cond else 'FAIL'} {name} {detail}")

    if not wait_for(window, f"({GRID}.rowCount ?? null)"):
        print("  FAIL row count never arrived")
        window.destroy()
        return
    print(f"  row_count={evaluate(window, f'{GRID}.rowCount'):,}")
    print(f"  rss baseline: {rss_mb():.0f} MB")

    # scroll to the bottom of the first 1M-row window
    evaluate(window, f"{GRID}.viewport.scrollTop = {GRID}.windowRowCount() * 26 - {GRID}.viewport.clientHeight;")
    time.sleep(1.5)
    first = evaluate(window, f"{GRID}._viewportAbsRange()[0]")
    step("bottom of window 0 reached", first > 999_000, f"top row about {first:,}")
    step("window advanced automatically", evaluate(window, f"{GRID}.windowStart > 0"))
    evaluate(window, f"{GRID}.viewport.scrollTop += 50 * 26")
    step("scroll across first boundary", wait_for(window,
         f"{GRID}.valueAt({first + 50}, 0) === {first + 50} && {GRID}._viewportAbsRange()[0] === {first + 50}"))
    evaluate(window, f"{GRID}.viewport.scrollTop = 0")
    step("reverse shift", wait_for(window, f"{GRID}.windowStart === 0"))

    # churn ~30 windows and check memory stays flat
    for i in range(30):
        evaluate(window, f"{GRID}.viewport.scrollTop = {i} * 90 * 26; {GRID}.render();")
        time.sleep(0.15)
    time.sleep(1.0)
    rss_after = rss_mb()
    step("memory bounded after window churn", rss_after < 400, f"rss now {rss_after:.0f} MB")
    step("cache eviction works", evaluate(window, f"{GRID}.windows.size <= 8"),
         f"windows={evaluate(window, f'{GRID}.windows.size')}")

    evaluate(window, f"{GRID}.goToRow(2999999)")
    step("last row", wait_for(window, f"{GRID}.valueAt(2999999, 0) === 2999999"))
    evaluate(window, f"{GRID}.viewport.scrollTop = 0")
    step("reverse from final window", wait_for(window,
         f"{GRID}.windowStart < 2000000 && {GRID}._viewportAbsRange()[0] === 2000000"))
    evaluate(window, f"{GRID}.viewport.scrollTop -= 26")
    step("row before boundary", wait_for(window,
         f"{GRID}._viewportAbsRange()[0] === 1999999 && {GRID}.valueAt(1999999, 0) === 1999999"))

    print("CHUNK PROBE:", "PASS" if ok else "FAIL")
    window.destroy()


def main() -> int:
    from pv.app import STATIC_DIR, Backend

    big = ROOT / "demo_data" / "big.parquet"
    if not big.is_file():
        print("run scripts/make_sample_data.py first")
        return 1
    backend = Backend([str(big.resolve())], restore=False)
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
    window.events.loaded += lambda: threading.Thread(
        target=run, args=(window,), daemon=True
    ).start()
    webview.start()
    return 0


if __name__ == "__main__":
    sys.exit(main())