// The menu bar: File, View, Annotations, Plugins and Help menus and the small dialogs
// they open (PLAN_ORGANIZE O3c). Menu items read the shared state directly and call
// back into the rest of the app only through MenuActions, built once in main.ts.
import type { PluginEntry } from "../plugins/manifest.ts";
import { headerText } from "../format/header.ts";
import { metaText } from "../format/meta.ts";
import { stretchScale } from "../coords.ts";
import { buildLabel } from "../buildInfo.ts";
import {
  filteredEntries,
  nearestStep,
  setShown,
  SHOWN_STEPS,
} from "../annotations/selection.ts";
import { invalidateAnnotations } from "../annotations/draw.ts";
import type { attachAnnotationPanel } from "../ui/annotationPanel.ts";
import type { attachBuildUi } from "../ui/build.ts";
import { showDialog, type DialogButton } from "../ui/dialog.ts";
import { buildMenuBar, type MenuItem } from "../ui/menu.ts";
import { MOBILITY_CONFIG } from "../mobility/config.ts";
import {
  FRAG_TOL_CHOICES,
  MAGNIFY_FRAME_CHOICES,
  RENDER_DISTANCES,
  RESOLUTIONS,
  saveSettings,
  setting,
  settings,
  type MobilitySide,
} from "../ui/settings.ts";
import { refreshMs2Pane } from "./ms2pane.ts";
import {
  app,
  bannerEl,
  requestRender,
  showBanner,
  state,
  touchScreen,
} from "./state.ts";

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
  window.location.href = new URL(
    "?url=demo/small.lcms",
    window.location.href,
  ).href;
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
      if (typeof v === "string" || typeof v === "number")
        lines.push(`${k}: ${cut(v)}`);
    }
    text += "\n" + lines.join("\n");
  }
  pre.textContent = text;
  const buttons: DialogButton[] = [{ label: "Close", primary: true }];
  if (sm !== null) {
    buttons.push({
      label: "Copy all",
      run: () =>
        void navigator.clipboard.writeText(JSON.stringify(sm, null, 1)),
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
      {
        kind: "action",
        label: "Open",
        run: () => void actions.openStored(f.name),
      },
      {
        kind: "action",
        label: "Delete",
        run: () => actions.buildUi.deleteStored(f.name),
      },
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
      const listUrl =
        new URL(cfg.api, window.location.href).href + "?action=list";
      const resp = await fetch(listUrl, { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = (await resp.json()) as {
        files?: { name: string; size: number; mtime: number }[];
      };
      const files = (data.files ?? [])
        .slice()
        .sort((a, b) => b.mtime - a.mtime);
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
          window.location.href = new URL(
            `?file=${encodeURIComponent(f.name)}`,
            window.location.href,
          ).href;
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
    {
      kind: "action",
      label: "Open\u2026",
      shortcut: "Ctrl+O",
      run: () => actions.openFilePicker(),
    },
    {
      kind: "action",
      label: "Open from URL\u2026",
      run: () => openUrlDialog(actions),
    },
    { kind: "action", label: "Open demo", run: openDemo },
    ...(app.serverCfg
      ? [
          {
            kind: "action" as const,
            label: "Open from server\u2026",
            run: openServerDialog,
          },
          {
            kind: "action" as const,
            label: "Copy link to this view",
            run: () =>
              void navigator.clipboard?.writeText(window.location.href),
            enabled: () => app.openedFromLink,
          },
        ]
      : []),
    {
      kind: "submenu",
      label: "Stored files",
      items: () => storedItems(actions),
    },
    {
      kind: "action",
      label: "Save a copy of the .lcms\u2026",
      run: () => {
        actions.buildUi.saveCopy();
      },
      enabled: () => state.storedName !== null,
    },
    {
      kind: "action",
      label: "Properties\u2026",
      run: showProperties,
      enabled: () => state.file !== null,
    },
    {
      kind: "action",
      label: "Close",
      run: actions.closeFile,
      enabled: () => state.file !== null,
    },
  ];
}

function transformItems(actions: MenuActions): MenuItem[] {
  const names: [string, number][] = [
    ["Linear", 0],
    ["Square root", 1],
    ["Log", 2],
  ];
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
    label:
      r.value === "auto"
        ? `Automatic (${touchScreen ? "short" : "medium"} here)`
        : r.label,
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
    label:
      r.value === "auto"
        ? `Automatic (${touchScreen ? "standard" : "full"} here)`
        : r.label,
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
  return [
    ...presets,
    { kind: "action", label: "Custom\u2026", run: pickCustomColour },
  ];
}

// Stretch sliders move along a curve: position p in [-1, 1] -> setting
// 10 p |p| in [-10, 10] (user: even 0.1 steps on a 150 px track jumped past
// the values close to x1). Near x1 a pixel is well under 1 %, at the ends ~0.3.
const stretchToPos = (x: number): number => Math.sign(x) * Math.sqrt(Math.abs(x) / 10);
const stretchFromPos = (p: number): number => 10 * p * Math.abs(p);
const fmtStretchPos = (p: number): string => `x${Number(stretchScale(stretchFromPos(p)).toPrecision(3))}`;
const fmtPow = (x: number): string => (10 ** x).toPrecision(3);
// Noise floor sliders: position x in 0..FLOOR_POS_MAX maps to floor = 10^x - 1 (x = 0 is
// off), so the low values a detector threshold sits at (~10) get as much travel as 10^5.
const FLOOR_POS_MAX = 7;
const floorFromPos = (x: number): number => (x <= 0 ? 0 : Math.round(10 ** x - 1));
const floorToPos = (f: number): number => Math.log10(f + 1);
const fmtFloor = (x: number): string => (x <= 0 ? "off" : String(floorFromPos(x)));

/** A menu slider that repaints after each change. Values kept in state.ui are saved
 * with the view (scheduleSave); values kept in settings save themselves. */
function slider(
  actions: MenuActions,
  label: string,
  min: number,
  max: number,
  step: number,
  get: () => number,
  set: (x: number) => void,
  format: (x: number) => string,
  enabled: () => boolean,
  home?: number,
): MenuItem {
  return {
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
    enabled,
    ...(home !== undefined ? { home } : {}),
  };
}

/** A radio submenu over a list of choices. */
function radioSubmenu<T>(
  label: string,
  group: string,
  choices: readonly T[],
  name: (c: T) => string,
  isChosen: (c: T) => boolean,
  choose: (c: T) => void,
  enabled: () => boolean,
): MenuItem {
  return {
    kind: "submenu",
    label,
    enabled,
    items: () =>
      choices.map((c) => ({
        kind: "radio" as const,
        label: name(c),
        group,
        get: () => isChosen(c),
        choose: () => choose(c),
        enabled,
      })),
  };
}

/** View > Main view: the main 3D view's surface, scale and detail (the C++
 * SlidersMenu sliders are the scale and detail groups). */
function mainViewItems(actions: MenuActions): MenuItem[] {
  const ui = state.ui;
  const hasFile = (): boolean => state.file !== null;
  return [
    // surface
    { kind: "check", label: "Wireframe", get: () => settings().wireframe, set: setting("wireframe") },
    { kind: "check", label: "Smooth surface", get: () => settings().smoothMain, set: setting("smoothMain") },
    { kind: "check", label: "Show small values", get: () => settings().showSmallValues, set: setting("showSmallValues") },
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
    { kind: "separator" },
    // scale
    slider(actions, "m/z stretch", -1, 1, 0.001, () => stretchToPos(ui.sx), (p) => (ui.sx = stretchFromPos(p)), fmtStretchPos, hasFile, 0),
    slider(actions, "Time stretch", -1, 1, 0.001, () => stretchToPos(ui.sz), (p) => (ui.sz = stretchFromPos(p)), fmtStretchPos, hasFile, 0),
    slider(actions, "Intensity stretch", -1, 1, 0.001, () => stretchToPos(ui.sy), (p) => (ui.sy = stretchFromPos(p)), fmtStretchPos, hasFile, 0),
    slider(actions, "Intensity gain", 0, 4, 0.01, () => Math.log10(ui.gain), (x) => (ui.gain = 10 ** x), fmtPow, hasFile),
    slider(actions, "Max peak height", -3, 0, 0.01, () => Math.log10(ui.clampN), (x) => (ui.clampN = 10 ** x), fmtPow, hasFile),
    slider(
      actions,
      "Noise floor",
      0,
      FLOOR_POS_MAX,
      0.01,
      () => floorToPos(settings().floorMain),
      (x) => saveSettings({ ...settings(), floorMain: floorFromPos(x) }),
      fmtFloor,
      hasFile,
      0,
    ),
    { kind: "separator" },
    // detail
    slider(actions, "Zero gap (m/z)", 0, 5, 0.05, () => ui.zeroGap, (x) => (ui.zeroGap = x), (x) => (x === 0 ? "off" : x.toFixed(2)), hasFile),
    slider(actions, "Amount of detail", 1, 10, 1, () => state.detail, (x) => (state.detail = x), (x) => String(x), hasFile),
    { kind: "submenu", label: "Render distance", items: renderDistanceItems },
    { kind: "submenu", label: "Resolution", items: resolutionItems },
  ];
}

/** PLAN_MOBILITY 3.4: View > Ion mobility view; items disabled without mobility data or
 * when embedded. Groups: window, data (what is summed), surface, scale. */
function ionMobilityItems(actions: MenuActions, embed: boolean): MenuItem[] {
  const enabled = (): boolean => !embed && state.mobilityAvail;
  const sides: [string, MobilitySide][] = [
    ["Right", "right"],
    ["Left", "left"],
    ["Top", "top"],
    ["Bottom", "bottom"],
  ];
  const stretch = (label: string, key: "mobilityStretchMz" | "mobilityStretchIm" | "mobilityStretchInt"): MenuItem =>
    slider(
      actions,
      label,
      -1,
      1,
      0.001,
      () => stretchToPos(settings()[key]),
      (p) => saveSettings({ ...settings(), [key]: stretchFromPos(p) }),
      fmtStretchPos,
      enabled,
      0,
    );
  return [
    // window
    {
      kind: "check",
      label: "Show mobility view",
      shortcut: "I",
      get: () => settings().mobilityView,
      set: setting("mobilityView"),
      enabled,
    },
    radioSubmenu("Position", "mobilitySide", sides, ([label]) => label, ([, side]) => settings().mobilitySide === side,
      ([, side]) => saveSettings({ ...settings(), mobilitySide: side }), enabled),
    radioSubmenu("Size", "mobilityFrac", MOBILITY_CONFIG.sizePresets, (f) => `${Math.round(f * 100)} %`,
      (f) => Math.abs(settings().mobilityFrac - f) < 1e-3, (f) => saveSettings({ ...settings(), mobilityFrac: f }), enabled),
    { kind: "separator" },
    // data: what is summed into the drawn points
    radioSubmenu("Frames summed", "mobilityFrames", MOBILITY_CONFIG.frameChoices, String,
      (n) => settings().mobilityFrames === n, (n) => saveSettings({ ...settings(), mobilityFrames: n }), enabled),
    radioSubmenu("Scans per slab", "mobilityGroup", MOBILITY_CONFIG.groupChoices, String,
      (g) => settings().mobilityGroup === g, (g) => saveSettings({ ...settings(), mobilityGroup: g }), enabled),
    radioSubmenu("m/z binning (TOF bins)", "mobilityMzBin", MOBILITY_CONFIG.mzBinChoices, (b) => (b === 1 ? "1 (none)" : String(b)),
      (b) => settings().mobilityMzBin === b, (b) => saveSettings({ ...settings(), mobilityMzBin: b }), enabled),
    {
      kind: "check",
      label: "Prefetch neighbouring frames",
      get: () => settings().mobilityPrefetch,
      set: setting("mobilityPrefetch"),
      enabled,
    },
    { kind: "separator" },
    // surface
    {
      kind: "check",
      label: "Smooth surface",
      get: () => settings().smoothMobility,
      set: setting("smoothMobility"),
      enabled,
    },
    slider(
      actions,
      "Noise floor",
      0,
      FLOOR_POS_MAX,
      0.01,
      () => floorToPos(settings().floorMobility),
      (x) => saveSettings({ ...settings(), floorMobility: floorFromPos(x) }),
      fmtFloor,
      enabled,
      0,
    ),
    { kind: "separator" },
    // scale (this view only)
    stretch("m/z stretch", "mobilityStretchMz"),
    stretch("1/K0 stretch", "mobilityStretchIm"),
    stretch("Intensity stretch", "mobilityStretchInt"),
    { kind: "separator" },
    // the magnify lens: mobility opened up inside the main view (app/magnify.ts)
    {
      kind: "check",
      label: "Magnify in main view",
      shortcut: "M",
      get: () => settings().magnify,
      set: setting("magnify"),
      enabled,
    },
    radioSubmenu("Frames magnified", "magnifyFrames", MAGNIFY_FRAME_CHOICES, String,
      (n) => settings().magnifyFrames === n, (n) => saveSettings({ ...settings(), magnifyFrames: n }), enabled),
    slider(
      actions,
      "Magnification (Shift+wheel)",
      0,
      3,
      0.01,
      () => Math.log10(settings().magnifyFactor),
      (x) => saveSettings({ ...settings(), magnifyFactor: 10 ** x }),
      (x) => `x${Number((10 ** x).toPrecision(2))}`,
      enabled,
    ),
    slider(
      actions,
      "Slab height gain",
      -1,
      2,
      0.01,
      () => Math.log10(settings().magnifyGain),
      (x) => saveSettings({ ...settings(), magnifyGain: 10 ** x }),
      (x) => `x${Number((10 ** x).toPrecision(2))}`,
      enabled,
      0,
    ),
  ];
}

function viewItems(actions: MenuActions, embed: boolean): MenuItem[] {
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
    { kind: "submenu", label: "Show", items: showItems },
    { kind: "separator" },
    { kind: "submenu", label: "Main view", items: () => mainViewItems(actions) },
    { kind: "submenu", label: "Ion mobility view", items: () => ionMobilityItems(actions, embed) },
    { kind: "submenu", label: "MS2 spectrum pane", items: () => ms2PaneItems(actions) },
    { kind: "separator" },
    { kind: "submenu", label: "Both views", items: () => bothViewsItems(actions) },
  ];
}

/** View > Show: the overlays drawn on or beside the views. */
function showItems(): MenuItem[] {
  return [
    { kind: "check", label: "Grid lines", get: () => settings().showGridLines, set: setting("showGridLines") },
    { kind: "check", label: "Axis numbering", get: () => settings().showAxisNumbers, set: setting("showAxisNumbers") },
    { kind: "check", label: "Information panel", get: () => settings().showInfoPanel, set: setting("showInfoPanel") },
    { kind: "check", label: "Orientation marker", get: () => settings().showOrientation, set: setting("showOrientation") },
    { kind: "check", label: "MS2 precursors", get: () => settings().ms2Dots, set: setting("ms2Dots"), enabled: () => state.ms2Avail },
  ];
}

/** View > MS2 spectrum pane: the pane and its fragment labels (PLAN_FRAGMENTS 3.7). */
function ms2PaneItems(actions: MenuActions): MenuItem[] {
  return [
    {
      kind: "check",
      label: "Show MS2 spectrum pane",
      get: () => settings().ms2Pane,
      set: (v) => {
        saveSettings({ ...settings(), ms2Pane: v });
        actions.applyMs2Pane();
      },
      enabled: () => state.ms2Avail,
    },
    { kind: "separator" },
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
  ];
}

/** View > Both views: settings the main and mobility views share. */
function bothViewsItems(actions: MenuActions): MenuItem[] {
  return [
    { kind: "submenu", label: "Intensity transform", items: () => transformItems(actions) },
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
    { kind: "submenu", label: "Background colour", items: backgroundItems },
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
        if (state.storedName)
          void actions.removeStoredCompanions(state.storedName);
      },
      enabled: () => state.annotations !== null,
    },
    { kind: "separator" },
    {
      kind: "check",
      label: "Show annotations",
      get: () => settings().showAnnotations,
      set: setting("showAnnotations"),
    },
    {
      kind: "slider",
      label: "Show best",
      min: 0,
      max: SHOWN_STEPS.length - 1,
      step: 1,
      get: () => nearestStep(settings().annotationLabels),
      set: (k) =>
        saveSettings({ ...settings(), annotationLabels: SHOWN_STEPS[k] }),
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
          "  Ctrl+wheel: m/z stretch    Ctrl+Shift+wheel: time stretch\n" +
          "  m: magnify lens (ion mobility)    Shift+wheel: stretch the lens\n";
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
          actions
            .plugins()
            .map((p) => `\n\n${p.name}: ${p.about}`)
            .join("");
        showDialog("About lcmsWorld", pre);
      },
    },
    { kind: "separator" },
    {
      kind: "action",
      label: `Version ${buildLabel()}`,
      run: () => {
        void navigator.clipboard
          ?.writeText(buildLabel())
          .catch(() => undefined);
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
    { label: "View", items: () => viewItems(actions, embed) },
    { label: "Annotations", items: () => annotationItems(actions, embed) },
    // only when the server lists at least one valid plugin
    ...(actions.plugins().length
      ? [{ label: "Plugins", items: actions.pluginItems }]
      : []),
    { label: "Help", items: () => helpItems(actions, embed) },
  ]);
  // the favicon doubles as the product mark: small and quiet, at the bar's edge
  const brand = document.createElement("img");
  brand.id = "brand";
  brand.src = new URL("favicon.svg", document.baseURI).href;
  brand.alt = "";
  brand.title = "lcmsWorld";
  menuRoot.prepend(brand);
  if (bannerEl && bannerEl.parentElement !== menuRoot)
    menuRoot.appendChild(bannerEl);
  if (actions.camLinkEl && actions.camLinkEl.parentElement !== menuRoot)
    menuRoot.appendChild(actions.camLinkEl);
}
