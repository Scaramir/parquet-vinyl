/* Exercise system changes and pointer gestures with a controllable clock. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const elements = new Map();
const element = () => ({
  style: {setProperty(k, v) { this[k] = v; }},
  dataset: {}, children: [], append(child) { this.children.push(child); },
  setAttribute(k, v) { this[k] = v; }, focus() { this.onfocus?.(); },
});
function $(id) {
  if (!elements.has(id)) elements.set(id, element());
  return elements.get(id);
}
const media = { matches: false, addEventListener(name, fn) { this[name] = fn; } };
const root = element();
const document = { documentElement: root, addEventListener(name, fn) { this[name] = fn; } };
let timer;
const writes = [];
const context = vm.createContext({
  window: {matchMedia: () => media}, document, $,
  setTimeout(fn, ms) { assert.equal(ms, 500); timer = fn; return 1; },
  clearTimeout() { timer = null; },
  control: (_, onclick, title) => Object.assign(element(), { onclick, title }),
  api: () => ({ set_theme: async (...args) => { writes.push(args); } }),
  toast: assert.fail,
});
vm.runInContext(fs.readFileSync("src/pv/static/appearance.js", "utf8"), context);
const appearance = context.setupAppearance();
appearance.restore("system", "blue");
const toggle = $("#btn-theme"), menu = $("#appearance-menu");
const swatches = $("#swatches").children;
assert.equal(swatches.length, 7);
assert.equal(root.dataset.theme, "light");
assert.equal(root.style["--accent"], "#185abe");
media.matches = true;
media.change();
assert.equal(root.style["--accent"], "#74a1ff");
toggle.onpointerdown({button:0});
timer();
toggle.onpointerup();
toggle.onclick({detail:1});
assert.equal(menu.hidden, false);
assert.equal(root.dataset.theme, "dark");
swatches[6].onclick();
assert.equal(menu.hidden, true);
assert.equal(root.dataset.accent, "violet");
const violet = root.style["--accent"];
media.matches = false;
media.change();
assert.equal(root.dataset.theme, "light");
assert.notEqual(root.style["--accent"], violet);
assert.equal(new Set(swatches.map((_, i) => root.style["--series-" + i])).size, 7);
toggle.onpointerdown({button:0});
toggle.onpointerup();
assert.equal(timer, null);
toggle.onclick({detail:1});
assert.equal(root.dataset.theme, "dark");
media.change();
assert.equal(root.dataset.theme, "dark");
toggle.onkeydown({key:"ArrowDown", preventDefault() {}});
assert.equal(menu.hidden, false);
$("#use-system").checked = true;
$("#use-system").onchange();
assert.equal(root.dataset.theme, "light");
document.keydown({key:"Escape", preventDefault() {}});
assert.equal(menu.hidden, true);
setImmediate(() => {
  assert.deepEqual(writes, [["system","violet"], ["dark","violet"], ["system","violet"]]);
  console.log("Appearance gestures, automatic theme changes and preference saves passed");
});
