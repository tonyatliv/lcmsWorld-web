// The menu bar: File, View, Annotations, Plugins and Help menus and the small dialogs
// they open (PLAN_ORGANIZE O3c). Menu items read the shared state directly and call
// back into the rest of the app only through MenuActions, built once in main.ts.
import type { PluginEntry } from "../plugins/manifest.ts";
import { headerText } from "../format/header.ts";
import { metaText } from "../format/meta.ts";
import { stretchScale } from "../coords.ts";
import { buildLabel } from "../buildInfo.ts";
import { filteredEntries, nearestStep, setShown, SHOWN_STEPS } from "../annotations/selection.ts";
import { invalidateAnnotations } from "../annotations/draw.ts";
import type { attachAnnotationPanel } from "../ui/annotationPanel.ts";
import type { attachBuildUi } from "../ui/build.ts";
import { showDialog, type DialogButton } from "../ui/dialog.ts";
import { buildMenuBar, type MenuItem } from "../ui/menu.ts";
import { FRAG_TOL_CHOICES, RENDER_DISTANCES, RESOLUTIONS, saveSettings, setting, settings } from "../ui/settings.ts";
import { refreshMs2Pane } from "./ms2pane.ts";
import { app, bannerEl, requestRender, showBanner, state, touchScreen } from "./state.ts";

/** what the menus need from the rest of the app */
export interface MenuActions {
  openFilePicker(): void;
  openAnnotationPicker(): void;
  /** open a .lcms by absolute URL, then look for its companion annotation file */
  openUrl(abs: string): void;
  openStored(name: string): Promise<void>;
  closeFile(): void;
  resetView(): void;
  scheduleSave(): void;
  applyMs2Pane(): void;
  annotationPanelRefresh(): void;
  removeStoredCompanions(storedName: string): Promise<void>;
  buildUi: ReturnType<typeof attachBuildUi>;
  annPanel: ReturnType<typeof attachAnnotationPanel>;
  plugins(): PluginEntry[];
  pluginItems(): MenuItem[];
  camLinkEl: HTMLElement | null;
}

function openUrlDialog(actions: MenuActions): void {
  const body = document.createElement("div");
  const inp = document.createElement("input");
  inp.type = "text";
  inp.placeholder = "https://server/path/file.lcms";
  body.append(inp);
  showDialog("Open from URL", body, [
    { label: "Cancel" },
    {
      label: "Open",
      primary: true,
      run: () => {
        const v = inp.value.trim();
        if (!v) return;
        const abs = new URL(v, window.location.href).href;
        actions.openUrl(abs);
      },
    },
  ]);
}

function openDemo(): void {
  window.location.href = new URL("?url=demo/small.lcms", window.location.href).href;
}

function showProperties(): void {
  const f = state.file;
  if (!f) return;
  const pre = document.createElement("pre");
  let text =
    `${state.label}\n${headerText(f.header)}\n` +
    `tiles ${f.tidx.tileCount} (roots ${f.tidx.rootCount})  scans ${f.scans.scanCount}\n` +
    metaText(f.meta);
  // K2b part C: a "Source" block for the SRCM metadata, if present.
  const sm = f.sourceMetadata;
  if (sm !== null) {
    const cut = (v: unknown): string => {
      const s = String(v);
      return s.length > 200 ? s.slice(0, 200) + "\u2026" : s;
    };
    const lines = ["", "Source"];
    const fmt = sm["source_format"];
    if (typeof fmt === "string" || typeof fmt === "number") {
      lines.push(`source_format: ${cut(fmt)}`);
    }
    for (const [k, v] of Object.entries(sm)) {
      if (k === "source_format") continue;
      if (typeof v === "string" || typeof v === "number") lines.push(`${k}: ${cut(v)}`);
    }
    text += "\n" + lines.join("\n");
  }
  pre.textContent = text;
  const buttons: DialogButton[] = [{ label: "Close", primary: true }];
  if (sm !== null) {
    buttons.push({
      label: "Copy all",
      run: () => void navigator.clipboard.writeText(JSON.stringify(sm, null, 1)),
    });
  }
  showDialog(`Properties - ${state.label}`, pre, buttons);
}

function pickCustomColour(): void {
  const inp = document.createElement("input");
  inp.type = "color";
  inp.value = settings().background;
  inp.style.position = "fixed";
  inp.style.left = "-9999px";
  document.body.append(inp);
  inp.addEventListener("input", () => {
    saveSettings({ ...settings(), background: inp.value });
    inp.remove();
  });
  inp.addEventListener("blur", () => inp.remove());
  inp.click();
}

function storedItems(actions: MenuActions): MenuItem[] {
  return actions.buildUi.storedList().map((f) => ({
    kind: "submenu" as const,
    label: `${f.name} (${(f.size / 2 ** 20).toFixed(1)} MB)`,
    items: (): MenuItem[] => [
      { kind: "action", label: "Open", run: () => void actions.openStored(f.name) },
      { kind: "action", label: "Delete", run: () => actions.buildUi.deleteStored(f.name) },
    ],
  }));
}

/** K6.3: dialog listing the server's .lcms files, newest first. */
function openServerDialog(): void {
  const cfg = app.serverCfg;
  if (!cfg) return;
  const body = document.createElement("div");
  body.textContent = "Loading\u2026";
  const handle = showDialog("Open from server", body, []);
  void (async () => {
    try {
      const listUrl = new URL(cfg.api, window.location.href).href + "?action=list";
      const resp = await fetch(listUrl, { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = (await resp.json()) as { files?: { name: string; size: number; mtime: number }[] };
      const files = (data.files ?? []).slice().sort((a, b) => b.mtime - a.mtime);
      body.textContent = "";
      if (files.length === 0) {
        body.textContent = "The server has no files yet.";
        return;
      }
      for (const f of files) {
        const row = document.createElement("button");
        row.type = "button";
        row.style.display = "block";
        row.style.margin = "2px 0";
        row.textContent = `${f.name} \u2014 ${(f.size / 2 ** 20).toFixed(1)} MB \u2014 ${new Date(
          f.mtime * 1000,
        ).toLocaleString()}`;
        row.addEventListener("click", () => {
          handle.close();
          window.location.href = new URL(`?file=${encodeURIComponent(f.name)}`, window.location.href).href;
        });
        body.appendChild(row);
      }
    } catch (e) {
      body.textContent = `The server file list failed: ${e instanceof Error ? e.message : String(e)}`;
    }
  })();
}

function fileItems(actions: MenuActions): MenuItem[] {
  return [
    { kind: "action", label: "Open\u2026", shortcut: "Ctrl+O", run: () => actions.openFilePicker() },
    { kind: "action", label: "Open from URL\u2026", run: () => openUrlDialog(actions) },
    { kind: "action", label: "Open demo", run: openDemo },
    ...(app.serverCfg
      ? [
          { kind: "action" as const, label: "Open from server\u2026", run: openServerDialog },
          {
            kind: "action" as const,
            label: "Copy link to this view",
            run: () => void navigator.clipboard?.writeText(window.location.href),
            enabled: () => app.openedFromLink,
          },
        ]
      : []),
    { kind: "submenu", label: "Stored files", items: () => storedItems(actions) },
    {
      kind: "action",
      label: "Save a copy of the .lcms\u2026",
      run: () => {
        actions.buildUi.saveCopy();
      },
      enabled: () => state.storedName !== null,
    },
    { kind: "action", label: "Properties\u2026", run: showProperties, enabled: () => state.file !== null },
    { kind: "action", label: "Close", run: actions.closeFile, enabled: () => state.file !== null },
  ];
}

function transformItems(actions: MenuActions): MenuItem[] {
  const names: [string, number][] = [["Linear", 0], ["Square root", 1], ["Log", 2]];
  return names.map(([label, mode]) => ({
    kind: "radio" as const,
    label,
    group: "transform",
    get: () => state.ui.mode === mode,
    choose: () => {
      state.ui.mode = mode;
      requestRender();
      actions.scheduleSave();
    },
  }));
}

/** 3.4: the fragment tolerance the pane matches ions with; "file" defers to the
 * identification file's value, else the default 20 ppm (repaint via settings subscription) */
function fragTolItems(): MenuItem[] {
  return FRAG_TOL_CHOICES.map((c) => ({
    kind: "radio" as const,
    label: c.label,
    group: "fragTol",
    get: () => settings().ms2FragTol === c.value,
    choose: () => saveSettings({ ...settings(), ms2FragTol: c.value }),
  }));
}

function renderDistanceItems(): MenuItem[] {
  return RENDER_DISTANCES.map((r) => ({
    kind: "radio" as const,
    label: r.value === "auto" ? `Automatic (${touchScreen ? "short" : "medium"} here)` : r.label,
    group: "renderDistance",
    get: () => settings().renderDistance === r.value,
    choose: () => {
      saveSettings({ ...settings(), renderDistance: r.value });
      requestRender();
    },
  }));
}

function resolutionItems(): MenuItem[] {
  return RESOLUTIONS.map((r) => ({
    kind: "radio" as const,
    label: r.value === "auto" ? `Automatic (${touchScreen ? "standard" : "full"} here)` : r.label,
    group: "resolution",
    get: () => settings().resolution === r.value,
    choose: () => {
      saveSettings({ ...settings(), resolution: r.value });
      requestRender();
    },
  }));
}

function backgroundItems(): MenuItem[] {
  const presets: MenuItem[] = [
    { label: "Pale grey (default)", value: "#e6e7e9" },
    { label: "White", value: "#ffffff" },
    { label: "Warm paper", value: "#f1ece2" },
    { label: "Slate", value: "#788390" },
    { label: "Dark", value: "#14161a" },
  ].map((p) => ({
    kind: "radio" as const,
    label: p.label,
    group: "background",
    get: () => settings().background === p.value,
    choose: () => saveSettings({ ...settings(), background: p.value }),
  }));
  return [...presets, { kind: "action", label: "Custom\u2026", run: pickCustomColour }];
}

/** View > View controls: the sliders (C++ SlidersMenu), inside the menu. */
function controlItems(actions: MenuActions): MenuItem[] {
  const ui = state.ui;
  const fmtStretch = (x: number): string => `x${Number(stretchScale(x).toPrecision(3))}`;
  // Stretch sliders move along a curve: position p in [-1, 1] -> setting
  // 10 p |p| in [-10, 10] (user: even 0.1 steps on a 150 px track jumped past
  // the values close to x1). Near x1 a pixel is well under 1 %, at the ends ~0.3.
  const toPos = (x: number): number => Math.sign(x) * Math.sqrt(Math.abs(x) / 10);
  const fromPos = (p: number): number => 10 * p * Math.abs(p);
  const fmtPow = (x: number): string => (10 ** x).toPrecision(3);
  const slider = (
    label: string,
    min: number,
    max: number,
    step: number,
    get: () => number,
    set: (x: number) => void,
    format: (x: number) => string,
    home?: number,
  ): MenuItem => ({
    kind: "slider",
    label,
    min,
    max,
    step,
    get,
    set: (x) => {
      set(x);
      requestRender();
      actions.scheduleSave();
    },
    format,
    enabled: () => state.file !== null,
    ...(home !== undefined ? { home } : {}),
  });
  return [
    slider("m/z stretch", -1, 1, 0.001, () => toPos(ui.sx), (p) => (ui.sx = fromPos(p)), (p) => fmtStretch(fromPos(p)), 0),
    slider("Time stretch", -1, 1, 0.001, () => toPos(ui.sz), (p) => (ui.sz = fromPos(p)), (p) => fmtStretch(fromPos(p)), 0),
    slider("Intensity stretch", -1, 1, 0.001, () => toPos(ui.sy), (p) => (ui.sy = fromPos(p)), (p) => fmtStretch(fromPos(p)), 0),
    { kind: "separator" },
    slider("Intensity gain", 0, 4, 0.01, () => Math.log10(ui.gain), (x) => (ui.gain = 10 ** x), fmtPow),
    slider("Max peak height", -3, 0, 0.01, () => Math.log10(ui.clampN), (x) => (ui.clampN = 10 ** x), fmtPow),
    { kind: "separator" },
    slider("Zero gap (m/z)", 0, 5, 0.05, () => ui.zeroGap, (x) => (ui.zeroGap = x), (x) => (x === 0 ? "off" : x.toFixed(2))),
    slider("Amount of detail", 1, 10, 1, () => state.detail, (x) => (state.detail = x), (x) => String(x)),
  ];
}

function viewItems(actions: MenuActions): MenuItem[] {
  return [
    {
      kind: "action",
      label: "Reset view",
      run: () => {
        actions.resetView();
        requestRender();
        actions.scheduleSave();
      },
      enabled: () => state.file !== null,
    },
    {
      kind: "check",
      label: "Link cameras across windows",
      get: () => app.camLink !== null && app.camLink.locked,
      set: (v) => app.camLink?.setLinked(v),
      enabled: () => app.camLink !== null,
      title: app.camLink === null ? "Not supported by this browser" : undefined,
    },
    {
      kind: "action",
      label: "Reset camera offset",
      run: () => app.camLink?.resetOffset(),
      enabled: () => app.camLink !== null && app.camLink.locked,
    },
    { kind: "separator" },
    // features land in later stages: present but disabled (F2 rule)
    { kind: "check", label: "Show grid lines", get: () => settings().showGridLines, set: setting("showGridLines") },
    { kind: "check", label: "Show axis numbering", get: () => settings().showAxisNumbers, set: setting("showAxisNumbers") },
    { kind: "check", label: "Show information panel", get: () => settings().showInfoPanel, set: setting("showInfoPanel") },
    { kind: "check", label: "Show orientation marker", get: () => settings().showOrientation, set: setting("showOrientation") },
    { kind: "separator" },
    { kind: "check", label: "Wireframe", get: () => settings().wireframe, set: setting("wireframe") },
    { kind: "check", label: "Show small values", get: () => settings().showSmallValues, set: setting("showSmallValues") },
    { kind: "submenu", label: "Render distance", items: renderDistanceItems },
    { kind: "submenu", label: "Resolution", items: resolutionItems },
    {
      kind: "slider",
      label: "Small-value decimals",
      min: 1,
      max: 8,
      step: 0.5,
      get: () => settings().smallValueDecimals,
      set: (x) => {
        saveSettings({ ...settings(), smallValueDecimals: x });
        requestRender();
      },
      format: (x) => x.toFixed(1),
      enabled: () => state.file !== null && !settings().showSmallValues,
    },
    {
      kind: "check",
      label: "MS2 spectrum pane",
      get: () => settings().ms2Pane,
      set: (v) => {
        saveSettings({ ...settings(), ms2Pane: v });
        actions.applyMs2Pane();
      },
      enabled: () => state.ms2Avail,
    },
    {
      kind: "check",
      label: "Show MS2 precursors",
      get: () => settings().ms2Dots,
      set: setting("ms2Dots"),
      enabled: () => state.ms2Avail,
    },
    // PLAN_FRAGMENTS 3.7: the fragment labels of the spectrum pane
    {
      kind: "check",
      label: "Fragment labels",
      get: () => settings().ms2FragLabels,
      set: setting("ms2FragLabels"),
      enabled: () => state.ms2Avail,
    },
    {
      kind: "check",
      label: "a ions",
      get: () => settings().ms2FragA,
      set: setting("ms2FragA"),
      enabled: () => state.ms2Avail && settings().ms2FragLabels,
    },
    { kind: "submenu", label: "Fragment tolerance", items: fragTolItems },
    {
      kind: "check",
      label: "IDs from merged selection",
      title: "Give a merged or overlaid selection the identification of the whole selection, drawn as an ion strip with a warning",
      get: () => settings().ms2FragBorrowed,
      set: setting("ms2FragBorrowed"),
      enabled: () => state.ms2Avail && settings().ms2FragLabels,
    },
    {
      kind: "check",
      label: "Uniform lighting",
      get: () => state.ui.flatLighting,
      set: (v) => {
        state.ui.flatLighting = v;
        requestRender();
        actions.scheduleSave();
      },
    },
    { kind: "submenu", label: "Intensity transform", items: () => transformItems(actions) },
    { kind: "separator" },
    { kind: "submenu", label: "Background colour", items: backgroundItems },
    { kind: "separator" },
    { kind: "submenu", label: "View controls", items: () => controlItems(actions) },
  ];
}

/** N4: the top-level Annotations menu (replaces the M4 File items and View submenu).
 * `embed` (PLAN_EMBED 3.2) drops the items that load files: an embedded copy gets its
 * identifications from the host. */
function annotationItems(actions: MenuActions, embed: boolean): MenuItem[] {
  return [
    ...(embed
      ? []
      : [
          {
            kind: "action" as const,
            label: "Load annotations\u2026",
            run: () => actions.openAnnotationPicker(),
            enabled: () => state.file !== null,
          },
        ]),
    {
      kind: "action",
      label: "Clear annotations",
      run: () => {
        state.annotations = null;
        state.fragActive = null; // 3.11: the picked DIA peptide is one of these identifications
        invalidateAnnotations();
        app.infoRefresh?.();
        actions.annotationPanelRefresh();
        refreshMs2Pane(); // (3.7) drop the pane's fragment labels with the identifications
        requestRender();
        if (state.storedName) void actions.removeStoredCompanions(state.storedName);
      },
      enabled: () => state.annotations !== null,
    },
    { kind: "separator" },
    { kind: "check", label: "Show annotations", get: () => settings().showAnnotations, set: setting("showAnnotations") },
    {
      kind: "slider",
      label: "Show best",
      min: 0,
      max: SHOWN_STEPS.length - 1,
      step: 1,
      get: () => nearestStep(settings().annotationLabels),
      set: (k) => saveSettings({ ...settings(), annotationLabels: SHOWN_STEPS[k] }),
      format: (k) => String(SHOWN_STEPS[k]),
    },
    {
      kind: "check",
      label: "Merge same idents",
      get: () => settings().mergeIdents,
      set: (v) => {
        saveSettings({ ...settings(), mergeIdents: v });
        actions.annotationPanelRefresh();
      },
    },
    ...(embed
      ? []
      : [
          {
            kind: "check" as const,
            label: "Load matching annotation files",
            get: () => settings().autoAnnotations,
            set: setting("autoAnnotations"),
          },
        ]),
    { kind: "separator" },
    {
      kind: "action",
      label: "Show all",
      run: () => {
        const a = state.annotations;
        if (!a) return;
        setShown(a.set, filteredEntries(a.set, "", false), false, true);
        actions.annotationPanelRefresh();
        requestRender();
      },
      enabled: () => state.annotations !== null,
    },
    {
      kind: "action",
      label: "Hide all",
      run: () => {
        const a = state.annotations;
        if (!a) return;
        setShown(a.set, filteredEntries(a.set, "", false), false, false);
        actions.annotationPanelRefresh();
        requestRender();
      },
      enabled: () => state.annotations !== null,
    },
    {
      kind: "check",
      label: "Annotation panel",
      get: () => actions.annPanel.isOpen(),
      set: (open) => {
        if (open) actions.annPanel.open();
        else actions.annPanel.close();
      },
      enabled: () => state.annotations !== null,
    },
  ];
}

function helpItems(actions: MenuActions, embed: boolean): MenuItem[] {
  return [
    {
      kind: "action",
      label: "Controls and shortcuts\u2026",
      run: () => {
        const pre = document.createElement("pre");
        pre.textContent =
          "Left-drag: rotate\nRight-drag: pan\nWheel: zoom toward the target\n" +
          "Double-click: aim the view at the point under the cursor\n" +
          "Arrow keys: pan    W / S: zoom in / out\n" +
          "Shift+drag: select MS2 spectra in a box    Shift+click: add/remove one\n" +
          "Ctrl+O: open a file\n\n" +
          "Cameras linked across windows (View \u25b8 Link cameras across windows):\n" +
          "  Alt+drag / Alt+wheel: move this window only while cameras are linked\n" +
          "  Same browser and same site only; a private window does not link to\n" +
          "  a normal one. Display settings are never shared.\n\n" +
          "Stretch shortcuts (D3):\n" +
          "  Ctrl+Left/Right: m/z stretch down/up\n" +
          "  Ctrl+Up/Down: intensity stretch up/down\n" +
          "  Ctrl+Shift+Up/Down: time stretch up/down\n" +
          "  Ctrl+wheel: m/z stretch    Ctrl+Shift+wheel: time stretch\n";
        showDialog("Controls and shortcuts", pre);
      },
    },
    {
      kind: "action",
      label: "About\u2026",
      run: () => {
        const pre = document.createElement("pre");
        pre.textContent =
          "lcmsWorld viewer\nA browser viewer for LC-MS data in the .lcms format.\n" +
          (embed
            ? "This copy runs inside another application: it opens no files of its own;\n" +
              "the host chooses the data and the identifications.\n"
            : "Drop an mzML file to convert it in the tab, or a .lcms file to open it.\n" +
              "Files convert in your browser and stay on your machine.\n") +
          "\n" +
          `Version: ${buildLabel()}` +
          actions.plugins().map((p) => `\n\n${p.name}: ${p.about}`).join("");
        showDialog("About lcmsWorld", pre);
      },
    },
    { kind: "separator" },
    {
      kind: "action",
      label: `Version ${buildLabel()}`,
      run: () => {
        void navigator.clipboard?.writeText(buildLabel()).catch(() => undefined);
        showBanner(`Version ${buildLabel()} (copied)`);
      },
    },
  ];
}

/** `embed` (PLAN_EMBED 3.2): the embedded menu bar. The File menu and the items that
 * open, build, store or load a file are gone (the host does all of that); Plugins is
 * absent anyway because plugins are never loaded in embedded mode. The item builders
 * re-run on every open, so main.ts calling this again rebuilds the bar. */
export function wireMenus(actions: MenuActions, embed = false): void {
  const menuRoot = document.querySelector<HTMLElement>("#menubar");
  if (!menuRoot) return;
  buildMenuBar(menuRoot, [
    ...(embed ? [] : [{ label: "File", items: () => fileItems(actions) }]),
    { label: "View", items: () => viewItems(actions) },
    { label: "Annotations", items: () => annotationItems(actions, embed) },
    // only when the server lists at least one valid plugin
    ...(actions.plugins().length ? [{ label: "Plugins", items: actions.pluginItems }] : []),
    { label: "Help", items: () => helpItems(actions, embed) },
  ]);
  // the favicon doubles as the product mark: small and quiet, at the bar's edge
  const brand = document.createElement("img");
  brand.id = "brand";
  brand.src = new URL("favicon.svg", document.baseURI).href;
  brand.alt = "";
  brand.title = "lcmsWorld";
  menuRoot.prepend(brand);
  if (bannerEl && bannerEl.parentElement !== menuRoot) menuRoot.appendChild(bannerEl);
  if (actions.camLinkEl && actions.camLinkEl.parentElement !== menuRoot) menuRoot.appendChild(actions.camLinkEl);
}
