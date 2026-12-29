"""Offline comparison with a pinned MiniSkydive checkout. No device or model."""

import argparse
import ast
import asyncio
import hashlib
import json
import subprocess
import time
from itertools import product
from pathlib import Path
from unittest.mock import Mock

ROOT = Path(__file__).resolve().parents[2]
VENDOR = ROOT / "desktop/vendor/miniskydive"
NODE = """
import { set_soft_pause, stop_current, submit_text, _detect_cycle } from './desktop/vendor/miniskydive/runtime.js';
import { readFileSync } from 'node:fs';
const event = () => ({
  active: false,
  set() { this.active=true; },
  clear() { this.active=false; },
  is_set(){ return this.active; }
});
const events=[], states=[];
const self={
  _cancel_event:event(), _resume_event:event(), _active_task:null,
  _emit(name) {events.push(name);},
  create_task(_run, _goal){
    const finished=Promise.withResolvers();
    return {done:()=>false, cancel:()=>finished.resolve(), settle:()=>finished.promise};
  },
};
function note(){states.push([self._state,self._current_goal,self._resume_event.active,self._cancel_event.active]);}
await submit_text(self,' first '); note();
set_soft_pause(self,true); note();
set_soft_pause(self,false); note();
set_soft_pause(self,true);
await submit_text(self,'second'); note();
set_soft_pause(self,true);
await stop_current(self,'user_esc'); note();
console.log(JSON.stringify({states, events, cycles:JSON.parse(readFileSync(0,'utf8')).map(_detect_cycle)}));
"""


def load_controls(root):
    manifest = json.loads((VENDOR / "sources.json").read_text(encoding="utf8"))
    source = (root / manifest["path"]).read_bytes()
    if hashlib.sha256(source).hexdigest() != manifest["sha256"]:
        raise ValueError("Expected upstream MiniSkydive at " + manifest["commit"])
    # Extract only the named original methods. Importing the entire runtime
    # would require audio, capture and model dependencies on the test machine.
    tree = ast.parse(source)
    cls = next(n for n in tree.body if getattr(n, "name", "") == "SkyDiveRuntime")
    needed = {"_drop_queued_partial", "set_soft_pause", "submit_text", "stop_current"}
    cls.body = [n for n in cls.body if getattr(n, "name", "") in needed]
    cls.bases = []
    cycle = next(
        n
        for n in ast.walk(ast.parse(source))
        if getattr(n, "name", "") == "_detect_cycle"
    )
    reduced = ast.Module(body=[cls, cycle], type_ignores=[])
    scope = {"asyncio": asyncio, "time": time, "Any": object}
    exec(compile(reduced, manifest["path"], "exec"), scope)  # noqa: S102 - pinned, hash-checked test methods only
    return scope["SkyDiveRuntime"](), scope["_detect_cycle"]


async def reference(root, signatures):
    runtime, detect_cycle = load_controls(root)
    events = []
    states = []

    async def emit(kind, **_):
        events.append(kind)

    async def block(*_, **__):
        await asyncio.Event().wait()

    def note():
        states.append(
            [
                runtime._state,
                runtime._current_goal,
                runtime._resume_event.is_set(),
                runtime._cancel_event.is_set(),
            ]
        )

    runtime._emit = emit
    runtime._run_goal = block
    runtime.history, runtime.memory = Mock(), Mock()
    runtime._active_watch_items = []
    runtime._early_instant_history = []
    runtime._live_stream_frames = []
    runtime._live_stream_notes = []
    runtime._active_task = runtime._prefill_task = runtime._partial_requeue_task = None
    for attr in (
        "_resume_event",
        "_cancel_event",
        "_live_stream_event",
        "_live_speech_event",
    ):
        setattr(runtime, attr, asyncio.Event())
    await runtime.submit_text(" first ", wait=False)
    note()
    runtime.set_soft_pause(True)
    note()
    runtime.set_soft_pause(False)
    note()
    runtime.set_soft_pause(True)
    await runtime.submit_text("second", wait=False)
    note()
    runtime.set_soft_pause(True)
    await runtime.stop_current("user_esc")
    note()
    return {
        "states": states,
        "events": events,
        "cycles": [detect_cycle(s) for s in signatures],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("upstream", type=Path)
    root = parser.parse_args().upstream
    signatures = [list(s) for n in range(8) for s in product("abc", repeat=n)]
    original = asyncio.run(reference(root, signatures))
    actual = json.loads(
        subprocess.check_output(
            ["node", "--input-type=module", "-e", NODE],
            cwd=ROOT,
            input=json.dumps(signatures).encode(),
        )
    )
    for key in original:
        if original[key] != actual[key]:
            raise AssertionError("MiniSkydive divergence in " + key)
    print(
        "PASS MiniSkydive",
        original["events"],
        "pause, replace, escape,",
        len(signatures),
        "cycle traces",
    )


if __name__ == "__main__":
    main()
