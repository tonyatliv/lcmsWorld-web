#!/usr/bin/env bash
# make-converter-release.sh - build the lcms converter's release packages (its own release
# track, tagged lcms-v<version>, separate from the viewer's v<version> releases).
#
#     bash scripts/make-converter-release.sh 0.1.0
#
# Output (release/ is gitignored):
#   release/lcms-converter-<version>-windows-x64.zip
#   release/lcms-converter-<version>-linux-x64.tar.gz
# each holding lcms (lcms.exe on Windows), README.md (docs/release/converter-README.md
# filled in), LICENSE, THIRD-PARTY-LICENSES.txt (scripts/third_party_licenses.py, for that
# platform's dependency tree) and VERSION.
# The binaries are built with local paths remapped and symbols stripped; the script stops
# if one still names the home folder. One-off set-up: bash scripts/install-release-tools.sh
# (MinGW for Windows, musl-gcc for the static Linux build, the Rust targets).
# The converter is built only from crates/ and Cargo.toml/Cargo.lock: the script refuses
# uncommitted changes there (a release is built from a commit; viewer changes do not matter).
set -euo pipefail

VERSION="${1:-}"
if ! [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "usage: bash scripts/make-converter-release.sh <major.minor.patch>"; exit 1
fi
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO"
if [ -n "$(git status --porcelain -- crates Cargo.toml Cargo.lock)" ]; then
  echo "uncommitted changes under crates/ or in Cargo.toml/Cargo.lock: commit them first"; exit 1
fi
COMMIT="$(git rev-parse --short HEAD)"
URL="$(git remote get-url origin 2>/dev/null || true)"
case "$URL" in
  https://github.com/*) REPO_URL="${URL%.git}" ;;
  *) REPO_URL="https://github.com/tonyatliv/lcmsWorld-web" ;;
esac
REMAP="--remap-path-prefix=$HOME=/build"
mkdir -p release

# package <platform> <rust target> <binary name> <archive kind>
package() {
  local platform="$1" target="$2" exe="$3" kind="$4"
  local name="lcms-converter-$VERSION-$platform"
  local out="release/$name"
  echo "building lcms for $platform ($target)"
  RUSTFLAGS="$REMAP -C strip=symbols" cargo build --release -q --locked -p lcms-cli --target "$target" \
    || { echo "lcms build for $target failed (bash scripts/install-release-tools.sh sets up the tools)"; exit 1; }
  local bin="target/$target/release/$exe"
  if grep -aq "$HOME" "$bin"; then echo "$bin still names $HOME"; exit 1; fi
  rm -rf "$out" "$out.zip" "$out.tar.gz"
  mkdir -p "$out"
  cp "$bin" "$out/$exe"
  chmod 755 "$out/$exe"
  sed -e "s|{{VERSION}}|$VERSION|g" -e "s|{{COMMIT}}|$COMMIT|g" -e "s|{{REPO}}|$REPO_URL|g" \
      -e "s|{{PLATFORM}}|$platform|g" -e "s|{{EXE}}|$([ "$kind" = zip ] && echo 'lcms.exe' || echo './lcms')|g" \
      docs/release/converter-README.md > "$out/README.md"
  if grep -q "{{" "$out/README.md"; then echo "README has an unfilled placeholder"; exit 1; fi
  cp LICENSE "$out/LICENSE"
  python3 -I scripts/third_party_licenses.py lcms-cli "$target" "$out/THIRD-PARTY-LICENSES.txt"
  printf 'lcms converter %s (%s)\ncommit %s\nsource %s/tree/lcms-v%s\n' \
    "$VERSION" "$platform" "$(git rev-parse HEAD)" "$REPO_URL" "$VERSION" > "$out/VERSION"
  if [ "$kind" = zip ]; then
    (cd release && python3 -I -c 'import os,sys,zipfile
n=sys.argv[1]
with zipfile.ZipFile(n+".zip","w",zipfile.ZIP_DEFLATED,compresslevel=9) as z:
    for d,_,fs in os.walk(n):
        for f in sorted(fs): z.write(os.path.join(d,f))' "$name")
    echo "wrote $out.zip ($(du -h "$out.zip" | cut -f1))"
  else
    tar -C release -czf "$out.tar.gz" "$name"
    echo "wrote $out.tar.gz ($(du -h "$out.tar.gz" | cut -f1))"
  fi
}

package windows-x64 x86_64-pc-windows-gnu lcms.exe zip
command -v musl-gcc >/dev/null \
  || { echo "musl-gcc is missing (sudo apt-get install -y musl-tools): the Linux package was not built"; exit 1; }
export CC_x86_64_unknown_linux_musl=musl-gcc
package linux-x64 x86_64-unknown-linux-musl lcms tar
# the static Linux binary must run here
"release/lcms-converter-$VERSION-linux-x64/lcms" info viewer/public/fixtures/small_mobility.lcms >/dev/null \
  || { echo "the Linux binary failed to read the small_mobility fixture"; exit 1; }
echo "done: tag the commit lcms-v$VERSION and attach both archives to a GitHub release"
