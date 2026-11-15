/**
 * F2: one small modal dialog helper (title, body element, buttons) used by
 * Open from URL, Properties, Controls and shortcuts, and About.
 */

export interface DialogButton {
  label: string;
  primary?: boolean;
  run?(): void;
}

export interface DialogHandle {
  close(): void;
  body: HTMLElement;
}

export function showDialog(title: string, body: HTMLElement, buttons: DialogButton[] = []): DialogHandle {
  const overlay = document.createElement("div");
  overlay.className = "dialog-overlay";
  const box = document.createElement("div");
  box.className = "dialog";
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-label", title);

  const head = document.createElement("div");
  head.className = "dialog-title";
  head.textContent = title;
  box.append(head);
  box.append(body);

  const btnRow = document.createElement("div");
  btnRow.className = "dialog-buttons";
  const all = buttons.length > 0 ? buttons : [{ label: "Close", primary: true }];
  for (const b of all) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = b.label;
    btn.className = b.primary ? "dialog-primary" : "";
    btn.addEventListener("click", () => {
      close();
      b.run?.();
    });
    btnRow.append(btn);
  }
  box.append(btnRow);
  overlay.append(box);
  document.body.append(overlay);

  function close(): void {
    overlay.remove();
    document.removeEventListener("keydown", onKey, true);
  }

  function onKey(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === "Enter") {
      const target = e.target as HTMLElement;
      if (target.tagName === "INPUT") {
        e.preventDefault();
        const primary = all.find((b) => b.primary) ?? all[all.length - 1];
        close();
        primary.run?.();
      }
    }
    // keys typed in a dialog must not reach the camera
    if (e.key.startsWith("Arrow") || e.key === "w" || e.key === "s" || e.key === "W" || e.key === "S") {
      e.stopPropagation();
    }
  }

  document.addEventListener("keydown", onKey, true);
  const firstInput = body.querySelector<HTMLElement>("input, button");
  if (firstInput) firstInput.focus();
  else box.querySelector<HTMLButtonElement>(".dialog-primary")?.focus();
  overlay.addEventListener("mousedown", (e) => {
    if (e.target === overlay) close();
  });

  return { close, body };
}
