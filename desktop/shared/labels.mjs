// Pure state and presentation labels shared by the main process and the sandbox.
export const defaultModel = 'gpt-6-luna';
export const effortLabels = Object.freeze({ auto: '自动', low: '低', medium: '中', high: '高' });
export const modelProfiles = Object.freeze({
  fast: { name: '快速', assistantEffort: 'low', workerEffort: 'low' },
  balanced: { name: '均衡', assistantEffort: 'auto', workerEffort: 'medium' },
  deep: { name: '极致', assistantEffort: 'high', workerEffort: 'high' },
});
export const petScales = Object.freeze({ 75: '小', 100: '标准', 135: '大' });
export const poses = Object.freeze({
  auto: '自动',
  pet: '托腮',
  wave: '招手',
  glm: '日常',
  study: '阅读',
  focus: '专注',
  success: '开心',
});
export const networks = Object.freeze({ weixin: '微信', feishu: '飞书', lark: 'Lark', telegram: 'Telegram' });
export const permissions = {
  follow: ['跟随全局', '使用小狐娘「自定义」里的执行确认设置。'],
  default: ['主动询问', '每项操作执行前都请你确认。'],
  auto: ['智能授权', '按请求和范围判断，跨项目和不明确的操作先询问。'],
  bypassPermissions: ['始终授权常规操作', '允许关联项目副本的只读任务和公开资料查询。重要操作仍需确认。'],
};
export const states = {
  blocked: '等待前序工作',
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
// A local tracking card can stop while the original ZCode turn keeps
// running. Keep the same distinction in chat, activity, detail and PET.
export function stateLabel(job) {
  if (job.canReconnect) return job.state === 'stopped' ? '已结束跟进' : '跟进中断';
  if (job.successor) return job.kind === 'assignment' ? '已交接' : '已接续';
  return states[job.state];
}
export const ongoing = j => ['running', 'queued', 'checking', 'blocked'].includes(j.state);
export const needed = j => ['waiting', 'attention', 'interrupted'].includes(j.state) || !!j.obstacle;
export const scheduled = j => ['scheduled', 'paused'].includes(j.state);
export const busy = j => ongoing(j) || j.state === 'waiting' || !!j.tracking;
