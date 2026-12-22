"use strict";

const STATS_PREVIEW_ROWS = 8192;
const STATS_BATCH = 8;

function previewStats(grid) {
  return !grid.statsEnabled && grid.rowCount > STATS_PREVIEW_ROWS &&
    (grid.totalRows > CAP_ROWS || grid.info.size > AUTO_STATS_BYTES);
}

function statsHeading(grid) {
  const jump = '<button class="goto-row" title="Go to row (Ctrl+G)" aria-keyshortcuts="Control+G">Go to row…</button>';
  if (!previewStats(grid)) return jump;
  return jump + '<span>First ' + fmt(STATS_PREVIEW_ROWS) + '</span>' +
    '<button class="full-stats" title="Calculate statistics over all filtered rows">Full stats</button>';
}

function miniHistogram(stats, index, name) {
  const bins = stats.bins;
  if (!bins?.length) return "";
  const peak = Math.max(...bins);
  if (!peak) return "";
  // One path for all bars. Give non-empty tail bins a minimum visible height.
  const path = bins.map((n, i) => {
    if (!n) return "";
    const height = Math.max(1, Math.round(18 * n / peak));
    return "M" + (8 * i) + " 19v-" + height + "h7v" + height + "Z";
  }).join("");
  return `<button class="mini-hist" data-plot="${index}" aria-label="Plot ${escapeHtml(name)}">` +
    `<svg viewBox="0 0 ${bins.length * 8} 20" preserveAspectRatio="none" aria-hidden="true">` +
    `<path d="${path}"/></svg></button>`;
}

function statsContent(grid, index) {
  const stats = grid.stats[index];
  if (!stats) return {body:"…", title:""};
  const rows = stats.rows ?? grid.rowCount;
  const column = grid.info.columns[index];
  const histogram = miniHistogram(stats, index, column.name);
  const title = [
    summaryTooltip(column, stats, rows),
    rows < grid.rowCount ? "First " + fmt(rows) + " matching rows in source order" : "",
    histogram ? fmt(stats.bins.reduce((a, b) => a + b, 0)) +
      " finite values · click histogram to plot" : "",
  ].filter(Boolean).join("\n");
  const lines = [histogram];
  if (stats.min != null || stats.max != null) {
    lines.push(`<div>min ${grid.fmtNum(stats.min)} · max ${grid.fmtNum(stats.max)}</div>`);
    if (stats.median != null || stats.mean != null) {
      const mark = stats.median_estimated ? "≈ " : "";
      const median = stats.median == null ? "" :
        `<span>Median ${mark}${grid.fmtNum(stats.median)}</span>`;
      const mean = stats.mean == null ? "" : `<span>μ ${grid.fmtNum(stats.mean)}</span>`;
      lines.push(`<div class="central-values">${median}${mean}</div>`);
    }
  }
  lines.push(`<div class="${missingCount(stats) ? "missing-values" : "sdim"}">` +
    escapeHtml(missingSummary(stats, rows)) + "</div>");
  return {body:lines.join(""), title};
}

function visibleStatsBatch(grid) {
  if (grid.closed || grid.restoring || grid.filtering || state.active !== grid.tab.id ||
      grid.rowCount == null || !grid.fetchRange || grid.statsFetching.size) return [];
  const [first, last] = grid._viewportAbsRange();
  const end = Math.min(last, grid.windowStart + grid.windowRowCount() - 1);
  if (grid.rowCount && (!grid.windowFor(first) || !grid.windowFor(end))) return [];
  const [left, right] = grid._visibleDisplayRange();
  return grid.colOrder.slice(left, right + 1).filter(i => !grid.stats[i]).slice(0, STATS_BATCH);
}

function scheduleStats(grid) {
  if (grid.statsTimer != null || !visibleStatsBatch(grid).length) return;
  // Wait for paint and let rapid sideways scrolls settle before querying.
  grid.statsTimer = setTimeout(() => {
    grid.statsTimer = null;
    const batch = visibleStatsBatch(grid);
    if (batch.length) fetchStats(grid, batch);
  }, 85);
}

async function fetchStats(grid, batch) {
  const gen = grid.statsGen;
  const preview = previewStats(grid);
  const names = batch.map(i => grid.columns[i]);
  batch.forEach(i => grid.statsFetching.add(i));
  try {
    const res = await api().column_stats(grid.tab.id, names, preview);
    if (grid.closed || gen !== grid.statsGen) return;
    if (!res.ok) throw Error(res.error);
    for (const i of batch) {
      const stats = res.stats[grid.columns[i]];
      if (!stats) throw Error("Missing statistics for " + grid.columns[i]);
      grid.stats[i] = stats;
    }
    // Update just these cells, even on a table with thousands of columns.
    const cells = grid.statsEl.children;
    if (!cells.length) grid.renderStats();
    else {
      const heading = statsHeading(grid);
      if (cells[0].innerHTML !== heading) cells[0].innerHTML = heading;
      for (const i of batch) {
        const cell = cells[grid.colOrder.indexOf(i) + 1];
        const {body, title} = statsContent(grid, i);
        cell.className = "scell";
        cell.innerHTML = body;
        cell.title = title;
      }
    }
    grid.statsEl.scrollLeft = grid.viewport.scrollLeft;
  } catch (error) {
    if (!grid.closed && gen === grid.statsGen) toast(grid.tab.name + " · " + error);
    return;
  } finally {
    if (gen === grid.statsGen) grid.statsFetching.clear();
  }
  scheduleStats(grid);
}
