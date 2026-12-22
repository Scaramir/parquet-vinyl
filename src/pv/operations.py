"""Streaming operations on a snapshot of the current filtered view."""

from pathlib import Path

import polars as pl

MEDIAN_LIMIT = 100_000


def temporal_text(expr: pl.Expr, dtype: str) -> pl.Expr:
    """Format temporal scalars in Polars before Python can truncate nanoseconds."""
    if dtype == "Time":
        return expr.dt.to_string("%H:%M:%S%.9f")
    if dtype.startswith("Duration"):
        return expr.dt.to_string("polars")
    return expr.cast(pl.String)


def display_temporals(frame: pl.LazyFrame, columns, dtypes) -> pl.LazyFrame:
    """Apply display formatting only to the selected columns of a preview."""
    exprs = [
        temporal_text(pl.col(name), dtypes[name])
        for name in columns if dtypes[name].startswith(("Date", "Time", "Duration"))
    ]
    return frame.with_columns(exprs) if exprs else frame


def summarize(
    frame: pl.LazyFrame, columns, dtypes, count: int, include_nulls=False, *, estimate_median=False
) -> dict:
    """Combine summaries in one scan. Large grid medians use a streaming sketch."""
    result = {}
    expressions = []
    fields = []
    for name in columns:
        result[name] = dict.fromkeys(("min", "max", "mean", "median"))
        dtype = dtypes[name]
        numeric = dtype.startswith(("Int", "UInt", "Float", "Decimal"))
        temporal = dtype.startswith(("Date", "Time", "Duration"))
        metrics = ["min", "max"] if numeric or temporal else []
        if include_nulls:
            metrics.append("null_count")
            if dtype.startswith("Float"):
                metrics.append("nan_count")
        if numeric:
            metrics.append("mean")
            if count <= MEDIAN_LIMIT or estimate_median:
                metrics.append("median")
        for metric in metrics:
            fields.append((name, metric))
            value = pl.col(name)
            if dtype.startswith("Float") and metric not in ("null_count", "nan_count"):
                value = pl.when(value.is_finite()).then(value)
            if metric == "nan_count":
                expr = value.is_nan().sum()
            elif metric == "median" and count > MEDIAN_LIMIT:
                expr = value.approx_quantile(0.5)
                result[name]["median_estimated"] = True
            else:
                expr = getattr(value, metric)()
            if temporal and metric in ("min", "max"):
                expr = temporal_text(expr, dtype)
            expressions.append(expr.alias(str(len(fields))))
    if expressions:
        values = frame.select(expressions).collect(engine="streaming").row(0)
        for (name, metric), value in zip(fields, values):
            result[name][metric] = value
    return result


def _matching_column(columns, query: str) -> pl.Expr:
    """Shared predicate so totals and navigation agree on rows with several hits."""
    needle = query.lower()
    # Carry only one integer per row, even when many columns match.
    return pl.coalesce([
        pl.when(
            pl.col(name).cast(pl.String, strict=False).str.to_lowercase()
            .str.contains(needle, literal=True)
        ).then(pl.lit(index))
        for index, name in enumerate(columns)
    ])


def count_matches(frame, columns, query: str) -> int:
    """Count matching rows without sorting or retaining their positions."""
    if not query or not columns:
        return 0
    hits = _matching_column(columns, query).is_not_null().cast(pl.UInt64)
    return int(frame.select(hits.sum()).collect(engine="streaming").item())


def find_cell(frame, columns, query: str, count: int, start: int, backwards: bool):
    """Return one row and its first matching column, wrapping at most once."""
    if not query or not columns or not count:
        return None, None
    match = _matching_column(columns, query)
    split = max(0, min(count, start + int(backwards)))
    ranges = [(split, count), (0, split)]
    for lo, hi in reversed(ranges) if backwards else ranges:
        if hi <= lo:
            continue
        hits = (frame.slice(lo, hi - lo).select(match.alias("hit"))
                .with_row_index("position", offset=lo).filter(pl.col("hit").is_not_null()))
        row = (hits.tail(1) if backwards else hits.head(1)).collect(engine="streaming")
        if row.height:
            position, index = row.row(0)
            return position, columns[index]
    return None, None


def export_view(frame: pl.LazyFrame, destination: Path) -> None:
    """Stream to a new file, refusing to truncate any input or existing output."""
    suffix = destination.suffix.lower()
    if suffix not in {".csv", ".parquet", ".pq"}:
        raise ValueError("Choose .parquet, .pq or .csv")
    stream = destination.open("xb")
    try:
        with stream:
            if suffix == ".csv":
                frame.sink_csv(stream, engine="streaming")
            else:
                frame.sink_parquet(stream, engine="streaming", row_group_size=65_536)
    except BaseException:
        destination.unlink(missing_ok=True)
        raise
