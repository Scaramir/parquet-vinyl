"""Command-line entry point: ``pv [files...]``."""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

from .formats import SUPPORTED



def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="pv",
        description=(
            "Fast, memory-friendly tabular file previewer "
            "(Polars lazy streaming + pywebview)."
        ),
    )
    parser.add_argument("files", nargs="*", help="Parquet, CSV, TSV or PSV files or folders to open in tabs")
    parser.add_argument(
        "--threads",
        type=int,
        default=None,
        help="max Polars threads (at most half the available logical CPUs)",
    )
    parser.add_argument(
        "--no-restore",
        action="store_true",
        help="do not reopen tabs from the previous session",
    )
    parser.add_argument(
        "--version",
        action="version",
        version="pv (parquet-preview) — see README for details",
    )
    args = parser.parse_args(argv)

    from .cpu import limit_process

    limit_process()
    if args.threads is not None:
        for key in ("POLARS_MAX_THREADS", "POLARS_ASYNC_THREAD_COUNT"):
            os.environ[key] = str(max(1, min(args.threads, int(os.environ[key]))))

    paths: list[str] = []
    for raw in args.files:
        candidate = Path(raw)
        if candidate.is_dir() or (candidate.is_file() and candidate.suffix.lower() in SUPPORTED):
            paths.append(str(candidate.resolve()))
        else:
            print(f"pv: ignoring {raw} (expected a folder or Parquet, CSV, TSV or PSV file)", file=sys.stderr)

    from .app import ParquetPreviewApp

    ParquetPreviewApp(paths, restore=not args.no_restore).run()
    return 0