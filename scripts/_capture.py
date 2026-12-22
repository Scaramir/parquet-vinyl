"""Window capture helpers for dev scripts (Windows-only).

Brings the pv window to the front (AttachThreadInput trick to bypass the
foreground lock) and grabs its screen region with PIL.
"""

from __future__ import annotations

import ctypes
import time
from ctypes import wintypes

from pv import APP_NAME

TITLE = APP_NAME

user32 = ctypes.windll.user32
kernel32 = ctypes.windll.kernel32


def find_hwnd(title: str = TITLE):
    found = None
    proc = ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)

    def callback(hwnd, _):
        nonlocal found
        length = user32.GetWindowTextLengthW(hwnd)
        if length:
            buf = ctypes.create_unicode_buffer(length + 1)
            user32.GetWindowTextW(hwnd, buf, length + 1)
            if buf.value.startswith(title):
                found = hwnd
                return False
        return True

    user32.EnumWindows(proc(callback), 0)
    return found


def bring_to_front(hwnd) -> None:
    fg = user32.GetForegroundWindow()
    fg_tid = user32.GetWindowThreadProcessId(fg, None)
    cur_tid = kernel32.GetCurrentThreadId()
    user32.AttachThreadInput(cur_tid, fg_tid, True)
    user32.SetForegroundWindow(hwnd)
    user32.BringWindowToTop(hwnd)
    user32.AttachThreadInput(cur_tid, fg_tid, False)
    time.sleep(0.5)


def window_rect(hwnd):
    """DWM extended frame bounds (excludes the invisible resize border)."""
    rect = wintypes.RECT()
    try:
        ole = ctypes.windll.dwmapi.DwmGetWindowAttribute
        ole.argtypes = [wintypes.HWND, ctypes.c_uint, ctypes.c_void_p, wintypes.DWORD]
        ole.restype = ctypes.c_long
        if ole(hwnd, 9, ctypes.byref(rect), ctypes.sizeof(rect)) == 0:
            return rect
    except Exception:  # noqa: BLE001
        pass
    user32.GetWindowRect(hwnd, ctypes.byref(rect))
    return rect


def capture_window(path, title: str = TITLE):
    hwnd = find_hwnd(title)
    if not hwnd:
        return None
    bring_to_front(hwnd)
    rect = window_rect(hwnd)
    from PIL import ImageGrab

    # Grab the whole virtual desktop (the window may sit on a secondary
    # monitor, which a primary-screen-only grab would miss entirely).
    # The virtual desktop origin is not (0,0) on multi-monitor setups,
    # so offsets from GetWindowRect must be rebased onto it.
    full = ImageGrab.grab(all_screens=True)
    vx = user32.GetSystemMetrics(76)   # SM_XVIRTUALSCREEN
    vy = user32.GetSystemMetrics(77)   # SM_YVIRTUALSCREEN
    img = full.crop((rect.left - vx, rect.top - vy, rect.right - vx, rect.bottom - vy))
    path.parent.mkdir(parents=True, exist_ok=True)
    img.save(path)
    return img