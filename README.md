<h1 align="center"><img src="docs/title.svg" width="344" height="48" alt="Parquet-Vinyl"></h1>

<p align="center">
  Inspect large files, compare distributions and export matching rows from a lightweight desktop app.<br>
  <strong>Parquet · CSV · TSV · PSV</strong>
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#explore-data">Explore data</a> ·
  <a href="#shortcuts">Shortcuts</a> ·
  <a href="#development">Development</a> ·
  <a href="#performance">Performance</a>
</p>

**Parquet-Vinyl** (`pv`) reads the rows and columns you need with [Polars](https://pola.rs).
The grid displays data first, then fills in statistics and histograms as you browse.
Source files stay read-only.

![Parquet-Vinyl showing two million synthetic requests with latency histograms and missing payload values](docs/requests.png)

*Five rows shown. Column statistics and histograms cover all two million synthetic requests.*

## Quick start

From the project root, install Python 3.12, Polars and uv with micromamba.
The editable install adds the `pv` command and the remaining dependencies.
Replace `path/to/file.parquet` with the file you want to open.

```bash
micromamba create -f environment.yaml
micromamba activate pv
uv pip install -e .
pv path/to/file.parquet
```

<details>
<summary><strong>Linux setup (untested)</strong> · GTK and WebKitGTK</summary>

[pywebview](https://pywebview.flowrl.com) needs GTK bindings and WebKitGTK
on Linux. To keep them in the active environment, run

```bash
micromamba install -c conda-forge pygobject gtk3 webkit2gtk
```

For Python environments that can use system packages, choose the command for your distribution.

```bash
# Debian / Ubuntu
sudo apt install python3-gi gir1.2-gtk-3.0 gir1.2-webkit2-4.1
# Fedora
sudo dnf install python3-gobject gtk3 webkit2gtk4.1
# Arch
sudo pacman -S python-gobject gtk3 webkit2gtk
```

</details>

Drop files into the window or pass paths at launch. Each path opens in its own tab.

```bash
pv events.parquet labels.csv   # compare files in separate tabs
pv ./shards                    # read a folder as one dataset
pv --threads 2 events.parquet  # use fewer Polars workers
pv --no-restore events.tsv     # leave your saved session untouched
```

## Explore data

| Task        | What you can do                                                                                                             |
| :---------- | :-------------------------------------------------------------------------------------------------------------------------- |
| **Inspect** | Double-click a cell to inspect and copy its full cached value. Search nested schema fields by name or type.                 |
| **Profile** | Check missing values, min, max, mean and median. Click a histogram to open a density or violin plot.                        |
| **Compare** | View two tables side by side or stacked. Plot numeric fields from either dataset on a shared axis.                          |
| **Find**    | Jump between matching rows or column names. Match totals load in the background.                                            |
| **Filter**  | Combine conditions and nested groups with AND, OR, XOR, Exactly one and NOT.                                                |
| **Export**  | Stream matching rows in the current sort order to Parquet or CSV. Copy the schema as JSON or save a standalone HTML report. |

### Compare tables and distributions

Drag a tab to the left, right, top, or bottom of the table area. The accent
highlight previews where it will land. Use **Split…** to arrange panes with
the keyboard. The paired tab shows both filenames. Click either pane to direct
keyboard shortcuts there, or use **Reset view** to return to a single table.

In **Schema**, check numeric fields under either table name. The chart labels
each series with its source and uses the active filters of each table.


![Overlaid density curves for edge, origin and archive latency in milliseconds](docs/density.png)

Across all **two million requests**, edge latency clusters near 24 ms, origin
latency has a long right tail, and archive latency has two distinct peaks.
Each curve uses the same time scale and is normalized to its own peak.

<details>
<summary><strong>Files and folders</strong></summary>

| Input                    | How pv reads it                                                                                             |
| :----------------------- | :---------------------------------------------------------------------------------------------------------- |
| `.parquet` · `.pq`       | Uses the file schema and reads selected columns on demand.                                                  |
| `.csv`                   | Detects a comma, semicolon, tab or pipe from the header.                                                    |
| `.tsv` · `.tab` · `.psv` | Uses tabs for TSV and TAB, pipes for PSV.                                                                   |
| Folder                   | Reads immediate files in filename order. Parquet takes priority. A text-only folder must use one delimiter. |

Use matching schemas within a folder. Reopen it to pick up new files.

> **Text files** require UTF-8 and a header. Polars infers types from up to
> 1,000 rows per sampled file. Numeric identifiers can lose leading zeros.
> Incompatible values later in the file can cause a parse error.

</details>

<details>
<summary><strong>Search, filter and export</strong></summary>

Search uses literal, case-insensitive text. Row search follows the filtered
sort order and counts each matching row once, even if several cells match.
All-column search includes off-screen scalar fields and skips nested and binary
values. Column-name search covers every field in display order and keeps your
row position.

For example, to keep scores of at least 50 while excluding two countries,
combine a threshold with a negated group.

```text
score ≥ 50 AND NOT (country equals DE OR country equals AT)
```

**XOR** matches an odd number of true conditions. **Exactly one** matches
only one. Unknown comparisons stay unknown under NOT and XOR. A rejected
filter leaves the previous view intact.

**Parquet** is the default export format and preserves nested types. CSV requires
flat data. Both include all columns in source order and protect existing files.

</details>

### Reading statistics

**Missing** includes nulls and floating-point NaNs. Hover for separate counts.
Use *is null* for strict null checks. Empty strings, the text `"NaN"` and
infinities count as present. Numeric summaries and plots exclude non-finite values.

Column statistics and histograms cover **all rows matching the active filters**.
The grid loads visible rows first, then calculates summaries in the background
as columns come into view. The summary median is exact through 100,000 rows.
Above that, **≈** marks a streaming estimate based on all matching rows.

<details>
<summary><strong>Histograms, density curves and violin plots</strong></summary>

Histograms use 16 bins across the finite range. A constant column has one
centered bar. Density and violin views share a smoothed distribution, so
switching styles reuses the result. Smoothing can conceal discrete spikes.

Compare columns with compatible units. Curves share an axis and each peak
has the same height. Peak height cannot tell you which column has more rows.
Hover or focus a legend entry to emphasize one series.

- **Full column** is the default. Above 65,536 matching rows, two streaming
  passes compute the range and counts, then fill 2,048 equal-width bins.
  Quartiles marked ≈ use interpolation within bins.
- **Sample 65,536** uses a fixed random seed and the same row positions for
  each series. It still scans the source and can miss rare values.
- At or below 65,536 matching rows, both modes use every matching row.

</details>

<details>
<summary><strong>Cell values and schema reports</strong></summary>

Lists and structs display as JSON, binary values as Base64, nulls as `∅` and
empty strings as `""`. Large integers cross the bridge as decimal strings.
Top-level times and timestamps retain nanoseconds. Nested temporal values may
have only microsecond precision.

Schema inspection uses cached Polars metadata. It describes the logical schema
in source order, without checking every shard or listing physical encodings.
JSON and standalone HTML reports include all fields regardless of the search.
They omit row values, plots and filters.

</details>

## Shortcuts

| Keys or gesture                 | Action                                                                  |
| :------------------------------ | :---------------------------------------------------------------------- |
| `Ctrl+O` · `Ctrl+W`             | Open a file · Close the current tab                                     |
| `Ctrl+G`                        | Jump to a row                                                           |
| `Ctrl+F`                        | Focus row search                                                        |
| `Ctrl+Shift+F`                  | Search across all scalar columns                                        |
| `Ctrl+Alt+F`                    | Search column names                                                     |
| `Enter` · `Shift+Enter` · `Esc` | Next match · Previous match · Clear search                              |
| Click a header · `Shift+click`  | Cycle through ascending, descending and unsorted · Add a secondary sort |
| Drag a header · Drag its edge   | Reorder · Resize                                                        |
| Double-click a header edge      | Fit the column to visible values                                        |
| Double-click a cell             | Inspect and copy its value                                              |

**Appearance.** The theme follows the system by default. Click the sun or moon
to switch manually. Hold it for half a second, right-click, or press `↓` while
focused to choose one of seven highlight colors or restore automatic switching.

**Sessions.** pv remembers open tabs, split orientation and pane order, filters, sorting, column order and widths,
page size, selected fields, plot style and sampling mode. Missing files stay
available for retry. Plots run on request.

<details>
<summary><strong>Session storage and privacy</strong></summary>

Session JSON stores file paths and filter values in plain text. It contains
no cached rows or computed profiles. Override its location with `PV_SESSION_FILE`
or use `pv --no-restore` to leave the saved session untouched.

| System  | Default path                                                      |
| :------ | :---------------------------------------------------------------- |
| Windows | `%APPDATA%/pv/session.json`                                       |
| Linux   | `~/.config/pv/session.json` or `$XDG_CONFIG_HOME/pv/session.json` |
| macOS   | `~/Library/Application Support/pv/session.json`                   |

</details>

## Resource limits

- **CPU:** The launcher budgets half the available logical CPUs, rounded down
  to at least one. Windows and Linux use process affinity. On systems without
  affinity support, only Polars workers are capped.
- **Memory:** The virtualized grid caches a few windows per tab. Unsorted
  browsing can work with files larger than RAM. Global sorts may need
  substantial memory and temporary disk space. Deep filtered jumps can rescan
  earlier rows.
- **Row indices:** Scroll continuously or use `Ctrl+G` to jump to a row.
  The scrollbar tracks a moving window of up to one million rows.
  Counts and search positions depend on the
  installed Polars index type, usually UInt32.

## Development

<details>
<summary><strong>Project structure and test commands</strong></summary>

[The engine](src/pv/engine.py) builds lazy scans and fetches row windows.
[The bridge](src/pv/app.py) connects native dialogs and Python workers to
[the grid](src/pv/static/app.js). The frontend uses plain JavaScript and CSS
with no build step. Split layouts are managed in `split.js`. Schema browsing
and per-table column selection are handled by `schema.js` and `schema_sources.js`.

```bash
micromamba activate pv
uv pip install -e . pytest pillow
python -m pytest -q
node tests/grid.cjs
node tests/search_controls.cjs
node tests/appearance.cjs
```

The Node checks simulate the DOM. Generate the demo files with
`python scripts/make_sample_data.py`, then run `python scripts/gui_check.py`
for a native desktop check of the grid, split view and cross-table plots. On Windows,
`python scripts/readme_shots.py` regenerates both screenshots with WebView2
and a temporary synthetic Parquet file.

</details>

<details>
<summary><strong>Test larger-than-memory browsing with little disk space</strong></summary>

```bash
python scripts/probe_streaming.py
```

The [streaming probe](scripts/probe_streaming.py) uses highly compressed
temporary data and hard links. On Windows it applies an 896 MiB process
commit limit while testing a 2 GiB decoded file and a 1 GiB folder.
It exercises late windows, aggregates, profiling, search, filtering and export.
The limit does not cover the webview or guarantee that arbitrary sorts fit.

</details>

<details>
<summary><strong>Build the Python distribution</strong></summary>

```bash
micromamba activate pv
uv build
```

The wheel and source archive are written to `dist/`. The wheel includes the
desktop UI and installs the `pv` command.

</details>

## Performance

Measured in the desktop app on a Parquet file with **three million rows**.

| Interaction                                 |   Median |
| :------------------------------------------ | -------: |
| Filter and show the first matches           |  33.3 ms |
| Filter and finish all five column summaries | 167.2 ms |
| Scroll to row 500,000                       |  58.4 ms |

Both filter timings start when the category filter is applied and cover
60,000 matching rows. The first includes counting matches and displaying
visible rows. The second includes background statistics and histograms.

<details>
<summary><strong>Reproduce the desktop and headless measurements</strong></summary>

Generate the [sample files](scripts/make_sample_data.py) once, then choose a
[benchmark](scripts/bench_response.py) mode.

```bash
python scripts/make_sample_data.py
python scripts/bench_response.py --repeat 10             # native desktop
python scripts/bench_response.py --headless --repeat 10  # headless, requires Node.js
```

Keep the desktop window visible. Both modes check the target row, filter
counts and cache state. The desktop run used WebView2 in single-process mode
with GPU acceleration disabled. To reproduce that configuration in PowerShell,
set `$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--single-process --disable-gpu"`
for the benchmark session. Desktop timings include the next animation frame
after the result appears. Headless measurements use a simulated DOM and a
local JSON pipe.

The table reports medians from ten desktop runs after one warm-up on `big.parquet`, a 13.6 MB
synthetic file with five columns and 100,000 rows per row group. The OS file
cache stays warm. Results depend on storage, data layout and filter selectivity.

Measured on Windows 11 with an Intel Core i9-9900K, an eight-logical-CPU
backend budget, Python 3.14.11, Polars 2.2.0 and Node.js 22.22.3.

</details>

## License

Parquet-Vinyl is distributed under the [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE).
