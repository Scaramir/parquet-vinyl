"use strict";

/* Parquet-Viewer frontend.
 *
 * The UI owns all presentation state: tabs, sort order, column order and a
 * cache of row *windows* fetched on demand from the Python/Polars backend.
 * The grid is virtualised — only rows near the viewport are rendered, and
 * neighbouring windows are prefetched so scrolling stays smooth.  Nothing is
 * ever loaded in full; memory stays bounded by the window cache.
 */

const ROW_H = 26;
const OVERSCAN = 6;             // extra rows rendered above/below viewport
const MAX_WINDOWS = 6;          // LRU cap of cached windows per grid
const PREFETCH_SCREENS = 2;     // prefetch distance in viewport heights
const CAP_ROWS = 1_000_000;     // rows per continuous scroll window
                                 // (Chromium caps element heights ~33.5M px)
const MIN_COL_W = 48;
const MAX_COL_W = 800;
const DEFAULT_COL_W = 160;
const NUM_W = 84;             // width of the sticky row-number column
const MAX_DISPLAY_LEN = 240;

const state = {
  tabs: [],            // [{id, path, name, el, pane, grid}]
  active: null,        // focused tab id
  split: null,         // axis and ordered visible tab ids
  pageSize: 1024,
  tabCounter: 0,
  initialized: false,
};

/* ------------------------------------------------------------- helpers */

const $ = (sel, root = document) => root.querySelector(sel);

const fmt = (n) => Number(n).toLocaleString("en-US");

const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));

function fmtBytes(n) {
  if (!Number.isFinite(n) || n < 0) return "?";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

function toast(message, kind = "error") {
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  el.textContent = message;
  $("#toasts").appendChild(el);
  setTimeout(() => el.remove(), 6000);
}

const api = () => window.pywebview.api;

/* ----------------------------------------------------------------- grid */

class Grid {
  constructor(tab) {
    this.tab = tab;
    this.info = tab.info;
    this.columns = this.info.columns.map((c) => c.name);
    this.colIndex = Object.create(null);
    this.info.columns.forEach((c, i) => { this.colIndex[c.name] = i; });

    this.colOrder = this.columns.map((_, i) => i);  // display order
    this.fetchRange = null;   // [first, last] display idx of fetched columns
    this.posInFetch = {};     // source col idx -> position in fetched rows
    this.filters = [];
    this.match = null;
    this.matchColumn = null;
    this.stats = {};          // source col idx -> {min,max,mean,median}
    this.statsFetching = new Set();
    this.statsGen = 0;
    this.statsTimer = null;
    this._m0 = 6;             // column margins of the fetch window
    this._m1 = 6;
    this._scrollDir = 0;      // horizontal scroll direction (rolling buffer)
    this._lastScrollX = 0;
    this._renderKey = null;   // last rendered band/layout signature
    this.colWidths = this.columns.map(() => DEFAULT_COL_W);
    this.sortSpecs = [];            // [{column, descending}, ...]
    this.rowCount = null;           // null until counted
    this.totalRows = null;
    this.windowStart = 0;           // first row of the scroll window
    this.pageSize = state.pageSize;

    this.windows = new Map();       // start -> {start, rows}
    this.inFlight = 0;
    this.pending = new Set();       // in-flight window starts
    this.fetchGen = 0;
    this.closed = false;

    this._drag = null;
    this._ghost = null;
    this._indicator = null;
    this._ticking = false;
    this._boundMouseMove = (e) => this._onHeaderMouseMove(e);
    this._boundMouseUp = (e) => this._onHeaderMouseUp(e);

    restoreView(this, tab.view);
    this._buildDom();
    this._bindEvents();
    this._updateSizer();
    this.started = false;
  }

  /* ------------------------------------------------------------- DOM */

  _buildDom() {
    this.el = document.createElement("div");
    this.el.className = "grid";
    this.el.innerHTML = `
      <div class="grid-stats"></div>
      <div class="grid-headerwrap"><div class="grid-header"></div></div>
      <div class="grid-body">
        <div class="grid-viewport"><div class="grid-sizer"></div></div>
        <div class="grid-empty hidden">empty file (0 rows)</div>
      </div>
      <div class="filterbar"></div>`;
    this.headerWrap = $(".grid-headerwrap", this.el);
    this.header = $(".grid-header", this.el);
    this.statsEl = $(".grid-stats", this.el);
    this.filterbar = $(".filterbar", this.el);
    this.viewport = $(".grid-viewport", this.el);
    this.sizer = $(".grid-sizer", this.el);
    this.emptyMsg = $(".grid-empty", this.el);
    this.tab.pane.appendChild(this.el);
    this.renderHeader();
    mountTools(this);
  }

  _bindEvents() {
    this.statsEl.addEventListener("click", event => {
      if (this.filtering || this.restoring) return;
      if (event.target.closest(".goto-row")) return showGotoModal();
      const button = event.target.closest("[data-plot]");
      if (button) openSchema(this, Number(button.dataset.plot));
    });
    this.viewport.addEventListener("dblclick", event => inspectCell(this, event.target));
    this.viewport.setAttribute("aria-label", "Data grid. Double-click a value for details.");
    this.viewport.addEventListener("scroll", () => {
      const x = this.viewport.scrollLeft;
      if (x > this._lastScrollX + 2) this._scrollDir = 1;
      else if (x < this._lastScrollX - 2) this._scrollDir = -1;
      if (x !== this._lastScrollX && this.statsTimer != null) {
        clearTimeout(this.statsTimer);
        this.statsTimer = null;
      }
      this._lastScrollX = x;
      this._scheduleRender();
    }, { passive: true });
    this._ro = new ResizeObserver(() => this.render());
    this._ro.observe(this.viewport);
    this.header.addEventListener("mousedown", (e) => this._onHeaderMouseDown(e));
    this.header.addEventListener("dblclick", (e) => {
      const grip = e.target.closest(".grip");
      if (!grip) return;
      const cell = grip.closest(".hcell");
      if (!cell) return;
      this.autoFitColumn(this.colOrder[Number(cell.dataset.display)]);
    });
  }

  /* ---------------------------------------------------------- loading */

  async startLoading() {
    this.started = true;
    if (this.restoring) {
      this.emptyMsg.textContent = "Restoring filters…";
      this.emptyMsg.classList.remove("hidden");
      this.updateTools();
    } else this.render();
    try {
      const res = await api().count_rows(this.tab.id);
      if (this.closed) return;
      if (res.ok) this.totalRows = res.count;
      if (this.restoring) {
        const restored = await this.applyFilters(this.savedFilters);
        this.restoring = false;
        this.savedFilters = [];
        this.updateTools();
        if (restored) { this.render(); return; }
        this.emptyMsg.classList.add("hidden");
        toast("Saved filters could not be applied. Showing all rows.", "info");
      }
      if (this.statsGen) { this._updateStatus(); return; }
      if (res.ok) {
        this.rowCount = res.count;
        if (res.count === 0) {
          this.emptyMsg.textContent = "Empty dataset";
          this.emptyMsg.classList.remove("hidden");
        }
        this._updateSizer();
      } else {
        toast(`${this.tab.name}: ${res.error}`);
      }
    } catch (err) {
      if (this.restoring) {
        this.restoring = false;
        this.emptyMsg.classList.add("hidden");
        this.updateTools();
      }
      toast(`${this.tab.name}: ${err?.message ?? err}`);
    }
    this._updateStatus();
    this.render();
  }

  effectiveRowCount() {
    return this.rowCount !== null ? this.rowCount : this.pageSize;
  }

  windowRowCount() {
    return Math.max(0, Math.min(this.effectiveRowCount() - this.windowStart, CAP_ROWS));
  }

  /* ---------------------------------------------------- window cache */

  windowFor(row) {
    const start = Math.floor(row / this.pageSize) * this.pageSize;
    return this.windows.get(this._wkey(start));
  }

  /* Window cache key: row page + column fetch range.  Old-range entries stay
     cached (rolling buffer) so scrolling back is instant. */
  _wkey(start) {
    const [f0, f1] = this.fetchRange;
    return `${start}|${f0}|${f1}`;
  }

  valueAt(row, colIdx) {
    const win = this.windowFor(row);
    if (!win) return undefined;  // not loaded yet
    const pos = this.posInFetch[colIdx];
    if (pos === undefined) return undefined;  // column not in fetch set
    const r = win.rows[row - win.start];
    return r ? r[pos] : null;
  }

  /* -------------------------------------------------- column projection */

  _fetchSourceCols() {
    if (!this.fetchRange) return this.columns.map((_, i) => i);
    return this.colOrder.slice(this.fetchRange[0], this.fetchRange[1] + 1);
  }

  _fetchColumns() {
    return this._fetchSourceCols().map((colIdx) => this.columns[colIdx]);
  }

  _rebuildPos() {
    this.posInFetch = {};
    this._fetchSourceCols().forEach((colIdx, pos) => {
      this.posInFetch[colIdx] = pos;
    });
  }

  // Pixel offsets are in display order, while widths are keyed by source index.
  _indexColumns() {
    this._offsets = [0];
    for (const index of this.colOrder) {
      this._offsets.push(this._offsets.at(-1) + this.colWidths[index]);
    }
    this._renderKey = null;
  }

  _columnAt(x) {
    let lo = 0;
    let hi = this.colOrder.length - 1;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (this._offsets[mid + 1] <= x) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  _visibleDisplayRange() {
    const left = this.viewport.scrollLeft;
    const width = Math.max(1, this.viewport.clientWidth - NUM_W);
    return [this._columnAt(left), this._columnAt(left + width - 1)];
  }

  /* Sort keys stay in the lazy plan even outside the viewport projection. */
  _syncFetchRange() {
    const [v0, v1] = this._visibleDisplayRange();
    const last = this.colOrder.length - 1;
    const H = 3;  // step only when the visible range pokes out this far
    if (!this.fetchRange || v0 > this.fetchRange[1] || v1 < this.fetchRange[0]) {
      const [f0, f1] = this._marginWindow(v0, v1, last);
      this.fetchRange = [f0, f1];
      this._m0 = v0 - f0;
      this._m1 = f1 - v1;
    } else {
      const [c0, c1] = this.fetchRange;
      if (v1 > c1 - H || v0 < c0 + H) {
        // rolling buffer: step the window by one margin in the poked
        // direction; the one-step-ahead prefetch makes this a cache hit
        const stepR = Math.max(this._m1, 6);
        const stepL = Math.max(this._m0, 6);
        let n0 = c0;
        let n1 = c1;
        if (v1 > c1 - H) n1 = Math.min(last, c1 + stepR);
        if (v0 < c0 + H) n0 = Math.max(0, c0 - stepL);
        if (v0 < n0 || v1 > n1 || n1 - n0 + 1 > 40 ||
            this._rangePixels(n0, n1) > this.viewport.clientWidth * 6) {
          [n0, n1] = this._marginWindow(v0, v1, last);  // too wide: re-window
        }
        if (n0 !== c0 || n1 !== c1) {
          this.fetchRange = [n0, n1];
          this._rebuildPos();  // old-range windows stay cached
          return true;
        }
      }
    }
    this._rebuildPos();
    return false;
  }

  /* Fetch window around the visible columns: half a viewport of margin per
     side (6..24 columns), so one scroll gesture stays inside the window. */
  _marginWindow(v0, v1, last) {
    const target = this.viewport.clientWidth * 0.5;
    let m0 = 6;
    let m1 = 6;
    let x = 0;
    for (let i = v0 - 1; i >= 0 && x < target; i -= 1) {
      x += this.colWidths[this.colOrder[i]];
      m0 += 1;
    }
    x = 0;
    for (let i = v1 + 1; i <= last && x < target; i += 1) {
      x += this.colWidths[this.colOrder[i]];
      m1 += 1;
    }
    return [Math.max(0, v0 - Math.min(m0, 24)), Math.min(last, v1 + Math.min(m1, 24))];
  }

  _rangePixels(n0, n1) {
    return this._offsets[n1 + 1] - this._offsets[n0];
  }

  /* One-step-ahead prefetch of the rolling buffer in the scroll direction,
     for the rows currently on screen. */
  _prefetchNeighborRange(firstAbs, lastAbs) {
    if (!this.fetchRange || !this._scrollDir || this.sortSpecs.length || this.filters.length) return;
    const [c0, c1] = this.fetchRange;
    const last = this.colOrder.length - 1;
    const [v0, v1] = this._visibleDisplayRange();
    let n0 = c0;
    let n1 = c1;
    if (this._scrollDir > 0) {
      if (v1 < c1 - 1) return;  // not near the edge yet
      n1 = Math.min(last, c1 + Math.max(this._m1, 6));
    } else {
      if (v0 > c0 + 1) return;
      n0 = Math.max(0, c0 - Math.max(this._m0, 6));
    }
    if (n0 === c0 && n1 === c1) return;
    const cols = this.colOrder.slice(n0, n1 + 1).map((i) => this.columns[i]);
    const page = this.pageSize;
    let start = Math.floor(firstAbs / page) * page;
    const end = Math.floor(lastAbs / page) * page;
    for (; start <= end; start += page) this._requestRange(start, n0, n1, cols);
  }

  ensureRows(firstAbs, lastAbs) {
    const pad = this.sortSpecs.length || this.filters.length ? 0 : Math.max(this.pageSize, (lastAbs - firstAbs + 1) * PREFETCH_SCREENS);
    let lo = Math.max(this.windowStart, firstAbs - pad);
    let hi = Math.min(this.windowStart + this.windowRowCount() - 1, lastAbs + pad);
    if (this.rowCount !== null) hi = Math.min(hi, this.rowCount - 1);
    if (hi < lo) return;
    const page = this.pageSize;
    let start = Math.floor(lo / page) * page;
    const end = Math.floor(hi / page) * page;
    for (; start <= end; start += page) this._request(start);
  }

  _request(start) {
    const [f0, f1] = this.fetchRange;
    this._requestRange(start, f0, f1, this._fetchColumns());
  }

  _requestRange(start, f0, f1, cols) {
    const key = `${start}|${f0}|${f1}`;
    if (this.inFlight >= 3 || this.closed || this.windows.has(key) || this.pending.has(key)) return;
    const rc = this.rowCount;
    if (rc !== null && start >= rc) return;
    const windowEnd = this.windowStart + this.windowRowCount();
    const length = Math.min(this.pageSize, (rc !== null ? rc : windowEnd) - start);
    if (length <= 0) return;

    const gen = this.fetchGen;
    this.inFlight++;
    this.pending.add(key);
    api().fetch_window(this.tab.id, start, length, this.sortSpecs, cols)
      .finally(() => { this.inFlight--; })
      .then((res) => {
        if (this.closed) return;
        if (gen !== this.fetchGen) { this._scheduleRender(); return; }
        this.pending.delete(key);
        if (!res.ok) { toast(`${this.tab.name}: ${res.error}`); return; }
        if (res.start !== start) return;
        this.windows.set(key, { start, rows: res.rows });
        this._renderKey = null;  // fresh data → rebuild visible rows once
        this._evict();
        this.render();
        this._updateStatus();
      })
      .catch((err) => {
        if (gen !== this.fetchGen) { this._scheduleRender(); return; }
        this.pending.delete(key);
        if (!this.closed) toast(`${this.tab.name}: ${err?.message ?? err}`);
      });
  }

  _evict() {
    const [vf, vl] = this._viewportAbsRange();
    const lo = Math.max(this.windowStart, vf - this.pageSize * 2);
    const hi = vl + this.pageSize * 2;
    const mid = (vf + vl) / 2;
    const suffix = "|" + this.fetchRange.join("|");
    const cur = [];
    const other = [];
    for (const [key, win] of this.windows.entries()) {
      const start = Number(key.split("|")[0]);
      const e = {
        key,
        outside: start + win.rows.length < lo || start > hi,
        dist: Math.abs(start + this.pageSize / 2 - mid),
      };
      (key.endsWith(suffix) ? cur : other).push(e);
    }
    const keep = new Set();
    for (const e of cur.filter((x) => !x.outside)
        .sort((a, b) => a.dist - b.dist).slice(0, MAX_WINDOWS)) keep.add(e.key);
    // keep a couple of older column ranges so scrolling back stays instant
    for (const e of other.filter((x) => !x.outside)
        .sort((a, b) => a.dist - b.dist).slice(0, 2)) keep.add(e.key);
    for (const key of [...this.windows.keys()]) {
      if (!keep.has(key)) this.windows.delete(key);
    }
  }

  _invalidateData() {
    this.fetchGen += 1;
    this._renderKey = null;
    this.windows.clear();
    this.pending.clear();
  }

  /* -------------------------------------------------------- rendering */

  render() {
    if (this.closed || this.restoring || !tabIsVisible(this.tab.id)) return;
    this._shiftScrollWindow();
    this._syncFetchRange();  // may re-window columns; rows re-request below
    const [first, last] = this._viewportAbsRange();
    // Fetching/prefetching runs every frame; row DOM is only rebuilt when the
    // visible band, fetch range or layout actually changed — scrolling over
    // unchanged rows must not rebuild (or hitch on) placeholder content.
    this.ensureRows(first, last);
    this._prefetchNeighborRange(first, last);
    scheduleStats(this);
    this.headerWrap.scrollLeft = this.viewport.scrollLeft;
    this.statsEl.scrollLeft = this.viewport.scrollLeft;
    const key = `${first}|${last}|${this.windowStart}|${this.pageSize}|` +
      `${this.fetchRange.join(",")}|${this.fetchGen}|${this.rowCount}`;
    if (key === this._renderKey) return;
    this._renderKey = key;
    this._renderRows(first, last);
  }

  _scheduleRender() {
    if (this._ticking) return;
    this._ticking = true;
    requestAnimationFrame(() => { this._ticking = false; this.render(); });
  }

  _viewportAbsRange() {
    const firstInWindow = Math.floor(this.viewport.scrollTop / ROW_H);
    const count = Math.ceil(this.viewport.clientHeight / ROW_H);
    return [this.windowStart + firstInWindow, this.windowStart + firstInWindow + count];
  }

  _renderRows(firstAbs, lastAbs) {
    const wr = this.windowRowCount();
    if (wr <= 0) { this.sizer.innerHTML = ""; return; }
    const lo = Math.max(this.windowStart, firstAbs - OVERSCAN);
    const hi = Math.min(this.windowStart + wr - 1, lastAbs + OVERSCAN);
    if (hi < lo) { this.sizer.innerHTML = ""; return; }
    const parts = [];
    const [first, last] = this.fetchRange;
    const before = this._rangePixels(0, first - 1);
    const after = this._rangePixels(last + 1, this.colOrder.length - 1);
    const gap = width => `<div class="cell gap" style="width:${width}px"></div>`;
    for (let r = lo; r <= hi; r += 1) {
      const y = (r - this.windowStart) * ROW_H;
      const cells = [`<div class="rownum" style="width:${NUM_W}px">${fmt(r)}</div>`];
      if (before) cells.push(gap(before));
      for (let di = first; di <= last; di++) {
        cells.push(this._cellHtml(r, this.colOrder[di]));
      }
      if (after) cells.push(gap(after));
      parts.push(`<div data-row="${r}" class="row${this.match === r ? " found" : ""}${r & 1 ? " odd" : ""}" style="top:${y}px">${cells.join("")}</div>`);
    }
    this.sizer.innerHTML = parts.join("");
  }

  _cellHtml(row, colIdx) {
    const w = this.colWidths[colIdx];
    const v = this.valueAt(row, colIdx);
    const selected = this.matchColumn === colIdx && (this.match == null || this.match === row);
    let cls = selected ? "cell found-column" : "cell";
    let content = "";
    if (v === undefined) {
      cls += " loading";
      content = "…";
    } else if (v === null) {
      cls += " null";
      content = "∅";
    } else if (typeof v === "boolean") {
      cls += " bool";
      content = v ? "true" : "false";
    } else if (v === "") {
      cls += " empty";
      content = '""';
    } else {
      if (typeof v === "number" || /^(Int|UInt|Float|Decimal)/.test(this.info.columns[colIdx].dtype)) {
        cls += " num";
      }
      const text = cellText(v);
      content = text.length > MAX_DISPLAY_LEN ? text.slice(0, MAX_DISPLAY_LEN) + "…" : text;
    }
    const hint = v === undefined ? "" : ' title="Double-click to inspect and copy"';
    return `<div class="${cls}" data-column="${colIdx}" style="width:${w}px"${hint}>${escapeHtml(content)}</div>`;
  }

  _updateSizer() {
    this.sizer.style.height = `${this.windowRowCount() * ROW_H}px`;
    this.sizer.style.width = `${this.totalWidth()}px`;
  }

  totalWidth() {
    return NUM_W + this._offsets.at(-1);
  }

  renderHeader() {
    this._indexColumns();
    this.header.style.width = `${this.totalWidth()}px`;
    const numhead = `<div class="numhead" style="width:${NUM_W}px">#</div>`;
    this.header.innerHTML = numhead + this.colOrder.map((colIdx, displayIdx) => {
      const col = this.info.columns[colIdx];
      const specIdx = this.sortSpecs.findIndex((s) => s.column === col.name);
      let arrow = "";
      if (specIdx !== -1) {
        const dir = this.sortSpecs[specIdx].descending ? "▼" : "▲";
        const ord = this.sortSpecs.length > 1 ? `<sup>${specIdx + 1}</sup>` : "";
        arrow = `<span class="arrow">${dir}${ord}</span>`;
      }
      return (
        `<div class="hcell${this.matchColumn === colIdx ? " found-column" : ""}" data-display="${displayIdx}" ` +
        `style="width:${this.colWidths[colIdx]}px" ` +
        `title="${escapeHtml(col.name)} — ${escapeHtml(col.dtype)}">` +
        `<span class="cname">${escapeHtml(col.name)}</span>${arrow}` +
        `<span class="dtype">${escapeHtml(col.dtype)}</span>` +
        `<span class="grip" title="drag to resize · double-click to fit"></span></div>`
      );
    }).join("");
    this.renderStats();
  }

  /* ----------------------------------------------------------- status */

  _updateStatus() {
    if (this.closed || state.active !== this.tab.id) return;
    const bits = [this.tab.info.name];
    if (this.info.files > 1) bits.push(fmt(this.info.files) + " files");
    if (this.rowCount === null) {
      bits.push("counting rows…");
    } else {
      const filtered = this.filters.length && this.totalRows != null;
      const rows = filtered ? fmt(this.rowCount) + " of " + fmt(this.totalRows) : fmt(this.rowCount);
      bits.push(`${rows} rows × ${fmt(this.columns.length)} cols · ${fmtBytes(this.info.size)}`);
    }
    const [vf0, vf1] = this._viewportAbsRange();
    let lo = null;
    let hi = null;
    for (const win of this.windows.values()) {
      const start = win.start;  // map keys are strings; row info lives on win
      const end = start + win.rows.length - 1;
      if (end < vf0 || start > vf1) continue;  // only windows touching the viewport
      lo = lo === null ? start : Math.min(lo, start);
      hi = hi === null ? end : Math.max(hi, end);
    }
    if (lo !== null) bits.push(`rows ${fmt(lo)}–${fmt(hi)} loaded`);
    $("#status-left").textContent = bits.join("  ·  ");
  }

  /* ----------------------------------------------------------- filters */

  async applyFilters(payload = this.filters) {
    if (this.filtering) return false;
    this.filtering = true;
    this.updateTools();
    try {
      const res = await api().set_filters(this.tab.id, payload);
      if (this.closed) return false;
      if (!res.ok) throw Error(res.error);
      this.filters = payload;
      this.rowCount = res.count;
      if (!payload.length) this.totalRows = res.count;
      this.emptyMsg.classList.toggle("hidden", res.count !== 0);
      this.emptyMsg.textContent = payload.length ? "No rows match these filters" : "Empty dataset";
      this.windowStart = 0;
      this.statsGen++;
      this.stats = {};
      this.statsFetching.clear();
      this._invalidateData();
      this.resetSearch();
      this.viewport.scrollTop = 0;
      this._updateSizer();
      this.renderHeader();
      this.render();
      this._updateStatus();
      if (!this.restoring) saveSession();
      return true;
    } catch (error) {
      if (this.filterError) this.filterError.textContent = error.message;
      else toast(String(error));
      return false;
    } finally {
      this.filtering = false;
      this.updateTools();
    }
  }

  clearFilters() { return this.applyFilters([]); }

  /* -------------------------------------------------- stats summary row */

  renderStats() {
    let html = `<div class="numhead" style="width:${NUM_W}px">${statsHeading()}</div>`;
    for (const index of this.colOrder) {
      const {body, title} = statsContent(this, index);
      const cls = this.stats[index] ? "scell" : "scell loading";
      html += `<div class="${cls}" style="width:${this.colWidths[index]}px" ` +
        `title="${escapeHtml(title)}">${body}</div>`;
    }
    this.statsEl.innerHTML = html;
    this.statsEl.scrollLeft = this.viewport.scrollLeft;
  }

  fmtNum(v) {
    if (typeof v === "number") {
      const a = Math.abs(v);
      if (a !== 0 && (a < 0.001 || a >= 100000)) return v.toExponential(2);
      return String(Math.round(v * 1000) / 1000);
    }
    return escapeHtml(String(v).slice(0, 24));
  }

  /* --------------------------------------------------- column auto-fit */

  autoFitColumn(colIdx) {
    let len = this.columns[colIdx].length;  // this.columns holds name strings
    const pos = this.posInFetch[colIdx];
    if (pos !== undefined) {
      for (const [key, win] of this.windows) {
        if (key !== this._wkey(win.start)) continue;
        const rows = win.rows.length > 300 ? win.rows.slice(0, 300) : win.rows;
        for (const row of rows) {
          const v = row[pos];
          if (v === null || v === undefined) continue;
          const s = cellText(v);
          if (s.length > len) len = s.length;
        }
        if (len > 60) break;  // wide enough already, stop scanning
      }
    }
    this.colWidths[colIdx] = Math.max(
      MIN_COL_W, Math.min(MAX_COL_W, Math.round(len * 7.5) + 28));
    this.renderHeader();
    this.render();
    this._updateSizer();
    saveSession();
  }

  /* ----------------------------------------------------------- sorting */

  cycleSort(name, additive = false) {
    const idx = this.sortSpecs.findIndex((s) => s.column === name);
    if (additive) {
      if (idx === -1) this.sortSpecs = [...this.sortSpecs, { column: name, descending: false }];
      else if (!this.sortSpecs[idx].descending) {
        this.sortSpecs = this.sortSpecs.map((s, i) =>
          i === idx ? { column: name, descending: true } : s);
      } else {
        this.sortSpecs = this.sortSpecs.filter((_, i) => i !== idx);
      }
    } else if (idx === -1) {
      this.sortSpecs = [{ column: name, descending: false }];
    } else if (!this.sortSpecs[idx].descending) {
      this.sortSpecs = [{ column: name, descending: true }];
    } else {
      this.sortSpecs = [];
    }
    this.resetSearch();
    this._invalidateData();
    this.windowStart = 0;
    this.viewport.scrollTop = 0;
    this.renderHeader();
    this.render();
    this._updateStatus();
    saveSession();
  }

  /* ------------------------------------------------- column drag/resize */

  _onHeaderMouseDown(e) {
    const cell = e.target.closest(".hcell");
    if (!cell || this.closed) return;
    e.preventDefault();
    const displayIdx = Number(cell.dataset.display);
    const colIdx = this.colOrder[displayIdx];
    const rect = cell.getBoundingClientRect();
    const isResize = e.target.closest(".grip") !== null || e.clientX > rect.right - 6;
    if (isResize) document.body.classList.add("resizing");
    this._drag = {
      displayIdx,
      colIdx,
      startX: e.clientX,
      startY: e.clientY,
      startWidth: this.colWidths[colIdx],
      mode: isResize ? "resize" : "drag",
      moved: false,
      insertAt: undefined,
    };
    if (!isResize) {
      this._ghost = document.createElement("div");
      this._ghost.id = "col-ghost";
      this._ghost.textContent = this.columns[colIdx];
      document.body.appendChild(this._ghost);
      this._indicator = document.createElement("div");
      this._indicator.id = "col-indicator";
      this.header.appendChild(this._indicator);
      this._ghost.style.left = `${e.clientX + 12}px`;
      this._ghost.style.top = `${e.clientY - 12}px`;
    }
    window.addEventListener("mousemove", this._boundMouseMove);
    window.addEventListener("mouseup", this._boundMouseUp);
  }

  _onHeaderMouseMove(e) {
    const d = this._drag;
    if (!d) return;
    const dx = e.clientX - d.startX;
    if (Math.abs(dx) > 3 || Math.abs(e.clientY - d.startY) > 3) d.moved = true;
    if (!d.moved) return;

    if (d.mode === "resize") {
      this.colWidths[d.colIdx] = Math.max(
        MIN_COL_W, Math.min(MAX_COL_W, d.startWidth + dx));
      this._indexColumns();
      this.header.style.width = this.totalWidth() + "px";
      // NOTE: header.children[0] is the sticky “#” head — query .hcell cells.
      const cell = this.header.querySelectorAll(".hcell")[d.displayIdx];
      if (cell) cell.style.width = `${this.colWidths[d.colIdx]}px`;
      // keep the stats summary row aligned with the header while resizing
      const scell = this.statsEl.children[d.displayIdx + 1];
      if (scell) scell.style.width = `${this.colWidths[d.colIdx]}px`;
      this._updateSizer();
      this._scheduleRender();
      return;
    }

    // column drag: move ghost, show drop indicator
    this._ghost.style.left = `${e.clientX + 12}px`;
    this._ghost.style.top = `${e.clientY - 12}px`;
    const cells = [...this.header.querySelectorAll(".hcell")];
    let insertAt = cells.length;
    for (let i = 0; i < cells.length; i += 1) {
      const r = cells[i].getBoundingClientRect();
      if (e.clientX < r.left + r.width / 2) { insertAt = i; break; }
    }
    d.insertAt = insertAt;
    const x = insertAt < cells.length
      ? cells[insertAt].offsetLeft
      : this.totalWidth();
    this._indicator.style.left = `${x}px`;
  }

  _onHeaderMouseUp(e) {
    const d = this._drag;
    this._drag = null;
    document.body.classList.remove("resizing");
    window.removeEventListener("mousemove", this._boundMouseMove);
    window.removeEventListener("mouseup", this._boundMouseUp);
    if (!d) return;

    if (d.mode === "resize") { this.render(); saveSession(); return; }

    this._ghost?.remove();
    this._indicator?.remove();
    this._ghost = this._indicator = null;

    if (!d.moved) {
      // plain click → sort
      this.cycleSort(this.columns[d.colIdx], e?.shiftKey ?? false);
      return;
    }
    if (d.insertAt === undefined) return;
    let to = d.insertAt;
    if (to > d.displayIdx) to -= 1;
    if (to === d.displayIdx) return;
    const [moved] = this.colOrder.splice(d.displayIdx, 1);
    this.colOrder.splice(to, 0, moved);
    this.fetchRange = null;   // display order changed → fetch set is stale
    this._invalidateData();
    this.renderHeader();
    this.render();
    saveSession();
  }

  /* ------------------------------------------------------ navigation */

  _shiftScrollWindow() {
    // Stay below the browser height limit. Move the origin and scroll offset
    // together so even a partially visible row stays in the same position.
    const maxStart = this.rowCount - CAP_ROWS;
    if (maxStart <= 0) return;
    const {scrollTop, clientHeight} = this.viewport;
    const margin = 2 * clientHeight;
    if (scrollTop > margin && scrollTop + clientHeight < CAP_ROWS * ROW_H - margin) return;
    const first = this.windowStart + Math.floor(scrollTop / ROW_H);
    const start = Math.max(0, Math.min(maxStart, first - CAP_ROWS / 2));
    if (start === this.windowStart) return;
    const delta = this.windowStart - start;
    this.windowStart = start;
    this.viewport.scrollTop = scrollTop + delta * ROW_H;
  }

  highlightColumn(index) {
    const headers = this.header.children;
    if (this.matchColumn != null) {
      headers[this.colOrder.indexOf(this.matchColumn) + 1]?.classList.remove("found-column");
    }
    this.matchColumn = index;
    this._renderKey = null;
    if (index == null) return;
    const display = this.colOrder.indexOf(index);
    headers[display + 1]?.classList.add("found-column");
    const left = this._offsets[display];
    const space = this.viewport.clientWidth - NUM_W - this.colWidths[index];
    this.viewport.scrollLeft = Math.max(0, left - Math.max(0, space / 2));
    this.fetchRange = null;
  }

  goToRow(row) {
    if (this.rowCount !== null) {
      row = Math.max(0, Math.min(row, this.rowCount - 1));
    }
    if (row < this.windowStart || row >= this.windowStart + CAP_ROWS) {
      this.windowStart = Math.max(0, Math.min(this.rowCount - CAP_ROWS, row - CAP_ROWS / 2));
      this.viewport.scrollTop = 0;
      this._updateSizer();
    }
    const target = (row - this.windowStart) * ROW_H - this.viewport.clientHeight / 2;
    this.viewport.scrollTop = Math.max(0, target);
    this.render();
    this._updateStatus();
  }

  setPageSize(n) {
    this.pageSize = n;
    this._invalidateData();
    this._updateSizer();
    this.render();
  }

  destroy() {
    this.closed = true;
    clearTimeout(this.statsTimer);
    this._ro?.disconnect();
    window.removeEventListener("mousemove", this._boundMouseMove);
    window.removeEventListener("mouseup", this._boundMouseUp);
    this._ghost?.remove();
    this._indicator?.remove();
  }
}

/* ----------------------------------------------------------- tab logic */

function activeTab() {
  return state.tabs.find((t) => t.id === state.active) ?? null;
}

function makeTabEl(tab) {
  const el = document.createElement("div");
  el.className = "tab";
  el.title = tab.info ? tab.info.path : tab.path;
  el.innerHTML =
    `<button class="name">${escapeHtml(tab.name)}</button>` +
    `<button class="close" title="Close tab">×</button>`;
  el.draggable = !tab.missing;
  el.addEventListener("dragstart", event => splitDrag.start(event, tab));
  el.addEventListener("dragend", () => splitDrag.finish());
  el.addEventListener("click", () => activateTab(tab.id));
  el.addEventListener("auxclick", (e) => {
    if (e.button === 1) { e.preventDefault(); closeTab(tab.id); }
  });
  $(".close", el).addEventListener("click", (e) => {
    e.stopPropagation();
    closeTab(tab.id);
  });
  $("#tabbar").appendChild(el);
  tab.el = el;

  const pane = document.createElement("div");
  pane.className = "pane";
  const focus = () => {
    if (tabIsVisible(tab.id) && state.active !== tab.id) activateTab(tab.id);
  };
  pane.addEventListener("pointerdown", focus, true);
  pane.addEventListener("focusin", focus);
  tab.caption = uiNode("div", null, "pane-caption");
  tab.caption.title = tab.path;
  tab.caption.hidden = true;
  $("#tabcontent").appendChild(pane);
  tab.pane = pane;
}

/* Pane shown for tabs whose file is currently unavailable. */
function mountMissingPane(tab) {
  tab.pane.innerHTML = `
    <div class="missing">
      <div class="missing-icon">⚠</div>
      <div class="missing-title">File not found</div>
      <div class="missing-path">${escapeHtml(tab.path)}</div>
      <div class="missing-hint">The tab stays open. Retry once the file is back, or remove it.</div>
      <div class="missing-actions">
        <button class="ctl" data-act="retry">Retry</button>
        <button class="ctl" data-act="remove">Remove tab</button>
      </div>
    </div>`;
  tab.pane.querySelector('[data-act="retry"]')
    .addEventListener("click", () => reviveTab(tab));
  tab.pane.querySelector('[data-act="remove"]')
    .addEventListener("click", () => closeTab(tab.id));
}

function mountGridPane(tab) {
  tab.pane.innerHTML = "";
  tab.pane.append(tab.caption);
  tab.grid = new Grid(tab);
}

async function openPath(path, opts = {}) {
  const existing = state.tabs.find((t) => t.path === path);
  if (existing) { if (!opts.restoring) activateTab(existing.id); return; }

  const id = `tab-${(state.tabCounter += 1)}`;
  const res = await api().register_file(id, path);
  const tab = {
    id,
    path,
    view: opts.view ?? {},
    name: res.ok ? res.info.name : path.split(/[\\/]/).pop(),
    info: res.ok ? res.info : null,
    missing: !res.ok,
  };
  makeTabEl(tab);

  if (!res.ok) {
    if (!opts.allowMissing) {
      tab.el.remove();
      tab.pane.remove();
      toast(res.error);
      return;
    }
    mountMissingPane(tab);   // file gone: keep the tab, flag it
  }

  state.tabs.push(tab);
  $("#welcome").classList.add("hidden");
  if (!opts.restoring) activateTab(id);
}

/* Re-check a missing tab; revive it in place if the file came back. */
async function reviveTab(tab) {
  const res = await api().register_file(tab.id, tab.path);
  if (!res.ok) { toast(res.error, "error"); return; }
  tab.missing = false;
  tab.info = res.info;
  tab.name = res.info.name;
  tab.el.title = res.info.path;
  tab.el.draggable = true;
  mountGridPane(tab);
  activateTab(tab.id);
  toast(`restored ${tab.name}`, "info");
}

function activateTab(id) {
  const tab = state.tabs.find(item => item.id === id);
  if (!tab) return;
  if (state.split && !tabIsVisible(id)) {
    if (tab.missing) state.split = null;
    else state.split.ids = state.split.ids.map(shown => shown === state.active ? id : shown);
  }
  state.active = id;
  refreshPanes();
  if (tab.missing) {
    $("#status-left").textContent = "File not available";
    toast(`file not available: ${tab.name} — ${tab.path}`, "error");
  }
  tab.grid?._updateStatus();
  saveSession();
}

function closeTab(id) {
  const i = state.tabs.findIndex((t) => t.id === id);
  if (i === -1) return;
  const tab = state.tabs[i];
  const peer = state.split && tabIsVisible(id) && visibleTabs().find(item => item !== tab);
  if (peer) state.split = null;
  tab.grid?.destroy();
  api().close_tab(id);  // fire and forget
  tab.el.remove();
  tab.pane.remove();
  state.tabs.splice(i, 1);
  const next = peer || activeTab() || state.tabs[Math.min(i, state.tabs.length - 1)];
  if (next) activateTab(next.id);
  else {
    state.active = null;
    refreshPanes();
    $("#welcome").classList.remove("hidden");
    $("#status-left").textContent = "Ready";
    saveSession();
  }
}

/* ------------------------------------------------------- drag & drop UI */

window.pvDropFiles = async (paths) => {
  for (const p of paths) {
    await openPath(p);
  }
};

const splitDrag = setupSplitDrag();
$("#btn-split").onclick = openSplitMenu;

let dragDepth = 0;
document.addEventListener("dragenter", (e) => {
  if (splitDrag.over(e) || !Array.from(e.dataTransfer?.types ?? []).includes("Files")) return;
  e.preventDefault();
  dragDepth += 1;
  $("#drop-overlay").classList.remove("hidden");
});
document.addEventListener("dragover", (e) => {
  if (splitDrag.over(e) || !Array.from(e.dataTransfer?.types ?? []).includes("Files")) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
});
document.addEventListener("dragleave", () => {
  dragDepth -= 1;
  if (dragDepth <= 0) {
    dragDepth = 0;
    $("#drop-overlay").classList.add("hidden");
  }
});
document.addEventListener("drop", (e) => {
  if (splitDrag.drop(e)) return;
  e.preventDefault();
  dragDepth = 0;
  $("#drop-overlay").classList.add("hidden");
});

/* ------------------------------------------------------ toolbar & keys */

async function openDialog(folder = false) {
  try {
    const res = folder === true ? await api().open_folder_dialog() : await api().open_file_dialog();
    if (res.ok) {
      for (const p of res.paths) await openPath(p);
    } else {
      toast(res.error);
    }
  } catch (err) {
    toast(String(err?.message ?? err));
  }
}

function showGotoModal() {
  const tab = activeTab();
  if (!tab?.grid) return;
  const rc = tab.grid.rowCount;
  const input = $("#modal-input");
  input.value = rc !== null ? String(Math.floor(rc / 2)) : "0";
  input.max = rc !== null ? String(Math.max(0, rc - 1)) : "";
  $("#modal-backdrop").classList.remove("hidden");
  input.focus();
  input.select();
}

function commitModal() {
  const tab = activeTab();
  const n = Number($("#modal-input").value);
  hideModal();
  if (tab?.grid && Number.isFinite(n)) tab.grid.goToRow(Math.floor(n));
}

function hideModal() {
  $("#modal-backdrop").classList.add("hidden");
}

$("#btn-open").addEventListener("click", openDialog);
$("#btn-folder").onclick = () => openDialog(true);
const appearance = setupAppearance();
$("#btn-reset").addEventListener("click", resetView);

function resetView() {
  const tab = activeTab();
  if (!tab?.grid) return;
  if (state.split) {
    state.split = null;
    activateTab(tab.id);
  }
  const g = tab.grid;
  if (g.filtering || g.restoring) return;
  g.colOrder = g.columns.map((_, i) => i);
  g.colWidths = g.columns.map(() => DEFAULT_COL_W);
  g.sortSpecs = [];
  g.fetchRange = null;
  g.resetSearch();
  g.windowStart = 0;
  g._invalidateData();
  g.renderHeader();
  g._updateSizer();
  g.viewport.scrollTop = 0;
  g.clearFilters();  // re-fetches unfiltered count + windows
  g.render();
  g._updateStatus();
  toast("view reset — order, widths, sorting and filters restored", "info");
}
$("#modal-ok").addEventListener("click", commitModal);
$("#modal-cancel").addEventListener("click", hideModal);
$("#modal-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") commitModal();
});
$("#page-size").addEventListener("change", (e) => {
  state.pageSize = Number(e.target.value);
  for (const t of state.tabs) t.grid?.setPageSize(state.pageSize);
  saveSession();
});

document.addEventListener("keydown", (e) => {
  if ($("dialog[open]")) return;
  if (e.key === "Escape") { hideModal(); return; }
  if (!(e.ctrlKey || e.metaKey)) return;
  const k = e.key.toLowerCase();
  if (k === "o") { e.preventDefault(); openDialog(); }
  else if (k === "f") {
    e.preventDefault();
    activeTab()?.grid?.focusSearch(e.shiftKey ? "all" : e.altKey ? "names" : "rows");
  }
  else if (k === "g") { e.preventDefault(); showGotoModal(); }
  else if (k === "w") { e.preventDefault(); if (state.active) closeTab(state.active); }
});

/* ------------------------------------------------------------- startup */

async function init() {
  if (state.initialized) return;
  state.initialized = true;
  try {
    const res = await api().app_info();
    appearance.restore(res.info.theme, res.info.accent);
    $("#status-right").textContent =
      `polars ${res.info.polars} · ${res.info.threads} threads · pv ${res.info.pv}`;
  } catch { /* non-fatal */ }
  let paths = [];
  try {
    paths = await api().get_initial_paths();
  } catch { /* non-fatal */ }
  await restoreTabs(paths);

  if (!state.tabs.length) $("#welcome").classList.remove("hidden");
}

if (window.pywebview?.api) {
  init();
} else {
  window.addEventListener("pywebviewready", init);
  const iv = setInterval(() => {
    if (window.pywebview?.api) { clearInterval(iv); init(); }
  }, 100);
}

/* Debug/automation handle (used by scripts/gui_check.py). */
window.pv = { state, openPath, activateTab, closeTab, activeTab };