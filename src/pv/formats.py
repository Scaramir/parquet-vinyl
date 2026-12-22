"""Input discovery without importing Polars before CLI thread configuration."""

import csv
from pathlib import Path

PARQUET = {".parquet", ".pq"}
DELIMITERS = {".csv": ",", ".tsv": "\t", ".tab": "\t", ".psv": "|"}
SUPPORTED = PARQUET.union(DELIMITERS)


def separator(path: Path) -> str | None:
    """Detect common CSV variants from a bounded, quote-aware header sample."""
    suffix = path.suffix.lower()
    if suffix != ".csv":
        return DELIMITERS.get(suffix)
    with path.open(encoding="utf-8-sig", newline="") as stream:
        header = stream.readline(32768)

    def field_count(sep: str) -> int:
        return len(next(csv.reader([header], delimiter=sep), []))

    return max((",", ";", "\t", "|"), key=field_count)


def discover(path: Path) -> tuple[list[Path], str | None]:
    """Prefer Parquet shards so nearby CSV exports cannot duplicate rows."""
    if not path.is_dir():
        return [path], separator(path)
    files = sorted(p for p in path.iterdir() if p.suffix.lower() in SUPPORTED and p.is_file())
    parquet = [p for p in files if p.suffix.lower() in PARQUET]
    if parquet:
        return parquet, None
    if not files:
        raise ValueError(f"No supported data files in {path}")
    sep = separator(files[0])
    if any(separator(p) != sep for p in files[1:]):
        raise ValueError("Mixed delimiters in folder. Open the files individually.")
    return files, sep
