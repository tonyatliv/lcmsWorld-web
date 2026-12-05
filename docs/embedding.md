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

- The viewer's built `dist/` files over https at a stable origin. In WebView2 that is
  `SetVirtualHostNameToFolderMapping("lcmsviewer.local", distFolder, Allow)` and a page of
  `https://lcmsviewer.local/index.html?embed=1`.
- Each `.lcms` file under a URL that answers **Range requests with 206** and `Content-Range`
  (the reader is a ranged HTTP source; a plain 200-only answer fails with a named error).
- RT in **seconds** in every message (a host that works in minutes converts at the boundary).
- The page origin and the data origin differ in the usual setup, so `open` refuses the URL —
  send `config` with `allowCrossOrigin: true` first.

### The virtual-host mapping and Range requests

Whether `SetVirtualHostNameToFolderMapping` itself answers a `Range` request with 206 is
**not verified**: the check needs a Windows machine with WebView2, which was not available
when this was written, so consider it unknown and use the `WebResourceRequested` route below
— it works either way. (If you do check it and the mapping serves 206, serving `.lcms`
straight from a second mapping is enough and the handler can go.)

## A conversation

1. The page answers `ready` with its build `version` and `capabilities` — treat the presence
   of a type there as the version contract.
2. Send `config` (menus, panels, `viewEvents`, `allowCrossOrigin`) — the page's start state,
   re-sent any time.
3. Send `open {url, label}`; its `reply` arrives once the first tiles are drawn and carries
   the file `meta` (m/z and RT extents, scan count, MS2 summary).
4. Send `annotations {items}` with your identifications; `select {annId}` flies to one,
   `show {annIds, only}` chooses which are drawn.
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

Not built or tested here — the shape the host code takes. Add the NuGet package
`Microsoft.Web.WebView2`. The `CoreWebView2` object behind the WPF and WinForms controls
is the same, so everything lives in one bridge class and each host is twenty lines of
glue. (This example is a WebView2 host; the notes at the end cover hosts without
WebView2.)

### The bridge: message relay plus Range serving

```csharp
using System;
using System.IO;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Web.WebView2.Core;

/// Attach to a CoreWebView2; serves the viewer's dist/ and the .lcms files over
/// https (the data with Range support), and relays the JSON protocol messages.
public sealed class LcmsEmbed
{
    public const string ViewerHost = "lcmsviewer.local";
    public const string DataHost = "lcmsdata.local";
    private CoreWebView2 _cvw = null!;

    /// one protocol message from the page, as JSON text ({v:1, type:…})
    public event Action<string>? MessageReceived;

    public void Attach(CoreWebView2 cvw, string distFolder, string dataFolder)
    {
        _cvw = cvw;
        // the viewer page, served over https from the built dist/
        cvw.SetVirtualHostNameToFolderMapping(ViewerHost, distFolder, CoreWebView2HostResourceAccessKind.Allow);
        // the .lcms files, served by hand so Range gets a 206
        cvw.AddWebResourceRequestedFilter($"https://{DataHost}/**", CoreWebView2WebResourceContext.All);
        cvw.WebResourceRequested += (_, e) => Serve(dataFolder, e);
        cvw.WebMessageReceived += (_, e) => MessageReceived?.Invoke(e.WebMessageAsJson);
    }

    public void Navigate() => _cvw.Navigate($"https://{ViewerHost}/index.html?embed=1");

    /// call on the UI thread (WPF: Dispatcher.Invoke from a worker)
    public void Send(object msg) => _cvw.PostWebMessageAsJson(JsonSerializer.Serialize(msg));

    private void Serve(string dataFolder, CoreWebView2WebResourceRequestedEventArgs e)
    {
        var uri = e.Request.Uri;
        var rel = uri[(uri.IndexOf(DataHost, StringComparison.Ordinal) + DataHost.Length + 1)..].Split('?')[0];
        var root = Path.GetFullPath(dataFolder) + Path.DirectorySeparatorChar;
        var path = Path.GetFullPath(Path.Combine(root, Uri.UnescapeDataString(rel)));
        if (!path.StartsWith(root, StringComparison.OrdinalIgnoreCase)) return; // no "../" escapes
        if (!File.Exists(path)) return;                       // let the request 404
        var len = new FileInfo(path).Length;
        long start = 0, end = len - 1;
        var status = 200;
        var range = e.Request.Headers.Contains("Range") ? e.Request.Headers.GetHeader("Range") : null;
        var m = range is null ? null : Regex.Match(range, @"bytes=(\d*)-(\d*)");
        if (m is { Success: true })
        {
            status = 206;
            if (m.Groups[1].Value.Length > 0) start = long.Parse(m.Groups[1].Value);
            if (m.Groups[2].Value.Length > 0) end = Math.Min(long.Parse(m.Groups[2].Value), len - 1);
        }
        var stream = new FileStream(path, FileMode.Open, FileAccess.Read);
        stream.Seek(start, SeekOrigin.Begin);
        var headers =
            $"Content-Length: {end - start + 1}\r\n" +
            "Content-Type: application/octet-stream\r\n" +
            $"Content-Range: bytes {start}-{end}/{len}\r\n" +
            "Accept-Ranges: bytes\r\n";
        e.Response = _cvw.Environment.CreateWebResourceResponse(
            stream, status, status == 206 ? "Partial Content" : "OK", headers);
    }
}
```

### WPF glue

```xml
<Window x:Class="LcmsDemo.MainWindow" xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        xmlns:wv2="clr-namespace:Microsoft.Web.WebView2.Wpf;assembly=Microsoft.Web.WebView2.Wpf">
  <Grid>
    <wv2:WebView2 x:Name="web"/>
  </Grid>
</Window>
```

```csharp
public partial class MainWindow : Window
{
    private readonly LcmsEmbed embed = new();

    public MainWindow(string distFolder, string dataFolder)
    {
        InitializeComponent();
        Loaded += async (_, _) =>
        {
            // userDataFolder decides where the page's localStorage lives — which is
            // where the viewer's embedded settings (lcmsworld.embed.settings) persist
            var env = await CoreWebView2Environment.CreateAsync(
                userDataFolder: Path.Combine(Environment.GetFolderPath(
                    Environment.SpecialFolder.LocalApplicationData), "LcmsDemo", "webview2"));
            await web.EnsureCoreWebView2Async(env);
            embed.Attach(web.CoreWebView2, distFolder, dataFolder);
            embed.MessageReceived += OnLcmsMessage;
            embed.Navigate();
        };
    }

    // WebView2 delivers events on the UI thread, so this can touch the window directly.
    // A worker thread drives the viewer with Dispatcher.Invoke(() => embed.Send(msg)).
    private void OnLcmsMessage(string json)
    {
        // parse with System.Text.Json: {v:1, type:"ready"|"reply"|"error"|…}
        // (docs/reference/embed-protocol.md). On "ready":
        //   embed.Send(new { v = 1, type = "config", id = "0", allowCrossOrigin = true });
        //   embed.Send(new { v = 1, type = "open", id = "1",
        //                    url = $"https://{LcmsEmbed.DataHost}/run001.lcms", label = "Run 1" });
        // Events to show in the window: annotationClicked, pointPicked,
        // spectrumSelected, and viewChanged (after config.viewEvents).
    }
}
```

### WinForms glue

```csharp
using Microsoft.Web.WebView2.WinForms;

public partial class MainForm : Form
{
    private readonly WebView2 web = new();
    private readonly LcmsEmbed embed = new();

    public MainForm(string distFolder, string dataFolder)
    {
        Controls.Add(web);
        web.Dock = DockStyle.Fill;
        Load += async (_, _) =>
        {
            await web.EnsureCoreWebView2Async();      // default user-data folder
            embed.Attach(web.CoreWebView2, distFolder, dataFolder);
            embed.MessageReceived += OnLcmsMessage;   // same body as the WPF one
            embed.Navigate();
        };
    }

    private void OnLcmsMessage(string json) { /* as in the WPF glue above */ }
}
```

## Host notes

- **WebView2 Runtime**: preinstalled on current Windows 11; ship the Evergreen bootstrapper
  (or pin the fixed-version runtime) for Windows 10 machines.
- **Threading**: `WebMessageReceived` and `WebResourceRequested` arrive on the UI thread.
  `Send` must too — from a worker use the `Dispatcher` (WPF) or the control's `Invoke`.
  Keep `open` awaited through its `reply`, not guessed at: the reply arrives when the
  first tiles are drawn.
- **Persistence**: the page's localStorage lives in the user-data folder of the
  environment, so pass a deliberate `userDataFolder` if the viewer's embedded settings
  should survive between runs or installs.
- **Hosts without WebView2**: any embedded browser can carry this protocol — it is JSON
  either over `chrome.webview`-style messaging (wire your webview's script-message
  handler to the same `send`/`onmessage` pair) or, simplest, over the **iframe
  transport** (`?embed=1&transport=parent&parentOrigin=<your origin>`): load the page in
  an iframe and exchange `postMessage` objects with it. What every host must still
  provide is unchanged: the `dist/` files at a stable origin and the `.lcms` files over
  HTTP with Range → 206.
