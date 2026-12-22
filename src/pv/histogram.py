"""Streaming reduction of a numeric column for density and violin charts."""

import math
from decimal import Decimal, localcontext

import polars as pl

BINS = 2048
MINI_BINS = 16
PREVIEW_ROWS = 8192


def _fraction(dtype, low, high, value=None) -> pl.Expr:
    """Subtract before conversion for tightly spaced large integers and decimals."""
    if value is None:
        value = pl.col("value")
    if isinstance(dtype, pl.Decimal):
        low = int(low.scaleb(dtype.scale))
        high = int(high.scaleb(dtype.scale))
        value = value.to_physical()
    if not dtype.is_float() and high - low <= 2**127 - 1 and low >= -(2**127) and high < 2**127:
        distance = value.cast(pl.Int128) - pl.lit(low, dtype=pl.Int128)
        return distance.cast(pl.Float64) / float(high - low)
    # Opposite-sign Float64 endpoints may overflow when subtracted.
    factor = 1.0 if math.isfinite(float(high) - float(low)) else 0.5
    start, end = float(low) * factor, float(high) * factor
    return (value.cast(pl.Float64) * factor - start) / (end - start)


def _quartiles(groups, total: int) -> list[Decimal]:
    """Estimate order statistics using the actual minimum and maximum of each bin."""
    def value_at(rank):
        for size, low, high in groups:
            if rank < size:
                return low if size == 1 else low + (high - low) * rank / (size - 1)
            rank -= size
        raise ValueError("Column changed while profiling. Reopen this tab.")

    values = []
    for step in range(5):
        i, remainder = divmod((total - 1) * step, 4)
        value = value_at(i)
        if remainder:
            value += (value_at(i + 1) - value) * remainder / 4
        values.append(value)
    return values


def full_histogram(frame: pl.LazyFrame, name: str, steps: int) -> dict:
    """Use two streaming passes and return at most steps + 1 weighted points."""
    view = frame.select(pl.col(name).alias("value"))
    dtype = view.collect_schema()["value"]
    value = pl.col("value")
    finite = value.is_finite() if dtype.is_float() else value.is_not_null()
    clean = pl.when(finite).then(value)
    rows, nulls, size, low, high = view.select(
        pl.len().alias("rows"), value.null_count().alias("missing"),
        clean.count().alias("size"), clean.min().alias("low"), clean.max().alias("high"),
    ).collect(engine="streaming").row(0)
    result = dict(rows=rows, sample=rows, nulls=nulls, nonfinite=rows-nulls-size, finite=size,
                  curve=[], labels=[], positions=[], estimated=False)
    if not size:
        return result
    if low == high:
        result["labels"] = [str(low)] * 5
        return result

    with localcontext() as ctx:
        ctx.prec = 60
        index = (_fraction(dtype, low, high) * BINS).clip(0, BINS - 1).cast(pl.UInt16)
        counts = (view.filter(finite).group_by(index.alias("bin"))
                  .agg(pl.len().alias("n"), value.min().alias("lo"), value.max().alias("hi"))
                  .collect(engine="streaming").sort("bin"))
        groups = [(n, Decimal(str(a)), Decimal(str(b))) for _, n, a, b in counts.iter_rows()]
        if sum(n for n, _, _ in groups) != size:
            raise ValueError("Column changed while profiling. Reopen this tab.")
        quartiles = _quartiles(groups, size)
        first, last = Decimal(str(low)), Decimal(str(high))
        positions = [float((v - first) / (last - first)) for v in quartiles]
        weights = [0] * (steps + 1)
        for n, a, b in groups:
            center = ((a + b) / 2 - first) / (last - first)
            weights[round(center * steps)] += n
        result.update(
            positions=positions, estimated=True, weights=weights,
            labels=[str(first), *(format(x, ".8g") if abs(x) < abs(last - first) * 1000
                                  else str(x) for x in quartiles[1:4]), str(last)],
        )
    return result

def add_mini_histograms(frame: pl.LazyFrame, schema, summaries: dict) -> None:
    """Add fixed-size frequency counts using the same endpoints as the stats row.

    Project all requested bin indices together so one streaming pass suffices
    for the entire visible batch, even when full statistics are requested.
    """
    indices, aggregates, names = [], [], []
    for name, stats in summaries.items():
        dtype = schema[name]
        low, high = stats["min"], stats["max"]
        if not dtype.is_numeric() or low is None or high is None:
            continue
        value = pl.col(name)
        if dtype.is_float():
            value = pl.when(value.is_finite()).then(value)
        alias = str(len(names))
        names.append(name)
        if low == high:
            index = pl.when(value.is_not_null()).then(pl.lit(MINI_BINS // 2))
        else:
            with localcontext() as ctx:
                ctx.prec = 60
                fraction = _fraction(dtype, low, high, value)
            index = (fraction * MINI_BINS).clip(0, MINI_BINS - 1).cast(pl.UInt8)
        indices.append(index.alias(alias))
        for i in range(MINI_BINS):
            aggregates.append((pl.col(alias) == i).sum().alias(str(len(aggregates))))
    if indices:
        counts = frame.select(indices).select(aggregates).collect(engine="streaming").row(0)
        for i, name in enumerate(names):
            summaries[name]["bins"] = list(counts[i * MINI_BINS:(i + 1) * MINI_BINS])
