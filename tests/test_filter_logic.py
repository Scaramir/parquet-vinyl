"""Boolean filter truth tables and integration with downstream operations."""

from itertools import product

import polars as pl
import pytest

from pv.engine import ParquetSource


@pytest.fixture
def source(tmp_path):
    path = tmp_path / "bits.pq"
    frame = pl.DataFrame(list(product([False, True], repeat=3)), schema=["a", "b", "c"], orient="row")
    frame.with_row_index("id").write_parquet(path)
    return ParquetSource(path)


def condition(name, negate=False):
    return {"column": name, "op": "eq", "value": "true", "negate": negate}


@pytest.mark.parametrize(("logic", "expected"), [
    ("and", [7]),
    ("or", [1, 2, 3, 4, 5, 6, 7]),
    ("xor", [1, 2, 4, 7]),
    ("one", [1, 2, 4]),
    ("nand", [0, 1, 2, 3, 4, 5, 6]),
    ("nor", [0]),
    ("xnor", [0, 3, 5, 6]),
])
def test_three_inputs(source, logic, expected):
    group = {"logic": logic, "rules": [condition(c) for c in "abc"]}
    assert source.set_filters([group]) == len(expected)
    assert source.fetch_window(0, 8, columns=["id"]) == [[i] for i in expected]
    group["negate"] = True
    assert source.set_filters([group]) == 8 - len(expected)


def test_negated_nested_xor_follows_search_stats_export(source, tmp_path):
    rules = [condition("a", negate=True), {
        "logic": "xor", "negate": True, "rules": [condition("b"), condition("c")],
    }]
    assert source.set_filters([{"logic": "and", "rules": rules}]) == 2
    assert source.find("3", 0, column="id") == 1
    assert source.count_matches("true", "b") == 1
    assert source.column_stats("id")["mean"] == 1.5
    output = tmp_path / "result.pq"
    source.export(output)
    assert pl.read_parquet(output)["id"].to_list() == [0, 3]


def test_unary_not_and_invalid_groups(source):
    assert source.set_filters([{"logic": "not", "rules": [condition("a")]}]) == 4
    for logic in ("not", "bogus"):
        with pytest.raises(ValueError):
            source.set_filters([{"logic": logic, "rules": [condition("a"), condition("b")]}])
        assert source.row_count == 4


def test_unknown_stays_unknown_under_negation_and_xor(tmp_path):
    path = tmp_path / "nulls.pq"
    pl.DataFrame({"a": [True, False, None], "b": [True, True, True]}).write_parquet(path)
    source = ParquetSource(path)
    assert source.set_filters([condition("a", negate=True)]) == 1
    for logic in ("xor", "one"):
        group = {"logic": logic, "rules": [condition("a"), condition("b")]}
        assert source.set_filters([group]) == 1
        assert source.fetch_window(0, 3) == [[False, True]]
    assert source.set_filters([{"column": "a", "op": "isnull", "negate": True}]) == 2
