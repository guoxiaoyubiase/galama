import { modelProfiles, defaultModel } from '../shared/labels.mjs';
import { ensure } from '../shared/spec.mjs';

// User-chosen Responses model names, never a URL, command line or credential.
export const DEFAULT_MODEL = defaultModel;
export function modelId(name = DEFAULT_MODEL) {
  ensure(
    typeof name === 'string' && /^gpt-[a-zA-Z0-9][a-zA-Z0-9._-]{0,70}$/.test(name),
    '请填写 OpenAI 的 GPT 模型 ID，例如 gpt-6-luna。',
  );
  return name;
}
export function effort(name = 'auto') {
  ensure(['auto', 'low', 'medium', 'high'].includes(name), '请选择支持的推理强度。');
  return name;
}
export function modelSettings(s) {
  effort(s.assistantEffort);
  effort(s.workerEffort);
  modelId(s.assistantModel);
  modelId(s.workerModel);
  ensure([1, 2, 3, 4, 6, 8, 12, 16, 20].includes(s.parallel), '请选择支持的并发数。');
  ensure([0, 1, 2].includes(s.repairLimit), '请选择 0 至 2 次自动返工。');
}

export function profile(id) {
  ensure(Object.hasOwn(modelProfiles, id), '未知的模型搭配。');
  const { assistantEffort, workerEffort } = modelProfiles[id];
  return { assistantModel: DEFAULT_MODEL, workerModel: DEFAULT_MODEL, assistantEffort, workerEffort };
}
export function profileId(s) {
  return Object.keys(modelProfiles).find(id =>
    Object.entries(profile(id)).every(([key, value]) => s[key] === value),
  );
}
