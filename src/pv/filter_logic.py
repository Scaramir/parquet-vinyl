"""Combine lazy predicates without materializing rows or replacing unknown values."""

from functools import reduce
from operator import xor

import polars as pl


def combine_rules(logic: str, rules: list[pl.Expr]) -> pl.Expr:
    """Combine one group's children, e.g. combine_rules("xor", [a, b, c]).

    XOR matches an odd number of true predicates. Use "one" for exactly one.
    Unknown comparisons stay unknown under NOT and XOR.
    """
    if not rules:
        raise ValueError("Add a condition to each group or remove the empty group")
    if logic == "not":
        if len(rules) != 1:
            raise ValueError("NOT takes one condition or one group")
        return ~rules[0]
    if logic in ("and", "nand"):
        result = pl.all_horizontal(rules)
    elif logic in ("or", "nor"):
        result = pl.any_horizontal(rules)
    elif logic in ("xor", "xnor"):
        result = reduce(xor, rules)
    elif logic == "one":
        return pl.sum_horizontal(
            [rule.cast(pl.UInt32) for rule in rules], ignore_nulls=False
        ) == 1
    else:
        raise ValueError(f"Unknown filter logic: {logic}")
    return ~result if logic in ("nand", "nor", "xnor") else result
