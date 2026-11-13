#!/usr/bin/env bash
# setup-machine.sh - one-time setup of a WSL (Ubuntu) environment for building lcmsWorld Web.
#
# Safe to re-run: installs what is missing and updates what is present.
#     bash scripts/setup-machine.sh
#
# What it does, in order:
#   1. Installs system packages (compiler, git, rsync, ...) with apt.
#   2. Installs or updates Rust (rustup, stable toolchain, wasm32 target, rustfmt, clippy).
#   3. Installs wasm-pack.
#   4. Installs Node.js (major version below) from NodeSource if missing or too old.
#   5. If the project has been scaffolded, restores dependencies and the test browser.
#   6. Prints a summary of versions.

set -u
NODE_MAJOR=24          # pinned so every machine uses the same Node major version
NODE_MIN=20
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROBLEMS=()

say()  { printf '\n[%s] %s\n' "$1" "$2"; }
have() { command -v "$1" >/dev/null 2>&1; }
# True only for a Linux-native program (Windows programs leak into WSL's PATH under /mnt/).
have_native() { local p; p="$(command -v "$1" 2>/dev/null)" || return 1; [[ "$p" != /mnt/* ]]; }

echo "== lcmsWorld Web machine setup (WSL) =="
echo "Repository: $REPO"
if ! grep -qi microsoft /proc/version 2>/dev/null; then
  echo "Note: this does not look like WSL; continuing as plain Linux."
fi

# --- 1. System packages -------------------------------------------------------
say 1/6 "System packages"
if ! sudo -n true 2>/dev/null; then
  echo "  sudo will ask for your password."
fi
sudo apt-get update -qq
sudo apt-get install -y -qq build-essential pkg-config curl ca-certificates git rsync unzip \
  || PROBLEMS+=("apt-get install failed; see output above.")

# --- 2. Rust ------------------------------------------------------------------
say 2/6 "Rust"
if [ -f "$HOME/.cargo/env" ]; then . "$HOME/.cargo/env"; fi
if ! have_native rustup; then
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile default
  if [ -f "$HOME/.cargo/env" ]; then . "$HOME/.cargo/env"; fi
fi
if have_native rustup; then
  rustup default stable
  rustup update stable
  rustup target add wasm32-unknown-unknown
  rustup component add rustfmt clippy
else
  PROBLEMS+=("rustup did not install; see output above.")
fi

# --- 3. wasm-pack -------------------------------------------------------------
say 3/6 "wasm-pack"
if have_native cargo; then
  if ! have_native wasm-pack; then
    echo "  Building wasm-pack from source (a few minutes, once per machine)"
    cargo install wasm-pack --locked || PROBLEMS+=("cargo install wasm-pack failed.")
  fi
else
  PROBLEMS+=("cargo not available, so wasm-pack was not installed.")
fi

# --- 4. Node.js ---------------------------------------------------------------
say 4/6 "Node.js"
node_major() { node --version 2>/dev/null | sed -E 's/^v([0-9]+).*/\1/'; }
if have_native node && [ "$(node_major)" -ge "$NODE_MIN" ] 2>/dev/null; then
  echo "  Found Node $(node --version)"
else
  echo "  Installing Node $NODE_MAJOR from NodeSource"
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | sudo -E bash - \
    && sudo apt-get install -y -qq nodejs \
    || PROBLEMS+=("Node install failed; see output above.")
  hash -r
fi
if ! have_native node || [ "$(node_major)" -lt "$NODE_MIN" ] 2>/dev/null; then
  PROBLEMS+=("A Linux-native Node >= $NODE_MIN is not on PATH.")
fi

# --- 5. Project dependencies --------------------------------------------------
say 5/6 "Project dependencies"
case "$REPO" in
  /mnt/*)
    if [ -f "$REPO/Cargo.toml" ]; then
      PROBLEMS+=("The repository is on a Windows drive ($REPO). Builds there are very slow. Clone it into the Linux home folder (see SETUP.md).")
    else
      echo "  Running from a Windows drive; fine for tool setup, but the working copy must live under \$HOME."
    fi ;;
esac
if [ -f "$REPO/Cargo.toml" ] && have_native cargo; then
  (cd "$REPO" && cargo build --workspace) || PROBLEMS+=("cargo build failed.")
else
  echo "  No Cargo.toml yet (project not scaffolded) - skipping cargo build."
fi
if [ -f "$REPO/viewer/package-lock.json" ] && have_native npm; then
  (cd "$REPO/viewer" && npm ci) || PROBLEMS+=("npm ci failed.")
  if [ -d "$REPO/viewer/node_modules/@playwright/test" ]; then
    (cd "$REPO/viewer" && npx playwright install --with-deps chromium) \
      || PROBLEMS+=("Playwright browser install failed.")
  fi
else
  echo "  No viewer/package-lock.json yet - skipping npm ci."
fi

# --- 6. Summary ---------------------------------------------------------------
say 6/6 "Summary"
for t in rustc cargo wasm-pack node npm git; do
  if have_native "$t"; then printf '  %-10s %s\n' "$t" "$("$t" --version 2>/dev/null | head -1)"
  else printf '  %-10s %s\n' "$t" "MISSING"; fi
done
TD="${LCMS_TESTDATA:-/mnt/d/mzml}"
if [ -d "$TD" ]; then echo "  test data  $TD (found)"
else echo "  test data  $TD (NOT found - set LCMS_TESTDATA if the files are elsewhere)"; fi
CPP="${LCMS_CPP_SRC:-/mnt/d/Dropbox/lcmsworld/lcmsWorld/src}"
if [ -d "$CPP" ]; then echo "  C++ source $CPP (found)"
else echo "  C++ source $CPP (NOT found - set LCMS_CPP_SRC; agents need it as the design reference)"; fi

if [ "${#PROBLEMS[@]}" -gt 0 ]; then
  printf '\nSetup finished with problems:\n'
  for p in "${PROBLEMS[@]}"; do printf '  - %s\n' "$p"; done
  exit 1
fi
printf '\nSetup complete. Open a new terminal (or run: source ~/.cargo/env) before building.\n'
