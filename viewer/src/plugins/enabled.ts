// Per-browser on/off switch for each installed input plugin (Plugins menu).
// A plugin listed in plugins/manifest.json is on unless this browser turned it
// off. Turning a plugin off removes its extensions from Open and drag-and-drop;
// its module is never fetched while it is off. If storage fails, every plugin
// counts as on (the server's manifest decides what is installed).

import type { PluginEntry } from "./manifest.ts";

function storeKey(id: string): string {
  return `lcms.plugin.${id}.enabled`;
}

// this page's choices, so a switch works even when storage does not
const session = new Map<string, boolean>();

export function pluginEnabled(id: string): boolean {
  const s = session.get(id);
  if (s !== undefined) return s;
  try {
    return localStorage.getItem(storeKey(id)) !== "0";
  } catch {
    return true;
  }
}

export function setPluginEnabled(id: string, on: boolean): void {
  session.set(id, on);
  try {
    if (on) localStorage.removeItem(storeKey(id));
    else localStorage.setItem(storeKey(id), "0");
  } catch {
    /* storage unavailable: the switch lasts until the page reloads only */
  }
}

/** The installed plugins that are switched on in this browser. */
export function enabledPlugins(plugins: PluginEntry[]): PluginEntry[] {
  return plugins.filter((p) => pluginEnabled(p.id));
}
