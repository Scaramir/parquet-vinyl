"use strict";

/* Use the cached window for inspection. Opening a cell never starts a query. */
function cellText(value, pretty = false) {
  if (value === null) return "null";
  if (typeof value === "object") return JSON.stringify(value, null, pretty ? 2 : 0);
  return String(value);
}

function inspectCell(grid, target) {
  const cell = target.closest(".cell[data-column]");
  if (!cell) return;
  const row = Number(cell.parentElement.dataset.row);
  const index = Number(cell.dataset.column);
  const value = grid.valueAt(row, index);
  if (value === undefined) return;
  const column = grid.info.columns[index];
  const dialog = document.createElement("dialog");
  dialog.className = "inspector";
  dialog.setAttribute("aria-label", "Cell details");
  const heading = document.createElement("strong");
  heading.textContent = column.name;
  const meta = document.createElement("div");
  const kind = value === null ? " · null" : value === "" ? " · empty string"
    : column.dtype.startsWith("Binary") ? " · Base64" : "";
  meta.textContent = "Row " + fmt(row) + " · " + column.dtype + kind;
  const content = document.createElement("textarea");
  content.readOnly = true;
  content.spellcheck = false;
  content.setAttribute("aria-label", "Full value");
  content.value = cellText(value, true);
  const actions = document.createElement("div");
  const message = document.createElement("span");
  message.setAttribute("role", "status");
  const copy = control("Copy value", async () => {
    try {
      await navigator.clipboard.writeText(cellText(value, true));
      message.textContent = "Copied";
    } catch {
      content.focus();
      content.select();
      message.textContent = "Value selected. Press Ctrl+C to copy.";
    }
  });
  actions.append(message, copy, control("Close", () => dialog.close()));
  dialog.append(heading, meta, content, actions);
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
  content.focus();
}

function missingCount(stats) {
  return stats.null_count + (stats.nan_count ?? 0);
}

function missingSummary(stats, count) {
  const missing = missingCount(stats);
  if (!count) return "No rows";
  if (missing === 0) return "No missing values";
  const percent = 100 * missing / count;
  const label = percent < 0.1 ? "<0.1" : percent > 99.9 && missing < count ? ">99.9"
    : String(Math.round(percent * 10) / 10);
  return fmt(missing) + " missing · " + label + "%";
}

function summaryTooltip(column, stats, count) {
  const lines = [column.name + " · " + column.dtype, missingSummary(stats, count)];
  if (stats.nan_count != null) {
    lines.push("Null: " + fmt(stats.null_count) + " · NaN: " + fmt(stats.nan_count));
  }
  for (const key of ["min", "max", "mean", "median"]) {
    const label = key === "median" && stats.median_estimated ? "median (estimated) ≈" : key;
    if (stats[key] != null) lines.push(label + "  " + stats[key]);
  }
  return lines.join("\n");
}
