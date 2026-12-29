"""Integrate Galama into a verified ZCode Win7 Desktop build.
No downloads or credentials. Source and packaging steps build on Windows."""

import argparse
import base64
import ctypes as ct
import hashlib
import io
import json
import shutil
import subprocess
import time
from pathlib import Path
from tempfile import TemporaryDirectory

from PIL import Image

import bridge

ROOT = Path(__file__).resolve().parents[1]
DESK = ROOT / "desktop"
VERSION = "0.8.0"
PATCHED_CLI = "d4683119c88dff73ba946cfb8068249c54b19e80be4e51af79163ec268d8129b"


def sha(buf):
    return hashlib.sha256(buf).hexdigest()


def checked(path, want):
    with path.open("rb") as fh:
        if hashlib.file_digest(fh, "sha256").hexdigest() != want:
            raise RuntimeError("Unexpected input " + str(path))
    return path


def portraits():
    # The largest pose in the view is 186 CSS pixels tall. Generate 2x
    # assets once here, preserving the six full-resolution originals in Git.
    def resize(image, height):
        width = round(image.width * height / image.height)
        thumbnail = image.resize((width, height), Image.Resampling.LANCZOS)
        thumbnail.info.clear()
        with io.BytesIO() as output:
            thumbnail.save(output, format="PNG")
            return output.getvalue()

    for path in sorted((DESK / "art").glob("*.png")):
        if path.is_symlink() or not path.is_file():
            raise ValueError(path)
        with Image.open(path) as original:
            image = original.convert("RGBA")
            yield path.name, resize(image, 372)
            if path.name == "glm.png":
                yield "sidebar.png", resize(image, 44)


def desktop_files(launcher=None):
    command = ["node", "scripts/runtime.mjs"]
    if launcher:
        command.extend([sha(launcher.read_bytes()), PATCHED_CLI])
    modules = subprocess.check_output(command, cwd=ROOT)
    entries = {"out/preload/galama-pet.cjs": (DESK / "preload" / "pet.cjs").read_bytes()}
    for line in modules.splitlines():
        name, data = line.split(b" ", 1)
        entries[name.decode("ascii")] = base64.b64decode(data, validate=True)
    for name, data in portraits():
        entries["out/renderer/galama/art/" + name] = data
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
                [{"file": r"resources\app.asar", "alg": "SHA256", "value": integrity}],
                separators=(",", ":"),
            ).encode(),
        )
    except Exception:
        k.EndUpdateResourceW(handle, 1)
        raise
    if not k.EndUpdateResourceW(handle, 0):
        raise ct.WinError(ct.get_last_error())


def install_launcher(source, out, integrity):
    # Resource updates can fail with a temporary Windows file lock. Never
    # expose a launcher pointing at the wrong archive, even on a failed build.
    for attempt in range(3):
        try:
            with TemporaryDirectory(dir=out, prefix="galama-build-") as folder:
                staged = Path(folder) / source.name
                shutil.copyfile(source, staged)
                brand(staged, integrity)
                staged.rename(out / source.name)
            return
        except OSError as error:
            if getattr(error, "winerror", None) not in (32, 33, 110) or attempt == 2:
                raise
            time.sleep(0.4 * (attempt + 1))


def build(cache, base, out):
    if out.exists():
        raise FileExistsError(
            "Choose a new directory, never overwrite an installation."
        )
    if base == out or base in out.parents:
        raise ValueError("Use a separate destination")
    exe = checked(
        base / "ZCode-Win7.exe",
        "4663fa213abfcbe10e90e3ba1f1dc6d374cb94a495bffe2037fe737fd49cc45f",
    )
    archive = checked(base / "resources/app.asar", bridge.BASE_SHA)
    cli = checked(
        base / "resources/glm/zcode.cjs",
        "50e713234c07939cdf4f578dffaa434896b8550e1bbac5f37bcaf2699a0c8e02",
    )
    checked(
        base / "resources/config/provider/zcode-builtin.json",
        "ef3d64656cb5281cce292b77ef12e96b5251582cfb00cdf9eb08e3d4565abb69",
    )
    checked(
        base / "resources/tools/ripgrep/rg.exe",
        "0d938ebbf29e3e82be260b19ece3fe30d2d1a4c84b52c6bdf1c783409bda8fde",
    )
    subprocess.run(["node", "scripts/check.mjs"], check=True, cwd=ROOT)

    # Only use a clean, unpacked ZCode Win7 build. User directories are never input.
    def skip(path, names):
        skip_files = {n for n in names if n.lower().endswith((".log", ".db", ".tmp", ".dmp"))}
        if Path(path) == base:
            skip_files.add(exe.name)
        if Path(path) == base / "resources":
            skip_files.add("app.asar")
        return skip_files

    shutil.copytree(base, out, ignore=skip)
    res = out / "resources"
    (res / "native").mkdir()
    shutil.copyfile(DESK / "galama.ico", res / "galama.ico")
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
    if sha(patched) != PATCHED_CLI:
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
            DESK / "native/launch.cpp",
            "-o",
            res / "native/launch.exe",
            "-lshlwapi",
        ],
        check=True,
    )
    extras = desktop_files(res / "native/launch.exe")
    extras["out/renderer/galama/index.html"] = bridge.inlay(
        extras["out/renderer/galama/art/sidebar.png"]
    )
    integrity = bridge.integrate(archive, res / "app.asar", extras)
    for name in ("NOTICE", "LICENSE"):
        shutil.copyfile(DESK / "vendor/minimax" / name, out / ("MiniMax-" + name))
    shutil.copyfile(DESK / "vendor/croner/LICENSE", out / "Croner-LICENSE")
    shutil.copyfile(DESK / "vendor/miniskydive/LICENSE", out / "MiniSkydive-LICENSE")
    shutil.copyfile(ROOT / "LICENSE", out / "Galama-LICENSE")
    pdf = ROOT / "node_modules/unpdf"
    shutil.copytree(pdf / "dist/licenses", out / "Galama-PDF-Licenses")
    shutil.copyfile(pdf / "LICENSE", out / "Galama-PDF-Licenses/LICENSE_UNPDF")
    shutil.copyfile(ROOT / "NOTICE.md", out / "Galama-NOTICE.md")
    if (DESK / "guide.txt").is_file():
        (out / "小狐娘使用指南.txt").write_text(
            (DESK / "guide.txt").read_text(encoding="utf8"),
            encoding="utf-8-sig",
            newline="\r\n",
        )
    install_launcher(exe, out, integrity)
    (out / "Galama-build.json").write_text(
        json.dumps(
            {
                "version": VERSION,
                "asar": integrity,
                "cli": sha(patched),
                "launcher": sha((res / "native/launch.exe").read_bytes()),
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
    p.add_argument(
        "--base",
        type=Path,
        required=True,
        help="Unmodified ZCode-4.0.0-win7.1-x64 build folder",
    )
    p.add_argument(
        "--cache",
        type=Path,
        required=True,
        help="Prepared zcode-win7 builder cache containing w64devkit",
    )
    p.add_argument("--out", type=Path, required=True)
    a = p.parse_args()
    build(a.cache.resolve(), a.base.resolve(), a.out.resolve())
