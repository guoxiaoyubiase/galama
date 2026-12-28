"""Integrate Galama into a verified ZCode Win7 Desktop build.
No downloads or credentials. Source and packaging steps build on Windows."""

import argparse
import ctypes as ct
import hashlib
import json
import shutil
import subprocess
from pathlib import Path

import bridge

ROOT = Path(__file__).resolve().parents[1]
DESK = ROOT / "desktop"
VERSION = "0.3.0"


def sha(buf):
    return hashlib.sha256(buf).hexdigest()


def checked(path, want):
    with path.open("rb") as fh:
        if hashlib.file_digest(fh, "sha256").hexdigest() != want:
            raise RuntimeError("Unexpected input " + str(path))
    return path


def desktop_files():
    pkg = {"name": "galama", "type": "module", "version": VERSION}
    entries = {"desktop/package.json": json.dumps(pkg).encode()}
    names = [
        "desktop/" + s
        for s in (
            "assistant.mjs",
            "store.mjs",
            "actions.mjs",
            "luna.mjs",
            "zcode.mjs",
            "files.mjs",
            "browser.mjs",
            "main.mjs",
            "shared.mjs",
            "queue.mjs",
            "follow.mjs",
            "turns.mjs",
            "execute.mjs",
        )
    ]
    names += ["desktop/lib/" + s + ".js" for s in ("policy", "documents", "native", "review", "spec")]
    names += ["desktop/art/" + s + ".png" for s in ("pet", "wave", "glm", "study", "focus", "success")]
    names += ["desktop/vendor/minimax/" + s + ".js" for s in ("done-checks", "review-tier")]
    for name in names:
        f = ROOT / name
        if f.is_symlink() or not f.is_file():
            raise ValueError(name)
        raw = f.read_bytes()
        entries[name] = raw if name.endswith(".png") else raw.replace(b"\r\n", b"\n")
    return entries


def brand(path, integrity):
    k = ct.WinDLL("kernel32", use_last_error=True)
    p, w, d = ct.c_void_p, ct.c_ushort, ct.c_uint32
    k.BeginUpdateResourceW.argtypes = [ct.c_wchar_p, ct.c_int]
    k.BeginUpdateResourceW.restype = p
    k.UpdateResourceW.argtypes = [p, p, p, w, p, d]
    k.EndUpdateResourceW.argtypes = [p, ct.c_int]
    handle = k.BeginUpdateResourceW(str(path), 0)
    if not handle:
        raise ct.WinError(ct.get_last_error())

    def put(typ, num, data):
        def key(id):
            return id if isinstance(id, int) else ct.c_wchar_p(id)

        if not k.UpdateResourceW(handle, key(typ), key(num), 1033, data, len(data)):
            raise ct.WinError(ct.get_last_error())

    try:
        put(
            "INTEGRITY",
            "ELECTRONASAR",
            json.dumps(
                [{"file": r"resources\app.asar", "alg": "SHA256", "value": integrity}], separators=(",", ":")
            ).encode(),
        )
    except Exception:
        k.EndUpdateResourceW(handle, 1)
        raise
    if not k.EndUpdateResourceW(handle, 0):
        raise ct.WinError(ct.get_last_error())


def build(cache, base, out):
    if out.exists():
        raise FileExistsError("Choose a new directory, never overwrite an installation.")
    if base == out or base in out.parents:
        raise ValueError("Use a separate destination")
    exe = checked(base / "ZCode-Win7.exe", "4663fa213abfcbe10e90e3ba1f1dc6d374cb94a495bffe2037fe737fd49cc45f")
    archive = checked(base / "resources/app.asar", bridge.BASE_SHA)
    cli = checked(
        base / "resources/glm/zcode.cjs", "50e713234c07939cdf4f578dffaa434896b8550e1bbac5f37bcaf2699a0c8e02"
    )
    checked(
        base / "resources/config/provider/zcode-builtin.json",
        "ef3d64656cb5281cce292b77ef12e96b5251582cfb00cdf9eb08e3d4565abb69",
    )
    checked(
        base / "resources/tools/ripgrep/rg.exe",
        "0d938ebbf29e3e82be260b19ece3fe30d2d1a4c84b52c6bdf1c783409bda8fde",
    )
    for f in [*DESK.glob("*.mjs"), *DESK.glob("*.cjs"), *DESK.glob("*.js"), *DESK.glob("lib/*.js")]:
        subprocess.run(["node", "--check", str(f)], check=True)

    # Only use a clean, unpacked ZCode Win7 build. User directories are never input.
    def skip(path, names):
        if Path(path) == base / "resources":
            return {"app.asar"}
        return {n for n in names if n.lower().endswith((".log", ".db", ".tmp", ".dmp"))}

    shutil.copytree(base, out, ignore=skip)
    res = out / "resources"
    (res / "native").mkdir()
    shutil.copyfile(DESK / "galama.ico", res / "galama.ico")
    shutil.copyfile(DESK / "native/Control.cs", res / "native/Control.cs")
    bin = cache / "w64devkit/bin"
    # Resolve the reference only for the designated OpenAI provider and exact URL.
    old = b'case"openai":return _In({apiKey:h,baseURL:n.baseURL,fetch:pgo(I),headers:_}).responses;'
    new = b"""case"openai":
/* Local community build. Let the built-in OpenAI SDK resolve the key in memory. */
if(h==="env:OPENAI_API_KEY"){
  if(t!=="galama-openai" || n.baseURL!=="https://api.openai.com/v1" || !process.env.OPENAI_API_KEY?.trim())
    throw new Error("OpenAI environment provider needs OPENAI_API_KEY and the official OpenAI Responses endpoint.");
  h=undefined;
}
return _In({apiKey:h,baseURL:n.baseURL,fetch:pgo(I),headers:_}).responses;"""
    patched = cli.read_bytes().replace(old, new)
    if sha(patched) != "d4683119c88dff73ba946cfb8068249c54b19e80be4e51af79163ec268d8129b":
        raise ValueError("Unexpected ZCode CLI")
    (res / "glm/zcode.cjs").write_bytes(patched)
    subprocess.run(
        [
            bin / "g++.exe",
            "-std=c++17",
            "-Os",
            "-Wall",
            "-Wextra",
            "-static",
            "-municode",
            "-s",
            "-Wl,--no-insert-timestamp",
            DESK / "launch.cpp",
            "-o",
            res / "native/launch.exe",
            "-lshlwapi",
        ],
        check=True,
    )
    extras = desktop_files()
    extras["desktop/inlay.html"] = bridge.inlay()
    integrity = bridge.integrate(archive, res / "app.asar", extras)
    brand(out / exe.name, integrity)
    for name in ("NOTICE", "LICENSE"):
        shutil.copyfile(DESK / "vendor/minimax" / name, out / ("MiniMax-" + name))
    shutil.copyfile(ROOT / "LICENSE", out / "Galama-LICENSE")
    shutil.copyfile(ROOT / "NOTICE.md", out / "Galama-NOTICE.md")
    if (DESK / "guide.txt").is_file():
        (out / "小狐娘使用指南.txt").write_text(
            (DESK / "guide.txt").read_text(encoding="utf8"), encoding="utf-8-sig", newline="\r\n"
        )
    (out / "Galama-build.json").write_text(
        json.dumps(
            {
                "version": VERSION,
                "asar": integrity,
                "cli": sha(patched),
                "upstream": bridge.BASE_SHA,
                "arch": "x64",
                "host": "ZCode Desktop 4.0.0-win7.1",
            },
            indent=2,
        ),
        encoding="ascii",
    )
    print("ZCode Desktop + Galama", VERSION, out, integrity)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--base", type=Path, required=True, help="Unmodified ZCode-4.0.0-win7.1-x64 build folder")
    p.add_argument(
        "--cache", type=Path, required=True, help="Prepared zcode-win7 builder cache containing w64devkit"
    )
    p.add_argument("--out", type=Path, required=True)
    a = p.parse_args()
    build(a.cache.resolve(), a.base.resolve(), a.out.resolve())
