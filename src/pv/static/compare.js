"use strict";

// Profiles are normalized independently in height. Rescale their horizontal
// positions to the shared numeric domain returned by the backend.
function comparisonChart(series, scale, violin, acrossTables = false) {
  const box = uiNode("div", null, "distribution comparison");
  const valid = series.filter(s => s.profile.finite);
  if (!valid.length) return uiNode("p", "No finite values to compare.");
  const colors = Object.keys(HIGHLIGHTS).map((_, i) => "var(--series-" + i + ")");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const height = violin ? 78 * valid.length : 180;
  svg.setAttribute("viewBox", "0 0 480 " + height);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", (violin ? "Stacked violins" : "Overlaid densities") +
    " on a shared scale for " + valid.map(s => s.name).join(", "));
  const x = t => (28 + t * 444).toFixed(3);
  const shapes = [];
  const traces = [];
  function emphasize(active) {
    for (const trace of traces) trace.style.opacity = !active || active === trace ? "1" : ".14";
  }
  let lane = 0;
  series.forEach(({name, profile: p}, i) => {
    const color = colors[i % colors.length];
    const label = uiNode("div", null, "series-label");
    label.style.setProperty("--series", color);
    const summary = !p.finite ? "No finite values" :
      (p.estimated ? "Median ≈ " : "Median ") + p.labels[2] +
      " · " + fmt(p.finite) + " finite · " + fmt(p.nulls) + " null · " + fmt(p.nonfinite) + " non-finite";
    const coverage = acrossTables
      ? (p.sample < p.rows ? "Sample of " + fmt(p.sample) + " of " : "All ") + fmt(p.rows) + " rows · "
      : "";
    label.append(uiNode("strong", (i + 1) + "  " + name),
      uiNode("span", coverage + summary, "schema-muted"));
    box.append(label);
    if (!p.finite) return;
    const [start, end] = scale.spans[i];
    const point = t => x(start + (end - start) * t);
    const y = violin ? lane++ * 78 + 39 : 170;
    const amplitude = violin ? 31 : 156;
    const edge = sign => p.curve.map((v, j) =>
      point(j / (p.curve.length - 1)) + "," + (y + sign * amplitude * v).toFixed(2));
    const group = document.createElementNS("http://www.w3.org/2000/svg", "g");
    group.setAttribute("color", color);
    traces.push(group);
    label.tabIndex = 0;
    label.title = "Focus to highlight " + name;
    label.onmouseenter = label.onfocus = () => emphasize(group);
    label.onmouseleave = label.onblur = () => emphasize(null);
    const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
    title.textContent = name + " · " + summary;
    if (violin) shapes.push('<path class="baseline" d="M28 ' + y + 'H472"/>');
    if (!p.curve.length) {
      group.innerHTML = '<path stroke="currentColor" stroke-width="3" d="M' +
        point(0) + ' ' + (y - amplitude) + 'V' + (violin ? y + amplitude : y) + '"/>';
    } else {
      const curve = edge(-1);
      const bottom = violin ? edge(1).reverse() : [point(1) + "," + y, point(0) + "," + y];
      const dash = !violin && i >= colors.length ? ' stroke-dasharray="5 3"' : "";
      group.innerHTML = '<path fill="currentColor" fill-opacity="' + (violin ? ".24" : ".08") +
        '" stroke="currentColor" stroke-width="1.7"' + dash + ' d="M' +
        curve.concat(bottom).join(" L") + ' Z"/>';
      if (violin) {
        group.innerHTML += '<path class="quartiles" d="M' + point(p.positions[1]) + ' ' + y +
          'H' + point(p.positions[3]) + '"/><circle cx="' + point(p.positions[2]) +
          '" cy="' + y + '" r="4"/>';
      }
    }
    if (violin) group.innerHTML += '<text x="0" y="' + (y + 4) + '" fill="currentColor">' + (i + 1) + '</text>';
    group.prepend(title);
    svg.append(group);
  });
  const lines = document.createElementNS("http://www.w3.org/2000/svg", "g");
  lines.innerHTML = shapes.join("") || '<path class="baseline" d="M28 170H472"/>';
  svg.prepend(lines);
  const axis = uiNode("div", null, "plot-axis");
  axis.append(uiNode("span", scale.labels[0]), uiNode("span", scale.labels[1]));
  const first = series[0].profile;
  const note = (acrossTables ? "Each series uses its table’s filtered rows" : first.sample < first.rows ? "Same " + fmt(first.sample) + " sampled rows" :
    "All " + fmt(first.rows) + " rows") + " · shared x-axis · each peak scaled to the same height";
  box.prepend(svg, axis, uiNode("p", note, "schema-muted"));
  return box;
}

function profileKey(grid, column, coverage) {
  return JSON.stringify([grid.tab.id, grid.statsGen, column, coverage]);
}

async function loadProfile(profiles, grid, column, coverage) {
  const key = profileKey(grid, column, coverage);
  if (grid.filtering || grid.restoring || grid.closed) {
    throw Error(grid.tab.name + " is unavailable or still applying filters.");
  }
  if (!profiles.has(key)) {
    const res = await api().profile_column(grid.tab.id, column, coverage === "full");
    if (!res.ok) throw Error(grid.tab.name + " · " + column + " · " + res.error);
    if (grid.closed || grid.filtering || key !== profileKey(grid, column, coverage)) {
      throw Error(grid.tab.name + " changed during profiling. Run the comparison again.");
    }
    profiles.set(key, res.profile);
  }
  return profiles.get(key);
}

async function compareColumns(selection, plotState, profiles, details, isOpen, lock) {
  const {coverage, style} = plotState;
  const progress = uiNode("p", "Preparing comparison…", "schema-muted");
  details.replaceChildren(progress);
  details.scrollTop = 0;
  lock(true);
  try {
    const series = [];
    for (const {grid, column, name} of selection) {
      if (!isOpen()) return;
      progress.textContent = "Profiling " + (series.length + 1) + " of " + selection.length + " · " + name;
      series.push({name, profile: await loadProfile(profiles, grid, column, coverage)});
    }
    if (!isOpen()) return;
    const ranges = series.map(({profile}) => [profile.labels[0] ?? null, profile.labels[4] ?? null]);
    const scale = await api().comparison_scale(ranges);
    if (!scale.ok) throw Error(scale.error);
    if (!isOpen()) return;
    const actions = uiNode("div", null, "schema-line");
    const display = uiNode("div");
    const acrossTables = new Set(selection.map(item => item.grid.tab.id)).size > 1;
    function draw() {
      display.replaceChildren(comparisonChart(series, scale, plotState.style === "violin", acrossTables));
    }
    actions.append(uiNode("strong", fmt(selection.length) + " distributions"),
      choice([["density", "Density"], ["violin", "Violin"]], style, "Comparison style", value => {
        plotState.style = value;
        saveSession();
        draw();
      }));
    details.replaceChildren(actions, display);
    draw();
  } catch (error) {
    details.replaceChildren(uiNode("p", "Comparison failed. " + error));
  } finally { lock(false); }
}
