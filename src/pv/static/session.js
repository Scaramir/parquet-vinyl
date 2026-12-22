"use strict";

// Tab state is keyed by original column names so edits to a file's schema
// cannot silently redirect a saved comparison or sort to another column.
let sessionReady = false;
let sessionRevision = 0;

function restoreView(grid, view) {
  const has = name => typeof name === "string" && Object.hasOwn(grid.colIndex, name);
  const known = names => [...new Set(Array.isArray(names) ? names.filter(has) : [])];
  const order = known(view.order);
  if (order.length) {
    grid.colOrder = [...new Set([...order, ...grid.columns])].map(name => grid.colIndex[name]);
  }
  for (const [name, width] of Object.entries(view.widths ?? {})) {
    if (has(name) && Number.isFinite(width)) {
      grid.colWidths[grid.colIndex[name]] = Math.min(MAX_COL_W, Math.max(MIN_COL_W, width));
    }
  }
  if (Array.isArray(view.sort)) {
    grid.sortSpecs = view.sort.filter(s => has(s?.column))
      .map(s => ({column: s.column, descending: Boolean(s.descending)}));
  }
  grid.plot = {
    columns: known(view.plot?.columns),
    style: view.plot?.style === "violin" ? "violin" : "density",
    coverage: view.plot?.coverage === "sample" ? "sample" : "full",
    field: has(view.plot?.field) ? view.plot.field : null,
  };
  grid.savedFilters = Array.isArray(view.filters) ? view.filters : [];
  grid.restoring = grid.savedFilters.length > 0;
}

function viewSettings(tab) {
  const grid = tab.grid;
  if (!grid) return tab.view;
  const settings = {
    filters: grid.restoring ? grid.savedFilters : grid.filters,
    sort: grid.sortSpecs, plot: grid.plot,
  };
  if (grid.colOrder.some((v, i) => v !== i)) {
    settings.order = grid.colOrder.map(i => grid.columns[i]);
  }
  const widths = Object.create(null);
  grid.colWidths.forEach((width, i) => {
    if (width !== DEFAULT_COL_W) widths[grid.columns[i]] = width;
  });
  settings.widths = widths;
  return settings;
}

function saveSession() {
  if (!sessionReady) return;
  const paths = state.tabs.map(tab => tab.path);
  const settings = {
    views: Object.fromEntries(state.tabs.map(tab => [tab.path, viewSettings(tab)])),
    active: activeTab()?.path ?? null, pageSize: state.pageSize,
  };
  if (state.split) {
    settings.split = {axis: state.split.axis, paths: visibleTabs().map(tab => tab.path)};
  }
  api().save_session(paths, settings, ++sessionRevision).then(saved => {
    if (saved === false) toast("Could not save your tab settings.");
  }).catch(error => toast("Session save failed. " + error));
}

async function restoreTabs(paths) {
  let session;
  try {
    session = await api().get_session_state();
  } catch (error) {
    toast("Could not read the previous session. " + error);
    session = {paths: [], enabled: false};
  }
  sessionRevision = session.revision ?? 0;
  if ([256, 1024, 4096, 16384].includes(session.pageSize)) {
    state.pageSize = session.pageSize;
    $("#page-size").value = String(state.pageSize);
  }
  const options = path => ({restoring: true, view: session.views?.[path] ?? {}});
  for (const path of paths) await openPath(path, options(path));
  const selected = state.tabs.at(-1);
  if (selected) activateTab(selected.id);
  for (const path of session.paths) {
    if (state.tabs.some(tab => tab.path === path)) continue;
    await openPath(path, {...options(path), allowMissing: true});
  }
  if ((!selected || session.split?.paths?.includes(selected.path)) && restoreSplit(session.split)) {
    const saved = visibleTabs().find(tab => tab.path === session.active);
    activateTab(selected?.id ?? saved?.id ?? state.split.ids[0]);
  }
  if (!state.active && state.tabs.length) {
    const saved = state.tabs.find(tab => tab.path === session.active);
    const available = [...state.tabs].reverse().find(tab => !tab.missing);
    activateTab((saved ?? available ?? state.tabs.at(-1)).id);
  }
  refreshPanes();
  sessionReady = session.enabled !== false;
  if (paths.length && state.tabs.length) saveSession();
}

function restoreSplit(split) {
  if (!["columns", "rows"].includes(split?.axis) || !Array.isArray(split.paths) ||
      split.paths.length !== 2 || split.paths[0] === split.paths[1]) return false;
  const tabs = split.paths.map(path => state.tabs.find(tab => !tab.missing && tab.path === path));
  if (tabs.some(tab => !tab)) return false;
  state.split = {axis: split.axis, ids: tabs.map(tab => tab.id)};
  return true;
}
