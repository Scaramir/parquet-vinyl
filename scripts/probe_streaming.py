"""Exercise a 2 GiB decoded Parquet file with a sub-GiB working set.

Run python scripts/probe_streaming.py. Only highly compressible data is written.
"""

import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from pv.cpu import limit_process

if len(sys.argv) == 3 and sys.argv[1] == "--worker":
    limit_process()

import polars as pl
from pv.engine import ParquetSource

ROWS = 131_072
COPIES = 256
MIB = 1024**2


def peak_mib() -> float:
    if sys.platform == "win32":
        import ctypes as ct
        class PMC(ct.Structure):
            _fields_ = [("cb", ct.c_uint32), ("faults", ct.c_uint32),
                        ("PeakWorkingSetSize", ct.c_size_t), ("rest", ct.c_size_t * 7)]

        counters = PMC()
        size = ct.sizeof(counters)
        if not ct.windll.psapi.GetProcessMemoryInfo(ct.c_void_p(-1), ct.byref(counters), size):
            raise ct.WinError()
        return counters.PeakWorkingSetSize / MIB
    import resource

    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / (
        MIB if sys.platform == "darwin" else 1024
    )


def probe_folder(root: Path) -> None:
    """Hard links present 1 GiB of files while occupying only one 16 MiB shard."""
    folder = root / "parts"
    folder.mkdir()
    shard = folder / "00.pq"
    rows = 2**21
    pl.DataFrame({"n": pl.arange(0, rows, eager=True)}).write_parquet(
        shard, compression="uncompressed", row_group_size=ROWS
    )
    for index in range(1, 64):
        (folder / f"{index:02}.pq").hardlink_to(shard)
    source = ParquetSource(folder)
    assert source.row_count == 64 * rows
    assert source.file_size > 896 * MIB
    assert source.fetch_window(source.row_count - 1, 1) == [[rows - 1]]
    assert source.column_stats("n")["mean"] == (rows - 1) / 2
    print(f"Folder {source.file_size / MIB:.1f} MiB, physical shard {shard.stat().st_size / MIB:.1f} MiB")


def probe(root: Path) -> None:
    seed, data = root / "seed.pq", root / "stream.pq"
    pl.DataFrame({"n": pl.arange(0, ROWS, eager=True) % 1024}).write_parquet(seed)
    print("Writing repeated, compressed row groups...", flush=True)
    pl.scan_parquet([seed] * COPIES).select(
        [(pl.col("n") + i).alias(f"c{i}") for i in range(8)]
    ).sink_parquet(data, row_group_size=ROWS, engine="streaming")
    src = ParquetSource(data)
    assert src.row_count == ROWS * COPIES
    assert src.fetch_window(src.row_count - 1, 1)[0] == list(range(1023, 1031))
    print("Scanning all eight columns and filtering...", flush=True)
    assert src.summaries(src.columns)["c7"]["mean"] == 518.5
    preview = src.grid_stats(["c0", "c7"], preview=True)
    assert sum(preview["c0"]["bins"]) == 8192
    full = src.grid_stats(["c7"])["c7"]
    assert sum(full["bins"]) == src.row_count
    assert full["median_estimated"] and 500 < full["median"] < 535
    profile = src.distribution("c7", full=True)
    assert profile["finite"] == ROWS * COPIES and len(profile["curve"]) == 129
    assert src.find("absent", 0, column="c0") is None
    assert src.count_matches("1023", "c0") == ROWS * COPIES // 1024
    count = src.set_filters([{"column": "c0", "op": "eq", "value": "1023"}])
    assert count == ROWS * COPIES // 1024
    assert src.fetch_window(count - 1, 1, columns=["c7"]) == [[1030]]
    src.export(root / "out.pq")
    assert ParquetSource(root / "out.pq").row_count == count
    probe_folder(root)
    peak = peak_mib()
    print(f"Decoded {ROWS * COPIES * 64 / MIB:.0f} MiB, disk {src.file_size / MIB:.2f} MiB, peak RSS {peak:.1f} MiB")
    assert peak < 1024


if __name__ == "__main__":
    if len(sys.argv) == 1:
        # Keep cleanup outside the constrained worker, even on a native abort.
        with TemporaryDirectory() as directory:
            subprocess.run([sys.executable, __file__, "--worker", directory], check=True)
    elif len(sys.argv) == 3 and sys.argv[1] == "--worker":
        if sys.platform == "win32":
            from _memory_limit import constrain_memory

            constrain_memory(896)
        probe(Path(sys.argv[2]))
