// Input plugins, app side (PLAN_ORGANIZE O3c2): the Plugins menu, the file input's
// accept list, routing an opened or dropped file to a plugin build, and hidden plugins
// unlocked by a typed word. Manifest parsing, the notice and the on/off store live in
// plugins/; this module holds the list of plugins for the page.
import { findPlugin, loadManifest, mergeAccept, type PluginEntry } from "../plugins/manifest.ts";
import { markNoticeAccepted, noticeAccepted, showNotice } from "../plugins/notice.ts";
import { enabledPlugins, pluginEnabled, setPluginEnabled } from "../plugins/enabled.ts";
import type { attachBuildUi } from "../ui/build.ts";
import { showDialog } from "../ui/dialog.ts";
import type { MenuItem } from "../ui/menu.ts";
import { showBanner } from "./state.ts";

export interface PluginDeps {
  fileInput: HTMLInputElement | null;
  buildUi: ReturnType<typeof attachBuildUi>;
  /** open a .lcms (not a plugin file) from a Blob */
  openBlob: (blob: Blob, label: string) => void;
  /** rebuild the menu bar (the Plugins menu appears once a plugin is visible) */
  rewireMenus: () => void;
}

export function createPlugins(deps: PluginDeps) {
  const { fileInput, buildUi, openBlob, rewireMenus } = deps;
  // input plugins: loaded once from plugins/manifest.json (a 404 means none);
  // extensions of the plugins switched on (Plugins menu) join the file input and
  // the drop/Open routing; installed plugins are listed in the About dialog
  let plugins: PluginEntry[] = [];
  // every valid manifest entry; `plugins` above is the visible ones: an entry with an
  // `unlock` word stays hidden (as if not installed) until that word is typed
  let allPlugins: PluginEntry[] = [];
  const unlockedPlugins = new Set<string>();
  // the file input's own accept list, before any plugin extensions are added
  const ACCEPT_BASE = fileInput?.accept ?? "";

  /** Plugins menu: per installed plugin, an on/off switch, an Open item limited
   *  to its extensions, and its About text. The module itself is only fetched
   *  when one of its files is opened. */
  function items(): MenuItem[] {
    const items: MenuItem[] = [];
    plugins.forEach((p, i) => {
      if (i > 0) items.push({ kind: "separator" });
      items.push(
        {
          kind: "check",
          label: `Enable ${p.name}`,
          get: () => pluginEnabled(p.id),
          set: (v) => {
            setPluginEnabled(p.id, v);
            applyPluginAccept();
          },
        },
        {
          kind: "action",
          label: `Open ${p.extensions.join(" / ")} file\u2026`,
          run: () => openWithPlugin(p),
          enabled: () => pluginEnabled(p.id),
        },
        {
          kind: "action",
          label: `About ${p.name}\u2026`,
          run: () => {
            const pre = document.createElement("pre");
            pre.textContent = `${p.about}\n\nFile types: ${p.extensions.join(", ")}`;
            showDialog(p.name, pre);
          },
        },
      );
    });
    return items;
  }

  /** A file picker limited to one plugin's extensions. */
  function openWithPlugin(p: PluginEntry): void {
    const inp = document.createElement("input");
    inp.type = "file";
    inp.accept = p.extensions.join(",");
    inp.addEventListener("change", () => {
      const f = inp.files?.[0];
      if (f) acceptFile(f);
    });
    inp.click();
  }

  /** The plugins to offer: unlocked ones first, so they take over their file types
   *  (an unlocked test build of a reader wins over the regular one for the same extension). */
  function visiblePlugins(): PluginEntry[] {
    const unlocked = allPlugins.filter((p) => p.unlock && unlockedPlugins.has(p.id));
    return [...unlocked, ...allPlugins.filter((p) => !p.unlock)];
  }

  /** A hidden plugin's unlock word was typed: it appears as if installed, for this tab session. */
  function unlockPlugin(p: PluginEntry): void {
    unlockedPlugins.add(p.id);
    try {
      sessionStorage.setItem("lcmsUnlockedPlugins", JSON.stringify([...unlockedPlugins]));
    } catch {
      // no session storage: unlocked until the page is reloaded
    }
    plugins = visiblePlugins();
    applyPluginAccept();
    rewireMenus();
    showBanner(`${p.name} is available (Plugins menu)`);
  }

  /** The main file input accepts the extensions of the plugins switched on. */
  function applyPluginAccept(): void {
    if (fileInput) fileInput.accept = mergeAccept(ACCEPT_BASE, enabledPlugins(plugins));
  }

  function acceptFile(f: File): void {
    const plug = findPlugin(f.name, enabledPlugins(plugins));
    const off = plug ? null : findPlugin(f.name, plugins);
    if (off) {
      showBanner(`${off.name} is switched off (Plugins menu); ${f.name} was not opened`);
      return;
    }
    if (plug) {
      const start = (): void => buildUi.buildWithPlugin(f, { id: plug.id, moduleUrl: plug.module });
      if (plug.notice && !noticeAccepted(plug.id)) {
        showNotice(plug, () => {
          markNoticeAccepted(plug.id);
          start();
        });
        return;
      }
      start();
      return;
    }
    if (!buildUi.handleFile(f)) openBlob(f, f.name);
  }

  /** Input plugins: one manifest fetch at boot. A 404 or parse error means
   *  there are none: say nothing, change nothing, and no Plugins menu. Valid
   *  entries add the Plugins menu, and the switched-on ones add their extensions
   *  to the file input. No plugin module is fetched here. */
  async function load(): Promise<void> {
    allPlugins = await loadManifest(window.location.href);
    try {
      for (const id of JSON.parse(sessionStorage.getItem("lcmsUnlockedPlugins") ?? "[]") as string[]) unlockedPlugins.add(id);
    } catch {
      // no session storage: hidden plugins stay hidden after a reload
    }
    plugins = visiblePlugins();
    if (!plugins.length) return;
    applyPluginAccept();
    rewireMenus(); // adds the Plugins menu
  }

  /** the unlock word of a hidden plugin was typed (typed: the last keys, lower case) */
  function checkUnlockWords(typed: string): void {
    for (const p of allPlugins) {
      if (p.unlock && !unlockedPlugins.has(p.id) && typed.endsWith(p.unlock)) unlockPlugin(p);
    }
  }

  return { items, acceptFile, load, checkUnlockWords, list: (): PluginEntry[] => plugins };
}
