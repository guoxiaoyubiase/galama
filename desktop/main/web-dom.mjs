// In the isolated browser world this closure receives only an integer
// from the last view and a base64-encoded user literal. No page scripts.
export function inspect(index, encoded, manual = false) {
  const term = new TextDecoder().decode(Uint8Array.from(atob(encoded), c => c.charCodeAt(0)));
  const clean = s => (s || '').replace(/\s+/gu, ' ').trim();
  const visible = el => el?.getClientRects().length && getComputedStyle(el).visibility === 'visible';
  const target = a => {
    try {
      const url = new URL(a.href);
      if (
        url.origin !== location.origin ||
        url.pathname !== location.pathname ||
        url.search !== location.search ||
        !url.hash
      )
        return null;
      return document.getElementById(decodeURIComponent(url.hash.slice(1)));
    } catch {
      return null;
    }
  };
  const unsafe = () =>
    !!document.querySelector(
      'input[type=password],input[autocomplete^="cc-"],input[autocomplete="one-time-code"]',
    );
  if (unsafe()) return null;
  // Report the position in the visible viewport without selecting text,
  // changing focus or painting into the page. Leave visible targets in place.
  const point = target => {
    const ancestor = target.commonAncestorContainer;
    const owner = ancestor
      ? ancestor.nodeType === Node.TEXT_NODE
        ? ancestor.parentElement
        : ancestor
      : target;
    for (const r of target.getClientRects()) {
      const x = Math.max(0, r.left),
        y = Math.max(0, r.top);
      const w = Math.min(innerWidth, r.right) - x,
        h = Math.min(innerHeight, r.bottom) - y;
      if (w <= 0 || h <= 0) continue;
      const px = x + Math.min(w * 0.65, 180),
        py = y + Math.min(h * 0.8, 22);
      // A rect can be inside the viewport yet hidden in a nested scroller.
      if (owner.contains(document.elementFromPoint(px, py))) return [px / innerWidth, py / innerHeight];
    }
    return null;
  };
  const reveal = el => {
    if (!point(el)) el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  };
  // A visible paragraph can contain lines clipped by its own scroll panel.
  // Move only the ancestors that actually clip the matched text, inside out.
  const revealText = range => {
    const delta = (start, end, size) => (start < 0 ? start : end > size ? end - size : 0);
    const scrolls = value => value === 'auto' || value === 'scroll';
    const parent = range.startContainer.parentElement;
    for (let el = parent; el && el !== document.scrollingElement; el = el.parentElement) {
      if (el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth) continue;
      const style = getComputedStyle(el);
      if (!scrolls(style.overflowY) && !scrolls(style.overflowX)) continue;
      const box = el.getBoundingClientRect();
      const r = range.getClientRects()[0];
      const x = box.left + el.clientLeft,
        y = box.top + el.clientTop;
      el.scrollBy({
        top: scrolls(style.overflowY) ? delta(r.top - y, r.bottom - y, el.clientHeight) : 0,
        left: scrolls(style.overflowX) ? delta(r.left - x, r.right - x, el.clientWidth) : 0,
        behavior: 'instant',
      });
    }
    const r = range.getClientRects()[0];
    scrollBy({
      top: delta(r.top, r.bottom, innerHeight),
      left: delta(r.left, r.right, innerWidth),
      behavior: 'instant',
    });
  };
  const searchField = el => {
    const form = el.form;
    if (
      !form ||
      !visible(el) ||
      el.disabled ||
      el.readOnly ||
      el.matches(':disabled') ||
      !['search', 'text'].includes(el.type) ||
      form.method.toLowerCase() !== 'get' ||
      (form.target && form.target !== '_self') ||
      !['q', 'query', 'search', 'keyword', 's'].includes(el.name) ||
      (el.type !== 'search' &&
        !/search|搜索/i.test(
          [el.placeholder, el.getAttribute('aria-label'), form.getAttribute('role')].join(' '),
        ))
    )
      return;
    if (
      [...form.elements].some(
        other =>
          other !== el &&
          other.localName !== 'fieldset' &&
          !['submit', 'button', 'reset'].includes(other.type),
      )
    )
      return;
    return { kind: 'siteSearch', label: '站内搜索', el, name: el.name, href: form.action };
  };
  let focus, pointer;
  const body = document.querySelector('main,[role=main],article,.document') || document.body;
  if (!body) return null;
  if (index === -3) {
    const root = document.scrollingElement;
    if (!root) return null;
    const start = root.scrollTop;
    const last = Math.max(0, root.scrollHeight - root.clientHeight);
    const distance = Math.max(1, Math.round(innerHeight * 0.83));
    const y = { 页首: 0, 页底: last, 下一屏: start + distance, 上一屏: start - distance }[term];
    if (!Number.isFinite(y)) return null;
    const next = Math.min(last, Math.max(y, 0));
    scrollTo({ top: next, behavior: 'instant' });
    if (Math.abs(root.scrollTop - next) > 2) return null;
    pointer = [0.78, 0.65];
    const line = document.elementFromPoint(innerWidth * 0.46, innerHeight * 0.48);
    if (line && body.contains(line)) focus = line;
  } else if (index === -2) {
    if (!term) return null;
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    const wanted = clean(term).toLowerCase();
    let previous = '',
      parts = [],
      block,
      total = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if ((total += node.length) > 500000) break;
      const container = node.parentElement.closest(
        'p,li,dd,dt,td,th,pre,h1,h2,h3,h4,h5,h6,div,section,article',
      );
      if (container !== block) {
        previous = '';
        parts = [];
        block = container;
      }
      if (
        !visible(node.parentElement) ||
        node.parentElement.closest(
          'input,textarea,button,select,script,style,template,noscript,[hidden],[contenteditable=true]',
        )
      ) {
        previous = '';
        parts = [];
        continue;
      }
      const joined = previous + node.data;
      const pos = joined.toLowerCase().indexOf(wanted);
      const start = pos - previous.length;
      const from = start >= 0 ? { node, offset: start } : parts[pos];
      // Preserve DOM offsets for a match spanning inline emphasis or code.
      const tail = Math.max(0, wanted.length - 1);
      previous = tail ? joined.slice(-tail) : '';
      for (let i = Math.max(0, node.length - tail); i < node.length; i++) parts.push({ node, offset: i });
      parts = tail ? parts.slice(-tail) : [];
      if (pos < 0 || !from || start + wanted.length > node.length) continue;
      const range = document.createRange();
      range.setStart(from.node, from.offset);
      range.setEnd(node, start + wanted.length);
      if (!range.getClientRects().length) continue;
      if (!point(range)) revealText(range);
      pointer = point(range);
      if (!pointer || clean(range.toString()).toLowerCase() !== wanted) continue;
      focus =
        range.commonAncestorContainer.nodeType === Node.TEXT_NODE
          ? node.parentElement
          : range.commonAncestorContainer;
      break;
    }
    if (!focus) return { missing: true };
  } else if (index >= 0) {
    const old = globalThis.galamaNodes?.[index];
    globalThis.galamaNodes = undefined;
    if (old?.kind === 'siteSearch') {
      const fresh = searchField(old.el);
      if (!term || !old.el.isConnected || fresh?.href !== old.href || fresh?.name !== old.name) return null;
      reveal(old.el);
      old.el.value = term;
      return { matched: old.el.value === term && old.el.checkValidity(), pointer: point(old.el) };
    }
    if (
      !old ||
      !old.el.isConnected ||
      !visible(old.el) ||
      clean(old.el.innerText) !== old.label ||
      old.el.href !== old.href
    )
      return null;
    if (old.kind === 'follow') {
      reveal(old.el);
      return { matched: old.el.isConnected && old.el.href === old.href, pointer: point(old.el) };
    }
    if (old.kind === 'expand') {
      const box = old.el.parentElement;
      if (box?.localName !== 'details' || box.open) return null;
      box.open = true;
      if (!box.open || !visible(box)) return null;
      focus = box;
    } else if (old.kind === 'section') {
      focus = target(old.el);
      if (!visible(focus)) return null;
    } else return null;
    const anchor = old.kind === 'expand' ? old.el : focus;
    reveal(anchor);
    pointer = point(anchor);
    if (!pointer) return null;
  }
  if (manual) return { pointer };
  const nodes = [];
  for (const el of document.querySelectorAll('form input')) {
    const item = searchField(el);
    if (item) nodes.push(item);
    if (nodes.length === 8) break;
  }
  for (const el of document.querySelectorAll('a[href],details:not([open]) > summary:first-of-type')) {
    if (!visible(el) || el.closest('form,[contenteditable=true]') || el.hasAttribute('download')) continue;
    const label = clean(el.innerText);
    if (!label || label.length > 130 || (el.href || '').length > 2048) continue;
    const kind = el.localName === 'summary' ? 'expand' : target(el) ? 'section' : 'follow';
    nodes.push({ el, label, kind, href: el.href });
    if (nodes.length >= 550) break;
  }
  globalThis.galamaNodes = nodes;
  const focused = focus && clean((focus.innerText?.length > 80 ? focus : focus.parentElement)?.innerText);
  const scroll = document.scrollingElement;
  const viewport = scroll
    ? {
        top: Math.round(scroll.scrollTop),
        bottom: Math.round(Math.max(0, scroll.scrollHeight - scroll.clientHeight)),
      }
    : undefined;
  return {
    pointer,
    viewport,
    title: clean(document.title).slice(0, 160),
    body: body.innerText.slice(0, 160000),
    focused: focused?.slice(0, 3500),
    controls: nodes.map(({ label, kind, href, name }, key) => ({ key, label, kind, href, name })),
  };
}

// A manual click in a retained preview selects a quotation, never an
// executable selector or a coordinate for another page. No input values.
export function quoteAt(x, y, x2, y2) {
  // Rectangles only exist while the user explicitly drags in quotation
  // mode. Include visible text lines, never input values or hidden nodes.
  if (x2 !== undefined) {
    const left = Math.min(x, x2) * innerWidth,
      right = Math.max(x, x2) * innerWidth;
    const top = Math.min(y, y2) * innerHeight,
      bottom = Math.max(y, y2) * innerHeight;
    if (
      document.querySelector(
        'input[type=password],input[autocomplete^="cc-"],input[autocomplete="one-time-code"]',
      )
    )
      return;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let words = '',
      examined = 0;
    for (let n = walker.nextNode(); n && ++examined <= 20000 && words.length < 320; n = walker.nextNode()) {
      const el = n.parentElement;
      if (
        !n.data.trim() ||
        !el ||
        el.closest(
          'input,textarea,select,form,[contenteditable],iframe,video,audio,script,style,template,[hidden],[aria-hidden=true]',
        )
      )
        continue;
      const r = el.getBoundingClientRect();
      if (r.right <= left || r.bottom <= top || r.left >= right || r.top >= bottom) continue;
      const style = getComputedStyle(el);
      if (style.visibility !== 'visible' || style.opacity === '0') continue;
      range.selectNodeContents(n);
      for (const rect of range.getClientRects()) {
        const px = Math.max(left, rect.left),
          end = Math.min(right, rect.right);
        const py = (rect.top + rect.bottom) / 2;
        if (
          px >= end ||
          py < top ||
          py >= bottom ||
          !el.contains(document.elementFromPoint((px + end) / 2, py))
        )
          continue;
        const first = document.caretRangeFromPoint(px + 0.25, py),
          last = document.caretRangeFromPoint(end - 0.25, py);
        if (first?.startContainer !== n || last?.startContainer !== n) continue;
        const a = first.startOffset,
          b = last.startOffset;
        const text = n.data.slice(Math.min(a, b), Math.max(a, b)).trim();
        if (text) words += (words ? ' ' : '') + text;
      }
    }
    return words.replace(/\s+/gu, ' ').trim().slice(0, 320) || undefined;
  }
  const element = document.elementFromPoint(Math.floor(x * innerWidth), Math.floor(y * innerHeight));
  if (
    !element ||
    element.closest('input,textarea,select,form,[contenteditable],iframe,video,audio,[aria-hidden=true]') ||
    document.querySelector(
      'input[type=password],input[autocomplete^="cc-"],input[autocomplete="one-time-code"]',
    )
  )
    return;
  const block =
    element.closest('a,p,li,h1,h2,h3,h4,h5,h6,summary,th,td,code,button,figcaption,blockquote') || element;
  if (block.matches('html,body') || block.querySelector('form,input,textarea,select,[contenteditable]'))
    return;
  const words = block.innerText?.replace(/\s+/gu, ' ').trim();
  if (!words || words.length > 2500) return;
  return words.slice(0, 320);
}
