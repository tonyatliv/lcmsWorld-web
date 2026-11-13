import type { SavedView } from "./store.ts";

/**
 * Side panel mirroring the C++ SlidersMenu / viewMenu (gui_lcms.cpp:373,:1157).
 * Plain HTML; every change goes through `onChange`, which re-renders and
 * persists. The panel edits the live view object; `refresh()` re-syncs the
 * widgets after external changes (saved view load, reset).
 */

export interface PanelTarget {
  ui: SavedView["ui"];
  getDetail(): number;
  setDetail(n: number): void;
  onChange(): void;
  onReset(): void;
}

interface Slider {
  el: HTMLInputElement;
  get(): number;
  fmt(x: number): string;
}

export function buildPanel(root: HTMLElement, t: PanelTarget): () => void {
  const v = t.ui;
  root.innerHTML = "";
  const details = document.createElement("details");
  details.open = true;
  const summary = document.createElement("summary");
  summary.textContent = "View controls";
  details.append(summary);
  const sliders: Slider[] = [];

  const addSlider = (
    labelText: string,
    min: number,
    max: number,
    step: number,
    get: () => number,
    set: (x: number) => void,
    fmt: (x: number) => string,
  ): void => {
    const label = document.createElement("label");
    label.className = "ctl";
    const name = document.createElement("span");
    name.textContent = labelText;
    const el = document.createElement("input");
    el.type = "range";
    el.min = String(min);
    el.max = String(max);
    el.step = String(step);
    const value = document.createElement("span");
    value.className = "val";
    const sync = (): void => {
      const x = get();
      el.value = String(x);
      value.textContent = fmt(x);
    };
    sync();
    el.addEventListener("input", () => {
      set(Number(el.value));
      value.textContent = fmt(Number(el.value));
      t.onChange();
    });
    sliders.push({ el, get, fmt });
    label.append(name, el, value);
    details.append(label);
  };

  const fmtStretch = (x: number): string => `x${x < 0 ? 1 / (1 - x) : 1 + x}`;
  const fmtGain = (x: number): string => (10 ** x).toPrecision(3);
  addSlider("m/z stretch", -10, 10, 0.1, () => v.sx, (x) => (v.sx = x), fmtStretch);
  addSlider("time stretch", -10, 10, 0.1, () => v.sz, (x) => (v.sz = x), fmtStretch);
  addSlider("intensity stretch", -10, 10, 0.1, () => v.sy, (x) => (v.sy = x), fmtStretch);
  addSlider("intensity gain", 0, 4, 0.01, () => Math.log10(v.gain), (x) => (v.gain = 10 ** x), fmtGain);
  addSlider("max peak height", -3, 0, 0.01, () => Math.log10(v.clampN), (x) => (v.clampN = 10 ** x), fmtGain);
  addSlider("amount of detail", 1, 10, 1, () => t.getDetail(), (x) => t.setDetail(x), (x) => String(x));

  const mode = document.createElement("label");
  mode.className = "ctl";
  mode.append(document.createTextNode("transform "));
  const sel = document.createElement("select");
  for (const [n, name] of [[0, "Linear"], [1, "Square Root"], [2, "Log"]] as [number, string][]) {
    const opt = document.createElement("option");
    opt.value = String(n);
    opt.textContent = name;
    sel.append(opt);
  }
  sel.value = String(v.mode);
  sel.addEventListener("change", () => {
    v.mode = Number(sel.value);
    t.onChange();
  });
  mode.append(sel);
  details.append(mode);

  const light = document.createElement("label");
  light.className = "ctl";
  const chk = document.createElement("input");
  chk.type = "checkbox";
  chk.checked = v.flatLighting;
  chk.addEventListener("change", () => {
    v.flatLighting = chk.checked;
    t.onChange();
  });
  light.append(chk, document.createTextNode(" uniform lighting"));
  details.append(light);

  const reset = document.createElement("button");
  reset.textContent = "Reset view";
  reset.addEventListener("click", () => {
    t.onReset();
    refresh();
    t.onChange();
  });
  details.append(reset);
  root.append(details);

  const refresh = (): void => {
    for (const s of sliders) {
      const x = s.get();
      s.el.value = String(x);
      const val = s.el.parentElement?.querySelector(".val");
      if (val) val.textContent = s.fmt(x);
    }
    sel.value = String(v.mode);
    chk.checked = v.flatLighting;
  };
  return refresh;
}
