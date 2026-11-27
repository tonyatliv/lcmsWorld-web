/**
 * Annotation files that sit next to a .lcms file (PLAN_ANNOTATIONS2 N6). Pure helpers;
 * the fetching and the browser storage are done by main.ts.
 *
 * For "run1.mzML.lcms" the candidates are, in this order:
 *   run1.mzML.mzid, run1.mzML.mzid.gz, run1.mzML.mzTab, ..., then run1.mzid, run1.mzid.gz, ...
 * (the second root drops a source extension: .mzML, .mzXML, .raw, .mzML.gz).
 */

/** annotation file extensions tried, in order of preference */
export const ANNOTATION_EXTS: readonly string[] = [".mzid", ".mzid.gz", ".mzTab", ".mztab", ".csv", ".tsv", ".csv.gz"];

/** companion files larger than this are not loaded automatically */
export const MAX_COMPANION_BYTES = 512 * 2 ** 20;

const SOURCE_EXT = /\.(mzml\.gz|mzml|mzxml|raw)$/i;

/** root names for a .lcms file name (no directory), most specific first; [] if not a .lcms name */
export function companionRoots(lcmsName: string): string[] {
  if (!/\.lcms$/i.test(lcmsName)) return [];
  const r1 = lcmsName.slice(0, -".lcms".length);
  if (r1 === "") return [];
  const r2 = r1.replace(SOURCE_EXT, "");
  return r2 !== r1 && r2 !== "" ? [r1, r2] : [r1];
}

/** candidate annotation file names for a .lcms file name, in the order to try */
export function companionNames(lcmsName: string): string[] {
  const out: string[] = [];
  for (const r of companionRoots(lcmsName)) for (const e of ANNOTATION_EXTS) out.push(r + e);
  return out;
}

/**
 * Candidate URLs for a .lcms URL, in the order to try. Handles a plain path
 * (".../data/run1.lcms?x=1") and the server stub form ("api.php?action=read&file=run1.lcms").
 * Returns [] when the URL does not name a .lcms file.
 */
export function companionUrls(lcmsUrl: string): { name: string; url: string }[] {
  let u: URL;
  try {
    u = new URL(lcmsUrl);
  } catch {
    return [];
  }
  const fileParam = u.searchParams.get("file");
  if (fileParam !== null && /\.lcms$/i.test(fileParam)) {
    return companionNames(fileParam).map((name) => {
      const v = new URL(u.href);
      v.searchParams.set("file", name);
      return { name, url: v.href };
    });
  }
  const slash = u.pathname.lastIndexOf("/");
  const dir = u.pathname.slice(0, slash + 1);
  const last = u.pathname.slice(slash + 1); // still percent-encoded
  return companionNames(last).map((encName) => {
    const v = new URL(u.href);
    v.pathname = dir + encName;
    let name = encName;
    try {
      name = decodeURIComponent(encName);
    } catch {
      /* keep the encoded form */
    }
    return { name, url: v.href };
  });
}

/**
 * The first candidate present among `available` names (case-insensitive), or null.
 * Returns the name as it is spelled in `available`.
 */
export function pickCompanion(lcmsName: string, available: readonly string[]): string | null {
  const byLower = new Map<string, string>();
  for (const a of available) if (!byLower.has(a.toLowerCase())) byLower.set(a.toLowerCase(), a);
  for (const c of companionNames(lcmsName)) {
    const hit = byLower.get(c.toLowerCase());
    if (hit !== undefined) return hit;
  }
  return null;
}

/** every name among `available` that is a companion of the .lcms file (to delete them) */
export function allCompanions(lcmsName: string, available: readonly string[]): string[] {
  const want = new Set(companionNames(lcmsName).map((c) => c.toLowerCase()));
  return available.filter((a) => want.has(a.toLowerCase()));
}

/**
 * The name to store a loaded annotation file under, next to a stored .lcms file:
 * the first root plus the loaded file's own extension when it is one of ours,
 * else an extension chosen from the parsed format.
 */
export function companionStoreName(lcmsName: string, loadedName: string, format: string): string | null {
  const roots = companionRoots(lcmsName);
  if (roots.length === 0) return null;
  const lower = loadedName.toLowerCase();
  // longest matching extension first, so ".mzid.gz" wins over a bare ".gz"
  const exts = [...ANNOTATION_EXTS].sort((a, b) => b.length - a.length);
  const ext =
    exts.find((e) => lower.endsWith(e.toLowerCase())) ??
    (format === "mzid" ? ".mzid" : format === "mztab" ? ".mzTab" : format === "tsv" ? ".tsv" : ".csv");
  return roots[0] + ext;
}

/** true when a response body is an HTML page (a server's "not found" page or an SPA fallback) */
export function looksLikeHtml(bytes: Uint8Array): boolean {
  const head = new TextDecoder().decode(bytes.subarray(0, 512)).trimStart().toLowerCase();
  return head.startsWith("<!doctype html") || head.startsWith("<html");
}
