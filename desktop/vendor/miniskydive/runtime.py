"""MiniSkydive 0.2.1 text runtime, adapted for Galama (Apache-2.0).

MiG-NJU/MiniSkydive, src/skydive_agent/agent/runtime.py at 6b1879a.
Modified excerpts. The host supplies events, tasks, observations and the
executor. No audio, speculative ASR, prefill, frames or watch background
tasks. Keep single-owner cancellation and join before accepting new input.
The same source runs in CPython tests and compiles to the ZCode Host.
"""


# SkyDiveRuntime.set_soft_pause, stop_current and submit_text (577-649).
def set_soft_pause(self, paused):
    if paused:
        self._resume_event.clear()
    else:
        self._resume_event.set()


async def stop_current(self, reason):
    self._cancel_event.set()
    self._resume_event.set()
    task = self._active_task
    if task is not None and not task.done():
        self._state = "stopping"
        task.cancel()
        # JS AbortController for planning. An already dispatched effect must
        # finish its readback before the replacement can use that surface.
        await task.settle()
    self._active_task = None
    self._current_goal = None
    self._state = "idle"
    self._cancel_event.clear()
    self._emit("task.stopped", reason)


async def submit_text(self, text):
    goal = text.strip()
    if not goal:
        raise ValueError("empty input text")

    if self._active_task is not None and not self._active_task.done():
        await stop_current(self, "superseded_by_new_input")

    self._cancel_event.clear()
    self._resume_event.set()
    self._current_goal = goal
    self._state = "running"
    self._emit("input.accepted", goal)
    self._active_task = self.create_task(_run_goal, goal)
    return self._active_task


# SkyDiveRuntime._run_goal._detect_cycle (1011-1016). Compare elements
# individually so JavaScript arrays also use value equality.
def _detect_cycle(sigs):
    n = len(sigs)
    for k in range(1, 4):
        if n >= 2 * k:
            same = True
            for i in range(n - k, n):
                if sigs[i] != sigs[i - k]:
                    same = False
                    break
            if same:
                return k
    return 0


# _run_goal and executor_worker (917-1019, 1240-1297, 1442-1459, 1855).
# Collapse the speculative action queue to one validated command per new
# observation. No six-second auto-resume. Replan after a pause or live edit.
async def _run_goal(self, goal):
    self._emit("task.started", goal)
    while not self._cancel_event.is_set():
        await self._resume_event.wait()
        if self._cancel_event.is_set():
            break
        revision = self.revision
        cmd = await self.next_action(goal)
        if self._cancel_event.is_set():
            break
        if revision != self.revision:
            continue
        if cmd.result is not None:
            self._emit("task.completed", cmd.result)
            return cmd.result

        await self._resume_event.wait()
        if self._cancel_event.is_set():
            break
        if revision != self.revision:
            continue
        # Check before dispatch. Never perform an extra click to prove a loop.
        if _detect_cycle(self.signatures(cmd)):
            raise ValueError("repeating action")
        self._emit("action.emit", cmd)
        result = await self.execute(cmd)
        self._emit("action.result", cmd)
        if result is not None and not self._cancel_event.is_set():
            self._emit("task.completed", result)
            return result
