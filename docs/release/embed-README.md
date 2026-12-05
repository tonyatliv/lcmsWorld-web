# lcmsWorld viewer {{VERSION}} — drop-in folder for embedding

A 3D viewer for LC-MS data (`.lcms` files) that runs inside your own application: a
WebView2 control on Windows, or an `<iframe>` in a web page. Your application opens files,
sends identifications and listens to what the user clicks, all through JSON messages.

Built from {{REPO}} at commit `{{COMMIT}}` (tag `v{{VERSION}}`).

## What is in this folder

| Path | What it is |
|---|---|
| `viewer/` | The viewer itself. Serve it as it is; do not edit or rename files inside it. |
| `host-example/LcmsEmbed.cs` | A WebView2 bridge class for C# hosts (WPF or WinForms). |
| `LICENSE` | GNU AGPL v3. |
| `VERSION` | The version and the source commit. |

No data files are included: your application supplies the `.lcms` files.

## Three rules every host follows

1. **Serve `viewer/` over http(s)** at a stable origin and open
   `index.html?embed=1`. Opening it from `file://` does not work.
2. **Serve each `.lcms` file with Range support**: a request with a `Range` header must get
   `206 Partial Content` and a `Content-Range` header. The viewer reads files in pieces;
   a server that only answers `200` gets a named error.
3. **Times are seconds** of retention time in every message. If your application works in
   minutes, convert at the boundary.

## Quick start: Windows (C#, WebView2)

1. Add the NuGet package `Microsoft.Web.WebView2`.
2. Copy `viewer/` next to your executable and add `host-example/LcmsEmbed.cs` to your project.
3. In your window, once the WebView2 control is ready:

```csharp
var embed = new LcmsEmbed();
embed.Attach(webView.CoreWebView2,
             distFolder: Path.Combine(AppContext.BaseDirectory, "viewer"),
             dataFolder: @"C:\data\lcms");
embed.MessageReceived += json =>
{
    // every message is {"v":1,"type":...}; wait for "ready", then:
    if (json.Contains("\"type\":\"ready\""))
    {
        embed.Send(new { v = 1, type = "config", id = "c1", allowCrossOrigin = true });
        embed.Send(new { v = 1, type = "open", id = "o1",
                         url = $"https://{LcmsEmbed.DataHost}/run001.lcms", label = "Run 1" });
    }
};
embed.Navigate();
```

`LcmsEmbed` serves `viewer/` at `https://lcmsviewer.local/` and your data folder at
`https://lcmsdata.local/` with Range support, and relays the messages. Call `Send` on the UI
thread. Parse messages properly with `System.Text.Json` in real code. The bridge class has
not been compiled and tested by the authors yet; treat it as a starting point.

## Quick start: web page (iframe)

```html
<iframe id="lcms" src="https://your.site/viewer/index.html?embed=1&transport=parent&parentOrigin=https://your.site"
        style="width:100%;height:600px;border:0"></iframe>
<script>
  const frame = document.getElementById("lcms");
  const viewerOrigin = "https://your.site";
  window.addEventListener("message", (e) => {
    if (e.origin !== viewerOrigin || e.source !== frame.contentWindow) return;
    const m = e.data;                       // {v:1, type:...}
    if (m.type === "ready") {
      frame.contentWindow.postMessage({ v: 1, type: "open", id: "o1",
        url: "https://your.site/data/run001.lcms", label: "Run 1" }, viewerOrigin);
    }
  });
</script>
```

`parentOrigin` must be the origin of the page that holds the iframe; messages from any other
origin are dropped. If the data is on a different origin from the viewer, send
`{v:1, type:"config", id:"c1", allowCrossOrigin:true}` before `open`, and make sure that
server allows cross-origin requests.

## The conversation

1. The viewer sends `ready` with its `version` and `capabilities` (the message types it
   accepts).
2. You send `config` (menus `"view"` or `"none"`, panels, `viewEvents`, `allowCrossOrigin`).
3. You send `open {url, label}`. Its `reply` arrives once the first tiles are drawn and
   carries the file's m/z and RT ranges.
4. Optional: `annotations {items}` to show your identifications, `select` to fly to one,
   `overlay3d` to draw your own 3D lines (e.g. ion mobility traces).
5. You listen for `pointPicked`, `pointerMoved`, `annotationClicked`, `spectrumSelected`
   and, with `config.viewEvents`, `viewChanged`.

Every request with an `id` gets exactly one `reply {re: id, ok, …}`.

Full message reference (all fields and errors):
{{REPO}}/blob/v{{VERSION}}/docs/reference/embed-protocol.md
Host guide (WPF and WinForms glue, threading, persistence):
{{REPO}}/blob/v{{VERSION}}/docs/embedding.md

## Without `?embed=1`

The same folder is also the ordinary standalone viewer: open `index.html` without the
parameter and users can open or drop `.lcms` and `.mzML` files themselves.

## Licence

GNU Affero General Public License v3 (see `LICENSE`). If you ship this folder unmodified
with your application, point your users to the source at {{REPO}} (tag `v{{VERSION}}`).
If you modify it, the AGPL requires you to offer your modified source too.
