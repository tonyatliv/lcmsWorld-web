#!/usr/bin/env bash
# make-embed-release.sh - build the drop-in folder for embedding the viewer, as a zip.
#
#     bash scripts/make-embed-release.sh 0.1.0
#
# Output: release/lcmsworld-viewer-embed-<version>.zip (release/ is gitignored), holding
#   viewer/                     the built viewer: index.html, assets/, favicon.svg only
#                               (no demo, fixture, local test or plugin files)
#   host-example/LcmsEmbed.cs   the WebView2 bridge (examples/webview2/LcmsEmbed.cs),
#                               compile-checked for .NET Framework 4.8 and .NET 8 first
#   tools/windows-x64/lcms.exe  the command-line builder (mzML / scan stream -> .lcms)
#   tools/linux-x64/lcms        the same, a static Linux binary
#   README.md                   docs/release/embed-README.md with the version filled in
#   LICENSE, VERSION
# One-off set-up: bash scripts/install-release-tools.sh (MinGW for lcms.exe, Rust targets).
# The wasm module and lcms binaries are built with local paths remapped (no home folder in
# panic locations). The build reports "<version> (<commit>)" in `ready` and Help > About.
# Run it from a clean checkout of the commit the release is tagged at: the script refuses
# uncommitted changes to tracked files. Then check the zip:
#   node viewer/scripts/check-release.mjs release/<name>.zip
#   bash scripts/check-webview2-host.sh release/<name>/viewer     (WSL + Windows only)
set -euo pipefail

VERSION="${1:-}"
if ! [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "usage: bash scripts/make-embed-release.sh <major.minor.patch>"; exit 1
fi
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO"
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "uncommitted changes to tracked files: commit them first (a release is built from a commit)"; exit 1
fi
COMMIT="$(git rev-parse --short HEAD)"
URL="$(git remote get-url origin 2>/dev/null || true)"
case "$URL" in
  https://github.com/*) REPO_URL="${URL%.git}" ;;
  *) REPO_URL="https://github.com/tonyatliv/lcmsWorld-web" ;;
esac
NAME="lcmsworld-viewer-embed-$VERSION"
OUT="$REPO/release/$NAME"

REMAP="--remap-path-prefix=$HOME=/build"
command -v dotnet >/dev/null || { echo "the .NET SDK is missing (scripts/install-release-tools.sh)"; exit 1; }
echo "compile-checking examples/webview2/LcmsEmbed.cs (net48, net8.0-windows)"
dotnet build examples/webview2/check -v q -nologo -warnaserror >/dev/null \
  || { echo "C# check failed: run 'dotnet build examples/webview2/check' to see why"; exit 1; }

echo "building lcms for Windows and Linux"
for t in x86_64-pc-windows-gnu x86_64-unknown-linux-musl; do
  RUSTFLAGS="$REMAP -C strip=symbols" cargo build --release -q -p lcms-cli --target "$t" \
    || { echo "lcms build for $t failed (bash scripts/install-release-tools.sh sets up the targets)"; exit 1; }
done
WIN_EXE="target/x86_64-pc-windows-gnu/release/lcms.exe"
LINUX_BIN="target/x86_64-unknown-linux-musl/release/lcms"
for b in "$WIN_EXE" "$LINUX_BIN"; do
  if grep -aq "$HOME" "$b"; then echo "$b still names $HOME"; exit 1; fi
done

echo "building the wasm module (paths under \$HOME written as /build)"
(cd viewer && RUSTFLAGS="$REMAP" npm run wasm >/dev/null 2>&1) \
  || { echo "wasm build failed: run 'cd viewer && npm run wasm' to see why"; exit 1; }
if grep -aq "$HOME" viewer/src/wasm-pkg/*.wasm; then echo "the wasm module still names $HOME"; exit 1; fi
echo "building the viewer ($VERSION, $COMMIT)"
(cd viewer && LCMS_BUILD_LABEL="$VERSION ($COMMIT)" npm run build >/dev/null)

rm -rf "$OUT" "$OUT.zip"
mkdir -p "$OUT/viewer" "$OUT/host-example" "$OUT/tools/windows-x64" "$OUT/tools/linux-x64"
# only the viewer itself: everything vite copied from public/ (demo, fixtures, local) stays out
cp -a viewer/dist/index.html viewer/dist/favicon.svg viewer/dist/assets "$OUT/viewer/"

cp examples/webview2/LcmsEmbed.cs "$OUT/host-example/LcmsEmbed.cs"
cp "$WIN_EXE" "$OUT/tools/windows-x64/lcms.exe"
cp "$LINUX_BIN" "$OUT/tools/linux-x64/lcms"
chmod 755 "$OUT/tools/linux-x64/lcms"

sed -e "s|{{VERSION}}|$VERSION|g" -e "s|{{COMMIT}}|$COMMIT|g" -e "s|{{REPO}}|$REPO_URL|g" \
  docs/release/embed-README.md > "$OUT/README.md"
if grep -q "{{" "$OUT/README.md"; then echo "README has an unfilled placeholder"; exit 1; fi
cp LICENSE "$OUT/LICENSE"
printf '%s\ncommit %s\nsource %s/tree/v%s\n' "$VERSION" "$(git rev-parse HEAD)" "$REPO_URL" "$VERSION" > "$OUT/VERSION"

# nothing but the expected top-level entries
extra="$(cd "$OUT/viewer" && ls -A | grep -vxE 'index.html|favicon.svg|assets' || true)"
if [ -n "$extra" ]; then echo "unexpected files in viewer/: $extra"; exit 1; fi

python3 - "$REPO/release" "$NAME" <<'PY'
import os, sys, zipfile
root, name = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(os.path.join(root, name + ".zip"), "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for d, _, files in os.walk(os.path.join(root, name)):
        for f in sorted(files):
            p = os.path.join(d, f)
            z.write(p, os.path.relpath(p, root))
PY
echo "wrote release/$NAME.zip ($(du -h "$OUT.zip" | cut -f1))"
