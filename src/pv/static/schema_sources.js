"use strict";

const SCHEMA_PAGE = 100;

// One source owns its search results, pagination, and comparison checkboxes.
class SchemaSource {
  constructor(owner, position) {
    this.owner = owner;
    this.position = position;
    this.label = position ? position + " · " + owner.tab.name : owner.tab.name;
    this.fields = [];
    this.visible = [];
    this.shown = 0;
    this.selected = -1;
    this.error = null;
    this.element = uiNode("div", null, "schema-source");
    this.count = uiNode("span", "Reading schema…", "schema-muted");
    this.list = uiNode("div", null, "schema-list");
    if (position) {
      const name = uiNode("strong", this.label);
      name.title = owner.tab.path;
      this.element.append(name);
    }
    this.element.append(this.count, this.list);
  }

  async load() {
    try {
      const res = await api().schema_fields(this.owner.tab.id);
      if (!res.ok) throw Error(res.error);
      this.fields = res.fields;
      const {plot, colIndex} = this.owner;
      plot.columns = plot.columns.filter(name => this.fields[colIndex[name]]?.numeric);
    } catch (error) {
      this.error = String(error);
      this.count.textContent = this.error;
    }
  }

  markSelected(index) {
    this.selected = index;
    for (const row of this.list.querySelectorAll("[data-index]")) {
      row.setAttribute("aria-pressed", String(Number(row.dataset.index) === index));
    }
  }

  clearSelection() {
    this.owner.plot.columns = [];
    for (const box of this.list.querySelectorAll("input[type=checkbox]")) box.checked = false;
  }

  series() {
    return this.error ? [] : this.owner.plot.columns.map(column => ({
      grid: this.owner, column, name: this.fieldLabel(column),
    }));
  }

  fieldLabel(column) {
    return this.position ? this.label + " / " + column : column;
  }

  search(query, onInspect, onCheck) {
    if (this.error) return;
    this.visible = this.fields.flatMap((field, index) =>
      !query || field.name.toLowerCase().includes(query) || field.type.toLowerCase().includes(query)
        ? [index] : []);
    this.count.textContent = fmt(this.visible.length) + " of " + fmt(this.fields.length) + " columns";
    this.list.replaceChildren();
    this.list.scrollTop = 0;
    this.shown = 0;
    this._more(onInspect, onCheck);
  }

  _more(onInspect, onCheck) {
    this.list.querySelector(".more-fields")?.remove();
    const end = Math.min(this.shown + SCHEMA_PAGE, this.visible.length);
    for (; this.shown < end; this.shown++) {
      const index = this.visible[this.shown];
      this.list.append(this._entry(index, onInspect, onCheck));
    }
    if (this.shown < this.visible.length) {
      const more = control("Show more", () => this._more(onInspect, onCheck));
      more.classList.add("more-fields");
      this.list.append(more);
    }
  }

  _entry(index, onInspect, onCheck) {
    const field = this.fields[index];
    const row = control("", () => onInspect(index), field.name + " · " + field.type);
    row.dataset.index = String(index);
    row.setAttribute("aria-pressed", String(index === this.selected));
    row.append(uiNode("span", field.name), uiNode("code", field.kind));
    const entry = uiNode("div", null, "schema-entry");
    const selection = field.numeric ? this._checkbox(field.name, onCheck) : uiNode("span");
    entry.append(selection, row);
    return entry;
  }

  _checkbox(name, onCheck) {
    const check = uiNode("input");
    const plot = this.owner.plot;
    check.type = "checkbox";
    check.checked = plot.columns.includes(name);
    check.title = "Compare " + this.fieldLabel(name);
    check.setAttribute("aria-label", check.title);
    check.onchange = () => {
      plot.columns = check.checked ? [...plot.columns, name] : plot.columns.filter(column => column !== name);
      onCheck();
    };
    return check;
  }
}
