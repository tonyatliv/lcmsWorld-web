# Setting up a computer for lcmsWorld Web

Development happens inside **WSL2 (Ubuntu)** so the tools behave the same on every computer.
The working copy lives on the Linux side (`~/dev/lcmsworld-web`). Dropbox carries the project
between computers as a git repository, plus a plain copy of the source you can read from Windows.

Each computer needs the one-time setup below.

## 1. WSL and Ubuntu

In Windows PowerShell (once per computer; skip if `wsl -l -v` already lists Ubuntu, version 2):

```powershell
wsl --install -d Ubuntu-24.04
```

Restart if asked, then open "Ubuntu" from the Start menu and create a user name and password.

## 2. Find the Dropbox folder from inside WSL

Windows drives appear under `/mnt`. The scripts assume this Dropbox folder by default:

```
/mnt/d/Dropbox/lcmsworld
```

If it is somewhere else (it usually is), add these lines to `~/.profile` (adjust the paths) and
open a new terminal. Keep the quotes: the path contains spaces.

```bash
export LCMS_DROPBOX="/mnt/c/Users/you/Dropbox/lcmsworld"
export LCMS_CPP_SRC="$LCMS_DROPBOX/lcmsWorld/src"
export LCMS_TESTDATA="/mnt/d/mzml"
export LCMS_TIMSTOF="/mnt/d/timstof"
```

Wait until Dropbox has finished syncing (green ticks) before continuing.

## 3. Get the project

In the Ubuntu terminal:

```bash
DROPBOX="${LCMS_DROPBOX:-/mnt/d/Dropbox/lcmsworld}"
sudo apt-get update && sudo apt-get install -y git
mkdir -p ~/dev
git clone -o dropbox "$DROPBOX/lcmsworld-web.git" ~/dev/lcmsworld-web
cd ~/dev/lcmsworld-web
```

(`lcmsworld-web.git` is created during stage S0 of the plan. Before that exists, run the setup
script straight from the Dropbox copy:
`bash "$DROPBOX/lcmsworld-web/scripts/setup-machine.sh"`.)

## 4. Install the build tools

```bash
bash scripts/setup-machine.sh
```

It is safe to run again at any time, and also updates Rust. It:

1. Installs system packages with `apt` (C compiler, `git`, `rsync`, `curl`, ...). It may ask for
   your Ubuntu password.
2. Installs Rust (`rustup`, the stable toolchain, the WebAssembly target, `rustfmt`, `clippy`).
3. Installs `wasm-pack` (compiled from source; a few minutes, once per computer).
4. Installs Node.js 24 if a Linux copy of Node 20 or newer is not already present.
5. Restores project dependencies (`cargo build`, `npm ci`, the test browser).
6. Prints the installed versions and whether the test data and C++ source were found.

Then **open a new terminal** (or run `source ~/.cargo/env`) so `cargo` is on your `PATH`.

Check:

```bash
rustc --version && wasm-pack --version && node --version   # node must be v20 or newer
which node                                                  # must NOT start with /mnt/
```

## 5. Daily routine across computers

Only work on one computer at a time.

**When you sit down:**

```bash
cd ~/dev/lcmsworld-web
git pull dropbox main
```

**When you finish** (after committing your work):

```bash
bash scripts/save-to-dropbox.sh
```

That pushes committed work to `lcmsworld-web.git` in Dropbox and refreshes the readable copy in
`lcmsworld-web/`. Let Dropbox finish syncing before you shut down or switch computers.

Never edit files in the Dropbox `lcmsworld-web/` folder: it is overwritten on every save. Never
build there either; builds on a Windows drive are very slow.

## 6. Running and viewing

```bash
cd ~/dev/lcmsworld-web/viewer
npm run dev
```

Then open `http://localhost:5173` in a browser **on Windows** (Chrome, Edge or Firefox). WSL
forwards the address, and the Windows browser uses the real graphics card.

To open the project in an editor on Windows: `code .` from the WSL folder (VS Code with the WSL
extension), or browse to `\\wsl$\Ubuntu-24.04\home\<you>\dev\lcmsworld-web` in File Explorer.

## Test data

Real mzML files are expected in `D:\mzml` (`/mnt/d/mzml`), and public PRIDE Bruker timsTOF
`.d` folders (one sub-folder per dataset, e.g. `PXD029836/…_1418.d`, read-only) in
`D:\timstof` (`/mnt/d/timstof`). If either folder is elsewhere, set `LCMS_TESTDATA` and
`LCMS_TIMSTOF` as in step 2. Without them everything still builds; only the checks that need
real data are skipped or reported as not run.

## If something goes wrong

| Symptom | Fix |
|---|---|
| `cargo: command not found` right after setup | Open a new terminal, or `source ~/.cargo/env` |
| `which node` shows a path under `/mnt/c/` | That is the Windows Node. Re-run `setup-machine.sh` to install the Linux one |
| `bash\r: No such file` or `$'\r': command not found` | A script got Windows line endings. `sed -i 's/\r$//' scripts/*.sh` |
| `git pull` says the histories have diverged | Two computers changed the project without syncing. Stop and resolve before building |
| `localhost:5173` does not open in Windows | Check `npm run dev` is still running; try `wsl --shutdown` then restart Ubuntu |
| Files named "... conflicted copy ..." inside `lcmsworld-web.git` | Dropbox synced two pushes at once. Stop; ask for help before pushing again |
| Builds are extremely slow | Check `pwd`: the working copy must be under `/home`, not `/mnt` |

## Rust in one minute

- `cargo build` compiles; `cargo test` runs tests; `cargo run -p lcms-cli -- <args>` runs the
  command-line tool. Add `--release` for an optimised (much faster) build.
- `Cargo.toml` lists dependencies (like a `.vcxproj` plus a package list); `Cargo.lock` pins
  exact versions and is committed so every computer builds the same thing.
- `target/` is the build output folder (like `x64\Release`). It can always be deleted.
- `cargo clippy` is a linter; `cargo fmt` formats code.
- `rustup update` updates the compiler.
