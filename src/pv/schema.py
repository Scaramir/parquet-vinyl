"""Logical schema from cached Polars metadata, with a portable offline report."""

from html import escape
from pathlib import Path

import polars as pl


def describe_field(name: str, dtype) -> dict:
    """Describe one field recursively, including struct members and list elements."""
    children = []
    if isinstance(dtype, pl.Struct):
        children = [describe_field(f.name, f.dtype) for f in dtype.fields]
    elif isinstance(dtype, (pl.List, pl.Array)):
        children = [describe_field("[]", dtype.inner)]
    return {
        "name": name,
        "type": str(dtype),
        "kind": dtype.base_type().__name__,
        "numeric": dtype.is_numeric(),
        "children": children,
    }


def describe_schema(schema: pl.Schema) -> list[dict]:
    """Preserve file order and literal names, including dots in nested fields."""
    return [describe_field(name, dtype) for name, dtype in schema.items()]


def _field_html(field: dict) -> str:
    name = escape(field["name"])
    dtype = escape(field["type"])
    children = "".join(_field_html(child) for child in field["children"])
    tree = f"<ul>{children}</ul>" if children else ""
    return f"<li><strong>{name}</strong> <code>{dtype}</code>{tree}</li>"


def save_report(path: Path, name: str, fields: list[dict]) -> None:
    """Write a standalone, script-free HTML schema. Row values are never included."""
    title = escape(name)
    items = "".join(_field_html(field) for field in fields)
    html = f"""<!doctype html>
<html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Schema · {title}</title>
<style>
:root {{color-scheme:light dark}}
body {{font:15px/1.5 system-ui; max-width:900px; margin:4vh auto; padding:0 24px; overflow-wrap:anywhere}}
ol {{padding-left:3em}} li {{padding:8px 0; border-top:1px solid #8885}}
ul {{list-style:none; margin-top:8px; border-left:2px solid #8886; padding-left:1.5em}}
strong,code {{white-space:pre-wrap}} code {{margin-left:1em; opacity:.8}}
</style>
<h1>{title}</h1><p>Polars logical schema · {len(fields):,} columns in source order</p>
<ol>{items}</ol></html>"""
    with path.open("x", encoding="utf-8") as output:
        output.write(html)
