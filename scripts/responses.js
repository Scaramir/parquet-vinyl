/* Run inside the desktop webview or the Node grid harness. */
async function measureResponses(repeat, headless = false) {
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));

  async function until(predicate, label) {
    const end = performance.now() + 15000;
    while (!predicate()) {
      if (performance.now() > end) throw Error("Timed out waiting for " + label);
      await frame();
    }
  }
  await until(() => window.pv.activeTab()?.grid?.rowCount === 3000000, "demo_data/big.parquet");

  const grid = window.pv.activeTab().grid;
  const samples = {};

  function ready(row, id) {
    const [first, last] = grid._viewportAbsRange();
    if (grid.filtering || first !== row || grid.valueAt(row, 0) !== id ||
      !grid.windowFor(last)) return false;
    if (headless) {
      return grid.sizer.innerHTML.includes('data-row="' + last + '"') &&
        !grid.sizer.innerHTML.includes('class="cell loading"');
    }
    const cell = grid.sizer.querySelector('[data-row="' + row + '"] .cell');
    const tail = grid.sizer.querySelector('[data-row="' + last + '"]');
    return cell && tail && !grid.sizer.querySelector(".cell.loading") &&
      cell.getBoundingClientRect().height > 0;
  }

  async function timed(label, action, done) {
    const start = performance.now();
    await action();
    await until(done, label);
    // Allow a paint opportunity once the populated viewport has been observed.
    if (!headless) await frame();
    (samples[label] ??= []).push(performance.now() - start);
    await until(() => !grid.inFlight, "prefetch");
  }

  async function scroll(label, row, id, cached) {
    if (Boolean(grid.windowFor(row)) !== cached) throw Error("Unexpected cache state for " + label);
    await timed(label, () => {
      grid.viewport.scrollTop = row * ROW_H;
      if (headless) grid.viewport.listeners.scroll();
    }, () => ready(row, id));
  }

  async function filter(column, op, value, count, id) {
    const rules = [{ column, op, value }];
    const start = performance.now();
    await timed("Apply " + column + " filter", async () => {
      if (!await grid.applyFilters(rules)) throw Error("Filter failed on " + column);
    }, () => grid.rowCount === count && ready(0, id));
    // Keep the first visible result separate from the full background scan.
    const label = column + " filter with full stats";
    await until(() => grid.columns.every((_, i) => grid.stats[i]?.rows === count), label);
    if (!headless) await frame();
    (samples[label] ??= []).push(performance.now() - start);
  }

  await until(() => ready(0, 0) && !grid.inFlight, "first rows");

  for (let run = 0; run <= repeat; run++) {
    await scroll("Scroll 20 rows (cached)", 20, 20, true);
    await scroll("Scroll to row 500000", 500000, 500000, false);
    await filter("id", "gte", "1500000", 1500000, 1500000);
    await filter("category", "eq", "cat_7", 60000, 7);
    await scroll("Filtered scroll to row 40000", 40000, 2000007, false);
    await grid.clearFilters();
    await until(() => ready(0, 0) && !grid.inFlight, "reset");
  }
  for (const values of Object.values(samples)) values.shift();

  return samples;
}
