# pv — Parquet and delimited file viewer

A lightweight Python desktop viewer for inspecting large Parquet, CSV, TSV and PSV files and
folders without loading the entire dataset into memory.

- **Backend:** [Polars](https://pola.rs) lazy API with the **streaming engine** -
  files are scanned lazily and row data is fetched in bounded windows, never in full.
- **Frontend:** [pywebview](https://pywebview.flowrl.com) native window with a
  modern HTML/JS UI (dark and light themes), a **virtualised grid** and a
  window cache with **prefetching**.
- **CPU budget** — the launcher uses half the available logical CPUs, rounded
  down with a minimum of one. Windows and Linux use process affinity before
  starting workers. On systems without affinity support only Polars is capped.
  A lower `--threads` value reduces the Polars worker pool further.

## Features

- **On-demand loading** - only rows near the viewport are fetched; neighbouring
  windows are prefetched so scrolling stays smooth.
- **Tabs** - drag & drop files anywhere into the window (native OS drag & drop
  with full file paths), or `Ctrl+O`; close with `x`, middle-click or `Ctrl+W`.
- **Virtualised grid** - only visible rows are rendered; a sticky `#` column
  shows absolute row indices.
- **Sorting** - click a header (asc → desc → off), `Shift+click` adds a
  secondary sort column.
- **Column tools** - drag headers to reorder, drag the right edge to resize.
- **Column projection** - only on-screen columns (plus a prefetch margin) are
  fetched per window, so wide files stay fast.
- **Schema** — search names and types, inspect nested fields, copy JSON or save
  a standalone HTML report. Numeric fields offer density and violin plots.
- **Folders** — open matching shards together as one dataset.
- **Filters** — combine nested groups with AND, OR, XOR, exactly one and NOT.
- **Find** — jump between matching rows in the current view.
- **Export** — stream the full filtered view to Parquet or CSV.
- **Appearance** — follow the system light/dark setting or choose a theme and one of seven highlight colors.
- **Column stats** — missing counts and percentages, min, max, mean and median (≈ marks a streaming estimate).
- **Go to row** (`Ctrl+G`), configurable rows-per-window (256 … 16384).
- **Bounded memory** - LRU cache of a few windows per tab; inactive tabs hold
  only their cached windows.

## Install

From the project root, use micromamba to install Python 3.12, Polars and uv
from conda-forge. Then install the viewer and its remaining dependencies.

```bash
micromamba create -f environment.yaml
micromamba activate pv
uv pip install -e .
```

Any PEP 518 installer works too (`pip install -e .`).

### Linux

The app is platform-agnostic, but pywebview renders through **WebKitGTK** on
Linux, which is a *system* dependency (not installable via pip into a plain
venv):

```bash
# Debian/Ubuntu
sudo apt install python3-gi gir1.2-gtk-3.0 gir1.2-webkit2-4.1
# Fedora
sudo dnf install python3-gobject gtk3 webkit2gtk4.1
# Arch
sudo pacman -S python-gobject gtk3 webkit2gtk
```

Or keep everything inside the micromamba env (no system packages needed):

```bash
micromamba create -n pv python=3.12 uv pygobject gtk3 webkit2gtk -c conda-forge
micromamba activate pv
uv pip install -e .
```

Platform notes:

- **Drag & drop** works on the GTK backend too: file managers put `file://`
  URIs on the drag and pywebview converts them to full paths before handing
  them to the JS drop handler (same shared bridge path as WebView2).
- `scripts/{screenshot,visual_check,probe_chunk}.py` are Windows-only
  (screen capture / psapi); `gui_check.py` and `bench.py` run everywhere.
- WebKitGTK supports everything the UI uses (flex, sticky columns,
  `-webkit-` scrollbars); fonts fall back to the system sans-serif.

## Usage

```bash
pv                             # restore the previous session
pv data.parquet results.csv   # open files in tabs
pv --threads 2 data.parquet    # use fewer Polars threads
pv path/to/shards              # open a folder as one tab
python -m pv data.parquet      # same thing
```

### Shortcuts

| Keys                          | Action                                  |
| ----------------------------- | --------------------------------------- |
| `Ctrl+O`                      | Open file dialog                        |
| `Ctrl+F`                      | Focus row search                        |
| `Ctrl+Shift+F`                | Search values across all scalar columns |
| `Ctrl+Alt+F`                  | Find column names                       |
| `Enter` / `Shift+Enter`       | Next / previous matching row            |
| `Ctrl+G`                      | Go to row                               |
| `Ctrl+W`                      | Close current tab                       |
| Click header                  | Sort asc → desc → off                   |
| `Shift+click` header          | Add/toggle secondary sort               |
| Drag header                   | Reorder column                          |
| Drag header right edge (grip) | Resize column                           |
| Double-click cell             | Inspect and copy the full cached value  |
| Double-click column grip      | Fit column to visible data              |

## Inspecting data

Double-click a cell to inspect the full cached value, then choose **Copy value**.
Lists and structs display as JSON, binary values as Base64, nulls as `∅` and
empty strings as `""`. The inspector uses the existing window without a new scan.
Integers outside JavaScript’s safe range travel as decimal strings. Top-level
timestamps and times retain nanosecond precision. Parquet exports retain the
source types.

Numeric columns have a 16-bin histogram. Click it to open a density or
violin plot. The bars cover the finite range,
including the maximum in the last bin. A constant column has one centered bar.
Nulls, NaN and infinities are excluded from numeric calculations.

After visible rows load, the grid requests statistics for up to eight visible
columns at a time. Scrolling sideways loads new columns. Each tab reuses the
results until you change its filters or switch from preview to full statistics.

Column summaries count nulls and floating-point NaNs as missing. Hover for
separate counts. Empty strings, the text `"NaN"` and infinities count as
present. Row counts reflect the active filter.

## Schema and distributions

Schema search matches column names, nested field names and types. Each field
includes its complete Polars type and nested structure. **Show in grid** jumps
to the parent column without changing the row position. Schema inspection
uses cached metadata and requires no row scan.
The schema is the logical view Polars exposes for the tab, in source order.
It does not describe physical encodings or verify every shard independently.

**Copy JSON** copies the entire schema, including the field tree. **Save & open
HTML…** writes a standalone, script-free report and opens it in your default
browser. Both include all fields regardless of the search and omit data values,
plots and filters.

To compare columns, check two or more numeric fields and click **Compare**.
Selections survive searches within the schema. Density curves overlay on one
numeric axis. Violins stack on that same scale, with a dot at the median.
Hover or focus a legend entry to emphasize its curve. Each series has the
same peak height, so compare shapes and positions, not absolute counts.
Use columns with compatible units. Sample mode uses the same row positions
for each series, then excludes missing and non-finite values per column.

For a single numeric column, click **Plot distribution**. Switch between **Density**
and **Violin** without rerunning the query. The two views show the same
smoothed relative frequency. The thick line spans Q1 to Q3, and the dashed
line marks the median. These plots help distinguish a single peak from
multiple clusters or a long tail. Smoothing can conceal discrete spikes.

- **Full column** is the default. Above 65,536 matching rows it streams two
  passes over the numeric column and any filter inputs. The first finds the
  range and counts. The second groups every finite value into 2,048 equal-width
  bins. Counts and endpoints are exact. Quartiles marked ≈ are estimated by
  interpolation within bins. The UI receives only the summary and curve.
- **Sample 65,536** uses a fixed random seed to choose row positions across
  the filtered view in a single pass. It can miss rare values and still reads
  across the source. It may be slower than full mode on local files.
- At or below 65,536 rows both approaches use all matching rows. Nulls, NaN
  and infinities are counted separately and excluded from the distribution.
  Constant or empty inputs show a message instead of a misleading curve.

## Column projection & prefetching

The grid requests visible columns plus a margin on both sides. It indexes
column widths in display order so a jump across thousands of columns goes
directly to the new range. Cached pages can be reused while scrolling back.
Sort keys can be outside the displayed range.

## Folders, filters and search

Parquet inputs use `.parquet` or `.pq`. Delimited inputs require UTF-8 and a
header row. CSV delimiter detection checks the header for commas, semicolons,
tabs and pipes. Use `.tsv` or `.tab` for tabs and `.psv` for pipes.

Polars infers text-file column types from up to 1,000 rows per sampled file.
Numeric identifiers can lose leading zeros, and incompatible values later in
the file can cause a parse error. Counting rows requires reading the file.
Deep jumps can take longer than in Parquet.

Folders scan immediate files in filename order. If Parquet files are present,
only those files are included. Otherwise, delimited files must share a
separator. Use matching schemas and reopen the folder to refresh its file list.

Filters combine conditions and nested groups. **All (AND)**
requires every condition, **Any (OR)** requires at least one, and **XOR**
requires an odd number. **Exactly one** excludes rows with three or more hits.
For two conditions, XOR and Exactly one give the same result.

Toggle **NOT** on a single condition or an entire group. For example, use
`score ≥ 50 AND NOT (country equals DE OR country equals AT)`. Negating AND,
OR or XOR gives NAND, NOR or XNOR. An unknown comparison stays unknown under
NOT and XOR. Use **is missing** for nulls and NaNs, or **is present** for their
complement. **Is null** and **is not null** keep their strict null semantics.
The expression preview requires no data scan. A rejected filter leaves the previous view intact.

**Ctrl+F** focuses row search. Select a column to limit the search or press
**Ctrl+Shift+F** to search all scalar columns, including those off screen.
The grid jumps to the first matching cell on each matching row in the
filtered and sorted view. The counter shows your position among matching
rows, counting each row once even when several cells match. Totals load
in the background after the first hit. Value search skips nested and binary data.

**Ctrl+Alt+F** or **Column names** searches headers in display order, including
nested and binary columns, without scanning row values. It highlights the
column and preserves the vertical scroll position. Both modes use literal,
case-insensitive text. Enter and Shift+Enter move forward and backward with
wraparound. Esc clears the search.

## Export

Exports stream all matching rows in the current sort order, with all columns
in source order. Parquet is the default and preserves nested values. CSV
requires flat data. Exports never overwrite existing files.

## Large datasets

Summary statistics share one streaming scan per requested column batch.
**Median** is exact for up to 100,000 rows in the summary. Larger summaries
show **Median ≈** using Polars’ streaming approximate 50th percentile. For sources over one million rows
or 256 MiB on disk, summaries initially cover the **first 8,192 matching rows**
in source order, or all matches if fewer. The **First 8,192** label indicates
a preview, which can be biased for ordered data. **Full stats** covers all
matching rows for statistics and histograms, including columns loaded later.
Filtered and sorted views
avoid speculative reads. Global sorts can require substantial memory and
temporary disk space. Deep filtered jumps may rescan earlier rows.

Run `python scripts/probe_streaming.py` for a repeatable, temporary stress test.
On Windows it enforces an 896 MiB process commit limit. It scans a compressed
2 GiB decoded dataset and a 1 GiB folder made from hard links to one 16 MiB
shard. The temporary filesystem must support hard links. This exercises
late windows, aggregates, full-column profiling, search, filtering and export. It does not bound
arbitrary row widths, WebView memory or global sorts.

## Appearance

By default, the viewer follows system light/dark changes while open. Click
the sun or moon to switch to a manual theme. Hold the button for half a
second, right-click it, or focus it and press Down to open **Appearance**.
Check **Use system theme** to return to automatic switching.

Choose blue, teal, green, amber, coral, rose or violet.
Each highlight has matching light and dark variants. The theme preference
and highlight color are saved together.
With `--no-restore`, changes apply only to the current run.

## Session persistence

The set of open tabs is remembered across launches:
`%APPDATA%/pv/session.json` (Windows), `~/.config/pv/session.json` (Linux),
`~/Library/Application Support/pv/` (macOS); override with `PV_SESSION_FILE`.
Reopening `pv` restores the active tab and page size. Each tab remembers its
applied filter tree, sort keys, column order and widths, selected schema field,
comparison columns, plot style and full or sampled coverage. The viewer maps
columns by name and skips missing plot and layout fields. A filter that can
no longer run produces a warning and the tab opens unfiltered.

The local session JSON includes filter values in plain text. It contains no
cached rows or computed profiles. Plots run only when requested. Only the
active tab loads its grid and starts row requests. Files passed on the command line take focus while saved
tabs remain available. A tab whose file has disappeared **stays
in the session**: it shows a *File not found* placeholder with **Retry** and
**Remove tab** (Retry revives the tab in place once the file is back), and
activating it shows a notification toast. `pv --no-restore` starts clean and
never overwrites the saved session.

## Architecture

```python
src/pv/
  __init__.py     caps POLARS_MAX_THREADS (must run before `import polars`)
  engine.py       ParquetSource: scan_parquet or scan_csv,
                  row_count via streaming len, fetch_window(offset, length, sort)
                  via lazy slice/sort + collect(engine="streaming"),
                  JSON-safe value conversion
  app.py          pywebview window + Backend js_api (register_file, count_rows,
                  fetch_window, open_file_dialog, ...); native drop handler
                  (window.dom drop event → pywebviewFullPath)
  static/         the web UI: virtualised grid, window cache + prefetching,
                  tabs, sorting, column drag/resize, theme
  cli.py          `pv` entry point
```

Notes on the bridge and engine:

- pywebview runs **each JS API call on its own worker thread**, so slow
  operations (counting rows on huge files) never block the UI.
- Python exceptions only reach JS as the exception *type* (pywebview strips
  messages), so every API method returns a `{"ok": ..., "error": ...}` envelope.
- Row windows are page-aligned (default 1024 rows); the UI keeps a small LRU
  cache and prefetches `max(page, 2 screens)` ahead of the viewport.
- Chromium caps element heights at ~33.5M px, so continuous scrolling is
  limited to `CAP_ROWS = 1_000_000` rows per window; larger files get a
  "next chunk" button and `Ctrl+G` re-bases the scroll window.
- Prefer unsorted browsing for very large datasets.

## Development

```bash
uv pip install -e . pytest pillow     # or: uv sync (dependency-groups)
pytest                                # engine + bridge tests
node tests/grid.cjs                   # grid and inspector checks with a simulated DOM
node tests/search_controls.cjs        # search and filter controls
python scripts/probe_streaming.py     # constrained memory test on Windows
python scripts/make_sample_data.py    # demo_data/{small,wide,big}.parquet
python scripts/bench.py demo_data/big.parquet   # on-demand fetch timings
python scripts/gui_check.py           # automated end-to-end UI check (13 steps)
python scripts/probe_chunk.py         # 1M-row window cap, next-chunk, memory bounds
python scripts/visual_check.py        # drive the UI and capture .shots/*.png
python scripts/screenshot.py .shots/pv.png      # capture the running window
```

## Limitations

- Row counts and search positions are limited by the installed Polars index type
  (UInt32 in the standard build).
- Temporal values inside nested lists or structs pass through Python and may
  display only microsecond precision.
- Native file-drop paths are verified on Windows/WebView2; other platforms
  depend on pywebview's drag & drop support.
- No editing - this is a previewer!
