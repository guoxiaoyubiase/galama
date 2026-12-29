import { createHash } from 'node:crypto';
export const digest = b => createHash('sha256').update(b).digest('hex');
export const sensitive = s =>
  /(?:\bsk-[\w-]{12,}|BEGIN [A-Z ]*PRIVATE KEY|(?:password|令牌|口令|密码|密钥|验证码|token|api[_-]?key|secret|bearer)\s*(?:[=:：为是]|\s+[a-z\d]{7,})|(?:^|[^\w/])\d{4}([ -]?\d{4}){3}(?!\d))/iu.test(
    s,
  );
