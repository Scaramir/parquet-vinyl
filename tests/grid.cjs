/* Exercise grid startup, windowing and cell inspection without WebView2.
   Run with node tests/grid.cjs from the repository root. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

class Element {
  children = [];
  value = "";
  nodes = new Map();
  classList = { add: cls => { this.className = (this.className || "") + " " + cls; },
    remove() {}, toggle() {} };
  click() { return this.onclick(); }
  style = {setProperty() {}};
  dataset = {};
  clientWidth = 1000;
  clientHeight = 600;
  scrollTop = 0;
  scrollLeft = 0;
  prepend(...children) { this.children.unshift(...children); }
  append(...children) { this.children.push(...children); }
  appendChild(child) { this.append(child); }
  replaceChildren(...children) { this.children = children; }
  querySelectorAll() { return this.children.filter(n => n.dataset.index != null); }
  remove() {}
  close() { this.open = false; this.onclose(); }
  descendants() { return [this, ...this.children.flatMap(n => n.descendants())]; }
  add(option) { this.append(option); }
  listeners = {};
  addEventListener(type, handler) { this.listeners[type] = handler; }
  setAttribute(name, value) { this[name] = value; }
  querySelector(name) {
    if (name === ".plot-distribution") {
      return this.descendants().find(n => n.className?.includes("plot-distribution"));
    }
    if (name === "button") return null;
    if (!this.nodes.has(name)) this.nodes.set(name, new Element());
    return this.nodes.get(name);
  }
  showModal() { this.open = true; }
  focus() {}
  select() {}
}

const document = Object.assign(new Element(), {
  documentElement: new Element(), body: new Element(), createElement: () => new Element(),
  createElementNS: () => new Element(),
});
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
for (const name of ["tools", "inspect", "session", "compare", "schema", "mini_stats", "appearance", "app"]) {
  vm.runInContext(fs.readFileSync("src/pv/static/" + name + ".js", "utf8"), context);
}

const tick = () => new Promise(resolve => setImmediate(resolve));
async function run() {
  await tick();
  const [current, earlier] = window.pv.state.tabs;
  assert.deepEqual(saved, ["current.pq", "earlier.pq"]);
  assert.equal(earlier.grid, undefined);
  assert.equal(current.grid.pageSize, 256);
  assert.deepEqual(settings.views["earlier.pq"], stored);
  assert.ok(requests.length && requests.every(r => r.tab === current.id));
  const grid = current.grid;
  assert.equal(grid.valueAt(0, 0), "field_0");
  assert.match(grid.statsEl.innerHTML, /class="numhead"[^>]*><button class="goto-row"/);
  const large = {rowCount: 2e6, totalRows: 2e6, info: {}};
  assert.match(context.statsHeading(large), /Go to row….*First .*Full stats/);
  assert.doesNotMatch(context.statsHeading({...large, statsEnabled:true}), /Full stats/);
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
  assert.ok(context.previewStats({rowCount:3000000, totalRows:3000000, statsEnabled:false}));
  let resolveStats;
  api.column_stats = () => new Promise(resolve => { resolveStats = resolve; });
  const pending = context.fetchStats(grid, [41]);
  grid.statsGen++;
  grid.statsFetching.clear();
  grid.stats = {};
  resolveStats({ok:true, stats:{field_41:{bins:[1]}}});
  await pending;
  assert.equal(grid.stats[41], undefined);
  console.log("Deferred histograms, cache reuse, plot shortcut and stale results passed");
  console.log("Schema search, full and sampled charts, JSON copy and jump passed");
  console.log("Session restore, 10,000-column grid and copy checks passed");
}
run().catch(error => { console.error(error); process.exitCode = 1; });
