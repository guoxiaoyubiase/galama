import { excerpt, options, sourceMatch } from '../shared/web-policy.mjs';
import { ensure, InputError, text } from '../shared/spec.mjs';
import { sensitive } from '../shared/content.mjs';
export async function browse(browserContext, luna, request, signal, progress, preview) {
  const pageContext = await browserContext.reader(request, signal);
  const release = preview?.(pageContext.frame);
  const { url, origin, hostname } = pageContext;
  const visited = new Set(),
    pages = [];
  let next = url;
  try {
    for (let i = 0; i < 4; i++) {
      signal.throwIfAborted();
      progress('正在阅读 ' + hostname + ' · 第 ' + (i + 1) + ' 页');
      const current = await pageContext.navigate(next);
      ensure(!visited.has(current), '页面重复跳转，已停止。');
      visited.add(current);
      const { title, body, links } = await pageContext.inspect();
      ensure(
        body.length >= 24 && !sensitive(title),
        '未读到可核对的网页正文。登录或依赖脚本的页面请在浏览器中查看。',
      );
      const source = excerpt(body, request.question);
      const choices = options(links, origin, visited, request.question);
      const page = { title, url: current };
      pages.push(page);
      signal.throwIfAborted();
      progress('已读取 ' + title, page);
      const result = await luna.readPage(
        {
          question: request.question,
          visited: pages,
          body: source,
          links:
            i === 3
              ? []
              : choices.map(({ label, url }, index) => ({ index, label, path: new URL(url).pathname })),
        },
        signal,
      );
      signal.throwIfAborted();
      if (result.action === 'follow') {
        ensure(
          i < 3 && Number.isSafeInteger(result.index) && choices[result.index],
          '没有找到可以继续阅读的同站链接。',
        );
        next = choices[result.index].url;
        continue;
      }
      const answer = text(result.answer, 4500, '网页回答');
      ensure(!sensitive(answer), '页面包含敏感内容，未显示结果。');
      if (result.action === 'blocked') return { done: false, answer, links: pages };
      ensure(
        result.action === 'answer' && sourceMatch(source, result.quote),
        '回答没有可回读的原文，未当作已完成的结果。',
      );
      return { done: true, answer, links: pages, quote: result.quote };
    }
    throw new InputError('已达到本次阅读上限。');
  } finally {
    release?.();
    await pageContext.dispose();
  }
}
