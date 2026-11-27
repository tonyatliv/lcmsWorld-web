// The once-per-browser notice for a plugin that carries a licence notice.
// Accepting is remembered in localStorage; if storage fails, the dialog
// simply appears again next time.

import { showDialog } from "../ui/dialog.ts";
import type { PluginEntry } from "./manifest.ts";

function storeKey(id: string): string {
  return `lcms.plugin.${id}.accepted`;
}

export function noticeAccepted(id: string): boolean {
  try {
    return localStorage.getItem(storeKey(id)) === "1";
  } catch {
    return false;
  }
}

export function markNoticeAccepted(id: string): void {
  try {
    localStorage.setItem(storeKey(id), "1");
  } catch {
    /* storage unavailable: the dialog reappears next time */
  }
}

/** Show the notice; onAccept runs only after the user accepts. */
export function showNotice(plugin: PluginEntry, onAccept: () => void): void {
  const notice = plugin.notice;
  if (!notice) {
    onAccept();
    return;
  }
  const body = document.createElement("div");
  const text = document.createElement("p");
  text.textContent = notice.text;
  const link = document.createElement("a");
  link.href = notice.url;
  link.target = "_blank";
  link.rel = "noreferrer";
  link.textContent = notice.url.slice(notice.url.lastIndexOf("/") + 1);
  body.append(text, link);
  showDialog(
    notice.title,
    body,
    [
      { label: "Accept", primary: true, run: onAccept },
      { label: "Cancel" },
    ],
  );
}
