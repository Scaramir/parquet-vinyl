"use strict";

// Foreground, border and selection fill. Blue keeps the original pv colors.
const HIGHLIGHTS = {
  blue:   { dark: ["#74a1ff", "#3d59a1", "#2f3e5e"], light: ["#185abe", "#5483c7", "#d7e7ff"] },
  teal:   { dark: ["#49dfd8", "#277879", "#203f47"], light: ["#006965", "#398d89", "#d0f2ed"] },
  green:  { dark: ["#90df70", "#527f49", "#293f34"], light: ["#286521", "#689455", "#e0f2d8"] },
  amber:  { dark: ["#f9bd58", "#906c39", "#45382a"], light: ["#834d00", "#b58740", "#ffedc9"] },
  coral:  { dark: ["#ff9072", "#a65649", "#492f32"], light: ["#a13b22", "#c06d50", "#ffe4da"] },
  rose:   { dark: ["#ff89bb", "#985079", "#472e46"], light: ["#a32464", "#c56896", "#fce0ef"] },
  violet: { dark: ["#b890ff", "#7154a8", "#3a3155"], light: ["#6937ae", "#9370c6", "#eee3ff"] },
};
const LONG_PRESS_MS = 500;

function setupAppearance() {
  const root = document.documentElement;
  const toggle = $("#btn-theme");
  const menu = $("#appearance-menu");
  const system = $("#use-system");
  const label = $("#accent-name");
  const dark = window.matchMedia?.("(prefers-color-scheme: dark)");
  const swatches = [];
  let preference = "system";
  menu.hidden = true;
  let accent = "blue";
  let timer = null;
  let held = false;
  let changed = false;
  let writing = Promise.resolve();
  const colorName = key => key[0].toUpperCase() + key.slice(1);

  function paint() {
    const theme = preference === "system" ? (dark?.matches ? "dark" : "light") : preference;
    const [main, border, selection] = HIGHLIGHTS[accent][theme];
    root.dataset.theme = theme;
    root.dataset.accent = accent;
    root.style.setProperty("--accent", main);
    root.style.setProperty("--accent-dim", border);
    root.style.setProperty("--sel", selection);
    const series = [accent, ...Object.keys(HIGHLIGHTS).filter(key => key !== accent)];
    series.forEach((key, i) => root.style.setProperty("--series-" + i, HIGHLIGHTS[key][theme][0]));
    const action = theme === "light" ? "Switch to dark theme" : "Switch to light theme";
    toggle.title = action + " · Hold for highlight color and system theme";
    toggle.setAttribute("aria-label", action + ". Press Down for appearance options.");
    system.checked = preference === "system";
    label.textContent = colorName(accent);
    for (const button of swatches) {
      const key = button.dataset.color;
      button.style.setProperty("--swatch", HIGHLIGHTS[key][theme][0]);
      button.setAttribute("aria-pressed", String(key === accent));
    }
  }

  function save() {
    changed = true;
    paint();
    const mode = preference, color = accent;
    writing = writing.then(() => api().set_theme(mode, color)).catch(error => toast(String(error)));
  }

  function close(focus = false) {
    menu.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
    if (focus) toggle.focus();
  }

  function open() {
    menu.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    swatches.find(button => button.dataset.color === accent).focus();
  }

  for (const key of Object.keys(HIGHLIGHTS)) {
    const button = control("", () => {
      accent = key;
      save();
      close(true);
    }, colorName(key));
    button.dataset.color = key;
    button.setAttribute("aria-label", colorName(key));
    button.onmouseenter = button.onfocus = () => { label.textContent = colorName(key); };
    button.onmouseleave = button.onblur = () => { label.textContent = colorName(accent); };
    button.onkeydown = event => {
      if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
      event.preventDefault();
      const step = event.key === "ArrowRight" ? 1 : -1;
      swatches[(swatches.indexOf(button) + step + swatches.length) % swatches.length].focus();
    };
    swatches.push(button);
    $("#swatches").append(button);
  }

  function cancelPress() {
    clearTimeout(timer);
    timer = null;
  }
  toggle.onpointerdown = event => {
    if (event.button !== 0 || event.isPrimary === false) return;
    cancelPress();
    held = false;
    timer = setTimeout(() => {
      timer = null;
      held = true;
      open();
    }, LONG_PRESS_MS);
  };
  toggle.onpointerup = toggle.onpointercancel = toggle.onpointerleave = cancelPress;
  toggle.onclick = event => {
    cancelPress();
    if (held && event.detail !== 0) { held = false; return; }
    close();
    preference = root.dataset.theme === "light" ? "dark" : "light";
    save();
  };
  toggle.onkeydown = event => {
    if (event.key === "ArrowDown") { event.preventDefault(); open(); }
  };
  toggle.oncontextmenu = event => {
    event.preventDefault();
    cancelPress();
    open();
  };
  system.onchange = () => {
    preference = system.checked ? "system" : root.dataset.theme;
    save();
  };
  document.addEventListener("pointerdown", event => {
    if (!menu.hidden && !$("#appearance").contains(event.target)) close();
  });
  document.addEventListener("focusin", event => {
    if (!menu.hidden && !$("#appearance").contains(event.target)) close();
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" && !menu.hidden) { event.preventDefault(); close(true); }
  });
  dark?.addEventListener("change", () => { if (preference === "system") paint(); });
  paint();
  return {
    restore(mode, color) {
      if (changed) return;
      preference = ["dark", "light"].includes(mode) ? mode : "system";
      accent = Object.hasOwn(HIGHLIGHTS, color) ? color : "blue";
      paint();
    },
  };
}
