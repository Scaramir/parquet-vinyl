"use strict";

const SPLIT_SIDES = {
  left: { axis: "columns", first: true, label: "Left" },
  right: { axis: "columns", first: false, label: "Right" },
  top: { axis: "rows", first: true, label: "Top" },
  bottom: { axis: "rows", first: false, label: "Bottom" },
};

function visibleTabs() {
  const ids = state.split?.ids ?? [state.active];
  return ids.map(id => state.tabs.find(tab => tab.id === id)).filter(Boolean);
}

function tabIsVisible(id) {
  return state.split ? state.split.ids.includes(id) : state.active === id;
}

function splitPosition(index) {
  return state.split.axis === "columns" ? ["Left", "Right"][index] : ["Top", "Bottom"][index];
}

function placeSplitTab(tab, anchor, side) {
  const { axis, first } = SPLIT_SIDES[side];
  state.split = { axis, ids: first ? [tab.id, anchor.id] : [anchor.id, tab.id] };
  activateTab(tab.id);
}

function arrangeTabBar() {
  const bar = $("#tabbar");
  const order = state.tabs.map(tab => tab.id);
  const split = state.split;
  const signature = JSON.stringify([order, split]);
  if (bar.dataset.arrangement === signature) return;
  bar.dataset.arrangement = signature;
  const focused = document.activeElement;
  const restoreFocus = focused && bar.contains(focused);
  const panes = split ? visibleTabs() : [];
  const nodes = [];
  let group;
  for (const tab of state.tabs) {
    if (!panes.includes(tab)) nodes.push(tab.el);
    else if (!group) {
      group = uiNode("div", null, "split-tab");
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", split.axis === "columns" ? "Side-by-side tables" : "Stacked tables");
      group.dataset.axis = split.axis;
      const divider = uiNode("span", split.axis === "columns" ? "│" : "─", "split-tab-divider");
      divider.setAttribute("aria-hidden", "true");
      group.append(panes[0].el, divider, panes[1].el);
      nodes.push(group);
    }
  }
  bar.replaceChildren(...nodes);
  if (restoreFocus) focused.focus({preventScroll: true});
}

function refreshPanes() {
  arrangeTabBar();
  const content = $("#tabcontent");
  content.dataset.split = state.split?.axis ?? "";
  const visible = visibleTabs();
  for (const tab of state.tabs) {
    const index = visible.indexOf(tab);
    const focused = tab.id === state.active;
    tab.el.classList.toggle("active", focused);
    tab.el.classList.toggle("split-peer", Boolean(state.split && index >= 0 && !focused));
    $(".name", tab.el).setAttribute("aria-current", focused ? "true" : "false");
    tab.pane.classList.toggle("active", index >= 0);
    tab.pane.classList.toggle("focused", focused);
    tab.pane.style.order = index;
    tab.caption.hidden = !state.split;
    if (state.split && index >= 0) tab.caption.textContent = splitPosition(index) + " · " + tab.name;
  }
  $("#btn-split").hidden = !activeTab() || activeTab().missing ||
    state.tabs.filter(tab => !tab.missing).length < 2;
  for (const tab of visible) {
    if (!tab.missing && !tab.grid) mountGridPane(tab);
    if (tab.grid && !tab.grid.started) tab.grid.startLoading();
    else tab.grid?.render();
  }
}

function openSplitMenu() {
  const anchor = activeTab();
  if (!anchor || anchor.missing) return;
  const peers = state.tabs.filter(tab => tab !== anchor && !tab.missing);
  if (!peers.length) return;
  const dialog = uiNode("dialog", null, "builder split-menu");
  dialog.setAttribute("aria-label", "Split view");
  const peer = visibleTabs().find(tab => tab !== anchor) ?? peers[0];
  const dataset = choice(peers.map(tab => [tab.id, tab.path]), peer.id, "Second dataset", () => {});
  const placement = choice(Object.entries(SPLIT_SIDES).map(([side, spec]) => [side, spec.label]),
    state.split ? splitPosition(state.split.ids.indexOf(peer.id)).toLowerCase() : "right",
    "Place second table", () => {});
  const actions = uiNode("div", null, "builder-line");
  if (state.split) actions.append(control("Single view", () => {
    dialog.close();
    state.split = null;
    activateTab(anchor.id);
  }));
  actions.append(control("Cancel", () => dialog.close()), control("Split", () => {
    const tab = peers.find(item => item.id === dataset.value);
    dialog.close();
    if (tab) placeSplitTab(tab, anchor, placement.value);
  }));
  function labelled(text, input) {
    const label = uiNode("label", text);
    label.append(input);
    return label;
  }
  dialog.append("Split view", labelled("Second dataset", dataset),
    labelled("Place second table", placement), actions);
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}

function setupSplitDrag() {
  const overlay = $("#split-drop");
  const targets = Object.keys(SPLIT_SIDES);
  const preview = uiNode("div", null, "split-preview");
  overlay.append(preview);
  for (const side of targets) {
    const label = uiNode("span", SPLIT_SIDES[side].label, "split-target");
    label.dataset.side = side;
    overlay.append(label);
  }

  let drag = null;

  function finish() {
    drag = null;
    overlay.hidden = true;
    overlay.dataset.side = "";
  }

  function sideAt(event) {
    const { left, top, width, height } = overlay.getBoundingClientRect();
    const x = (event.clientX - left) / width;
    const y = (event.clientY - top) / height;
    if (x < 0 || x > 1 || y < 0 || y > 1) return "";
    const distances = [x, 1 - x, y, 1 - y];
    return targets[distances.indexOf(Math.min(...distances))];
  }

  return {
    start(event, tab) {
      const anchor = [activeTab(), ...visibleTabs(), ...state.tabs]
        .find(other => other && other !== tab && !other.missing);
      if (tab.missing || !anchor || !event.dataTransfer || event.target.closest(".close")) {
        event.preventDefault();
        return;
      }
      event.dataTransfer.setData("application/x-pv-tab", tab.id);
      event.dataTransfer.effectAllowed = "move";
      drag = { tab, anchor };
      overlay.hidden = false;
    },
    over(event) {
      if (!drag) return false;
      const side = sideAt(event);
      event.preventDefault();
      event.dataTransfer.dropEffect = side ? "move" : "none";
      overlay.dataset.side = side;
      return true;
    },
    drop(event) {
      if (!drag) return false;
      const { tab, anchor } = drag;
      const side = sideAt(event);
      event.preventDefault();
      finish();
      if (side && state.tabs.includes(tab) && state.tabs.includes(anchor)) {
        placeSplitTab(tab, anchor, side);
      }
      return true;
    },
    finish,
  };
}
