// PLAN_EMBED 3.5/3.6: the message protocol, carrier-independent.
// makeProtocol() validates one incoming host message and calls the matching executor;
// a message with an `id` gets exactly one `reply`. Nothing a host sends is trusted:
// unknown `type`, wrong `v` or bad fields answer `ok: false` naming the field (when
// the message can be addressed) and change nothing. Pure apart from console.warn, so
// Vitest drives it through a fake transport and fake executors.
import { RENDER_DISTANCES, RESOLUTIONS } from "../ui/settings.ts";

export const PROTOCOL_V = 1;

/** Every host -> viewer message type of protocol v1 (the protocol table, 3.5). */
export const HOST_TYPES = [
  "config",
  "open",
  "close",
  "annotations",
  "goto",
  "region",
  "reset",
  "select",
  "show",
  "selectSpectrum",
  "settings",
  "getView",
  "overlay3d",
  "ions",
] as const;
export type HostType = (typeof HOST_TYPES)[number];

export function isHostType(t: string): t is HostType {
  return (HOST_TYPES as readonly string[]).includes(t);
}

export interface HostMsg {
  v: number;
  type: HostType;
  id?: string;
  [field: string]: unknown;
}

export type ExecResult = { ok: true; extra?: Record<string, unknown> } | { ok: false; error: string };
export type Executor = (m: HostMsg) => ExecResult | Promise<ExecResult>;
export type Send = (msg: Record<string, unknown>) => void;

export const OK: ExecResult = { ok: true };
export const errResult = (error: string): ExecResult => ({ ok: false, error });

// ------------------------------------------------------------------ validation

const isStr = (v: unknown): v is string => typeof v === "string";
const isBool = (v: unknown): v is boolean => typeof v === "boolean";
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

const field = (cond: boolean, why: string): string | null => (cond ? null : why);

/** the settings allow-list of 3.5: key -> "does this value type match" */
const SETTING_TYPES: Record<string, (v: unknown) => boolean> = {
  background: (v) => isStr(v) && /^#[0-9a-fA-F]{6}$/.test(v),
  showGridLines: isBool,
  showAxisNumbers: isBool,
  showAnnotations: isBool,
  annotationLabels: isNum,
  mergeIdents: isBool,
  renderDistance: (v) => isStr(v) && RENDER_DISTANCES.some((r) => r.value === v),
  resolution: (v) => isStr(v) && RESOLUTIONS.some((r) => r.value === v),
};

/** per-type field checks of the 3.5 table; the error names the bad field */
export function checkFields(type: HostType, m: Record<string, unknown>): string | null {
  switch (type) {
    case "config": {
      if (m.menus !== undefined && m.menus !== "view" && m.menus !== "none") return 'config.menus must be "view" or "none"';
      for (const k of ["infoPanel", "annotationPanel", "ms2Pane", "viewEvents", "allowCrossOrigin"]) {
        if (m[k] !== undefined && !isBool(m[k])) return `config.${k} must be a boolean`;
      }
      return null;
    }
    case "open":
      return (
        field(isStr(m.url) && m.url !== "", "open.url must be a non-empty string") ??
        field(isStr(m.label), "open.label must be a string")
      );
    case "annotations": {
      if (!Array.isArray(m.items)) return "annotations.items must be an array";
      if (m.items.some((it) => typeof it !== "object" || it === null || Array.isArray(it))) {
        return "annotations.items entries must be objects";
      }
      if (m.replace !== undefined && !isBool(m.replace)) return "annotations.replace must be a boolean";
      if (m.tolerance !== undefined) {
        const t = m.tolerance as Record<string, unknown>;
        if (
          typeof t !== "object" ||
          t === null ||
          (t.unit !== "ppm" && t.unit !== "da") ||
          !isNum(t.value) ||
          t.value <= 0
        ) {
          return 'annotations.tolerance must be {unit: "ppm"|"da", value: number > 0}';
        }
      }
      return null;
    }
    case "goto": {
      if (!isNum(m.mz)) return "goto.mz must be a number";
      if (!isNum(m.rt)) return "goto.rt must be a number (seconds)";
      if (m.mzSpan !== undefined && (!isNum(m.mzSpan) || m.mzSpan < 0)) return "goto.mzSpan must be a number >= 0";
      if (m.rtSpan !== undefined && (!isNum(m.rtSpan) || m.rtSpan < 0)) return "goto.rtSpan must be a number >= 0";
      if (m.animate !== undefined && !isBool(m.animate)) return "goto.animate must be a boolean";
      return null;
    }
    case "region": {
      if (!isNum(m.mzMin)) return "region.mzMin must be a number";
      if (!isNum(m.mzMax)) return "region.mzMax must be a number";
      if (!isNum(m.rtMin)) return "region.rtMin must be a number (seconds)";
      if (!isNum(m.rtMax)) return "region.rtMax must be a number (seconds)";
      if ((m.mzMin as number) >= (m.mzMax as number)) return "region.mzMin must be less than mzMax";
      if ((m.rtMin as number) >= (m.rtMax as number)) return "region.rtMin must be less than rtMax";
      if (m.animate !== undefined && !isBool(m.animate)) return "region.animate must be a boolean";
      return null;
    }
    case "select":
      return field(isStr(m.annId) && m.annId !== "", "select.annId must be a non-empty string");
    case "show": {
      if (!Array.isArray(m.annIds) || m.annIds.some((x) => !isStr(x))) return "show.annIds must be an array of strings";
      if (m.only !== undefined && !isBool(m.only)) return "show.only must be a boolean";
      return null;
    }
    case "selectSpectrum": {
      const row = m.row !== undefined;
      const nid = m.nativeId !== undefined;
      if (row === nid) return "selectSpectrum needs exactly one of row and nativeId";
      if (row && !(isNum(m.row) && Number.isInteger(m.row) && (m.row as number) >= 0)) {
        return "selectSpectrum.row must be a whole number >= 0";
      }
      if (nid && !(isStr(m.nativeId) && m.nativeId !== "")) return "selectSpectrum.nativeId must be a non-empty string";
      return null;
    }
    case "settings": {
      for (const [k, v] of Object.entries(m)) {
        if (k === "v" || k === "type" || k === "id") continue;
        if (SETTING_TYPES[k] === undefined) return `settings.${k} is not in the allow-list`;
        if (!SETTING_TYPES[k](v)) return `settings.${k} has the wrong value`;
      }
      return null;
    }
    case "overlay3d":
      // the full shape check is parseOverlayLines() in the executor (same reply,
      // one source of truth for the named errors); only the outer shape is checked here
      if (!Array.isArray(m.lines)) return "overlay3d.lines must be an array of {points, color?, width?}";
      return null;
    case "ions":
      // the per-ion checks are parseHostIons() in the executor, as for overlay3d
      if (!isStr(m.annId) || m.annId === "") return "ions.annId must be a non-empty string";
      if (!Array.isArray(m.ions)) return "ions.ions must be an array of {mz, name, color?, labelColor?}";
      return null;
    case "close":
    case "reset":
    case "getView":
      return null;
  }
}

/** null when the message is usable; otherwise the reason, naming the bad field */
export function checkMessage(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return "message must be a JSON object";
  const m = raw as Record<string, unknown>;
  if (m.v !== PROTOCOL_V) return `v must be ${PROTOCOL_V}`;
  if (!isStr(m.type)) return "type is required";
  if (!isHostType(m.type)) return `unknown type "${m.type}"`;
  if (m.id !== undefined && !isStr(m.id)) return "id must be a string";
  return checkFields(m.type, m);
}

// ------------------------------------------------------------------- dispatch

export interface Protocol {
  handle(raw: unknown): void;
}

// the project builds without strictNullChecks, so the union is not narrowed by `r.ok`
const failed = (r: ExecResult): r is { ok: false; error: string } => r.ok === false;

export function makeProtocol(send: Send, exec: Partial<Record<HostType, Executor>>): Protocol {
  const reply = (id: string, r: ExecResult): void => {
    send(
      failed(r)
        ? { v: PROTOCOL_V, type: "reply", re: id, ok: false, error: r.error }
        : { v: PROTOCOL_V, type: "reply", re: id, ok: true, ...(r.extra ?? {}) },
    );
  };
  const fail = (raw: unknown, why: string): void => {
    const o = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
    if (o !== null && isStr(o.id) && why !== "id must be a string") reply(o.id, errResult(why));
    else console.warn(`lcms-embed: dropped a host message: ${why}`);
  };
  const handle = (raw: unknown): void => {
    const why = checkMessage(raw);
    if (why !== null) {
      fail(raw, why);
      return;
    }
    const m = raw as HostMsg;
    const ex = exec[m.type];
    if (ex === undefined) {
      fail(raw, `${m.type} is not supported by this build`);
      return;
    }
    // the async wrapper also catches a synchronous throw from the executor
    void (async () => ex(m))().then(
      (r) => {
        if (m.id !== undefined) reply(m.id, r);
      },
      (e: unknown) => {
        if (m.id !== undefined) reply(m.id, errResult(e instanceof Error ? e.message : String(e)));
      },
    );
  };
  return { handle };
}
