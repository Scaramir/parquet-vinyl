/* Run with node tests/search_controls.cjs. Exercise the real toolbar callbacks
   with a delayed bridge response and a minimal DOM stand-in. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

class Element {
  children = [];
  classList = { add() {} };
  append(...nodes) { this.children.push(...nodes); }
  add(option) { this.append(option); }
  attributes = {};
  listeners = {};
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(type, callback) { this.listeners[type] = callback; }
  click() {
    const result = this.onclick();
    this.listeners.click?.();
    return result;
  }
  replaceChildren(...nodes) { this.children = nodes; }
  showModal() {}
  close() { this.onclose(); }
  remove() {}
  querySelector() { return null; }
  descendants() {
    return [this, ...this.children.flatMap(n => n instanceof Element ? n.descendants() : [])];
  }
  focus() {}
  select() {}
}

const document = { body: new Element(), createElement: () => new Element() };
const tick = () => new Promise(resolve => setImmediate(resolve));
const counts = [];
const exportsRequested = [];
const api = () => ({
  export_dialog: async (...args) => { exportsRequested.push(args); return { ok: true }; },
  find_row: async (_, query, start, backwards, column) => {
    const row = query === "missing" ? null : (start + 3) % 3;
    return { ok: true, row, column: column ?? "other_id" };
  },
  count_matches: (_, query, column) => new Promise(resolve => counts.push({ query, column, resolve })),
});
const context = { document, structuredClone, Option: Element, api, fmt: String, toast: assert.fail };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../src/pv/static/tools.js"), "utf8"), context);

async function checkSearch() {
  const grid = {
    filterbar: new Element(), statsEl: new Element(), tab: { id: "t" },
    info: { columns: [{name:"id", dtype:"Int64"}, {name:"other_id", dtype:"String"}] },
    columns: ["id", "other_id"], colOrder: [1, 0], colIndex: {id: 0, other_id: 1},
    filters: [], sortSpecs: [], rowCount: 3,
    _scheduleRender() {}, render() {}, goToRow(n) { this.target = n; },
    highlightColumn(i) { this.matchColumn = i; },
  };
  context.mountTools(grid);
  const [search, filters, actions] = grid.filterbar.children;
  const [input, scope, prev, next, status] = search.children;
  const [schema, save] = actions.children;
  assert.equal(filters.children[0].textContent, "+ Filters");
  assert.equal(schema.textContent, "Schema");
  assert.equal(save.textContent, "Export…");
  context.openSchema = target => target;
  assert.equal(schema.click(), grid);
  for (const index of [2, 1, 0]) {
    save.click();
    const buttons = document.body.children.at(-1).children[1].children;
    assert.equal(buttons[0].autofocus, true);
    await buttons[index].click();
  }
  assert.deepEqual(exportsRequested, [["t", "csv", grid.sortSpecs], ["t", "parquet", grid.sortSpecs]]);
  grid.focusSearch("names");
  input.value = "ID";
  await next.onclick();
  assert.equal(grid.matchColumn, 1);
  assert.equal(status.textContent, "1 of 2 columns");
  await prev.onclick();
  assert.equal(grid.matchColumn, 0);
  assert.equal(status.textContent, "2 of 2 columns");
  assert.equal(counts.length, 0);

  grid.focusSearch("all");
  await prev.onclick();
  assert.equal(grid.target, 2);
  assert.match(status.textContent, /counting/);
  counts[0].resolve({ok: true, count: 3});
  await tick();
  assert.equal(status.textContent, "3 of 3 rows");
  await next.onclick();
  assert.equal(status.textContent, "1 of 3 rows");
  await next.onclick();
  assert.equal(status.textContent, "2 of 3 rows");
  assert.equal(counts.length, 1);

  scope.value = "0";
  scope.onchange();
  await next.onclick();
  assert.equal(counts[1].column, "id");
  input.value = "missing";
  input.oninput();
  await next.onclick();
  counts[1].resolve({ok: true, count: 99});
  await tick();
  assert.equal(status.textContent, "0 rows");
  console.log("Search control checks passed");
}
async function checkFilters() {
  const grid = {
    columns: ["active"], info: {columns: [{name:"active", dtype:"Boolean"}]},
    filters: [], async applyFilters(payload) { this.filters = payload; return true; },
  };
  context.editFilters(grid);
  const dialog = document.body.children.at(-1);
  const find = text => dialog.descendants().find(n => n.textContent === text);
  find("+ Condition").click();
  const logic = dialog.descendants().find(n => n.title === "Combine conditions");
  logic.value = "xor";
  logic.onchange();
  const group = dialog.descendants().find(n => n.title === "Invert the entire group");
  group.click();
  assert.equal(group.textContent, "NOT · XNOR");
  const leaf = dialog.descendants().find(n => n.title === "Invert this condition");
  leaf.click();
  assert.equal(leaf.attributes["aria-pressed"], "true");
  const body = dialog.children[2];
  body.listeners.click();
  const preview = dialog.children[3].textContent;
  assert.equal(preview, 'NOT (NOT (active equals "") XOR active equals "")');
  await find("Apply filters").click();
  assert.equal(context.describeRule(grid.filters[0]), preview);
  context.editFilters(grid);
  const reopened = document.body.children.at(-1);
  assert.equal(reopened.children[3].textContent, preview);
  reopened.descendants().find(n => n.textContent === "Clear all").click();
  assert.equal(reopened.children[3].textContent, "All rows");
  assert.equal(context.describeRule(grid.filters[0]), preview);
  console.log("Filter builder checks passed");
}

Promise.all([checkSearch(), checkFilters()]).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
