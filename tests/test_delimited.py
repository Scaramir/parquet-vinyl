"""Delimited input through the same lazy view and bridge as Parquet."""

import csv

import polars as pl
import pytest

from pv.app import Backend
from pv.engine import ParquetSource


@pytest.mark.parametrize("ext,sep", [
    ("csv", ","), ("CSV", ";"), ("tsv", "\t"), ("tab", "\t"), ("psv", "|"),
])
def test_delimited_view(tmp_path, ext, sep):
    path = tmp_path / f"[sample].{ext}"
    with path.open("w", encoding="utf-8-sig", newline="") as stream:
        csv.writer(stream, delimiter=sep).writerows([
            ["id", "label"], [1, "first"], [2, f"quoted{sep}value\nnext"], [3, ""],
        ])
    assert Backend().register_file("tab", str(path))["ok"]
    src = ParquetSource(path)
    assert src.row_count == 3
    assert src.fetch_window(1, 1) == [[2, f"quoted{sep}value\nnext"]]
    assert src.set_filters([{"column": "id", "op": "gt", "value": "1"}]) == 2
    assert src.find("next", 0) == 0
    assert src.grid_stats(["id"])["id"]["mean"] == 2.5
    output = tmp_path / "out.parquet"
    src.export(output)
    assert pl.read_parquet(output)["id"].to_list() == [2, 3]
    assert ParquetSource(tmp_path).files == [output]


def test_text_folder(tmp_path):
    for name in ("b", "a"):
        (tmp_path / f"{name}.csv").write_text(f"name,n\n{name},1\n")
    assert ParquetSource(tmp_path).fetch_window(0, 2) == [["a", 1], ["b", 1]]
    (tmp_path / "c.tsv").write_text("name\tn\nc\t1\n")
    with pytest.raises(ValueError, match="Mixed delimiters"):
        ParquetSource(tmp_path)
