"""Polars-backed, lazy and streaming data source for Parquet and delimited files.

Every read goes through Polars' lazy API executed with the *streaming*
engine, so large files are processed in bounded batches instead of being
materialised in memory.  The Polars thread pool is limited to half the available CPUs by
:mod:`pv` (``POLARS_MAX_THREADS`` must be set before importing polars).
"""

from __future__ import annotations

import base64
import math
import os
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any, Sequence

import polars as pl

from .distribution import distribution
from .filter_logic import combine_rules
from .formats import discover
from .histogram import PREVIEW_ROWS, add_mini_histograms
from .schema import describe_schema
from .operations import (
    count_matches, display_temporals, export_view, find_cell, summarize, temporal_text,
)

__all__ = ["SortSpec", "ParquetSource", "jsonify"]


JS_SAFE_INTEGER = 2**53 - 1


@dataclass(frozen=True)
class SortSpec:
    """A single sort criterion (column + direction)."""

    column: str
    descending: bool = False


def jsonify(value: Any) -> Any:
    """Convert one Polars row value into a JSON-safe primitive.

    ``json`` has no representation for NaN/Infinity, Polars temporal types or
    ``bytes``; those become readable strings instead.  Nested lists/dicts
    (complex types) are converted recursively.
    """
    if isinstance(value, int) and not -JS_SAFE_INTEGER <= value <= JS_SAFE_INTEGER:
        return str(value)
    if value is None or isinstance(value, (bool, int, str)):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else str(value)
    if isinstance(value, Decimal):
        return str(value)
    if isinstance(value, bytes):
        return base64.b64encode(value).decode("ascii")
    if isinstance(value, (datetime, date, time, timedelta)):
        return str(value)
    if isinstance(value, (list, tuple)):
        return [jsonify(item) for item in value]
    if isinstance(value, dict):
        return {str(key): jsonify(item) for key, item in value.items()}
    return str(value)


class ParquetSource:
    """Lazy access to Parquet or headered delimited files and shard folders."""

    def __init__(self, path: str | os.PathLike) -> None:
        self.path = Path(path)
        self.files, sep = discover(self.path)
        if sep is None:
            self._base = pl.scan_parquet(
                self.files, glob=False, hive_partitioning=False, low_memory=True
            )
        else:
            self._base = pl.scan_csv(
                self.files, separator=sep, glob=False, low_memory=True, infer_schema_length=1000
            )
        self._lf: pl.LazyFrame = self._base
        schema = self._schema = self._lf.collect_schema()
        self.columns: list[str] = list(schema.names())
        self.dtypes: dict[str, str] = {
            name: str(dtype) for name, dtype in schema.items()
        }
        self._row_count: int | None = None

    # ---------------------------------------------------------------- meta
    @property
    def file_size(self) -> int:
        try:
            return sum(p.stat().st_size for p in self.files)
        except OSError:
            return -1

    @property
    def row_count(self) -> int:
        """Total number of rows (cached).

        ``pl.len()`` over a Parquet scan is answered from file metadata where
        possible; the streaming engine keeps it cheap either way.
        """
        if self._row_count is None:
            frame = self._lf.select(pl.len()).collect(engine="streaming")
            self._row_count = int(frame.item())
        return self._row_count

    # ------------------------------------------------------------- filters
    def set_filters(self, filters: Sequence[dict]) -> int:
        """Apply top-level conditions together and return the filtered row count.

        A leaf has column, op and value. Groups have logic and rules.
        Either may include negate=True, e.g. for NOT (a XOR b).
        """
        plan = self._base
        if filters:
            plan = plan.filter(pl.all_horizontal([self._condition(f) for f in filters]))
        # Publish only after successful validation and evaluation.
        count = int(plan.select(pl.len()).collect(engine="streaming").item())
        self._lf, self._row_count = plan, count
        return count

    def _condition(self, item: dict) -> pl.Expr:
        """Groups use e.g. {"logic": "or", "rules": [condition, ...]}."""
        if "rules" in item:
            children = [self._condition(rule) for rule in item["rules"]]
            predicate = combine_rules(item.get("logic"), children)
        else:
            column = item["column"]
            if column not in self.dtypes:
                raise ValueError(f"unknown column: {column}")
            predicate = self._filter_expr(column, item["op"], item.get("value"))
        return ~predicate if item.get("negate", False) else predicate

    def _filter_expr(self, column: str, op: str, value: Any) -> pl.Expr:
        col = pl.col(column)
        if op in ("ismissing", "notmissing"):
            missing = col.is_null()
            if self._schema[column].is_float():
                missing = missing | col.is_nan()
            return missing if op == "ismissing" else ~missing
        if op == "isnull":
            return col.is_null()
        if op == "notnull":
            return col.is_not_null()
        if op in ("contains", "startswith", "endswith"):
            dtype = self.dtypes[column]
            if dtype.startswith(("Date", "Time", "Duration")):
                text = temporal_text(col, dtype).str
            else:
                text = col.cast(pl.String).str
            value = "" if value is None else str(value)
            if op == "contains":
                return text.contains(value, literal=True)
            if op == "startswith":
                return text.starts_with(value)
            return text.ends_with(value)
        if op not in ("eq", "ne", "gt", "gte", "lt", "lte"):
            raise ValueError(f"unknown filter op: {op}")
        dtype = self._schema[column]
        if isinstance(dtype, pl.Datetime):
            value = pl.lit(str(value)).str.to_datetime(
                time_unit=dtype.time_unit, time_zone=dtype.time_zone
            )
        elif dtype == pl.Time:
            value = pl.lit(str(value)).str.to_time()
        else:
            value = self._coerce(self.dtypes[column], value)
        if op == "eq":
            return col == value
        if op == "ne":
            return col != value
        if op == "gt":
            return col > value
        if op == "gte":
            return col >= value
        if op == "lt":
            return col < value
        return col <= value

    def describe_schema(self) -> list[dict]:
        """Read the cached logical schema without collecting row data."""
        return describe_schema(self._schema)

    def distribution(self, name: str, full=False) -> dict:
        """Profile a single numeric field on request, respecting current filters."""
        if name not in self._schema or not self._schema[name].is_numeric():
            raise ValueError(f"Choose a numeric column for the distribution: {name}")
        return distribution(self._lf, name, self.row_count, full)

    def column_stats(self, column: str) -> dict:
        return self.summaries([column])[column]

    def grid_stats(self, columns: Sequence[str], preview: bool = False) -> dict:
        """Compute summaries and thumbnails for one batch of visible fields."""
        count = self.row_count
        view = self._lf
        if preview and count > PREVIEW_ROWS:
            count = PREVIEW_ROWS
            view = view.head(count)
        stats = summarize(
            view, columns, self.dtypes, count, include_nulls=True, estimate_median=True
        )
        add_mini_histograms(view, self._schema, stats)
        for summary in stats.values():
            summary["rows"] = count
        return jsonify(stats)

    def summaries(self, columns: Sequence[str], *, include_nulls=False) -> dict:
        return jsonify(summarize(self._lf, columns, self.dtypes, self.row_count, include_nulls))

    def _ordered(self, sort: Sequence[SortSpec]) -> pl.LazyFrame:
        if not sort:
            return self._lf
        return self._lf.sort(
            [spec.column for spec in sort],
            descending=[spec.descending for spec in sort],
            maintain_order=True,
        )

    def find(self, query: str, start: int, backwards=False, column=None, sort=()):
        """Search scalar values in displayed order, e.g. find("abc", 0)."""
        return self.find_cell(query, start, backwards, column, sort)[0]

    def find_cell(self, query: str, start: int, backwards=False, column=None, sort=()):
        """Locate the first matching scalar column on the next matching row."""
        names = self._search_columns(column)
        view = display_temporals(self._ordered(sort), names, self.dtypes)
        return find_cell(view, names, query, self.row_count, start, backwards)

    def count_matches(self, query: str, column=None) -> int:
        """Count each matching row once in the current filtered view."""
        names = self._search_columns(column)
        view = display_temporals(self._lf, names, self.dtypes)
        return count_matches(view, names, query)

    def _search_columns(self, column):
        names = [column] if column is not None else self.columns
        return [n for n in names if not self.dtypes[n].startswith(
            ("List", "Struct", "Array", "Binary", "Object")
        )]


    def export(self, destination: Path, sort=()) -> None:
        export_view(self._ordered(sort), destination)

    @staticmethod
    def _coerce(dtype: str, value: Any) -> Any:
        if value is None:
            return None
        if dtype.startswith(("Int", "UInt")):
            return int(value)
        if dtype.startswith("Float"):
            return float(value)
        if dtype == "Boolean":
            text = str(value).strip().lower()
            if text in ("1", "true", "yes"):
                return True
            if text in ("0", "false", "no"):
                return False
            raise ValueError(f"not a boolean: {value!r}")
        if dtype.startswith("Date"):
            return date.fromisoformat(str(value))
        return str(value)

    # ---------------------------------------------------------------- data
    def fetch_window(
        self,
        offset: int,
        length: int,
        *,
        sort: Sequence[SortSpec] = (),
        columns: Sequence[str] | None = None,
    ) -> list[list[Any]]:
        """Return at most ``length`` rows starting at ``offset``.

        The query is planned lazily and executed with the streaming engine,
        and only the requested window is returned. Global sorts may spill. Values are
        converted to JSON-safe primitives (see :func:`jsonify`).

        ``columns`` projects the frame to a subset (in the given order) before
        slicing, so wide files only transfer the columns actually on screen.
        """
        lf = self._ordered(sort)
        if columns:
            known = set(self.columns)
            for name in columns:
                if name not in known:
                    raise ValueError(f"unknown column: {name}")
            lf = lf.select([pl.col(name) for name in columns])
        lf = lf.slice(offset, length)
        lf = display_temporals(lf, columns or self.columns, self.dtypes)
        frame = lf.collect(engine="streaming")
        return [[jsonify(value) for value in row] for row in frame.iter_rows()]