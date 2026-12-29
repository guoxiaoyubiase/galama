import { createHash } from 'node:crypto';
export const digest = b => createHash('sha256').update(b).digest('hex');
// Preserve offsets for matching user verbs, without treating a title, text
// to type or a search phrase as another request.
export const unquoted = s =>
  s.replace(/「[^」]*(?:」|$)|“[^”]*(?:”|$)|‘[^’]*(?:’|$)|"[^"]*(?:"|$)/gu, part => ' '.repeat(part.length));
export function affirmative(mask, index) {
  return (
    !!mask[index]?.trim() &&
    !/(?:不要|不允许|不用|无需|不必|(?<![分识区个])别|禁止|不能|不可|不准|do not|don't|never|without)[^，。；、,;\n]{0,32}$/iu.test(
      mask.slice(0, index),
    )
  );
}
export const sensitive = s =>
  /(?:\bsk-[\w-]{12,}|BEGIN [A-Z ]*PRIVATE KEY|(?:password|令牌|口令|密码|密钥|验证码|token|api[_-]?key|secret|bearer)\s*(?:[=:：为是]|\s+[a-z\d]{7,})|(?:^|[^\w/])\d{4}([ -]?\d{4}){3}(?!\d))/iu.test(
    s,
  );
