// Input boundaries shared by the view tools and untrusted model replies.
export class InputError extends Error {}

export function ensure(condition, message) {
  if (!condition) throw new InputError(message);
}

export function text(value, limit, name, optional = false) {
  ensure(typeof value === 'string' && !value.includes('\0'), name + '格式有误');
  const s = value.trim();
  ensure((optional || s.length > 0) && s.length <= limit, name + '需填写，最多 ' + limit + ' 字');
  return s;
}

const device = /^(?:con|conin\$|conout\$|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/iu;
const sensitive =
  /^(?:id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|credentials?|secrets?|passwords?|tokens?|private[-_]?key|keychain|ntuser)(?:\.|$)|\.(?:pem|key|pfx|p12|kdbx|jks|env|cer|der)$/i;

export function relativeFile(value) {
  const path = text(value, 240, '交付路径').replaceAll('\\', '/');
  const safe = path
    .split('/')
    .every(
      part =>
        part &&
        !part.startsWith('.') &&
        !/[ .]$|^[ ]|[\u0000-\u001f<>:"|?*~\u202a-\u202e\u2066-\u2069]/u.test(part) &&
        !device.test(part) &&
        !sensitive.test(part),
    );
  ensure(safe, '请使用项目内的普通相对路径，不支持隐藏文件、设备名或敏感文件');
  return path;
}

const kinds = ['file_exists', 'contains', 'not_contains', 'heading'];

function criterion(raw) {
  ensure(kinds.includes(raw?.kind), '请选择有效的检查类型');
  const result = { kind: raw.kind, file: relativeFile(raw.file) };
  // A model may attach a heading or forbidden word to file_exists. Dropping
  // that extra field would silently weaken a text check to an existence test.
  const key = raw.kind === 'file_exists' ? null : raw.kind === 'not_contains' ? 'any' : 'all';
  ensure(
    Object.keys(raw).every(k => k === 'kind' || k === 'file' || k === key),
    '每条检查只能使用对应类型的字段。请将文件、标题、必含词和禁用词分别列为独立检查。',
  );
  if (raw.kind === 'file_exists') return result;
  const parts = raw[key];
  ensure(Array.isArray(parts) && parts.length > 0 && parts.length <= 8, '每条规则需包含 1 至 8 个关键词');
  result[key] = parts.map(part => {
    const value = text(part, 128, '关键词');
    ensure(!/[\r\n\u2028\u2029⟦⟧]/u.test(value), '关键词请用单行文字');
    return value;
  });
  return result;
}

export function taskSpec(input) {
  const checks = input?.checks ?? [];
  ensure(Array.isArray(checks) && checks.length <= 8, '每项任务最多设置 8 条检查');
  const parsed = checks.map(criterion);
  const paths = parsed.filter(c => c.kind === 'file_exists').map(c => c.file);
  ensure(
    new Set(paths).size === paths.length,
    '同一文件重复设置了存在性检查。请分别说明标题、必含词和禁用词。',
  );
  return {
    title: text(input?.title, 80, '任务标题'),
    prompt: text(input?.prompt, 6000, '任务说明'),
    checks: parsed,
  };
}

export function jsonReply(raw) {
  const s = raw.trim();
  if (s.length > 64_000) return null;
  const fenced = /^```(?:json)?\s*([\s\S]+?)\s*```$/i.exec(s);
  try {
    const obj = JSON.parse(fenced?.[1] ?? s);
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : null;
  } catch {
    return null;
  }
}

export function workerReply(raw) {
  const data = jsonReply(raw);
  const valid = typeof data?.summary === 'string' && data.summary.trim() && Array.isArray(data.files);
  if (!valid) return { summary: raw.slice(0, 8000), files: [], incomplete: true };
  let incomplete = data.files.length > 24 || data.complete !== true;
  const files = new Set();
  for (const item of data.files.slice(0, 24)) {
    try {
      files.add(relativeFile(item));
    } catch {
      incomplete = true;
    }
  }
  return { summary: data.summary.trim().slice(0, 8000), files: [...files], incomplete };
}

export const safeError = e =>
  e instanceof InputError
    ? e.message
    : e?.code === 'ENOENT'
      ? '文件或程序已不在原处，请核对路径。'
      : e?.code === 'ENOSPC'
        ? '剩余磁盘空间不足。'
        : ['EACCES', 'EPERM', 'EBUSY'].includes(e?.code)
          ? '无法访问该文件，可能被其他程序占用。'
          : '本轮没有取得可靠的结果。为避免重复操作，未自动重试。';
