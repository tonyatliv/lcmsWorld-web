#!/usr/bin/env bash
# install-release-tools.sh - one-off set-up for scripts/make-embed-release.sh on WSL/Ubuntu.
#
#     bash scripts/install-release-tools.sh
#
# Installs what the release needs beyond the normal set-up (scripts/setup-machine.sh):
#   - the MinGW-w64 toolchain (linker and dlltool) to cross-compile lcms.exe for Windows
#     (apt package gcc-mingw-w64-x86-64; asks for your sudo password)
#   - musl-tools (musl-gcc), for the C code in the static Linux lcms (converter release)
#   - the Rust targets x86_64-pc-windows-gnu (lcms.exe) and x86_64-unknown-linux-musl
#     (a static Linux lcms that runs on any distribution)
#   - the .NET SDK check: the release compile-checks the C# host example with dotnet
# Safe to run again; it only installs what is missing.
set -euo pipefail

if ! command -v x86_64-w64-mingw32-gcc >/dev/null || ! command -v x86_64-w64-mingw32-dlltool >/dev/null; then
  echo "installing gcc-mingw-w64-x86-64 (sudo will ask for your password)"
  sudo apt-get update
  sudo apt-get install -y gcc-mingw-w64-x86-64
else
  echo "MinGW-w64: present"
fi

# musl-gcc: the static Linux lcms builds C code (timsrust's SQLite, zstd and ring) for musl
if ! command -v musl-gcc >/dev/null; then
  echo "installing musl-tools (sudo will ask for your password)"
  sudo apt-get install -y musl-tools
else
  echo "musl-gcc: present"
fi

rustup target add x86_64-pc-windows-gnu x86_64-unknown-linux-musl

if command -v dotnet >/dev/null; then
  echo ".NET SDK: $(dotnet --version)"
else
  echo ".NET SDK: MISSING - install it (sudo apt-get install -y dotnet-sdk-8.0) to compile-check the C# example"
fi
echo "done: bash scripts/make-embed-release.sh <version> can now build lcms.exe"
