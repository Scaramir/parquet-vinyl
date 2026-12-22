"use strict";

function schemaTree(fields) {
  const list = uiNode("ul", null, "field-tree");
  for (const field of fields) {
    const item = uiNode("li");
    item.append(uiNode("strong", field.name),
      uiNode("code", field.children.length ? field.kind : field.type));
    if (field.children.length) item.append(schemaTree(field.children));
    list.append(item);
  }
  return list;
}

function distributionPlot(profile, violin) {
  const panel = uiNode("div", null, "distribution");
  const sampled = profile.sample < profile.rows;
  const count = sampled ? "Sample of " + fmt(profile.sample) + " of " + fmt(profile.rows)
    : "All " + fmt(profile.rows);
  panel.append(uiNode("div", count + " rows · " + fmt(profile.finite) + " finite · " +
    fmt(profile.nulls) + " null · " + fmt(profile.nonfinite) + " non-finite", "schema-muted"));
  if (!profile.curve.length) {
    panel.append(uiNode("p", profile.finite ? "Single observed value · " + profile.labels[0]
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
  const axis = uiNode("div", null, "plot-axis");
  axis.append(uiNode("span", profile.labels[0]), uiNode("span", profile.labels[4]));
  const labels = uiNode("div", null, "quartile-labels");
  ["Q1", "Median", "Q3"].forEach((label, offset) => {
    const i = offset + 1;
    const pair = uiNode("div");
    const approximate = profile.estimated;
    pair.append(uiNode("span", approximate ? "≈ " + label : label),
      uiNode("strong", profile.labels[i]));
    labels.append(pair);
  });
  panel.append(svg, axis, labels, uiNode("p",
    "Smoothed relative density · thick line marks the middle 50%. " +
    (sampled ? "Quartiles and range describe the sample." : profile.estimated
      ? "Every finite value contributes. Quartiles are estimated from 2,048 bins."
      : "Quartiles use all finite values."),
    "schema-muted"));
  return panel;
}

async function openSchema(grid, plotIndex = null) {
  const tabs = visibleTabs();
  const split = state.split && tabs.some(tab => tab.grid === grid);
  const grids = split ? tabs.map(tab => tab.grid).filter(Boolean) : [grid];
  const dialog = uiNode("dialog", null, "schema-dialog");
  dialog.setAttribute("aria-label", "Explore schema");
  if (split) dialog.dataset.split = state.split.axis;
  const heading = uiNode("header");
  const title = uiNode("div");
  const dataset = uiNode("span", "", "schema-muted");
  title.append(uiNode("strong", "Schema"), dataset);
  heading.append(title, control("Close", () => dialog.close()));
  const layout = uiNode("div", null, "schema-layout");
  const browse = uiNode("section");
  const search = uiNode("input");
  search.type = "search";
  search.placeholder = "Find a name or type";
  search.setAttribute("aria-label", search.placeholder);
  const lists = uiNode("div", null, split ? "schema-sources" : "schema-single-source");
  const sources = grids.map((owner, i) => {
    const source = new SchemaSource(owner, split ? splitPosition(i) : null);
    lists.append(source.element);
    return source;
  });
  const primary = sources.find(item => item.owner === grid);
  function showDataset(source) {
    dataset.textContent = source.label + " · " + fmt(source.owner.columns.length) + " columns";
  }
  showDataset(primary);
  browse.append(search, lists);

  const details = uiNode("section", null, "schema-details");
  layout.append(browse, details);
  const footer = uiNode("footer");
  const message = uiNode("span", "", "schema-muted");
  message.setAttribute("role", "status");
  dialog.append(heading, layout, footer);
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
  search.focus();

  await Promise.all(sources.map(source => source.load()));
  if (!dialog.open) return;

  const profiles = new Map();
  let selected = { source: primary, index: -1 };
  let busy = false;
  const plotState = grid.plot;
  if (plotIndex != null) plotState.field = grid.columns[plotIndex];
  const selection = uiNode("div", null, "selection");
  const coverage = choice([["full", "Full column"], ["sample", "Sample 65,536"]], plotState.coverage,
    "Rows to profile", value => {
      plotState.coverage = value;
      saveSession();
      select(selected.source, selected.index);
    });
  const compare = control("Compare", () => compareColumns(selectedSeries(), plotState, profiles,
    details, () => dialog.open && !grid.closed, setBusy));
  const clear = control("Clear", () => {
    for (const source of sources) {
      if (source.error) continue;
      source.clearSelection();
    }
    saveSession();
    updateSelection();
    select(selected.source, selected.index);
  });

  function selectedSeries() {
    return sources.flatMap(source => source.series());
  }

  function updateSelection() {
    const series = selectedSeries();
    compare.textContent = "Compare (" + series.length + ")";
    compare.disabled = series.length < 2 || busy;
    clear.disabled = !series.length || busy;
    coverage.disabled = busy;
    selection.title = series.map(item => item.name).join(", ");
  }

  function setBusy(locked) {
    busy = locked;
    lists.inert = locked;
    search.disabled = locked;
    updateSelection();
  }

  selection.append(compare, clear);
  if (grids.some(owner => owner.rowCount == null || owner.rowCount > 65536)) selection.append(coverage);
  browse.append(selection);
  updateSelection();

  function select(source, index) {
    selected = { source, index };
    showDataset(source);
    for (const item of sources) {
      item.markSelected(item === source ? index : -1);
    }
    details.replaceChildren();
    details.scrollTop = 0;
    if (index < 0) return;
    const owner = source.owner;
    const field = source.fields[index];
    const jump = control("Show in grid", () => {
      dialog.close();
      activateTab(owner.tab.id);
      owner.resetSearch();
      owner.highlightColumn(index);
      owner.render();
    });
    const line = uiNode("div", null, "schema-line");
    line.append(uiNode("span", "Column " + fmt(index + 1) + " · source order", "schema-muted"), jump);
    details.append(line, uiNode("h3", field.name), uiNode("code", field.type));
    if (field.children.length) details.append(schemaTree(field.children));
    if (!field.numeric) return;

    const actions = uiNode("div", null, "schema-line");
    const display = uiNode("div");
    const mode = plotState.coverage;
    const key = profileKey(owner, field.name, mode);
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
      setBusy(true);
      owner.plot.field = field.name;
      saveSession();
      select(source, index);
      let failure;
      try {
        await loadProfile(profiles, owner, field.name, mode);
      } catch (error) { failure = String(error); }
      finally {
        setBusy(false);
        if (dialog.open) {
          select(selected.source, selected.index);
          if (failure) message.textContent = failure;
        }
      }
    });
    plot.classList.add("plot-distribution");
    const cached = profiles.has(key);
    const waiting = owner.filtering || owner.restoring;
    plot.disabled = busy || waiting;
    if (plot.disabled) plot.textContent = waiting ? "Filtering…" : "Profiling…";
    actions.append(uiNode("strong", owner.filters.length ? "Filtered rows" : "Distribution"));
    actions.append(cached ? type : plot);
    details.append(actions, display);
    if (cached) showPlot();
    else {
      const help = owner.rowCount <= 65536 ? "Use every row in the current view."
        : mode === "full" ? "Include every matching row in two streaming passes."
        : "Take a repeatable random sample across matching rows in one pass.";
      display.append(uiNode("p", help, "schema-muted"));
    }
  }

  const selectField = (source, index) => {
    source.owner.plot.field = source.fields[index].name;
    saveSession();
    select(source, index);
  };
  const onComparisonChange = () => {
    saveSession();
    updateSelection();
    select(selected.source, selected.index);
  };

  function filterFields() {
    const query = search.value.trim().toLowerCase();
    for (const source of sources) {
      source.search(query, index => selectField(source, index), onComparisonChange);
    }
    const preferred = selected.source;
    const source = preferred.visible.length ? preferred
      : sources.find(item => item.visible.length) ?? preferred;
    const previous = source.owner.colIndex[source.owner.plot.field];
    select(source, !query && source.owner.plot.field != null && previous !== undefined && !source.error
      ? previous : source.visible[0] ?? -1);
  }
  search.oninput = filterFields;
  filterFields();

  const copy = control("Copy JSON", async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(selected.source.fields, null, 2));
      message.textContent = "Full schema copied";
    } catch (error) { message.textContent = "Clipboard unavailable. Save the report instead. " + error; }
  });
  const save = control("Save & open HTML…", async () => {
    save.disabled = true;
    try {
      const res = await api().save_schema_report(selected.source.owner.tab.id);
      if (!res.ok) throw Error(res.error);
      if (res.path) message.textContent = (res.opened ? "Opened " : "Saved ") + res.path;
    } catch (error) { message.textContent = String(error); }
    finally { save.disabled = false; }
  });
  message.textContent = split ? "Check numeric fields in either table. Schema exports use the inspected table."
    : "Check numeric fields to compare. Exports contain schema only.";
  footer.append(message, copy, save);
  if (plotIndex != null && primary.fields[plotIndex]?.numeric) {
    details.querySelector(".plot-distribution")?.click();
  }
}
