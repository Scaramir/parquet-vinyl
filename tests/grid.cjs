/* Exercise grid startup, windowing and cell inspection without WebView2.
   Run with node tests/grid.cjs from the repository root. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const {document, Element} = require("./grid_dom.cjs");
const names = Array.from({length: 10000}, (_, i) => "field_" + i);
const requests = [];
const statsRequests = [];
let saved, settings;
const stored = {
  filters: [{logic:"xor", rules:[{column:"field_0", op:"eq", value:"x", negate:true}]}],
  sort: [{column:"field_1", descending:true}], widths:{field_2:290},
  plot:{columns:["field_1","field_2","removed"], style:"violin", coverage:"sample"},
};
let copied;
const api = {
  app_info: async () => ({info: {theme: "light"}}),
  get_initial_paths: async () => ["current.pq"],
  get_session_state: async () => ({paths:["earlier.pq"], views:{"earlier.pq":stored}, pageSize:256}),
  register_file: async (id, name) => ({
    ok: true, info: {name, columns: names.map(name => ({name, dtype:"String"}))},
  }),
  save_session: async (paths, options) => {
    saved = Array.from(paths);
    settings = JSON.parse(JSON.stringify(options));
    return true;
  },
  set_filters: async (tab, rules) => {
    assert.equal(JSON.stringify(rules), JSON.stringify(stored.filters));
    return {ok:true, count:2};
  },
  count_rows: async () => ({ok:true, count:4}),
  fetch_window: async (tab, start, length, sort, cols) => {
    requests.push({tab, cols});
    return {ok:true, start, rows: [cols, cols.map(() => ""), cols.map(() => null),
      cols.map(() => ({nested: ["<script>", "18446744073709551615"]}))]};
  },
  column_stats: async (_, cols, preview) => {
    statsRequests.push({cols, preview});
    return {ok:true, stats:Object.fromEntries(cols.map(name =>
      [name, {min:0, max:2, mean:1, median:1, null_count:1, bins:[1,1,1]}]))};
  },
};
const window = {pywebview:{api}};
const context = vm.createContext({
  window, document, setTimeout, clearTimeout, Option: Element, ResizeObserver: class {observe() {}},
  requestAnimationFrame: setImmediate, navigator: {clipboard: {writeText: async v => {copied = v;}}},
});
for (const name of ["tools", "inspect", "session", "compare", "schema_sources", "schema", "mini_stats", "appearance", "split", "app"]) {
  vm.runInContext(fs.readFileSync("src/pv/static/" + name + ".js", "utf8"), context);
}

const tick = () => new Promise(resolve => setImmediate(resolve));
async function run() {
  await tick();
  const [current, earlier] = window.pv.state.tabs;
  assert.deepEqual(saved, ["current.pq", "earlier.pq"]);
  assert.equal(earlier.grid, undefined);
  assert.equal(document.querySelector("#btn-split").hidden, false);
  assert.equal(current.grid.pageSize, 256);
  assert.deepEqual(settings.views["earlier.pq"], stored);
  assert.ok(requests.length && requests.every(r => r.tab === current.id));
  const grid = current.grid;
  assert.equal(grid.valueAt(0, 0), "field_0");
  assert.match(grid.statsEl.innerHTML, /class="numhead"[^>]*><button class="goto-row"/);
  assert.doesNotMatch(grid.statsEl.innerHTML, /Full stats|First 8,192/);
  grid.statsEl.listeners.click({target: {closest: selector => selector === ".goto-row"}});
  assert.equal(document.querySelector("#modal-input").value, String(Math.floor(grid.rowCount / 2)));
  assert.doesNotMatch(grid.statsEl.innerHTML, /1 missing · 25%/);
  await new Promise(resolve => setTimeout(resolve, 125));
  assert.match(grid.statsEl.innerHTML, /1 missing · 25%/);
  assert.match(grid.statsEl.innerHTML, /data-plot="0".*min 0 · max 2/);
  assert.match(grid.statsEl.innerHTML, /Median 1<.*μ 1/);
  const nanStats = {...grid.stats[0], null_count:0, nan_count:2};
  const nanCell = context.statsContent({...grid, stats:[nanStats], fmtNum:String}, 0);
  assert.match(nanCell.body, /missing-values">2 missing · 50%/);
  assert.match(nanCell.title, /Null: 0 · NaN: 2/);
  assert.equal(context.missingSummary({null_count:1, nan_count:2}, 4), "3 missing · 75%");
  assert.equal(context.missingSummary({null_count:0, nan_count:0}, 4), "No missing values");
  const estimated = {...grid.stats[0], median:0, median_estimated:true};
  const cell = context.statsContent({...grid, stats:[estimated], fmtNum:String}, 0);
  assert.match(cell.body, /Median ≈ 0/);
  assert.match(cell.title, /median \(estimated\) ≈  0/);
  assert.equal(statsRequests.length, 1);
  assert.equal(statsRequests[0].cols.length, 6);
  assert.equal(statsRequests[0].preview, false);
  assert.match(grid.sizer.innerHTML, /class="cell empty"/);
  assert.match(grid.sizer.innerHTML, /class="cell null"/);
  assert.doesNotMatch(grid.sizer.innerHTML, /<script>/);
  grid.viewport.scrollLeft = 9500 * 160;
  grid.render();
  await tick();
  assert.equal(grid.valueAt(0, 9500), "field_9500");
  assert.equal(statsRequests.length, 1);
  await new Promise(resolve => setTimeout(resolve, 125));
  assert.equal(statsRequests.length, 2);
  assert.equal(statsRequests[1].cols[0], "field_9500");
  grid.viewport.scrollLeft = 0;
  grid.render();
  await new Promise(resolve => setTimeout(resolve, 125));
  assert.equal(statsRequests.length, 2);
  grid.viewport.scrollLeft = 9500 * 160;
  grid.render();
  await tick();
  assert.ok(requests.every(r => r.cols.length < 40));
  assert.ok((grid.sizer.innerHTML.match(/data-column=/g) || []).length < 160);
  const target = { closest: () => ({dataset:{column:"9500"}, parentElement:{dataset:{row:"3"}}}) };
  const before = requests.length;
  context.inspectCell(grid, target);
  const dialog = document.body.children.at(-1);
  assert.ok(dialog.open);
  await dialog.children[3].children[1].onclick();
  assert.deepEqual(JSON.parse(copied), {nested:["<script>", "18446744073709551615"]});
  assert.equal(requests.length, before);
  [grid.colOrder[1], grid.colOrder[9500]] = [9500, 1];
  grid.colWidths[9500] = 370;
  grid.renderHeader();
  assert.equal(grid._columnAt(529), 1);
  assert.equal(grid._columnAt(530), 2);
  window.pv.activateTab(earlier.id);
  await tick();
  assert.equal(earlier.grid.valueAt(0, 0), "field_0");
  assert.equal(earlier.grid.rowCount, 2);
  assert.equal(earlier.grid.totalRows, 4);
  assert.equal(earlier.grid.filters[0].logic, "xor");
  assert.equal(earlier.grid.colWidths[2], 290);
  assert.equal(earlier.grid.sortSpecs[0].descending, true);
  assert.equal(earlier.grid.plot.style, "violin");
  assert.deepEqual(Array.from(earlier.grid.plot.columns), ["field_1", "field_2"]);
  window.pv.activateTab(current.id);
  const profiles = [];
  api.schema_fields = async () => ({ok:true, fields:names.map(name => ({
    name, kind:"Int64", type:"Int64", numeric:true, children:[],
  }))});
  api.profile_column = async (id, name, full) => {
    profiles.push([name, full]);
    return {ok:true, profile:{rows:100000, sample:100000, finite:100000, nulls:0, nonfinite:0,
      labels:["0","1","2","3","4"], positions:[0,.25,.5,.75,1], curve:[0,1,0]}};
  };
  grid.rowCount = 100000;
  await context.openSchema(grid);
  const schema = document.body.children.at(-1);
  const find = text => schema.descendants().find(n => n.textContent === text);
  const selector = title => schema.descendants().find(n => n.title === title);
  const input = schema.descendants().find(n => n.type === "search");
  assert.ok(find("Show more"));
  input.value = "field_9500";
  input.oninput();
  assert.ok(find("1 of 10,000 columns"));
  assert.equal(profiles.length, 0);
  await find("Plot distribution").onclick();
  assert.deepEqual(profiles, [["field_9500", true]]);
  const style = selector("Plot style");
  style.value = "violin";
  style.onchange();
  assert.ok(schema.descendants().some(n => n["aria-label"]?.includes("Violin")));
  assert.equal(profiles.length, 1);
  const coverage = selector("Rows to profile");
  coverage.value = "sample";
  coverage.onchange();
  await find("Plot distribution").onclick();
  assert.deepEqual(profiles[1], ["field_9500", false]);
  const toggle = name => {
    const checkbox = selector("Compare " + name);
    checkbox.checked = true;
    checkbox.onchange();
  };
  toggle("field_9500");
  input.value = "field_9400";
  input.oninput();
  toggle("field_9400");
  api.comparison_scale = async ranges => ({
    ok:true, labels:["0","4"], spans:ranges.map(() => [0,1]),
  });
  await find("Compare (2)").onclick();
  assert.ok(schema.descendants().some(n => n["aria-label"]?.includes("Stacked violins")));
  assert.equal(profiles.length, 3);
  const comparison = selector("Comparison style");
  comparison.value = "density";
  comparison.onchange();
  assert.ok(schema.descendants().some(n => n["aria-label"]?.includes("Overlaid densities")));
  assert.equal(profiles.length, 3);
  const labels = schema.descendants().filter(n => n.className === "series-label");
  labels[0].onfocus();
  assert.ok(schema.descendants().some(n => n.style?.opacity === ".14"));
  labels[0].onblur();
  assert.ok(!schema.descendants().some(n => n.style?.opacity === ".14"));
  const persisted = settings.views["current.pq"];
  assert.deepEqual(persisted.plot.columns, ["field_9500", "field_9400"]);
  assert.equal(persisted.plot.style, "density");
  assert.equal(persisted.plot.coverage, "sample");
  assert.equal(persisted.widths.field_9500, 370);
  assert.equal(persisted.order[1], "field_9500");
  assert.equal(settings.active, "current.pq");
  assert.deepEqual(settings.views["earlier.pq"].filters, stored.filters);
  input.value = "field_9500";
  input.oninput();
  assert.equal(selector("Compare field_9500").checked, true);
  await find("Copy JSON").onclick();
  assert.equal(JSON.parse(copied).length, 10000);
  find("Show in grid").onclick();
  assert.equal(grid.matchColumn, 9500);
  assert.equal(schema.open, false);
  await context.openSchema(grid, 41);
  await tick();
  assert.deepEqual(profiles.at(-1), ["field_41", false]);
  assert.equal(grid.plot.field, "field_41");
  assert.ok(document.body.children.at(-1).descendants().some(n =>
    n["aria-label"]?.includes("Relative density")));
  grid.totalRows = 3000000;
  grid.rowCount = 1500000;
  grid.info.size = 500000000;
  let resolveStats;
  api.column_stats = (_, cols, preview) => {
    assert.equal(preview, false);
    return new Promise(resolve => { resolveStats = resolve; });
  };
  const pending = context.fetchStats(grid, [41]);
  grid.statsGen++;
  grid.statsFetching.clear();
  grid.stats = {};
  resolveStats({ok:true, stats:{field_41:{bins:[1]}}});
  await pending;
  assert.equal(grid.stats[41], undefined);
  // The actual drag handlers place the second tab and preserve two distinct
  // profile requests when both tables have the same column name.
  const overlay = document.querySelector("#split-drop");
  overlay.getBoundingClientRect = () => ({left:0, top:0, width:1000, height:600});
  const dropEvent = {clientX:995, clientY:300, preventDefault() {},
    target:{closest: () => null}, dataTransfer:{setData() {}}};
  earlier.el.listeners.dragstart(dropEvent);
  assert.equal(overlay.hidden, false);
  document.listeners.dragover(dropEvent);
  assert.equal(overlay.dataset.side, "right");
  document.listeners.drop(dropEvent);
  assert.equal(overlay.hidden, true);
  assert.deepEqual(settings.split, {axis:"columns", paths:["current.pq", "earlier.pq"]});
  const tabbar = document.querySelector("#tabbar");
  assert.equal(tabbar.children.length, 1);
  assert.equal(tabbar.children[0].children[0], current.el);
  assert.equal(tabbar.children[0].children[2], earlier.el);
  current.pane.listeners.pointerdown();
  assert.equal(window.pv.activeTab(), current);
  assert.ok(context.tabIsVisible(earlier.id));
  grid.plot.columns = ["field_1"];
  earlier.grid.plot.columns = ["field_1"];
  const seriesCalls = [];
  const profile = api.profile_column;
  api.profile_column = async (id, name, full) => {
    seriesCalls.push([id, name]);
    return profile(id, name, full);
  };
  await context.openSchema(grid);
  const splitSchema = document.body.children.at(-1);
  const fields = splitSchema.descendants();
  assert.ok(fields.some(node => node.textContent === "Left · current.pq"));
  assert.ok(fields.some(node => node.textContent === "Right · earlier.pq"));
  await fields.find(node => node.textContent === "Compare (2)").onclick();
  assert.deepEqual(seriesCalls, [[current.id, "field_1"], [earlier.id, "field_1"]]);
  assert.ok(splitSchema.descendants().some(node =>
    node["aria-label"]?.includes("Left · current.pq / field_1, Right · earlier.pq / field_1")));
  splitSchema.close();
  assert.ok(context.restoreSplit({axis:"rows", paths:["earlier.pq", "current.pq"]}));
  window.pv.activateTab(current.id);
  assert.deepEqual(settings.split, {axis:"rows", paths:["earlier.pq", "current.pq"]});
  api.set_filters = async () => ({ok:true, count:4});
  context.resetView();
  await tick();
  assert.equal(window.pv.state.split, null);
  assert.equal(settings.split, undefined);
  assert.equal(tabbar.children.length, 2);
  console.log("Tab drag placement, pane focus, split persistence, cross-table plots and reset passed");
  console.log("Deferred histograms, cache reuse, plot shortcut and stale results passed");
  console.log("Schema search, full and sampled charts, JSON copy and jump passed");
  console.log("Session restore, 10,000-column grid and copy checks passed");
}
run().catch(error => { console.error(error); process.exitCode = 1; });
