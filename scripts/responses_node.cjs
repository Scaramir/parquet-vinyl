/* JSON lines connect the production grid to a real Backend without a webview. */
const { document, Element } = require("../tests/grid_dom.cjs");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const readline = require("node:readline");
const pending = new Map();
let serial = 0;
const api = new Proxy({}, {
  get: (_, name) => (...args) => new Promise(resolve => {
    pending.set(++serial, resolve);
    console.log(JSON.stringify({ id: serial, name, args }));
  })
});
readline.createInterface({ input: process.stdin }).on("line", line => {
  const { id, result } = JSON.parse(line);
  pending.get(id)(result);
  pending.delete(id);
});
const context = vm.createContext({
  window: { pywebview: { api } }, document, performance, setTimeout, clearTimeout,
  Option: Element, ResizeObserver: class { observe() { } }, requestAnimationFrame: setImmediate,
});
const root = path.join(__dirname, "../src/pv/static");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");

for (const [, file] of html.matchAll(/<script src="([^"]+)"/g)) {
  vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), context, { filename: file });
}
vm.runInContext(fs.readFileSync(path.join(__dirname, "responses.js"), "utf8"), context);
context.measureResponses(Number(process.argv[2]), true).then(samples => {
  process.stdout.write(JSON.stringify({ samples }) + "\n", () => process.exit(0));
});
