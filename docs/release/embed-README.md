# lcmsWorld viewer {{VERSION}} — drop-in folder for embedding

A 3D viewer for LC-MS data (`.lcms` files) that runs inside your own application: a
WebView2 control on Windows, or an `<iframe>` in a web page. Your application opens files,
sends identifications and listens to what the user clicks, all through JSON messages.

Built from {{REPO}} at commit `{{COMMIT}}` (tag `v{{VERSION}}`).

## What is in this folder

| Path | What it is |
|---|---|
| `viewer/` | The viewer itself. Serve it as it is; do not edit or rename files inside it. |
| `host-example/LcmsEmbed.cs` | A WebView2 bridge class for C# hosts (WPF or WinForms; .NET Framework 4.6.2+ or .NET 6+). |
| `tools/windows-x64/lcms.exe` | Converts `.mzML` files (or a scan stream) to `.lcms`. |
| `tools/linux-x64/lcms` | The same converter for Linux (a single static file). |
| `LICENSE` | GNU AGPL v3. |
| `VERSION` | The version and the source commit. |

No data files are included: your application supplies the `.lcms` files (convert `.mzML`
with `lcms`, below).

## Three rules every host follows

1. **Serve `viewer/` over http(s)** at a stable origin and open
   `index.html?embed=1`. Opening it from `file://` does not work.
2. **Serve each `.lcms` file with Range support**: a request with a `Range` header must get
   `206 Partial Content` and a `Content-Range` header. The viewer reads files in pieces;
   a server that only answers `200` gets a named error. If the files are on a different
   origin from the viewer, the answers also need CORS headers
   (`Access-Control-Allow-Origin: <viewer origin>`,
   `Access-Control-Expose-Headers: Content-Range`). `LcmsEmbed.cs` does all of this.
3. **Times are seconds** of retention time in every message. If your application works in
   minutes, convert at the boundary.

## Quick start: Windows (C#, WebView2)

1. Add the NuGet package `Microsoft.Web.WebView2` (and, on .NET Framework, `System.Text.Json`).
2. Copy `viewer/` next to your executable and add `host-example/LcmsEmbed.cs` to your project.
3. Once the WebView2 control exists (e.g. in the form's `Load` handler):

```csharp
using LcmsWorld.Embed;

var env = await CoreWebView2Environment.CreateAsync(null, LcmsEmbed.UserDataFolder("MyApp"));
await webView.EnsureCoreWebView2Async(env);

var embed = new LcmsEmbed();
embed.Attach(webView.CoreWebView2, Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "viewer"));
embed.Ready += () =>
    embed.Request("config", new { allowCrossOrigin = true }, _ =>
        embed.Request("open", new { url = embed.ServeFile(@"C:\data\run001.lcms"), label = "Run 1" },
            reply => { /* reply.GetProperty("ok"), reply.GetProperty("meta") */ }));
embed.MessageReceived += (type, msg) =>
{
    if (type == "pointPicked") { /* msg.GetProperty("mz"), msg.GetProperty("rt") in seconds */ }
};
embed.Navigate();
```

- `ServeFile` makes one local file readable by the viewer (with Range support and CORS) and
  returns its URL; only files you register are served.
- `Ready` fires again if the page reloads; the page is then empty, so send `config` and
  `open` from this event.
- `UserDataFolder` gives WebView2 a writable folder: its default, beside the .exe, is not
  writable when your application is installed under Program Files.
- Call `Request`/`Send` on the UI thread.

The bridge is compile-checked for .NET Framework 4.8 and .NET 8, and tested in a WinForms
window with the WebView2 Runtime on Windows.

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

## Converting files with `lcms`

```
tools\windows-x64\lcms.exe build run.mzML -o run.lcms
tools\windows-x64\lcms.exe verify run.lcms
```

Build to a temporary name and rename when `lcms` exits with 0, so the viewer never opens a
half-written file. Applications with their own raw-file reader can pipe scans into
`lcms build - -o run.lcms --source-name <name> --source-size <bytes>` in the scan stream
format (see "Converting files" in the host guide linked above). `lcms build --help` lists every option.

## Without `?embed=1`

The same folder is also the ordinary standalone viewer: open `index.html` without the
parameter and users can open or drop `.lcms` and `.mzML` files themselves.

## Licence

GNU Affero General Public License v3 (see `LICENSE`). If you ship this folder unmodified
with your application, point your users to the source at {{REPO}} (tag `v{{VERSION}}`).
If you modify it, the AGPL requires you to offer your modified source too.
