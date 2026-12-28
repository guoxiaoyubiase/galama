// Pure state and presentation labels shared by the main process and the sandbox.
export const poses = Object.freeze({
  auto: '轮换',
  pet: '托腮',
  wave: '招手',
  glm: '日常',
  study: '阅读',
  focus: '专注',
  success: '开心',
});
export const states = {
  running: '进行中',
  checking: '正在复核',
  queued: '排队中',
  waiting: '等你确认',
  stopped: '已停止',
  done: '已完成',
  attention: '请查看',
  scheduled: '跟进中',
  paused: '已暂停',
  failed: '未完成',
  interrupted: '已中断',
  archived: '已归档',
  routing: '正在回复',
};
export const ongoing = j => ['running', 'queued', 'checking'].includes(j.state);
export const needed = j => ['waiting', 'attention', 'interrupted'].includes(j.state);
export const scheduled = j => ['scheduled', 'paused'].includes(j.state);
export const busy = j => ongoing(j) || j.state === 'waiting';
