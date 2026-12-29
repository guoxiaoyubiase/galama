"""Regenerate the text branch of MiniSkydive. Normal builds use the checked-in JS."""

import argparse
import hashlib
import importlib.metadata
import json
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
VENDOR = ROOT / "desktop/vendor/miniskydive"
COMPILER = "3.9.5"


def compile_text():
    if importlib.metadata.version("transcrypt") != COMPILER:
        raise ValueError(f"Use Transcrypt {COMPILER}")
    with TemporaryDirectory() as tmp:
        work = Path(tmp)
        data = (VENDOR / "runtime.py").read_text(encoding="utf-8")
        (work / "runtime.py").write_text(data, encoding="utf-8", newline="\n")
        subprocess.run(
            [
                sys.executable,
                "-m",
                "transcrypt",
                "-b",
                "-n",
                "-jc",
                "-jk",
                "-e",
                "8",
                "runtime.py",
            ],
            cwd=work,
            check=True,
        )
        js = (work / "__target__/runtime.js").read_text(encoding="utf-8")
    # Only four builtins from Transcrypt's Python environment are needed.
    # Avoid installing Python polyfills on shared Host prototypes.
    start = js.index("export var set_soft_pause")
    js = js[start : js.index("//# sourceMappingURL")].replace(".py_clear (", ".clear (")
    js = js.replace(".strip (", ".trim (").replace("len (sigs)", "sigs.length")
    js = js.replace("ValueError (", "new Error (")
    output = subprocess.run(
        [
            "node",
            "-e",
            (
                "process.stdout.write(require('esbuild').transformSync("
                "require('fs').readFileSync(0,'utf8'),{target:'node24',charset:'utf8'}).code)"
            ),
        ],
        input=js.encode("utf-8"),
        stdout=subprocess.PIPE,
        cwd=ROOT,
        check=True,
    ).stdout.decode("utf-8")
    if "__runtime__" in output or "import " in output:
        raise ValueError("Unexpected runtime dependency")
    return (
        "// Generated from runtime.py with scripts/skydive.py. Apache-2.0.\n"
        "// Modified MiniSkydive text controller. See LICENSE and sources.json.\n"
        + output
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write", action="store_true")
    opts = parser.parse_args()
    js = compile_text()
    generated = VENDOR / "runtime.js"
    manifest = VENDOR / "sources.json"
    sources = json.loads(manifest.read_text(encoding="utf-8"))
    if opts.write:
        generated.write_text(js, encoding="utf-8", newline="\n")
    elif generated.read_text(encoding="utf-8") != js:
        raise ValueError("Regenerate runtime.js")
    lines = {
        name: hashlib.sha256(
            (VENDOR / name).read_text(encoding="utf-8").encode()
        ).hexdigest()
        for name in ("runtime.py", "runtime.js", "LICENSE")
    }
    if opts.write:
        sources["files"] = lines
        manifest.write_text(
            json.dumps(sources, indent=2) + "\n", encoding="utf-8", newline="\n"
        )
    elif sources["files"] != lines:
        raise ValueError("MiniSkydive sources changed")


if __name__ == "__main__":
    main()
