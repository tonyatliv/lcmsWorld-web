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
5. Listen: `annotationClicked`, `pointPicked`, `spectrumSelected` for what the user did, and
   `viewChanged` (only with `config.viewEvents`) for where the camera is — at most every
   250 ms plus one after movement stops, so it can drive a host-side zoom label.
6. `getView` answers any time with the same `view` the events carry.

Errors with no request to answer (a failed tile read, a lost WebGL context) arrive as `error`
and in a banner on the page.

Embedded settings (the `settings` message, the menus) persist under their own localStorage
key, `lcmsworld.embed.settings`, so an embedded copy never touches the standalone viewer's
settings on the same origin; the per-file stored view is switched off entirely.

## Example host (C#, WinForms + WebView2)

Not built or tested here — the shape the host code takes.

```csharp
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

public partial class ViewerForm : Form
{
    private readonly WebView2 web = new();
    private const string ViewerHost = "lcmsviewer.local";
    private const string DataHost = "lcmsdata.local";

    public ViewerForm(string distFolder, string dataFolder)
    {
        Controls.Add(web);
        web.Dock = DockStyle.Fill;
        Load += async (_, _) => await Start(distFolder, dataFolder);
    }

    private async Task Start(string distFolder, string dataFolder)
    {
        var env = await CoreWebView2Environment.CreateAsync();
        await web.EnsureCoreWebView2Async(env);
        var cvw = web.CoreWebView2;
        // the viewer files, served over https from the built dist/
        cvw.SetVirtualHostNameToFolderMapping(ViewerHost, distFolder,
            CoreWebView2HostResourceAccessKind.Allow);
        // the .lcms files, served by hand so Range gets a 206
        cvw.AddWebResourceRequestedFilter($"https://{DataHost}/**", CoreWebView2WebResourceContext.All);
        cvw.WebResourceRequested += (_, e) => Serve(dataFolder, e);
        cvw.WebMessageReceived += (_, e) => OnMessage(e.WebMessageAsJson);
        cvw.Navigate($"https://{ViewerHost}/index.html?embed=1");
        // after `ready` arrives: Send config (allowCrossOrigin) then open, see below
    }

    private void Serve(string dataFolder, CoreWebView2WebResourceRequestedEventArgs e)
    {
        var uri = e.Request.Uri;
        var path = Path.Combine(dataFolder, Uri.UnescapeDataString(uri[(uri.IndexOf(DataHost, StringComparison.Ordinal) + DataHost.Length + 1)..]).Split('?')[0]);
        if (!File.Exists(path)) return;                       // let the request 404
        var len = new FileInfo(path).Length;
        long start = 0, end = len - 1;
        var status = 200;
        var range = e.Request.Headers.TryGetHeader("Range", out var h) ? h : null;
        var m = range is null ? null
            : System.Text.RegularExpressions.Regex.Match(range, @"bytes=(\d*)-(\d*)");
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
        e.Response = web.CoreWebView2.Environment.CreateWebResourceResponse(
            stream, status, status == 206 ? "Partial Content" : "OK", headers);
    }

    private void OnMessage(string json)
    {
        // parse with System.Text.Json: {v:1, type:"ready"|"reply"|"error"|…}
        // (docs/reference/embed-protocol.md). On "ready":
        //   Send(new { v = 1, type = "config", id = "0", allowCrossOrigin = true });
        //   Send(new { v = 1, type = "open", id = "1",
        //              url = $"https://{DataHost}/run001.lcms", label = "Run 1" });
    }

    public void Send(object msg) =>
        web.CoreWebView2?.PostWebMessageAsJson(System.Text.Json.JsonSerializer.Serialize(msg));
}
```
