// Generated from runtime.py with scripts/skydive.py. Apache-2.0.
// Modified MiniSkydive text controller. See LICENSE and sources.json.
export var set_soft_pause = function(self, paused) {
  if (paused) {
    self._resume_event.clear();
  } else {
    self._resume_event.set();
  }
};
export var stop_current = async function(self, reason) {
  self._cancel_event.set();
  self._resume_event.set();
  var task = self._active_task;
  if (task !== null && !task.done()) {
    self._state = "stopping";
    task.cancel();
    await task.settle();
  }
  self._active_task = null;
  self._current_goal = null;
  self._state = "idle";
  self._cancel_event.clear();
  self._emit("task.stopped", reason);
};
export var submit_text = async function(self, text) {
  var goal = text.trim();
  if (!goal) {
    var __except0__ = new Error("empty input text");
    __except0__.__cause__ = null;
    throw __except0__;
  }
  if (self._active_task !== null && !self._active_task.done()) {
    await stop_current(self, "superseded_by_new_input");
  }
  self._cancel_event.clear();
  self._resume_event.set();
  self._current_goal = goal;
  self._state = "running";
  self._emit("input.accepted", goal);
  self._active_task = self.create_task(_run_goal, goal);
  return self._active_task;
};
export var _detect_cycle = function(sigs) {
  var n = sigs.length;
  for (var k = 1; k < 4; k++) {
    if (n >= 2 * k) {
      var same = true;
      for (var i = n - k; i < n; i++) {
        if (sigs[i] != sigs[i - k]) {
          var same = false;
          break;
        }
      }
      if (same) {
        return k;
      }
    }
  }
  return 0;
};
export var _run_goal = async function(self, goal) {
  self._emit("task.started", goal);
  while (!self._cancel_event.is_set()) {
    await self._resume_event.wait();
    if (self._cancel_event.is_set()) {
      break;
    }
    var revision = self.revision;
    var cmd = await self.next_action(goal);
    if (self._cancel_event.is_set()) {
      break;
    }
    if (revision != self.revision) {
      continue;
    }
    if (cmd.result !== null) {
      self._emit("task.completed", cmd.result);
      return cmd.result;
    }
    await self._resume_event.wait();
    if (self._cancel_event.is_set()) {
      break;
    }
    if (revision != self.revision) {
      continue;
    }
    if (_detect_cycle(self.signatures(cmd))) {
      var __except0__ = new Error("repeating action");
      __except0__.__cause__ = null;
      throw __except0__;
    }
    self._emit("action.emit", cmd);
    var result = await self.execute(cmd);
    self._emit("action.result", cmd);
    if (result !== null && !self._cancel_event.is_set()) {
      self._emit("task.completed", result);
      return result;
    }
  }
};
