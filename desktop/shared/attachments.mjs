import { ensure, relativeFile } from './spec.mjs';
import { sensitive } from './content.mjs';
import { privateName, types } from './scope.mjs';

export const imageLimit = 5 * 1024 * 1024;
export const documentName = /\.(pdf|docx|xlsx|pptx)$/i;
export const documentLimit = 5 * 1024 * 1024;
export const textLimit = 96 * 1024;
export const fileLimit = 6;
export const photoName = /\.(png|jpe?g)$/i;
export const parts = file => file?.files ?? (file ? [file] : []);

export function attachmentName(name) {
  ensure(
    typeof name === 'string' &&
      name.length <= 144 &&
      !/[\\/]/.test(name) &&
      name === relativeFile(name) &&
      !privateName.test(name) &&
      !sensitive(name),
    '请使用不含敏感信息的普通文件名。',
  );
  return name;
}

export function textFile(name, bytes) {
  attachmentName(name);
  ensure(types.test(name), '请选择图片、PDF、DOCX、XLSX、PPTX、文本、CSV 或代码文件。');
  ensure(bytes instanceof Uint8Array && bytes.length <= textLimit, '每份文本文件最多 96 KiB。');
  let content;
  try {
    content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {}
  ensure(content && !content.includes('\0'), '请添加非空 UTF-8 文本。');
  ensure(content.length <= 42000 && !sensitive(content), '文件可能含凭证或超过 42,000 字，未发送。');
  return { name, content };
}

// The coordinator sees text and image blocks. Detached workers get only
// the selected text, with neither image data nor internal asset IDs.
export function forWorker(upload) {
  const files = parts(upload)
    .filter(f => !f.image)
    .map(({ name, content }) => ({ name, content }));
  if (files.length) return files.length === 1 ? files[0] : { files };
}
