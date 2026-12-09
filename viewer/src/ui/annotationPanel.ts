/**
 * The Annotations panel (PLAN_ANNOTATIONS2 N5): a non-modal side panel with a filter,
 * Show / Hide / Show only these buttons and a list of the filtered entries with a shown
 * checkbox each. Replaces the M4 Find dialog.
 */
import type { Annotation } from "../annotations/parse.ts";
import {
  entryLead,
  entryMembers,
  entryState,
  filteredEntries,
  MAX_SHOWN,
  setShown,
  showOnly,
  shownEntryCount,
  type AnnotationSet,
} from "../annotations/selection.ts";

export interface AnnotationPanelCtx {
  get(): { set: AnnotationSet; filter: string } | null; // null when nothing is loaded
  setFilter(text: string): void; // stores the text in state.annotations.filter
  merge(): boolean; // settings().mergeIdents
  limit(): number; // settings().annotationLabels
  changed(): void; // after a shown change: annKey = "" and requestRender()
  flyTo(a: Annotation): void;
}

const MAX_ROWS = 300;

export function attachAnnotationPanel(root: HTMLElement, ctx: AnnotationPanelCtx): {
  open(): void;
  close(): void;
  isOpen(): boolean;
  refresh(): void;
} {
  const panel = document.createElement("div");
  panel.id = "ann-panel";
  panel.hidden = true;

  const head = document.createElement("div");
  head.className = "ann-head";
  head.append(document.createTextNode("Annotations"));
  const closeBtn = document.createElement("button");
  closeBtn.className = "ann-close";
  closeBtn.type = "button";
  closeBtn.title = "Close";
  closeBtn.textContent = "\u00d7";
  head.append(closeBtn);

  const filterInput = document.createElement("input");
  filterInput.className = "ann-filter";
  filterInput.type = "text";
  filterInput.placeholder = "Peptide, AA subsequence, protein or accession";

  const buttons = document.createElement("div");
  buttons.className = "ann-buttons";
  const showBtn = document.createElement("button");
  showBtn.type = "button";
  showBtn.dataset["act"] = "show";
  showBtn.textContent = "Show";
  const hideBtn = document.createElement("button");
  hideBtn.type = "button";
  hideBtn.dataset["act"] = "hide";
  hideBtn.textContent = "Hide";
  const onlyBtn = document.createElement("button");
  onlyBtn.type = "button";
  onlyBtn.dataset["act"] = "only";
  onlyBtn.textContent = "Show only these";
  buttons.append(showBtn, hideBtn, onlyBtn);

  const status = document.createElement("div");
  status.className = "ann-status";

  const list = document.createElement("div");
  list.className = "ann-list";

  panel.append(head, filterInput, buttons, status, list);
  root.append(panel);

  const current = () => ctx.get();
  const merge = () => ctx.merge();
  let lastEntries: number[] = [];
  let debounce: ReturnType<typeof setTimeout> | null = null;

  function refresh(): void {
    const cur = current();
    if (!cur) {
      close();
      return;
    }
    const { set, filter } = cur;
    const m = merge();
    const entries = filteredEntries(set, filter, m);
    lastEntries = entries;

    status.textContent =
      `${entries.length} ${filter.trim() === "" ? "in total" : "matching"} \u00b7 ` +
      `${shownEntryCount(set, m)} shown \u00b7 ` +
      `best ${Math.min(ctx.limit(), MAX_SHOWN)} drawn`;

    // with an empty filter the buttons act on everything: relabel and disable "only"
    const empty = filter.trim() === "";
    showBtn.textContent = empty ? "Show all" : "Show";
    hideBtn.textContent = empty ? "Hide all" : "Hide";
    onlyBtn.disabled = empty;

    list.textContent = "";
    for (const e of entries.slice(0, MAX_ROWS)) {
      const row = document.createElement("div");
      row.className = "ann-row";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      const state = entryState(set, e, m);
      cb.checked = state === "all";
      cb.indeterminate = state === "some";
      const lead = set.list[entryLead(set, e, m)];
      const text = document.createElement("span");
      text.className = "ann-text";
      text.textContent = lead.label;
      if (lead.color !== undefined) row.style.borderLeft = `3px solid ${lead.color}`; // host colour (embed)
      let meta = `m/z ${lead.mz.toFixed(3)} \u00b7 ${(lead.rt / 60).toFixed(2)} min`;
      const members = entryMembers(set, e, m);
      if (m && members.length > 1) meta += ` \u00b7 \u00d7${members.length}`;
      if (lead.accession !== "") meta += ` \u00b7 ${lead.accession}`;
      const metaEl = document.createElement("span");
      metaEl.className = "ann-meta";
      metaEl.textContent = meta;
      cb.addEventListener("change", () => {
        setShown(set, [e], m, cb.checked);
        ctx.changed();
        refresh();
      });
      text.addEventListener("click", () => {
        setShown(set, [e], m, true);
        ctx.changed();
        ctx.flyTo(lead);
        refresh();
      });
      row.append(cb, text, metaEl);
      list.append(row);
    }
    if (entries.length > MAX_ROWS) {
      const more = document.createElement("div");
      more.className = "ann-status";
      more.textContent = `\u2026 ${entries.length - MAX_ROWS} more; type to narrow the list`;
      list.append(more);
    }
  }

  function open(): void {
    const cur = current();
    if (!cur) return;
    panel.hidden = false;
    filterInput.value = cur.filter;
    refresh();
    filterInput.focus();
  }

  function close(): void {
    panel.hidden = true;
  }

  filterInput.addEventListener("input", () => {
    ctx.setFilter(filterInput.value);
    if (debounce !== null) clearTimeout(debounce);
    debounce = setTimeout(refresh, 150);
  });

  showBtn.addEventListener("click", () => {
    const cur = current();
    if (!cur) return;
    setShown(cur.set, lastEntries, merge(), true);
    ctx.changed();
    refresh();
  });
  hideBtn.addEventListener("click", () => {
    const cur = current();
    if (!cur) return;
    setShown(cur.set, lastEntries, merge(), false);
    ctx.changed();
    refresh();
  });
  onlyBtn.addEventListener("click", () => {
    const cur = current();
    if (!cur) return;
    showOnly(cur.set, lastEntries, merge());
    ctx.changed();
    refresh();
  });

  closeBtn.addEventListener("click", close);
  panel.addEventListener("keydown", (e) => {
    if (e.key === "Escape") close();
  });

  return { open, close, isOpen: () => !panel.hidden, refresh };
}
