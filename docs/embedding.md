# Embedding the viewer

_Audience: developers of a host application that shows the viewer inside itself._

Adding `?embed=1` to the page URL loads the viewer in embedded mode: the same renderer and
the same file reader, with the Open/drop landing replaced by a "Waiting for data…" line, the
menus trimmed, and every action driven by messages from the host instead of by the keyboard
and menus. Without the parameter the page is the ordinary standalone viewer; the embed code
is a separate chunk that standalone never even downloads.

The message tables are the [embed protocol reference](reference/embed-protocol.md); the rules
behind them are `plans/PLAN_EMBED.md` §3.1–3.8. This page is the host-side setup.

## The two transports

The embedded page talks JSON messages over whichever carrier its URL picks:

- **WebView2** (`?embed=1`, the default when `window.chrome.webview` exists): messages are
  `chrome.webview.postMessage` in and `WebMessageReceived` out.
- **iframe** (`?embed=1&transport=parent&parentOrigin=<origin>`): `window.parent.postMessage`
  and a `message` listener, with the origin pinned by `parentOrigin` — messages from any
  other origin are dropped.

## What the host must provide

- The viewer's built files (the release zip's `viewer/` folder, or `dist/` without its
  `demo/`, `fixtures/` and `local/` folders) over http(s) at a stable origin. In WebView2 that
  is `SetVirtualHostNameToFolderMapping("lcmsviewer.local", viewerFolder, Allow)` and a page
  of `https://lcmsviewer.local/index.html?embed=1`.
- Each `.lcms` file under a URL that answers **Range requests with 206**, exactly the bytes
  asked for, and `Content-Range` (the reader is a ranged HTTP source; a plain 200-only answer
  fails with a named error). The viewer only sends `GET` with `Range: bytes=<from>-<to>`.
- **CORS when the data is on another origin** (the usual set-up: page on one host, data on
  another): every data answer carries `Access-Control-Allow-Origin: <the page's origin>` and
  `Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges`. Without it
  the browser withholds the answer and `open` fails with "could not read …". Also send
  `config` with `allowCrossOrigin: true` before `open`, or the viewer refuses the URL.
- RT in **seconds** in every message (a host that works in minutes converts at the boundary).

## A conversation

1. The page answers `ready` with its build `version` and `capabilities` — treat the presence
   of a type there as the version contract.
2. Send `config` (menus, panels, `viewEvents`, `allowCrossOrigin`) — the page's start state,
   re-sent any time.
3. Send `open {url, label}`; its `reply` arrives once the first tiles are drawn and carries
   the file `meta` (m/z and RT extents, scan count, MS2 summary).
4. Send `annotations {items}` with your identifications; `select {annId}` flies to one,
   `show {annIds, only}` chooses which are drawn. Each item may carry `color` (its 3D
   marker) and `labelColor` (its 3D label text).
   With `config {ms2Pane: true}` the viewer's MS2 pane shows the selected spectrum and
   labels the peaks its identification explains. To show your own fragment ions there
   (names, ion types and colours exactly as your application shows them), send
   `ions {annId, ions: [{mz, name, color?, labelColor?}]}` for that identification,
   typically when the user selects it; the viewer matches them to the shown peaks by m/z
   within `annotations.tolerance`. An empty list goes back to the viewer's own a/b/y ions.
5. Listen: `annotationClicked`, `pointPicked`, `spectrumSelected` for what the user did,
   `pointerMoved` for where the pointer is (canvas pixels plus the pick under the cursor,
   at most every 50 ms; a null form once when the pointer leaves), and `viewChanged`
   (only with `config.viewEvents`) for where the camera is — at most every 250 ms plus one
   after movement stops, so it can drive a host-side zoom label.
6. `getView` answers any time with the same `view` the events carry.
7. `overlay3d` draws your own small chunks of 3D data (e.g. ion mobility traces) on the
   view: `lines: [{points: [[mz, rt, height], …], color?, width?}]`. Each message replaces
   the whole overlay (empty `lines` clears it); the data is drawn as received, never
   converted into levels of detail, and never touches the tile cache. Bounds: 1000 lines,
   50000 points.

Errors with no request to answer (a failed tile read, a lost WebGL context) arrive as `error`
and in a banner on the page.

Embedded settings (the `settings` message, the menus) persist under their own localStorage
key, `lcmsworld.embed.settings`, so an embedded copy never touches the standalone viewer's
settings on the same origin; the per-file stored view is switched off entirely.

## Example host (C#: WPF or WinForms + WebView2)

[`examples/webview2/LcmsEmbed.cs`](../examples/webview2/LcmsEmbed.cs) is a complete bridge
class (the release zip carries it as `host-example/LcmsEmbed.cs`). It is written in C# 7.3, so
it compiles for .NET Framework 4.6.2+ (add the `System.Text.Json` NuGet package) as well as
.NET 6+; `examples/webview2/check` compile-checks it for .NET Framework 4.8 and .NET 8, and
`scripts/check-webview2-host.sh` runs it in a real WinForms window on Windows (from WSL).
Add the NuGet package `Microsoft.Web.WebView2` to your project.

What it does:

- `Attach(coreWebView2, viewerFolder)` serves the viewer at `https://lcmsviewer.local/` and
  starts relaying; `Navigate()` loads `index.html?embed=1`.
- `ServeFile(path)` registers one local `.lcms` file and returns its URL for `open`
  (`https://lcmsdata.local/<n>/<name>`). Only registered files are served — never a whole
  folder — with Range → 206 (also suffix ranges, `HEAD`, 416 for a bad range), the CORS
  headers above, an `OPTIONS` answer, a response stream that ends exactly at the range, and
  `FileShare.ReadWrite` so a file still being written can be viewed.
- `Ready` fires when the page has started — and again after a page reload, when the page is
  empty again: send `config` and `open` from this event, not once at start-up.
- `Request(type, fields, onReply)` sends `{v: 1, type, id, …fields}` and calls `onReply` with
  the matching `reply`; `Send(type, fields)` sends without an id; `MessageReceived(type, msg)`
  sees every message (events such as `pointPicked`, `annotationClicked`, `error`).
- `UserDataFolder(appName)` returns `%LOCALAPPDATA%\<appName>\WebView2` for
  `CoreWebView2Environment.CreateAsync`. Pass one: the default user-data folder sits beside
  the .exe, which is not writable once the application is installed under Program Files.

### WinForms

```csharp
using System;
using System.IO;
using System.Windows.Forms;
using LcmsWorld.Embed;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

public class ViewerForm : Form
{
    private readonly WebView2 web = new WebView2 { Dock = DockStyle.Fill };
    private readonly LcmsEmbed embed = new LcmsEmbed();

    public ViewerForm(string lcmsPath)
    {
        Controls.Add(web);
        Load += async (s, e) =>
        {
            var env = await CoreWebView2Environment.CreateAsync(null, LcmsEmbed.UserDataFolder("MyApp"));
            await web.EnsureCoreWebView2Async(env);
            embed.Attach(web.CoreWebView2, Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "viewer"));
            embed.Ready += () => embed.Request("config", new { allowCrossOrigin = true, menus = "view" }, _ =>
                embed.Request("open", new { url = embed.ServeFile(lcmsPath), label = Path.GetFileName(lcmsPath) },
                    reply => { /* reply.GetProperty("ok"); reply.GetProperty("meta") */ }));
            embed.MessageReceived += (type, msg) =>
            {
                if (type == "pointPicked") { /* msg.GetProperty("mz"), "rt" (seconds), "intensity" */ }
            };
            embed.Navigate();
        };
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) embed.Dispose();
        base.Dispose(disposing);
    }
}
```

### WPF

The same calls, with the WPF control (`Microsoft.Web.WebView2.Wpf.WebView2`, placed in XAML
as `<wv2:WebView2 x:Name="web"/>`) and the set-up in the window's `Loaded` handler.

### Patterns

- Wait for `open`'s reply before `annotations`, `select` or navigation: it arrives once the
  first tiles are drawn.
- To show an item the host knows about: `select {annId}` when it was sent as an annotation;
  if that answers `ok: false` (no such annotation), fall back to `goto {mz, rt, mzSpan,
  rtSpan}`.
- When the user picks something in the host while a reply is pending, keep a flag so the
  host does not echo the viewer's own `annotationClicked` back as a new `select`.

## Converting files: `lcms` / `lcms.exe`

The release zip carries the command-line builder for Windows (`tools/windows-x64/lcms.exe`)
and Linux (`tools/linux-x64/lcms`, a static binary):

```
lcms build run.mzML -o run.lcms          # an mzML file
lcms build - -o run.lcms --source-name run.raw --source-size <bytes> < scans.bin
lcms verify run.lcms --source run.mzML   # optional: check the result
```

The second form reads a **scan stream** on standard input — the binary format a host with its
own reader (for example a vendor raw-file library) writes. It is specified in
[`plans/PLAN_SERVER.md`](../plans/PLAN_SERVER.md) §1.4 (version 1, MS1 scans) and
[`plans/PLAN_MS2_CONVERT.md`](../plans/PLAN_MS2_CONVERT.md) §1.10 (version 2, adds MS2
records); writers should produce version 2. Build to a temporary name and rename when `lcms` exits 0, so
the viewer never opens a half-written file. `lcms build --help` lists the options.

## Host notes

- **WebView2 Runtime**: preinstalled on current Windows 11; ship the Evergreen bootstrapper
  (or pin the fixed-version runtime) for Windows 10 machines.
- **Threading**: `WebMessageReceived` and `WebResourceRequested` arrive on the UI thread, and
  `Send`/`Request` must be called there too — from a worker use the `Dispatcher` (WPF) or the
  control's `BeginInvoke` (WinForms).
- **Installers**: ship the `viewer/` folder, `Microsoft.Web.WebView2.Core.dll`,
  `Microsoft.Web.WebView2.WinForms.dll` (or `.Wpf.dll`), the native `WebView2Loader.dll`, and
  on .NET Framework `System.Text.Json.dll` with its dependencies — and `lcms.exe` if you
  convert files.
- **Hosts without WebView2**: any embedded browser can carry this protocol — it is JSON
  either over `chrome.webview`-style messaging (wire your webview's script-message
  handler to the same `send`/`onmessage` pair) or, simplest, over the **iframe
  transport** (`?embed=1&transport=parent&parentOrigin=<your origin>`): load the page in
  an iframe and exchange `postMessage` objects with it. What every host must still
  provide is unchanged: the viewer files at a stable origin and the `.lcms` files over
  HTTP with Range → 206 (plus CORS when they are on another origin).
