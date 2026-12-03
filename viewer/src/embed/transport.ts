// PLAN_EMBED 3.4: the transport. One JSON protocol, two carriers.
// The interface is small so Vitest can drive the protocol through a fake, and so
// embed/index.ts never knows which carrier it is on.

/** WebView2's host object, as far as we use it. */
export interface WebviewFrame {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (ev: { data: unknown }) => void): void;
}

export interface Transport {
  send(msg: Record<string, unknown>): void;
  /** subscribe to host messages (already parsed to an object when possible) */
  onMessage(fn: (data: unknown) => void): void;
}

function webviewFrame(): WebviewFrame | null {
  const wv = (window as unknown as { chrome?: { webview?: WebviewFrame } }).chrome?.webview;
  return wv && typeof wv.postMessage === "function" && typeof wv.addEventListener === "function" ? wv : null;
}

/** the carrier: transport=webview2|parent, else webview2 when window.chrome.webview exists (3.1) */
export function chooseTransport(params: URLSearchParams): "webview2" | "parent" {
  const t = params.get("transport");
  if (t === "webview2" || t === "parent") return t;
  return webviewFrame() !== null ? "webview2" : "parent";
}

export type MadeTransport = { transport: Transport; origin?: string } | { error: string };

export function makeTransport(kind: "webview2" | "parent", params: URLSearchParams): MadeTransport {
  if (kind === "webview2") {
    const wv = webviewFrame();
    if (wv === null) return { error: "transport=webview2 but window.chrome.webview is missing" };
    return {
      transport: {
        send: (msg) => wv.postMessage(msg),
        onMessage: (fn) => wv.addEventListener("message", (e) => fn(e.data)),
      },
    };
  }
  // parent: the iframe talks to its hosting page; the origin is required and everything
  // else is dropped (with one console warning) so a hostile embedder cannot drive the view.
  const raw = params.get("parentOrigin");
  if (raw === null || raw === "") {
    return { error: 'the parent transport needs "parentOrigin=<origin>" in the page URL' };
  }
  let want: string;
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return { error: `parentOrigin must be an http(s) origin: ${raw}` };
    want = u.origin;
  } catch {
    return { error: `parentOrigin is not a valid origin: ${raw}` };
  }
  let warned = false;
  return {
    transport: {
      send: (msg) => window.parent.postMessage(msg, want),
      onMessage: (fn) =>
        window.addEventListener("message", (e) => {
          if (e.origin !== want) {
            if (!warned) {
              warned = true;
              console.warn(`lcms-embed: dropped a message from ${e.origin} (expected ${want})`);
            }
            return;
          }
          let data: unknown = e.data;
          if (typeof data === "string") {
            try {
              data = JSON.parse(data);
            } catch {
              console.warn("lcms-embed: dropped a message that is not JSON");
              return;
            }
          }
          fn(data);
        }),
    },
    origin: want,
  };
}
