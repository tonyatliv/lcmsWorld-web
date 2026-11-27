// The plugin manifest: fetch, validate, route. A missing or unparsable
// manifest means "no plugins": no warnings, no changes. An entry with unknown
// keys, a wrong `v`, or a cross-origin module URL is rejected with a console
// warning (rule: never silently accept a manifest we do not understand).

export interface PluginNotice {
  title: string;
  text: string;
  url: string; // absolute, resolved against the manifest
}

export interface PluginEntry {
  id: string;
  name: string;
  extensions: string[]; // lowercase, ".ext"
  module: string; // absolute, resolved against the manifest
  notice?: PluginNotice;
  about: string;
  /** optional: the plugin stays hidden (as if not installed) until this word is typed */
  unlock?: string;
}

const ENTRY_KEYS = new Set(["id", "name", "extensions", "module", "notice", "about", "unlock"]);
const NOTICE_KEYS = new Set(["title", "text", "url"]);

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

/** Resolve a manifest-relative URL; null when it is not same-origin as the page. */
function sameOriginUrl(rel: string, manifestUrl: string, pageOrigin: string): string | null {
  try {
    const u = new URL(rel, manifestUrl);
    return u.origin === pageOrigin ? u.href : null;
  } catch {
    return null;
  }
}

function validateEntry(raw: unknown, manifestUrl: string, pageOrigin: string): PluginEntry | null {
  if (!isObj(raw)) {
    console.warn("plugin manifest: entry is not an object; skipped");
    return null;
  }
  for (const k of Object.keys(raw)) {
    if (!ENTRY_KEYS.has(k)) {
      console.warn(`plugin manifest: entry has unknown key "${k}"; skipped`);
      return null;
    }
  }
  const id = str(raw.id);
  const name = str(raw.name);
  const about = str(raw.about);
  if (!id || !name || !about) {
    console.warn("plugin manifest: entry needs id, name and about; skipped");
    return null;
  }
  if (!Array.isArray(raw.extensions) || raw.extensions.length === 0) {
    console.warn(`plugin manifest: entry "${id}" needs a non-empty extensions list; skipped`);
    return null;
  }
  const extensions: string[] = [];
  for (const e of raw.extensions) {
    if (typeof e !== "string" || !e.startsWith(".")) {
      console.warn(`plugin manifest: entry "${id}" extension must start with "."; skipped`);
      return null;
    }
    extensions.push(e.toLowerCase());
  }
  const module = str(raw.module) ? sameOriginUrl(String(raw.module), manifestUrl, pageOrigin) : null;
  if (!module) {
    console.warn(`plugin manifest: entry "${id}" module URL is missing or not same-origin; skipped`);
    return null;
  }
  let notice: PluginNotice | undefined;
  if (raw.notice !== undefined) {
    if (!isObj(raw.notice) || Object.keys(raw.notice).some((k) => !NOTICE_KEYS.has(k))) {
      console.warn(`plugin manifest: entry "${id}" notice has unknown keys; skipped entry`);
      return null;
    }
    const title = str(raw.notice.title);
    const text = str(raw.notice.text);
    const url = str(raw.notice.url) ? sameOriginUrl(String(raw.notice.url), manifestUrl, pageOrigin) : null;
    if (!title || !text || !url) {
      console.warn(`plugin manifest: entry "${id}" notice needs title, text and a same-origin url; skipped entry`);
      return null;
    }
    notice = { title, text, url };
  }
  let unlock: string | undefined;
  if (raw.unlock !== undefined) {
    if (typeof raw.unlock !== "string" || !/^[a-z]{3,32}$/.test(raw.unlock)) {
      console.warn(`plugin manifest: entry "${id}" unlock must be 3-32 lowercase letters; skipped`);
      return null;
    }
    unlock = raw.unlock;
  }
  return { id, name, extensions, module, about, ...(notice ? { notice } : {}), ...(unlock ? { unlock } : {}) };
}

/** Parse a fetched manifest. Returns [] (with console warnings per bad entry)
 *  or the valid entries. Never throws. */
export function parseManifest(json: unknown, manifestUrl: string, pageOrigin: string): PluginEntry[] {
  if (!isObj(json)) {
    console.warn("plugin manifest: not an object; ignored");
    return [];
  }
  if (json.v !== 1) {
    console.warn(`plugin manifest: unsupported version ${String(json.v)}; ignored`);
    return [];
  }
  if (!Array.isArray(json.plugins)) {
    console.warn("plugin manifest: plugins is not an array; ignored");
    return [];
  }
  const out: PluginEntry[] = [];
  for (const entry of json.plugins) {
    const e = validateEntry(entry, manifestUrl, pageOrigin);
    if (e) out.push(e);
  }
  return out;
}

/** One fetch at boot, relative to the page. 404 or a parse error means there
 *  are no plugins: say nothing and change nothing. */
export async function loadManifest(pageUrl: string): Promise<PluginEntry[]> {
  const manifestUrl = new URL("plugins/manifest.json", pageUrl);
  let res: Response;
  try {
    res = await fetch(manifestUrl.href, { cache: "no-store" });
  } catch {
    return [];
  }
  if (!res.ok) return [];
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    return [];
  }
  return parseManifest(json, res.url || manifestUrl.href, new URL(pageUrl).origin);
}

/** The file input accept list, with the plugin extensions merged in. */
export function mergeAccept(current: string, plugins: PluginEntry[]): string {
  const parts = current
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const p of plugins) {
    for (const raw of p.extensions) {
      const ext = raw.toLowerCase();
      if (!parts.some((x) => x.toLowerCase() === ext)) parts.push(ext);
    }
  }
  return parts.join(",");
}

/** The plugin that handles this file name, or null. */
export function findPlugin(name: string, plugins: PluginEntry[]): PluginEntry | null {
  const lower = name.toLowerCase();
  for (const p of plugins) {
    for (const ext of p.extensions) {
      if (lower.endsWith(ext)) return p;
    }
  }
  return null;
}
