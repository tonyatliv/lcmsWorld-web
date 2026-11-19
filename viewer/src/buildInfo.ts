/** Build identity (set by vite.config.ts `define`; fallbacks for tools that skip it). */
declare const __BUILD_COMMIT__: string | undefined;
declare const __BUILD_TIME__: string | undefined;

export const BUILD_COMMIT: string = typeof __BUILD_COMMIT__ === "string" ? __BUILD_COMMIT__ : "dev";
export const BUILD_TIME: string = typeof __BUILD_TIME__ === "string" ? __BUILD_TIME__ : "";

/** e.g. "a2b1753, built 18/11/2026, 16:02:11" (local time of the viewer) */
export function buildLabel(): string {
  const t = BUILD_TIME === "" ? "unknown time" : new Date(BUILD_TIME).toLocaleString();
  return `${BUILD_COMMIT}, built ${t}`;
}
