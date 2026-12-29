import { ensure, InputError } from './spec.mjs';

export function address(value) {
  let url;
  const invalid = '请使用带有公开域名的完整 HTTPS 网址，不含账号、端口或控制字符';
  ensure(
    /^https:\/\/[^/\s@\\:?#]+(?:[/?#]|$)/i.test(value) &&
      !/[\s\\"<>\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]|%(?:0a|0d|00)/i.test(value),
    invalid,
  );
  try {
    url = new URL(value);
  } catch {
    throw new InputError(invalid);
  }
  ensure(
    url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(url.hostname) &&
      !/\.(?:localhost|local|internal|lan|home|corp)$/i.test(url.hostname) &&
      url.href.length <= 2048,
    invalid,
  );
  return url.href;
}

export function quiet(settings, now) {
  const { quietStart: from, quietEnd: to } = settings;
  if (!from || !to) return false;
  const local = new Date(now);
  const time = [local.getHours(), local.getMinutes()].map(n => String(n).padStart(2, '0')).join(':');
  return from < to ? time >= from && time < to : time >= from || time < to;
}
