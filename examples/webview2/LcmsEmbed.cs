// LcmsEmbed: the host side of the lcmsWorld viewer's embed protocol, for a WebView2 control
// (WinForms or WPF). Serves the viewer folder and your .lcms files to the page and relays
// the JSON messages. Works on .NET Framework 4.6.2+ (add the System.Text.Json NuGet
// package) and .NET 6+; written in C# 7.3 so older projects compile it unchanged.
//
// Usage (on the UI thread, after EnsureCoreWebView2Async):
//     var embed = new LcmsEmbed();
//     embed.Attach(webView.CoreWebView2, Path.Combine(AppContext.BaseDirectory, "viewer"));
//     embed.Ready += () => embed.Request("config", new { allowCrossOrigin = true }, _ =>
//         embed.Request("open", new { url = embed.ServeFile(@"C:\data\run1.lcms"), label = "Run 1" },
//                       reply => { /* reply.GetProperty("ok"), reply.GetProperty("meta") */ }));
//     embed.MessageReceived += (type, msg) => { /* "pointPicked", "annotationClicked", ... */ };
//     embed.Navigate();
//
// Message reference: docs/reference/embed-protocol.md in the lcmsWorld-web repository.
// Licence: GNU AGPL v3, as the viewer.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Web.WebView2.Core;

namespace LcmsWorld.Embed
{
    public sealed class LcmsEmbed : IDisposable
    {
        /// <summary>The viewer page is served from https://lcmsviewer.local/.</summary>
        public const string ViewerHost = "lcmsviewer.local";
        /// <summary>Files registered with <see cref="ServeFile"/> are served from https://lcmsdata.local/.</summary>
        public const string DataHost = "lcmsdata.local";

        private static readonly Regex RangeRx = new Regex(@"^\s*bytes=(\d*)-(\d*)\s*$", RegexOptions.Compiled);

        private CoreWebView2 _cvw;
        private readonly Dictionary<string, string> _files = new Dictionary<string, string>(StringComparer.Ordinal);
        private readonly Dictionary<string, Action<JsonElement>> _pending = new Dictionary<string, Action<JsonElement>>(StringComparer.Ordinal);
        private int _nextFile;
        private int _nextId;

        /// <summary>
        /// The page has loaded and accepts messages. Fires again if the page reloads: send
        /// config and open again then (the page starts empty).
        /// </summary>
        public event Action Ready;

        /// <summary>Every message from the viewer: its type and the whole message.</summary>
        public event Action<string, JsonElement> MessageReceived;

        /// <summary>
        /// A writable WebView2 user-data folder under %LOCALAPPDATA%\&lt;appName&gt;\WebView2.
        /// Pass it to CoreWebView2Environment.CreateAsync: the default (beside the .exe) is not
        /// writable when the application is installed under Program Files. The viewer's
        /// embedded settings are kept there too.
        /// </summary>
        public static string UserDataFolder(string appName)
        {
            string dir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), appName, "WebView2");
            Directory.CreateDirectory(dir);
            return dir;
        }

        /// <summary>Serve <paramref name="viewerFolder"/> (the release's viewer/ folder) and start relaying.</summary>
        public void Attach(CoreWebView2 cvw, string viewerFolder)
        {
            if (cvw == null) throw new ArgumentNullException("cvw");
            if (!File.Exists(Path.Combine(viewerFolder, "index.html")))
                throw new DirectoryNotFoundException("lcmsWorld viewer not found: no index.html in " + viewerFolder);
            _cvw = cvw;
            _cvw.SetVirtualHostNameToFolderMapping(ViewerHost, Path.GetFullPath(viewerFolder),
                CoreWebView2HostResourceAccessKind.Allow);
            _cvw.AddWebResourceRequestedFilter("https://" + DataHost + "/*", CoreWebView2WebResourceContext.All);
            _cvw.WebResourceRequested += OnWebResourceRequested;
            _cvw.WebMessageReceived += OnWebMessageReceived;
        }

        /// <summary>Load the viewer in embedded mode. <see cref="Ready"/> fires when it has started.</summary>
        public void Navigate()
        {
            RequireAttached();
            _cvw.Navigate("https://" + ViewerHost + "/index.html?embed=1");
        }

        /// <summary>
        /// Make a local .lcms file readable by the page and return its URL for "open". Only
        /// files registered here are served; each call gives a new URL.
        /// </summary>
        public string ServeFile(string path)
        {
            string full = Path.GetFullPath(path);
            if (!File.Exists(full)) throw new FileNotFoundException("no such file", full);
            string key = (++_nextFile).ToString(CultureInfo.InvariantCulture);
            _files[key] = full;
            return "https://" + DataHost + "/" + key + "/" + Uri.EscapeDataString(Path.GetFileName(full));
        }

        /// <summary>Stop serving every file registered with <see cref="ServeFile"/>.</summary>
        public void ForgetFiles()
        {
            _files.Clear();
        }

        /// <summary>
        /// Send a message: {v: 1, type, ...fields}. <paramref name="fields"/> is any object
        /// (an anonymous object is simplest); its properties become the message fields.
        /// Call on the UI thread.
        /// </summary>
        public void Send(string type, object fields = null)
        {
            Post(Build(type, null, fields));
        }

        /// <summary>
        /// Send a message with an id; <paramref name="onReply"/> gets its reply
        /// ({type: "reply", re, ok, error?, ...}) on the UI thread. Every request gets
        /// exactly one reply, unless the page reloads first.
        /// </summary>
        public void Request(string type, object fields, Action<JsonElement> onReply)
        {
            string id = "h" + (++_nextId).ToString(CultureInfo.InvariantCulture);
            if (onReply != null) _pending[id] = onReply;
            Post(Build(type, id, fields));
        }

        public void Dispose()
        {
            if (_cvw != null)
            {
                _cvw.WebResourceRequested -= OnWebResourceRequested;
                _cvw.WebMessageReceived -= OnWebMessageReceived;
                _cvw = null;
            }
            _files.Clear();
            _pending.Clear();
        }

        // ------------------------------------------------------------------ messages

        private static Dictionary<string, object> Build(string type, string id, object fields)
        {
            var msg = new Dictionary<string, object>();
            msg["v"] = 1;
            msg["type"] = type;
            if (id != null) msg["id"] = id;
            if (fields != null)
            {
                using (JsonDocument doc = JsonDocument.Parse(JsonSerializer.Serialize(fields)))
                {
                    foreach (JsonProperty p in doc.RootElement.EnumerateObject())
                        msg[p.Name] = p.Value.Clone();
                }
            }
            return msg;
        }

        private void Post(Dictionary<string, object> msg)
        {
            RequireAttached();
            _cvw.PostWebMessageAsJson(JsonSerializer.Serialize(msg));
        }

        private void OnWebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            JsonElement msg;
            try
            {
                using (JsonDocument doc = JsonDocument.Parse(e.WebMessageAsJson))
                    msg = doc.RootElement.Clone();
            }
            catch (JsonException)
            {
                return;
            }
            if (msg.ValueKind != JsonValueKind.Object) return;
            JsonElement t;
            string type = msg.TryGetProperty("type", out t) && t.ValueKind == JsonValueKind.String ? t.GetString() : "";

            if (type == "ready")
            {
                _pending.Clear(); // a new page: replies to the old one never come
                var ready = Ready;
                if (ready != null) ready();
            }
            else if (type == "reply")
            {
                JsonElement re;
                Action<JsonElement> cb;
                if (msg.TryGetProperty("re", out re) && re.ValueKind == JsonValueKind.String
                    && _pending.TryGetValue(re.GetString(), out cb))
                {
                    _pending.Remove(re.GetString());
                    cb(msg);
                }
            }
            var handler = MessageReceived;
            if (handler != null) handler(type, msg);
        }

        // ---------------------------------------------------------------- data files

        // The page (https://lcmsviewer.local) reads https://lcmsdata.local, another origin:
        // every answer carries the CORS headers, and the viewer reads the file in pieces with
        // Range requests, which must be answered 206 with exactly the bytes asked for.
        private void OnWebResourceRequested(object sender, CoreWebView2WebResourceRequestedEventArgs e)
        {
            string cors =
                "Access-Control-Allow-Origin: https://" + ViewerHost + "\r\n" +
                "Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges\r\n";
            string method = e.Request.Method ?? "GET";
            CoreWebView2Environment env = _cvw.Environment;

            if (string.Equals(method, "OPTIONS", StringComparison.OrdinalIgnoreCase))
            {
                e.Response = env.CreateWebResourceResponse(Stream.Null, 204, "No Content",
                    cors + "Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n" +
                    "Access-Control-Allow-Headers: Range\r\nAccess-Control-Max-Age: 600\r\n");
                return;
            }

            string path = null;
            string[] parts = new Uri(e.Request.Uri).AbsolutePath.Split('/');
            if (parts.Length >= 2) _files.TryGetValue(parts[1], out path);
            if (path == null || !File.Exists(path))
            {
                e.Response = env.CreateWebResourceResponse(Stream.Null, 404, "Not Found", cors);
                return;
            }

            long len = new FileInfo(path).Length;
            long start = 0, end = len - 1;
            int status = 200;
            string range = e.Request.Headers.Contains("Range") ? e.Request.Headers.GetHeader("Range") : null;
            if (!string.IsNullOrEmpty(range))
            {
                Match m = RangeRx.Match(range);
                bool ok = m.Success && (m.Groups[1].Length > 0 || m.Groups[2].Length > 0);
                if (ok && m.Groups[1].Length > 0)
                {
                    start = long.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture);
                    if (m.Groups[2].Length > 0)
                        end = Math.Min(long.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture), len - 1);
                }
                else if (ok)
                {
                    // suffix range: the last N bytes
                    long n = long.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture);
                    start = Math.Max(0, len - n);
                }
                if (!ok || start >= len || start > end)
                {
                    e.Response = env.CreateWebResourceResponse(Stream.Null, 416, "Range Not Satisfiable",
                        cors + "Content-Range: bytes */" + len.ToString(CultureInfo.InvariantCulture) + "\r\n");
                    return;
                }
                status = 206;
            }

            long count = end - start + 1;
            var headers = new StringBuilder(cors);
            headers.Append("Content-Type: application/octet-stream\r\n");
            headers.Append("Accept-Ranges: bytes\r\n");
            headers.Append("Content-Length: ").Append(count.ToString(CultureInfo.InvariantCulture)).Append("\r\n");
            if (status == 206)
                headers.Append("Content-Range: bytes ").Append(start.ToString(CultureInfo.InvariantCulture))
                       .Append('-').Append(end.ToString(CultureInfo.InvariantCulture))
                       .Append('/').Append(len.ToString(CultureInfo.InvariantCulture)).Append("\r\n");
            Stream body = string.Equals(method, "HEAD", StringComparison.OrdinalIgnoreCase)
                ? Stream.Null
                : new SliceStream(path, start, count);
            e.Response = env.CreateWebResourceResponse(body, status, status == 206 ? "Partial Content" : "OK",
                headers.ToString());
        }

        private void RequireAttached()
        {
            if (_cvw == null) throw new InvalidOperationException("call Attach first");
        }

        /// <summary>
        /// Exactly [start, start + length) of a file. WebView2 may read a plain seeked
        /// FileStream past Content-Length; this stream ends where the range ends. Opened
        /// with FileShare.ReadWrite so a file still being written can be viewed.
        /// </summary>
        private sealed class SliceStream : Stream
        {
            private readonly FileStream _inner;
            private readonly long _start;
            private readonly long _length;
            private long _pos;

            public SliceStream(string path, long start, long length)
            {
                _inner = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete, 65536);
                _start = start;
                _length = length;
                _inner.Seek(start, SeekOrigin.Begin);
            }

            public override bool CanRead { get { return true; } }
            public override bool CanSeek { get { return true; } }
            public override bool CanWrite { get { return false; } }
            public override long Length { get { return _length; } }

            public override long Position
            {
                get { return _pos; }
                set { Seek(value, SeekOrigin.Begin); }
            }

            public override int Read(byte[] buffer, int offset, int count)
            {
                long left = _length - _pos;
                if (left <= 0) return 0;
                int n = _inner.Read(buffer, offset, (int)Math.Min(count, left));
                _pos += n;
                return n;
            }

            public override long Seek(long offset, SeekOrigin origin)
            {
                long target = origin == SeekOrigin.Begin ? offset
                    : origin == SeekOrigin.Current ? _pos + offset
                    : _length + offset;
                _pos = Math.Max(0, Math.Min(_length, target));
                _inner.Seek(_start + _pos, SeekOrigin.Begin);
                return _pos;
            }

            public override void Flush() { }
            public override void SetLength(long value) { throw new NotSupportedException(); }
            public override void Write(byte[] buffer, int offset, int count) { throw new NotSupportedException(); }

            protected override void Dispose(bool disposing)
            {
                if (disposing) _inner.Dispose();
                base.Dispose(disposing);
            }
        }
    }
}
