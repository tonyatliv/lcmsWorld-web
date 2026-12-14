/**
 * F2: data-driven menu bar (plain DOM, ARIA menubar/menu/menuitem*).
 * Behaviour per PLAN_FINISH F2: click opens; moving across the bar switches
 * menus while one is open; click outside or Esc closes; arrows/Enter navigate;
 * items are rebuilt every time a menu opens so check marks and enabled states
 * are current; keys inside an open menu are consumed (stopPropagation) so they
 * never reach the camera.
 */

export type MenuItem =
  | { kind: "action"; label: string; shortcut?: string; run(): void; enabled?(): boolean; title?: string }
  | { kind: "check"; label: string; shortcut?: string; get(): boolean; set(v: boolean): void; enabled?(): boolean; title?: string }
  | { kind: "radio"; label: string; group: string; get(): boolean; choose(): void; enabled?(): boolean }
  | { kind: "submenu"; label: string; items(): MenuItem[]; enabled?(): boolean }
  /** a slider inside the menu; the menu stays open while it is used */
  | {
      kind: "slider";
      label: string;
      min: number;
      max: number;
      step: number;
      get(): number;
      set(v: number): void;
      format(v: number): string;
      enabled?(): boolean;
      /**
       * The neutral value: a drag that ends within 1 % of the range of it snaps
       * there (a 150 px track has more steps than pixels, so a drag could skip
       * it), and a double-click returns to it.
       */
      home?: number;
    }
  | { kind: "separator" };

export interface TopMenu {
  label: string;
  items(): MenuItem[];
}

interface Row {
  el: HTMLElement;
  item: MenuItem;
}

interface Level {
  popup: HTMLElement;
  rows: Row[];
  /** the parent submenu row that opened this level (null for a top menu) */
  anchor: HTMLElement | null;
}

function isEnabled(item: MenuItem): boolean {
  if (item.kind !== "separator") return item.enabled?.() ?? true;
  return true;
}

export function buildMenuBar(root: HTMLElement, menus: TopMenu[]): void {
  root.textContent = "";
  root.classList.add("menubar");
  root.setAttribute("role", "menubar");

  let openTop = -1;
  const stack: Level[] = [];
  const topButtons: HTMLButtonElement[] = [];

  const closeAll = (): void => {
    for (const lv of stack) lv.popup.remove();
    stack.length = 0;
    openTop = -1;
    topButtons.forEach((b) => {
      b.classList.remove("open");
      b.setAttribute("aria-expanded", "false");
    });
  };

  const closeDeeperThan = (level: Level): void => {
    const idx = stack.indexOf(level);
    for (let i = stack.length - 1; i > idx; i--) {
      stack[i].popup.remove();
      stack.splice(i, 1);
    }
  };

  const focusRow = (row: Row | null | undefined): void => {
    if (row) row.el.focus();
  };

  const activate = (item: MenuItem, level: Level, row: Row): void => {
    if (!isEnabled(item)) return;
    switch (item.kind) {
      case "action":
        closeAll();
        item.run();
        break;
      case "check":
        item.set(!item.get());
        rebuildLevel(level);
        break;
      case "radio":
        item.choose();
        rebuildLevel(level);
        break;
      case "submenu":
        openSubmenu(level, row);
        break;
    }
  };

  /** Re-open a level with fresh items (current check marks / enabled states). */
  const rebuildLevel = (level: Level): void => {
    const idx = stack.indexOf(level);
    if (idx < 0) return;
    // any submenu opened beneath this level must go with it: truncating the
    // stack alone left the submenu's popup on screen with no owner (G-fix3)
    closeDeeperThan(level);
    let items: MenuItem[];
    if (idx === 0) {
      items = menus[openTop].items();
    } else {
      const parent = stack[idx - 1];
      const anchorRow = parent.rows.find((r) => r.el === level.anchor);
      const a = anchorRow?.item;
      items = a && a.kind === "submenu" ? a.items() : [];
    }
    const rect = level.popup.getBoundingClientRect();
    level.popup.remove();
    stack.length = idx;
    const lv = openLevel(items, rect.left, rect.top, level.anchor);
    focusRow(lv.rows.find((r) => isEnabled(r.item)));
  };

  const onLevelKey = (e: KeyboardEvent, level: Level): void => {
    const idx = stack.indexOf(level);
    const enabledRows = level.rows.filter((r) => isEnabled(r.item));
    const focused = level.rows.find((r) => r.el === document.activeElement || r.el.contains(document.activeElement));
    // Left/Right on a slider row move the slider by one step
    if (focused?.item.kind === "slider" && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      const it = focused.item;
      const v = Math.min(it.max, Math.max(it.min, it.get() + (e.key === "ArrowRight" ? it.step : -it.step)));
      it.set(v);
      const inp = focused.el.querySelector("input");
      if (inp) inp.value = String(it.get());
      const val = focused.el.querySelector(".menu-value");
      if (val) val.textContent = it.format(it.get());
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const move = (d: number): void => {
      if (enabledRows.length === 0) return;
      const at = focused ? enabledRows.indexOf(focused) : -1;
      focusRow(enabledRows[(at + d + enabledRows.length) % enabledRows.length]);
    };
    switch (e.key) {
      case "ArrowDown":
        move(1);
        break;
      case "ArrowUp":
        move(-1);
        break;
      case "ArrowRight":
        if (focused?.item.kind === "submenu" && isEnabled(focused.item)) openSubmenu(level, focused);
        else if (idx === 0 && openTop + 1 < menus.length) openTopMenu(openTop + 1);
        break;
      case "ArrowLeft":
        if (idx > 0) {
          const parent = stack[idx - 1];
          level.popup.remove();
          stack.pop();
          focusRow(parent.rows.find((r) => r.el === level.anchor));
        } else if (openTop > 0) {
          openTopMenu(openTop - 1);
        }
        break;
      case "Enter":
      case " ":
        if (focused) activate(focused.item, level, focused);
        break;
      case "Escape":
        closeAll();
        break;
      case "Home":
        focusRow(enabledRows[0]);
        break;
      case "End":
        focusRow(enabledRows[enabledRows.length - 1]);
        break;
    }
    // Consume every key while a menu is open: the camera must not see it (F2).
    e.preventDefault();
    e.stopPropagation();
  };

  const makeRows = (items: MenuItem[], popup: HTMLElement, level: Level): Row[] => {
    const rows: Row[] = [];
    for (const item of items) {
      if (item.kind === "separator") {
        const hr = document.createElement("div");
        hr.className = "menu-sep";
        hr.setAttribute("role", "separator");
        popup.append(hr);
        continue;
      }
      const row = document.createElement("div");
      row.className = "menu-row";
      row.tabIndex = -1;
      if (item.kind === "action" || item.kind === "check") row.title = item.title ?? "";
      const enabled = isEnabled(item);
      if (!enabled) {
        row.classList.add("disabled");
        row.setAttribute("aria-disabled", "true");
      }
      let mark = "   ";
      if (item.kind === "check") {
        row.setAttribute("role", "menuitemcheckbox");
        row.setAttribute("aria-checked", String(item.get()));
        mark = item.get() ? "\u2713 " : "   ";
      } else if (item.kind === "radio") {
        row.setAttribute("role", "menuitemradio");
        row.setAttribute("aria-checked", String(item.get()));
        mark = item.get() ? "\u25cf " : "   ";
      } else {
        row.setAttribute("role", "menuitem");
      }
      const markSpan = document.createElement("span");
      markSpan.className = "menu-mark";
      markSpan.textContent = mark;
      const textSpan = document.createElement("span");
      textSpan.className = "menu-label";
      textSpan.textContent = item.label;
      row.append(markSpan, textSpan);
      if (item.kind === "slider") {
        row.classList.add("menu-slider");
        const inp = document.createElement("input");
        inp.type = "range";
        inp.min = String(item.min);
        inp.max = String(item.max);
        inp.step = String(item.step);
        inp.value = String(item.get());
        inp.disabled = !enabled;
        inp.tabIndex = -1;
        const val = document.createElement("span");
        val.className = "menu-value";
        val.textContent = item.format(item.get());
        inp.addEventListener("input", () => {
          let v = Number(inp.value);
          if (item.home !== undefined && Math.abs(v - item.home) <= (item.max - item.min) * 0.01) {
            v = item.home;
            inp.value = String(v);
          }
          item.set(v);
          val.textContent = item.format(item.get());
        });
        if (item.home !== undefined) {
          const home = item.home;
          inp.title = "double-click: reset";
          inp.addEventListener("dblclick", () => {
            if (inp.disabled) return;
            inp.value = String(home);
            item.set(home);
            val.textContent = item.format(item.get());
          });
        }
        row.append(inp, val);
      }
      if ((item.kind === "action" || item.kind === "check") && item.shortcut) {
        const sc = document.createElement("span");
        sc.className = "menu-shortcut";
        sc.textContent = item.shortcut;
        row.append(sc);
      }
      if (item.kind === "submenu") {
        const arrow = document.createElement("span");
        arrow.className = "menu-arrow";
        arrow.textContent = "\u25b8";
        row.append(arrow);
        row.addEventListener("mouseenter", () => {
          closeDeeperThan(level);
          if (enabled) openSubmenu(level, r);
        });
      }
      const r: Row = { el: row, item };
      row.addEventListener("click", () => activate(item, level, r));
      rows.push(r);
      popup.append(row);
    }
    return rows;
  };

  const openLevel = (items: MenuItem[], x: number, y: number, anchor: HTMLElement | null): Level => {
    const popup = document.createElement("div");
    popup.className = "menu-popup";
    popup.setAttribute("role", "menu");
    const level: Level = { popup, rows: [], anchor };
    level.rows = makeRows(items, popup, level);
    popup.addEventListener("keydown", (e) => onLevelKey(e, level));
    popup.style.left = `${x}px`;
    popup.style.top = `${y}px`;
    popup.style.maxHeight = `${window.innerHeight - 8}px`;
    popup.style.overflowY = "auto";
    stack.push(level);
    document.body.append(popup);
    // keep the menu on screen: shift it left / up when it would overflow
    const rr = popup.getBoundingClientRect();
    if (rr.right > window.innerWidth - 4) popup.style.left = `${Math.max(4, window.innerWidth - 4 - rr.width)}px`;
    if (rr.bottom > window.innerHeight - 4) popup.style.top = `${Math.max(4, window.innerHeight - 4 - rr.height)}px`;
    return level;
  };

  const openSubmenu = (level: Level, row: Row): void => {
    const item = row.item;
    if (item.kind !== "submenu") return;
    closeDeeperThan(level);
    const rect = row.el.getBoundingClientRect();
    const lv = openLevel(item.items(), rect.right - 2, rect.top - 4, row.el);
    focusRow(lv.rows.find((r) => isEnabled(r.item)));
  };

  const openTopMenu = (i: number): void => {
    closeAll();
    openTop = i;
    topButtons[i].classList.add("open");
    topButtons[i].setAttribute("aria-expanded", "true");
    const rect = topButtons[i].getBoundingClientRect();
    const lv = openLevel(menus[i].items(), rect.left, rect.bottom, null);
    focusRow(lv.rows.find((r) => isEnabled(r.item)));
  };

  menus.forEach((menu, i) => {
    const btn = document.createElement("button");
    btn.className = "menu-top";
    btn.type = "button";
    btn.textContent = menu.label;
    btn.setAttribute("role", "menu");
    btn.setAttribute("aria-haspopup", "true");
    btn.setAttribute("aria-expanded", "false");
    btn.addEventListener("click", () => {
      if (openTop === i) closeAll();
      else openTopMenu(i);
    });
    btn.addEventListener("mouseenter", () => {
      if (openTop >= 0 && openTop !== i) openTopMenu(i); // bar-switch while open
    });
    btn.addEventListener("keydown", (e) => {
      if (openTop < 0) {
        if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") openTopMenu(i);
        else if (e.key === "ArrowRight" && i + 1 < menus.length) topButtons[i + 1].focus();
        else if (e.key === "ArrowLeft" && i > 0) topButtons[i - 1].focus();
        else return;
      } else if (openTop === i && e.key === "ArrowRight" && i + 1 < menus.length) {
        openTopMenu(i + 1);
      } else if (openTop === i && e.key === "ArrowLeft" && i > 0) {
        openTopMenu(i - 1);
      } else {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
    });
    topButtons.push(btn);
    root.append(btn);
  });

  document.addEventListener("mousedown", (e) => {
    const t = e.target as Node;
    if (root.contains(t)) return;
    if (stack.some((lv) => lv.popup.contains(t))) return;
    closeAll();
  });
}
