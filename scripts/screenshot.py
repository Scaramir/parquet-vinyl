"""Capture the pv window to an image (Windows; brings the window to front).

Usage:
    micromamba run -n pv python scripts/screenshot.py [output.png]

Companion workflow for visual iteration:
    micromamba run -n pv python -m pv demo_data/small.parquet   # in one shell
    micromamba run -n pv python scripts/screenshot.py .shots/pv.png
"""

from __future__ import annotations

import sys
from pathlib import Path

if sys.platform != "win32":
    sys.exit("screenshot.py is Windows-only (screen capture via user32 + PIL)")

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(Path(__file__).resolve().parent))
from _capture import capture_window, find_hwnd, TITLE  # noqa: E402


def main() -> int:
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / ".shots" / "pv.png"
    if not find_hwnd(TITLE):
        print(f"window not found: {TITLE!r} (is the app running?)")
        return 1
    img = capture_window(out, TITLE)
    print(f"saved {out} ({img.width}x{img.height})")
    return 0


if __name__ == "__main__":
    sys.exit(main())