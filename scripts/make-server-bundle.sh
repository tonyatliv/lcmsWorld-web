#!/usr/bin/env bash
# K7: assemble server-bundle/ (git-ignored) in the layout of PLAN_SERVER.md 1.5.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
BUNDLE="$REPO/server-bundle"

echo "building the viewer"
(cd "$REPO/viewer" && npm run build >/dev/null)

rm -rf "$BUNDLE"
mkdir -p "$BUNDLE"

# the built viewer (index.html, assets, demo/)
cp -a "$REPO/viewer/dist/." "$BUNDLE/"

# everything in server/ except tests/
for f in api.php config.php .htaccess server.json convert.html convert.js README-DEPLOY.md; do
    cp "$REPO/server/$f" "$BUNDLE/$f"
done
mkdir -p "$BUNDLE/data" "$BUNDLE/inbox" "$BUNDLE/jobs" "$BUNDLE/bin"
touch "$BUNDLE/data/.gitkeep" "$BUNDLE/inbox/.gitkeep" "$BUNDLE/jobs/.gitkeep"

# bin/lcms: the musl build if it exists, else the normal release build
MUSL="$REPO/target/x86_64-unknown-linux-musl/release/lcms"
REL="$REPO/target/release/lcms"
if [ -x "$MUSL" ]; then
    cp "$MUSL" "$BUNDLE/bin/lcms"
elif [ -x "$REL" ]; then
    cp "$REL" "$BUNDLE/bin/lcms"
else
    echo "no lcms build found (run cargo build --release -p lcms-cli)" >&2
    exit 1
fi
chmod +x "$BUNDLE/bin/lcms"

# bin/raw2scans: publish it now if dotnet is available, else copy a cached publish/
if command -v dotnet >/dev/null 2>&1; then
    echo "publishing raw2scans"
    dotnet publish "$REPO/tools/raw2scans/raw2scans.csproj" -c Release -r linux-x64 \
        --self-contained true -o "$BUNDLE/bin/raw2scans" >/dev/null
elif [ -d "$REPO/tools/raw2scans/publish" ]; then
    cp -a "$REPO/tools/raw2scans/publish" "$BUNDLE/bin/raw2scans"
else
    echo "note: raw2scans not included (no dotnet and no tools/raw2scans/publish)" >&2
fi
[ -f "$BUNDLE/bin/raw2scans/raw2scans" ] && chmod +x "$BUNDLE/bin/raw2scans/raw2scans"

echo "server-bundle:"
find "$BUNDLE" -maxdepth 2 | sort | sed "s|$BUNDLE|.|"
du -sh "$BUNDLE"
