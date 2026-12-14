"""Write the licence notices of every third-party crate a binary is built from.

    python3 scripts/third_party_licenses.py lcms-cli x86_64-pc-windows-gnu OUT.txt

Lists the crates in the normal (non-dev, non-build-script) dependency tree of the given
workspace package for the given target, as Cargo resolves it (cargo metadata), with each
crate's declared licence and the text of its licence files (LICENSE*, COPYING*, NOTICE*,
UNLICENSE*) from the crate source in Cargo's registry. Fails, naming the crate, when a
crate declares no licence; a crate with no licence file gets a line saying so.
"""
import json
import pathlib
import subprocess
import sys

LICENCE_FILE_PREFIXES = ("license", "licence", "copying", "notice", "unlicense")


def metadata(target: str) -> dict:
    out = subprocess.run(
        ["cargo", "metadata", "--format-version", "1", "--filter-platform", target, "--locked"],
        check=True, capture_output=True, text=True,
    ).stdout
    return json.loads(out)


def runtime_deps(meta: dict, root_name: str) -> list[dict]:
    """Packages reachable from root_name through normal dependencies only."""
    packages = {p["id"]: p for p in meta["packages"]}
    nodes = {n["id"]: n for n in meta["resolve"]["nodes"]}
    workspace = set(meta["workspace_members"])
    root = next(pid for pid in workspace if packages[pid]["name"] == root_name)
    seen, todo = set(), [root]
    while todo:
        pid = todo.pop()
        if pid in seen:
            continue
        seen.add(pid)
        for dep in nodes[pid]["deps"]:
            if any(k["kind"] is None for k in dep["dep_kinds"]):  # None = normal dependency
                todo.append(dep["pkg"])
    return sorted((packages[p] for p in seen if p not in workspace), key=lambda p: (p["name"], p["version"]))


def licence_texts(pkg: dict) -> list[tuple[str, str]]:
    folder = pathlib.Path(pkg["manifest_path"]).parent
    files = sorted(f for f in folder.iterdir() if f.is_file() and f.name.lower().startswith(LICENCE_FILE_PREFIXES))
    return [(f.name, f.read_text(encoding="utf-8", errors="replace").strip()) for f in files]


def main() -> None:
    root_name, target, out_path = sys.argv[1], sys.argv[2], sys.argv[3]
    deps = runtime_deps(metadata(target), root_name)
    lines = [
        f"Third-party software in {root_name} (target {target}).",
        "Each crate below is used under the licence it declares; its licence files follow.",
        "",
    ]
    for p in deps:
        if not p.get("license") and not p.get("license_file"):
            sys.exit(f"{p['name']} {p['version']} declares no licence: check it before releasing")
        lines.append(f"  {p['name']} {p['version']}: {p.get('license') or p.get('license_file')}")
    for p in deps:
        lines += ["", "=" * 78, f"{p['name']} {p['version']} ({p.get('license') or p.get('license_file')})", "=" * 78]
        texts = licence_texts(p)
        if not texts:
            lines.append("(no licence file in the crate source; see the licence named above)")
        for name, text in texts:
            lines += ["", f"--- {name} ---", text]
    pathlib.Path(out_path).write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"{len(deps)} third-party crates -> {out_path}")


if __name__ == "__main__":
    main()
