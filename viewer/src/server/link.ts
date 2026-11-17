// K6: the viewer's view of the server bundle (server.json, file names, read URLs).

export interface ServerConfig {
  api: string;
  data: string;
  useApiRead: boolean;
}

// The name rule of PLAN_SERVER.md 1.6.
const NAME_OK = /^[A-Za-z0-9][A-Za-z0-9._-]{0,180}$/;

export function nameOk(name: string): boolean {
  return name !== "" && !name.includes("..") && NAME_OK.test(name);
}

/** Parse server.json; null if the text is not the object we expect. */
export function parseServerConfig(text: string): ServerConfig | null {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.api !== "string" || typeof o.data !== "string") return null;
  return { api: o.api, data: o.data, useApiRead: o.useApiRead === true };
}

/**
 * The read URL for a server file, resolved against the page (PLAN_SERVER.md K6.2).
 * null for a name that fails the 1.6 rule.
 */
export function serverReadUrl(cfg: ServerConfig, pageHref: string, name: string): string | null {
  if (!nameOk(name)) return null;
  try {
    if (cfg.useApiRead) {
      const u = new URL(cfg.api, pageHref);
      u.search = "?action=read&file=" + encodeURIComponent(name);
      return u.href;
    }
    const base = cfg.data.endsWith("/") ? cfg.data : cfg.data + "/";
    return new URL(base + encodeURIComponent(name), pageHref).href;
  } catch {
    return null;
  }
}
