"use strict";

const SCHEMA_PAGE = 100;

function schemaNode(tag, text, cls) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}

function schemaTree(fields) {
  const list = schemaNode("ul", null, "field-tree");
  for (const field of fields) {
    const item = schemaNode("li");
    item.append(schemaNode("strong", field.name),
      schemaNode("code", field.children.length ? field.kind : field.type));
    if (field.children.length) item.append(schemaTree(field.children));
    list.append(item);
  }
  return list;
}

function distributionPlot(profile, violin) {
  const panel = schemaNode("div", null, "distribution");
  const sampled = profile.sample < profile.rows;
  const count = sampled ? "Sample of " + fmt(profile.sample) + " of " + fmt(profile.rows)
    : "All " + fmt(profile.rows);
  panel.append(schemaNode("div", count + " rows · " + fmt(profile.finite) + " finite · " +
    fmt(profile.nulls) + " null · " + fmt(profile.nonfinite) + " non-finite", "schema-muted"));
  if (!profile.curve.length) {
    panel.append(schemaNode("p", profile.finite ? "Single observed value · " + profile.labels[0]
      : "No finite values to plot."));
    return panel;
  }

  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 400 150");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", (violin ? "Violin" : "Relative density") +
    " from " + profile.labels[0] + " to " + profile.labels[4] + ", median " + profile.labels[2]);
  const x = t => (6 + t * 388).toFixed(2);
  const mid = violin ? 75 : 136;
  const height = violin ? 64 : 120;
  const points = sign => profile.curve.map((y, i) =>
    x(i / (profile.curve.length - 1)) + "," + (mid + sign * y * height).toFixed(2));
  const top = points(-1);
  const bottom = violin ? points(1).reverse() : ["394,136", "6,136"];
  const [, q1, median, q3] = profile.positions.map(x);
  // All SVG coordinates are generated from normalized numbers. Labels use textContent.
  svg.innerHTML = '<path class="shape" d="M' + top.concat(bottom).join(" L") + ' Z"/>' +
    '<path class="baseline" d="M6 ' + mid + 'H394"/>' +
    '<path class="quartiles" d="M' + q1 + ' ' + mid + 'H' + q3 + '"/>' +
    '<path class="middle" d="M' + median + ' 8V142"/>' +
    '<circle cx="' + median + '" cy="' + mid + '" r="4"/>';
  const axis = schemaNode("div", null, "plot-axis");
  axis.append(schemaNode("span", profile.labels[0]), schemaNode("span", profile.labels[4]));
  const labels = schemaNode("div", null, "quartile-labels");
  ["Q1", "Median", "Q3"].forEach((label, offset) => {
    const i = offset + 1;
    const pair = schemaNode("div");
    const approximate = profile.estimated;
    pair.append(schemaNode("span", approximate ? "≈ " + label : label),
      schemaNode("strong", profile.labels[i]));
    labels.append(pair);
  });
  panel.append(svg, axis, labels, schemaNode("p",
    "Smoothed relative density · thick line marks the middle 50%. " +
    (sampled ? "Quartiles and range describe the sample." : profile.estimated
      ? "Every finite value contributes. Quartiles are estimated from 2,048 bins."
      : "Quartiles use all finite values."),
    "schema-muted"));
  return panel;
}

async function openSchema(grid, plotIndex = null) {
  const dialog = schemaNode("dialog", null, "schema-dialog");
  dialog.setAttribute("aria-label", "Explore schema");
  const heading = schemaNode("header");
  const title = schemaNode("div");
  title.append(schemaNode("strong", "Schema"), schemaNode("span",
    grid.info.name + " · " + fmt(grid.columns.length) + " columns", "schema-muted"));
  heading.append(title, control("Close", () => dialog.close()));
  const layout = schemaNode("div", null, "schema-layout");
  const browse = schemaNode("section");
  const search = schemaNode("input");
  search.type = "search";
  search.placeholder = "Find a name or type";
  search.setAttribute("aria-label", search.placeholder);
  const count = schemaNode("span", "Reading schema…", "schema-muted");
  const list = schemaNode("div", null, "schema-list");
  browse.append(search, count, list);
  const details = schemaNode("section", null, "schema-details");
  layout.append(browse, details);
  const footer = schemaNode("footer");
  const message = schemaNode("span", "", "schema-muted");
  message.setAttribute("role", "status");
  dialog.append(heading, layout, footer);
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
  search.focus();

  let fields;
  try {
    const res = await api().schema_fields(grid.tab.id);
    if (!dialog.open) return;
    if (!res.ok) throw Error(res.error);
    fields = res.fields;
  } catch (error) {
    count.textContent = String(error);
    return;
  }

  const profiles = new Map();
  let selected = -1;
  let busy = false;
  const plotState = grid.plot;
  if (plotIndex != null) plotState.field = grid.columns[plotIndex];
  plotState.columns = plotState.columns.filter(name => fields[grid.colIndex[name]]?.numeric);
  const selectedNames = new Set(plotState.columns);
  const selection = schemaNode("div", null, "selection");
  const source = choice([["full", "Full column"], ["sample", "Sample 65,536"]], plotState.coverage,
    "Rows to profile", value => {
      plotState.coverage = value;
      saveSession();
      select(selected);
    });
  const compare = control("Compare", () => compareColumns(grid, profiles, details,
    () => dialog.open && !grid.closed, locked => {
      busy = locked;
      list.inert = locked;
      search.disabled = locked;
      updateSelection();
    }));
  const clear = control("Clear", () => {
    selectedNames.clear();
    for (const box of list.querySelectorAll("input[type=checkbox]")) box.checked = false;
    commitSelection();
  });
  function updateSelection() {
    compare.textContent = "Compare (" + selectedNames.size + ")";
    compare.disabled = selectedNames.size < 2 || busy;
    clear.disabled = !selectedNames.size || busy;
    source.disabled = busy;
    selection.title = Array.from(selectedNames).join(", ");
  }
  function commitSelection() {
    plotState.columns = [...selectedNames];
    saveSession();
    updateSelection();
    select(selected);
  }
  selection.append(compare, clear);
  if (grid.rowCount == null || grid.rowCount > 65536) selection.append(source);
  browse.append(selection);
  updateSelection();
  let visible = [];
  let shown = 0;

  function select(index) {
    selected = index;
    for (const row of list.querySelectorAll("[data-index]")) {
      row.setAttribute("aria-pressed", String(Number(row.dataset.index) === index));
    }
    details.replaceChildren();
    details.scrollTop = 0;
    if (index < 0) return;
    const field = fields[index];
    const jump = control("Show in grid", () => {
      dialog.close();
      grid.resetSearch();
      grid.highlightColumn(index);
      grid.render();
    });
    const line = schemaNode("div", null, "schema-line");
    line.append(schemaNode("span", "Column " + fmt(index + 1) + " · source order", "schema-muted"), jump);
    details.append(line, schemaNode("h3", field.name), schemaNode("code", field.type));
    if (field.children.length) details.append(schemaTree(field.children));
    if (!field.numeric) return;

    const actions = schemaNode("div", null, "schema-line");
    const display = schemaNode("div");
    const coverage = plotState.coverage;
    const key = index + ":" + coverage;
    const type = choice([["density", "Density"], ["violin", "Violin"]], plotState.style, "Plot style", value => {
      plotState.style = value;
      saveSession();
      showPlot();
    });
    function showPlot() {
      display.replaceChildren(distributionPlot(profiles.get(key), plotState.style === "violin"));
    }
    const plot = control("Plot distribution", async () => {
      if (busy) return;
      busy = true;
      plotState.field = field.name;
      saveSession();
      updateSelection();
      select(index);
      let failure;
      try {
        const res = await api().profile_column(grid.tab.id, field.name, coverage === "full");
        if (!res.ok) throw Error(res.error);
        profiles.set(key, res.profile);
      } catch (error) { failure = String(error); }
      finally {
        busy = false;
        updateSelection();
        if (dialog.open) {
          select(selected);
          if (failure) message.textContent = failure;
        }
      }
    });
    plot.classList.add("plot-distribution");
    const cached = profiles.has(key);
    plot.disabled = busy || grid.filtering;
    if (plot.disabled) plot.textContent = grid.filtering ? "Filtering…" : "Profiling…";
    actions.append(schemaNode("strong", grid.filters.length ? "Filtered rows" : "Distribution"));
    actions.append(cached ? type : plot);
    details.append(actions, display);
    if (cached) showPlot();
    else {
      const help = grid.rowCount <= 65536 ? "Use every row in the current view."
        : coverage === "full" ? "Include every matching row in two streaming passes."
        : "Take a repeatable random sample across matching rows in one pass.";
      display.append(schemaNode("p", help, "schema-muted"));
    }
  }

  function more() {
    list.querySelector(".more-fields")?.remove();
    const end = Math.min(shown + SCHEMA_PAGE, visible.length);
    for (; shown < end; shown++) {
      const index = visible[shown];
      const field = fields[index];
      const row = control("", () => {
        plotState.field = field.name;
        saveSession();
        select(index);
      }, field.name + " · " + field.type);
      row.dataset.index = String(index);
      row.setAttribute("aria-pressed", String(index === selected));
      row.append(schemaNode("span", field.name), schemaNode("code", field.kind));
      const entry = schemaNode("div", null, "schema-entry");
      if (field.numeric) {
        const check = schemaNode("input");
        check.type = "checkbox";
        check.checked = selectedNames.has(field.name);
        check.title = "Compare " + field.name;
        check.setAttribute("aria-label", check.title);
        check.onchange = () => {
          if (check.checked) selectedNames.add(field.name);
          else selectedNames.delete(field.name);
          commitSelection();
        };
        entry.append(check);
      } else {
        entry.append(schemaNode("span"));
      }
      entry.append(row);
      list.append(entry);
    }
    if (shown < visible.length) {
      const moreButton = control("Show more", more);
      moreButton.classList.add("more-fields");
      list.append(moreButton);
    }
  }

  function filterFields() {
    const query = search.value.trim().toLowerCase();
    visible = fields.flatMap((f, index) =>
      !query || f.name.toLowerCase().includes(query) || f.type.toLowerCase().includes(query) ? [index] : []);
    count.textContent = fmt(visible.length) + " of " + fmt(fields.length) + " columns";
    list.replaceChildren();
    list.scrollTop = 0;
    shown = 0;
    more();
    const previous = grid.colIndex[plotState.field];
    select(!query && plotState.field != null && previous !== undefined ? previous : visible[0] ?? -1);
  }
  search.oninput = filterFields;
  filterFields();

  const copy = control("Copy JSON", async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(fields, null, 2));
      message.textContent = "Full schema copied";
    } catch { message.textContent = "Clipboard unavailable. Save the report instead."; }
  });
  const save = control("Save & open HTML…", async () => {
    save.disabled = true;
    try {
      const res = await api().save_schema_report(grid.tab.id);
      if (!res.ok) throw Error(res.error);
      if (res.path) message.textContent = (res.opened ? "Opened " : "Saved ") + res.path;
    } catch (error) { message.textContent = String(error); }
    finally { save.disabled = false; }
  });
  message.textContent = "Check numeric fields to compare. Exports contain schema only.";
  footer.append(message, copy, save);
  if (plotIndex != null && fields[plotIndex]?.numeric) {
    details.querySelector(".plot-distribution")?.click();
  }
}
