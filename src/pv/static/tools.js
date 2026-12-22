"use strict";

const OPERATORS = {
  contains: "contains", eq: "equals", ne: "does not equal", gt: ">", gte: "≥",
  lt: "<", lte: "≤", startswith: "starts with", endswith: "ends with",
  ismissing: "is missing", notmissing: "is present",
  isnull: "is null", notnull: "is not null",
};

const VALUELESS_OPS = new Set(["ismissing", "notmissing", "isnull", "notnull"]);

function uiNode(tag, text, cls) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}

function control(label, action, title = label) {
  const button = document.createElement("button");
  button.className = "ctl";
  button.textContent = label;
  button.title = title;
  button.onclick = action;
  return button;
}

function choice(items, selected, title, change) {
  const select = document.createElement("select");
  select.title = title;
  select.setAttribute("aria-label", title);
  for (const [value, label] of items) select.add(new Option(label, value));
  select.value = selected;
  select.onchange = () => change(select.value);
  return select;
}

const GROUP_LOGIC = [
  ["and", "All (AND)"], ["or", "Any (OR)"],
  ["xor", "Odd number (XOR)"], ["one", "Exactly one"],
];

const INVERSE_LOGIC = { and: "NAND", or: "NOR", xor: "XNOR" };

function negateToggle(rule) {
  const button = control("NOT", () => {
    rule.negate = !rule.negate;
    update();
  }, rule.rules ? "Invert the entire group" : "Invert this condition");
  button.classList.add("negate");
  function update() {
    button.setAttribute("aria-pressed", String(Boolean(rule.negate)));
    button.setAttribute("aria-label", button.title);
  }
  update();
  return button;
}

function describeRule(rule) {
  const prefix = rule.negate ? "NOT " : "";
  if (rule.rules) {
    const parts = rule.rules.map(describeRule);
    if (rule.logic === "one") return prefix + "EXACTLY ONE (" + parts.join(", ") + ")";
    return prefix + "(" + parts.join(" " + rule.logic.toUpperCase() + " ") + ")";
  }
  const value = VALUELESS_OPS.has(rule.op) ? "" : " " + JSON.stringify(rule.value);
  const text = rule.column + " " + OPERATORS[rule.op] + value;
  return rule.negate ? "NOT (" + text + ")" : text;
}

function editFilters(grid) {
  const dialog = document.createElement("dialog");
  dialog.className = "builder";
  const fresh = () => ({ column: grid.columns[0], op: "eq", value: "" });
  const group = () => ({ logic: "and", rules: [fresh()] });
  const draft = grid.filters.length === 1 && grid.filters[0].rules
    ? structuredClone(grid.filters[0])
    : { logic: "and", rules: grid.filters.length ? structuredClone(grid.filters) : [fresh()] };
  const names = grid.info.columns.map(c => [c.name, c.name + " · " + c.dtype]);
  const body = document.createElement("section");
  const preview = document.createElement("output");
  preview.className = "filter-preview";
  preview.setAttribute("aria-label", "Filter expression");
  function updatePreview() {
    preview.textContent = draft.rules.length ? describeRule(draft) : "All rows";
  }
  body.addEventListener("input", updatePreview);
  body.addEventListener("change", updatePreview);
  body.addEventListener("click", updatePreview);

  function drawGroup(node, remove) {
    const box = document.createElement("fieldset");
    const header = document.createElement("div");
    header.className = "builder-line group-controls";
    const invert = negateToggle(node);
    const logic = choice(GROUP_LOGIC, node.logic, "Combine conditions", value => {
      node.logic = value;
      labelGroup();
    });
    function labelGroup() {
      const inverse = node.negate && INVERSE_LOGIC[node.logic];
      invert.textContent = inverse ? "NOT · " + inverse : "NOT";
    }
    invert.addEventListener("click", labelGroup);
    labelGroup();
    header.append("Match ", logic, invert,
      control("+ Condition", () => { node.rules.push(fresh()); draw(); }),
      control("+ Group", () => { node.rules.push(group()); draw(); }));
    if (remove) header.append(control("Remove group", remove));
    box.append(header);
    node.rules.forEach((rule, index) => {
      const drop = () => { node.rules.splice(index, 1); draw(); };
      if (rule.rules) {
        box.append(drawGroup(rule, drop));
        return;
      }
      const line = document.createElement("div");
      line.className = "builder-line condition";
      const input = document.createElement("input");
      input.value = rule.value ?? "";
      input.placeholder = "Value";
      input.oninput = () => rule.value = input.value;
      input.hidden = VALUELESS_OPS.has(rule.op);
      line.append(choice(names, rule.column, "Column", value => rule.column = value),
        choice(Object.entries(OPERATORS), rule.op, "Operator", value => {
          rule.op = value;
          input.hidden = VALUELESS_OPS.has(value);
        }), input, negateToggle(rule), control("×", drop, "Remove condition"));
      box.append(line);
    });
    return box;
  }
  function draw() {
    body.replaceChildren(drawGroup(draft));
    updatePreview();
  }
  draw();
  const footer = document.createElement("div");
  footer.className = "builder-line";
  const apply = control("Apply filters", async () => {
    apply.disabled = clearAll.disabled = cancel.disabled = true;
    apply.textContent = "Applying…";
    body.inert = true;
    try {
      if (await grid.applyFilters(draft.rules.length ? [draft] : [])) dialog.close();
    } finally {
      body.inert = false;
      apply.disabled = clearAll.disabled = cancel.disabled = false;
      apply.textContent = "Apply filters";
    }
  });
  const message = document.createElement("span");
  message.className = "validation";
  grid.filterError = message;
  const clearAll = control("Clear all", () => {
    Object.assign(draft, { rules: [], negate: false, logic: "and" });
    message.textContent = "";
    draw();
  });
  const cancel = control("Cancel", () => dialog.close());
  footer.append(clearAll, message, cancel, apply);
  dialog.oncancel = event => {
    if (apply.disabled) event.preventDefault();
  };
  const hint = document.createElement("div");
  hint.className = "logic-hint";
  hint.textContent = "NOT inverts a condition or group. Use NOT with AND, OR or XOR for NAND, NOR or XNOR. " +
    "“Is missing” includes null and NaN. “Is null” checks only null.";
  dialog.append("Filter rows", hint, body, preview, footer);
  dialog.onkeydown = e => {
    if (e.key === "Enter" && e.target.tagName === "INPUT") apply.click();
  };
  dialog.onclose = () => { grid.filterError = null; dialog.remove(); };
  document.body.append(dialog);
  dialog.showModal();
  dialog.querySelector("input:not([hidden])")?.focus();
}

function chooseExportFormat(exportRows) {
  const dialog = document.createElement("dialog");
  dialog.className = "builder export-dialog";
  dialog.setAttribute("aria-label", "Export format");
  const actions = document.createElement("div");
  const selectFormat = kind => {
    dialog.close();
    return exportRows(kind);
  };
  const parquet = control("Parquet", () => selectFormat("parquet"));
  parquet.autofocus = true;
  actions.append(parquet, control("CSV", () => selectFormat("csv")),
    control("Cancel", () => dialog.close()));
  dialog.append("Export as", actions);
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}

function mountTools(grid) {
  const bar = grid.filterbar;
  const filters = control("Filters", () => editFilters(grid));
  const clear = control("Clear", () => grid.clearFilters());
  const status = document.createElement("span");
  status.className = "find-status";
  const input = document.createElement("input");
  input.type = "search";
  grid.searchInput = input;
  input.title = "Enter for next · Shift+Enter for previous · Esc to clear";
  status.setAttribute("aria-live", "polite");
  let search = {};
  let counting = Promise.resolve();

  function showPosition() {
    if (grid.match == null) return;
    if (search.total) {
      const current = ((search.offset % search.total) + search.total) % search.total;
      status.textContent = fmt(current + 1) + " of " + fmt(search.total) + " rows";
    } else {
      status.textContent = "Row " + fmt(grid.match) + (search.failed ? "" : " · counting…");
    }
  }

  // Keep at most one full count running per tab. Skip superseded queries.
  function requestTotal(token, query, column) {
    counting = counting.then(async () => {
      if (grid.closed || search !== token) return;
      try {
        const result = await api().count_matches(grid.tab.id, query, column);
        if (grid.closed || search !== token) return;
        if (!result.ok) throw Error(result.error);
        token.total = result.count;
      } catch (error) {
        if (grid.closed || search !== token) return;
        token.failed = true;
        toast("Could not count matching rows. " + error);
      }
      showPosition();
    });
  }

  grid.resetSearch = () => {
    search = {};
    grid.match = null;
    grid.highlightColumn(null);
    grid.queuedFind = null;
    status.textContent = "";
    grid._scheduleRender();
  };
  input.oninput = grid.resetSearch;
  const values = grid.info.columns.flatMap((c, i) =>
    /^(List|Struct|Array|Binary|Object)/.test(c.dtype) ? [] : [[String(i), c.name]]);
  const scope = choice([["all", "All columns"], ["names", "Column names"], ...values],
    "all", "Search scope · Ctrl+Shift+F for all values · Ctrl+Alt+F for names", changeScope);

  function changeScope() {
    grid.resetSearch();
    input.placeholder = scope.value === "names" ? "Find column names" : "Find in rows  Ctrl+F";
    input.setAttribute("aria-label", input.placeholder);
    input.focus();
    input.select();
  }
  input.placeholder = "Find in rows  Ctrl+F";
  input.setAttribute("aria-label", "Find in rows");
  grid.focusSearch = mode => {
    const target = mode === "rows" ? (scope.value === "names" ? "all" : scope.value) : mode;
    if (target !== scope.value) {
      scope.value = target;
      changeScope();
    } else {
      input.focus();
      input.select();
    }
  };

  function findColumn(backwards) {
    const needle = input.value.toLowerCase();
    const matches = grid.colOrder.filter(i => grid.columns[i].toLowerCase().includes(needle));
    if (!matches.length) { status.textContent = "0 columns"; return; }
    const current = matches.indexOf(grid.matchColumn);
    const next = current < 0 ? (backwards ? matches.length - 1 : 0)
      : (current + (backwards ? -1 : 1) + matches.length) % matches.length;
    grid.highlightColumn(matches[next]);
    status.textContent = fmt(next + 1) + " of " + fmt(matches.length) + " columns";
    grid.render();
  }

  async function find(backwards) {
    if (!input.value || grid.filtering || grid.restoring) return input.focus();
    if (scope.value === "names") return findColumn(backwards);
    if (grid.searching) {
      grid.queuedFind = backwards;
      status.textContent = "Searching…";
      return;
    }
    const token = search;
    if (token.total === 0) return;
    const column = scope.value === "all" ? null : grid.columns[Number(scope.value)];
    const start = grid.match == null ? (backwards ? grid.rowCount - 1 : 0)
      : grid.match + (backwards ? -1 : 1);
    status.textContent = "Searching…";
    grid.searching = true;
    try {
      const result = await api().find_row(grid.tab.id, input.value, start, backwards, column, grid.sortSpecs);
      if (grid.closed || token !== search) return;
      if (!result.ok) throw Error(result.error);
      grid.match = result.row;
      grid.highlightColumn(result.column == null ? null : grid.colIndex[result.column]);
      if (result.row == null) {
        token.total = 0;
        status.textContent = "0 rows";
        grid.render();
        return;
      }
      // A reverse search starts at the last hit (-1), even before the total arrives.
      if (token.offset == null) {
        token.offset = backwards ? -1 : 0;
        requestTotal(token, input.value, column);
      } else {
        token.offset += backwards ? -1 : 1;
      }
      showPosition();
      grid.goToRow(result.row);
    } catch (error) {
      if (token === search) { status.textContent = ""; toast(String(error)); }
    } finally {
      grid.searching = false;
      if (grid.queuedFind != null && !grid.closed) {
        const next = grid.queuedFind;
        grid.queuedFind = null;
        find(next);
      }
    }
  }
  input.onkeydown = e => {
    if (e.key === "Enter") { e.preventDefault(); find(e.shiftKey); }
    if (e.key === "Escape") { input.value = ""; grid.resetSearch(); }
  };
  const schema = control("Schema", () => openSchema(grid), "Explore schema and numeric distributions");
  const save = control("Export…", () => chooseExportFormat(exportRows),
    "Export all filtered rows in the current sort order");

  async function exportRows(kind) {
    grid.saving = true;
    grid.updateTools();
    try {
      const result = await api().export_dialog(grid.tab.id, kind, grid.sortSpecs);
      if (!result.ok) throw Error(result.error);
      if (result.path) toast("Saved " + result.path, "info");
    } catch (error) { toast(String(error)); }
    finally { grid.saving = false; grid.updateTools(); }
  }
  grid.updateTools = () => {
    const summary = grid.filters.map(describeRule).join(" AND ");
    filters.textContent = grid.filtering ? "Filtering…" : summary || "+ Filters";
    filters.title = summary || "Build filters";
    const busy = Boolean(grid.filtering || grid.restoring);
    grid.statsEl.inert = busy;
    schema.disabled = filters.disabled = clear.disabled = busy;
    clear.hidden = !summary;
    save.disabled = busy || Boolean(grid.saving);
    save.textContent = grid.saving ? "Exporting…" : "Export…";
  };
  filters.classList.add("filter-summary");
  const searchGroup = document.createElement("div");
  searchGroup.append(input, scope, control("↑", () => find(true), "Previous (Shift+Enter)"),
    control("↓", () => find(false), "Next (Enter)"), status);
  const filterGroup = document.createElement("div");
  filterGroup.append(filters, clear);
  const actions = document.createElement("div");
  actions.className = "dataset-actions";
  actions.append(schema, save);
  bar.append(searchGroup, filterGroup, actions);
  grid.updateTools();
}
