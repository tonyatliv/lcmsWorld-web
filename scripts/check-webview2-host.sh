#!/usr/bin/env bash
# check-webview2-host.sh - run examples/webview2/LcmsEmbed.cs for real on Windows, from WSL.
#
#     bash scripts/check-webview2-host.sh <viewer folder> [file.lcms]
#
# Builds examples/webview2/smoke (a WinForms .NET Framework 4.8 window, built in WSL with the
# .NET SDK) and runs it through WSL interop: it hosts the viewer from <viewer folder> (e.g. a
# release zip's viewer/), opens the .lcms (default: the small_ms2 fixture) through
# LcmsEmbed.ServeFile, sends config/open/goto/getView and checks every reply. A window shows
# for a few seconds. Needs WSL with Windows interop and the WebView2 Runtime on Windows;
# WebView2 keeps its cache in %LOCALAPPDATA%\LcmsEmbedSmoke. Exit code 0 = pass.
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VIEWER="${1:-}"
FILE="${2:-$REPO/viewer/public/fixtures/small_ms2.lcms}"
if [ -z "$VIEWER" ] || [ ! -f "$VIEWER/index.html" ]; then
  echo "usage: bash scripts/check-webview2-host.sh <viewer folder with index.html> [file.lcms]"; exit 2
fi
if ! command -v wslpath >/dev/null || [ ! -e /proc/sys/fs/binfmt_misc/WSLInterop ]; then
  echo "not run: needs WSL with Windows interop"; exit 2
fi
command -v dotnet >/dev/null || { echo "not run: the .NET SDK is missing (scripts/install-release-tools.sh)"; exit 2; }

dotnet build "$REPO/examples/webview2/smoke" -c Release -v q -nologo >/dev/null \
  || { echo "build failed: dotnet build examples/webview2/smoke -c Release"; exit 1; }
EXE="$REPO/examples/webview2/smoke/bin/Release/net48/LcmsEmbedSmoke.exe"
chmod +x "$EXE"
LOG="$(mktemp --suffix=.log)"
status=0
timeout 150 "$EXE" "$(wslpath -w "$(cd "$VIEWER" && pwd)")" "$(wslpath -w "$FILE")" "$(wslpath -w "$LOG")" || status=$?
cat "$LOG"
rm -f "$LOG"
[ "$status" -eq 0 ] && echo "webview2 host check: pass" || echo "webview2 host check: FAIL (exit $status)"
exit "$status"
