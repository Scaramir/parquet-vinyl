"""Bounded numeric distribution previews. All work is opt-in."""

import math
import random
from decimal import Decimal, localcontext

import polars as pl

from .histogram import full_histogram

SAMPLE_LIMIT = 65_536
CURVE_STEPS = 128


def _sample(frame: pl.LazyFrame, name: str, count: int) -> list:
    """Select reproducible positions across the filtered view without sorting it."""
    view = frame.select(pl.col(name).alias("value"))
    if count > SAMPLE_LIMIT:
        positions = sorted(random.Random(42).sample(range(count), SAMPLE_LIMIT))
        view = (view.with_row_index("position")
                .filter(pl.col("position").is_in(positions)).select("value"))
    return view.head(SAMPLE_LIMIT).collect(engine="streaming").to_series().to_list()


def _density(bins: list[int], iqr: float) -> list[float]:
    """Gaussian smoothing on a fixed grid with a robust rule-of-thumb bandwidth."""
    total = sum(bins)
    mean = sum(i * n for i, n in enumerate(bins)) / total
    variance = sum((i - mean) ** 2 * n for i, n in enumerate(bins)) / total
    scale = min(math.sqrt(variance), iqr * CURVE_STEPS / 1.349)
    width = max(1.5, 0.9 * scale * total ** -0.2)
    weights = [math.exp(-0.5 * (i / width) ** 2) for i in range(len(bins))]
    curve = [sum(n * weights[abs(i - j)] for j, n in enumerate(bins)) for i in range(len(bins))]
    peak = max(curve)
    return [round(y / peak, 6) for y in curve]


def distribution(frame: pl.LazyFrame, name: str, count: int, full=False) -> dict:
    """Return a relative density and quartiles, never a list of raw sample rows."""
    if full and count > SAMPLE_LIMIT:
        result = full_histogram(frame, name, CURVE_STEPS)
        if result["positions"]:
            positions = result["positions"]
            result["curve"] = _density(result.pop("weights"), positions[3] - positions[1])
        return result

    sample = _sample(frame, name, count)
    nulls = sample.count(None)
    finite = sorted(Decimal(str(v)) for v in sample if v is not None and math.isfinite(v))
    result = {
        "rows": count, "sample": len(sample), "nulls": nulls,
        "nonfinite": len(sample) - len(finite) - nulls, "finite": len(finite),
        "curve": [], "labels": [], "positions": [], "estimated": False,
    }
    if not finite:
        return result

    # Normalize before converting to JS numbers, even for adjacent UInt64 IDs.
    with localcontext() as ctx:
        ctx.prec = 50
        low, high = finite[0], finite[-1]
        quartiles = []
        for step in range(5):
            i, remainder = divmod((len(finite) - 1) * step, 4)
            value = finite[i]
            if remainder:
                value += (finite[i + 1] - value) * remainder / 4
            quartiles.append(value)
        result["labels"] = [str(x) for x in quartiles]
        if low != high:
            positions = [float((x - low) / (high - low)) for x in quartiles]
            bins = [0] * (CURVE_STEPS + 1)
            for x in finite:
                bins[round((x - low) * CURVE_STEPS / (high - low))] += 1
            result["positions"] = positions
            result["curve"] = _density(bins, positions[3] - positions[1])
    return result

def comparison_scale(ranges: list) -> dict:
    """Map numeric series to one x-axis without rounding UInt64 endpoints in JS."""
    with localcontext() as ctx:
        ctx.prec = 60
        edges = [(Decimal(a), Decimal(b)) if a is not None else None for a, b in ranges]
        valid = [edge for edge in edges if edge]
        if not valid:
            return {"labels": [], "spans": [None] * len(edges)}
        lo = min(a for a, _ in valid)
        hi = max(b for _, b in valid)

        def position(x):
            return float((x - lo) / (hi - lo)) if hi != lo else 0.5

        return {
            "labels": [str(lo), str(hi)],
            "spans": [[position(x) for x in edge] if edge else None for edge in edges],
        }
