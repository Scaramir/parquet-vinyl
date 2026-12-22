/* Minimal DOM shared by grid checks and the headless response benchmark. */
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
module.exports = {document, Element};
