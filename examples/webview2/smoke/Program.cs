// LcmsEmbedSmoke <viewerFolder> <file.lcms> <log.txt>: hosts the viewer with LcmsEmbed,
// sends config, open, goto, getView, logs each reply and exits 0 when all were ok.
using System;
using System.IO;
using System.Text.Json;
using System.Windows.Forms;
using LcmsWorld.Embed;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Length != 3)
        {
            Console.Error.WriteLine("usage: LcmsEmbedSmoke <viewerFolder> <file.lcms> <log.txt>");
            return 2;
        }
        Application.EnableVisualStyles();
        var form = new SmokeForm(args[0], args[1], args[2]);
        Application.Run(form);
        return form.ExitCode;
    }
}

internal sealed class SmokeForm : Form
{
    private readonly WebView2 _web = new WebView2();
    private readonly LcmsEmbed _embed = new LcmsEmbed();
    private readonly Timer _timeout = new Timer();
    private readonly string _viewer, _file, _log;
    public int ExitCode = 1;

    public SmokeForm(string viewer, string file, string log)
    {
        _viewer = viewer; _file = file; _log = log;
        Text = "LcmsEmbed smoke test";
        Width = 900; Height = 650;
        _web.Dock = DockStyle.Fill;
        Controls.Add(_web);
        File.WriteAllText(_log, "");
        _timeout.Interval = 90000;
        _timeout.Tick += (s, e) => Finish(false, "timed out after 90 s");
        Load += async (s, e) =>
        {
            try
            {
                _timeout.Start();
                var env = await CoreWebView2Environment.CreateAsync(null, LcmsEmbed.UserDataFolder("LcmsEmbedSmoke"));
                await _web.EnsureCoreWebView2Async(env);
                _embed.Attach(_web.CoreWebView2, _viewer);
                _embed.Ready += OnReady;
                _embed.MessageReceived += (type, msg) => { if (type == "error") Log("viewer error: " + msg); };
                _embed.Navigate();
            }
            catch (Exception ex) { Finish(false, "start: " + ex); }
        };
    }

    private void OnReady()
    {
        Log("ready");
        _embed.Request("config", new { allowCrossOrigin = true, menus = "none" }, r =>
        {
            if (!Ok(r, "config")) return;
            string url = _embed.ServeFile(_file);
            Log("open " + url);
            _embed.Request("open", new { url = url, label = Path.GetFileName(_file) }, r2 =>
            {
                if (!Ok(r2, "open")) return;
                JsonElement meta = r2.GetProperty("meta");
                double mz = (meta.GetProperty("mzMin").GetDouble() + meta.GetProperty("mzMax").GetDouble()) / 2;
                double rt = (meta.GetProperty("rtMin").GetDouble() + meta.GetProperty("rtMax").GetDouble()) / 2;
                _embed.Request("goto", new { mz = mz, rt = rt, mzSpan = 20.0, rtSpan = 60.0, animate = false }, r3 =>
                {
                    if (!Ok(r3, "goto")) return;
                    _embed.Request("getView", null, r4 =>
                    {
                        if (!Ok(r4, "getView")) return;
                        Finish(true, "all replies ok");
                    });
                });
            });
        });
    }

    private bool Ok(JsonElement reply, string what)
    {
        Log(what + " -> " + reply);
        JsonElement ok;
        if (reply.TryGetProperty("ok", out ok) && ok.ValueKind == JsonValueKind.True) return true;
        Finish(false, what + " failed");
        return false;
    }

    private void Log(string line)
    {
        File.AppendAllText(_log, DateTime.Now.ToString("HH:mm:ss.fff") + " " + line + Environment.NewLine);
    }

    private void Finish(bool ok, string why)
    {
        if (!IsHandleCreated || IsDisposed) return;
        _timeout.Stop();
        Log((ok ? "PASS " : "FAIL ") + why);
        ExitCode = ok ? 0 : 1;
        BeginInvoke(new Action(Close));
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) { _embed.Dispose(); _timeout.Dispose(); }
        base.Dispose(disposing);
    }
}
