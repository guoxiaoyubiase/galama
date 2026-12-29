// One frame in flight per visible viewer. The canvas is also the fallback
// for Windows builds where the media pipeline cannot play a local track.
import { $, element, icon, span, svg } from './dom.js';
import { act } from './bridge.js';

export function createViewer(jobAction, toolbar) {
  const box = $('screen'),
    shell = $('shell');
  const title = span(''),
    caption = span('', 'ell videoNote');
  const video = element('video'),
    canvas = element('canvas'),
    text = span('正在连接画面…');
  const pointer = element('span', 'videoPointer', svg('cursor'));
  const picture = element('div', 'picture', canvas, video, pointer);
  const deskTools = toolbar?.(picture);
  const stage = element('div', 'stage', text, picture);
  video.muted = true;
  video.autoplay = true;
  video.playsInline = true;
  video.disablePictureInPicture = true;
  video.setAttribute('aria-label', '本机操作实时画面');
  picture.hidden = pointer.hidden = canvas.hidden = video.hidden = true;
  let active,
    job,
    timer,
    action,
    stream,
    since = 0,
    unchanged = 0,
    version = 0,
    folded = false,
    large = false;
  const zoom = icon('maximize', '放大画面', () => {
    large = !large;
    layout();
  });
  const fold = icon('down', '收起画面', () => {
    folded = !folded;
    large = false;
    layout();
    restart();
  });
  const stop = icon('stop', '停止阅读', () => jobAction(job, 'stop'));
  const head = element('div', 'videoHead', title, caption, element('small', '', '仅本机'), stop, zoom, fold);
  box.append(head, ...(deskTools ? [deskTools.bar] : []), stage);

  function toggle(button, name, label, on) {
    button.replaceChildren(svg(name));
    button.title = label;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-expanded', String(on));
  }
  function layout() {
    shell.classList.toggle('wideVideo', large);
    stage.hidden = zoom.hidden = folded;
    toggle(zoom, large ? 'restore' : 'maximize', large ? '还原画面' : '放大画面', large);
    toggle(fold, 'down', folded ? '展开画面' : '收起画面', !folded);
  }
  function clear(message) {
    if (stream) {
      stream.getTracks().forEach(track => track.stop());
      stream = video.srcObject = null;
    }
    since = 0;
    unchanged = 0;
    if (canvas.width) canvas.width = 0;
    text.hidden = false;
    if (text.textContent !== message) text.textContent = message;
    picture.hidden = pointer.hidden = video.hidden = canvas.hidden = true;
    box.classList.remove('streaming');
  }
  // Coordinates belong to this frame, never to the desktop. Anchoring the
  // pointer to the fitted picture keeps the tip aligned through letterboxing.
  function position(point) {
    pointer.hidden = !(
      Array.isArray(point) &&
      point.length === 2 &&
      point.every(n => Number.isFinite(n) && n >= 0 && n <= 1)
    );
    if (pointer.hidden) return;
    const [x, y] = point;
    pointer.style.left = x * 100 + '%';
    pointer.style.top = y * 100 + '%';
    pointer.style.transform = 'scale(' + (x > 0.94 ? -1 : 1) + ',' + (y > 0.93 ? -1 : 1) + ')';
  }
  function draw(image, point) {
    if (canvas.width !== image.width || canvas.height !== image.height) {
      canvas.width = image.width;
      canvas.height = image.height;
      picture.style.setProperty('--ratio', image.width / image.height);
      picture.style.setProperty('--natural', image.width + 'px');
    }
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.drawImage(image, 0, 0);
    position(point);
    picture.hidden = false;
    text.hidden = true;
    if (!since) {
      canvas.hidden = false;
      if (canvas.captureStream) {
        try {
          const local = (stream = canvas.captureStream(0));
          video.srcObject = local;
          video
            .play()
            .then(() => {
              if (local !== stream) return;
              video.hidden = false;
              canvas.hidden = true;
            })
            .catch(() => {});
        } catch {
          /* The same decoded frame remains visible on the canvas. */
        }
      }
    }
    stream?.getVideoTracks()[0]?.requestFrame?.();
    box.classList.add('streaming');
    box.dataset.frames = String(Number(box.dataset.frames) + 1);
  }

  async function tick(key) {
    const start = performance.now();
    const usable = () => key === version && active && !folded && !document.hidden;
    if (!usable()) return;
    timer = undefined;
    let period = 100;
    // A missing reply must not leave the old picture labelled live. Do not
    // start another request until this one has actually settled.
    const stale = setTimeout(() => {
      if (usable()) clear('未收到新画面，正在等待恢复…');
    }, 2300);
    try {
      const result = await act('frame', { ...active, since });
      if (!usable()) return;
      if (performance.now() - start > 2300) {
        clear('未收到新画面，正在等待恢复…');
      } else if (result.bytes) {
        const image = await createImageBitmap(new Blob([result.bytes], { type: 'image/jpeg' }));
        try {
          if (!usable()) return;
          draw(image, result.pointer);
          since = result.sequence;
          unchanged = 0;
        } finally {
          image.close();
        }
      } else if (result.same) {
        unchanged++;
      } else {
        period = result.waiting ? 120 : 500;
        clear(
          result.unavailable
            ? '暂时无法读取画面，请检查目标窗口或网页。'
            : result.waiting
              ? '正在等待页面绘制…'
              : '等待画面…',
        );
      }
      // PrintWindow must repaint even a static document to inspect it.
      // Back off only for a visible native frame, never during an action.
      if (since && action && !action.executing && (action.paused || unchanged >= 5)) period = 500;
    } catch {
      if (!usable()) return;
      clear('画面已中断，正在重连…');
      period = 700;
    } finally {
      clearTimeout(stale);
    }
    if (usable()) timer = setTimeout(() => tick(key), Math.max(16, period - (performance.now() - start)));
  }
  function restart() {
    clearTimeout(timer);
    clear('正在连接画面…');
    tick(++version);
  }
  document.addEventListener('visibilitychange', restart);
  window.addEventListener('pagehide', () => {
    active = null;
    restart();
  });
  return ({ preview, control, jobs, desk }) => {
    if (deskTools) {
      // During a takeover use the existing header. Toggling pause must
      // never zoom the stream or change the mapping of a pointer.
      const inside = preview?.target === 'browser' && !!control?.manual;
      const row = inside ? head : box;
      if (deskTools.bar.parentNode !== row) row.insertBefore(deskTools.bar, inside ? caption : stage);
      deskTools.render(preview, desk, control);
    }
    job = preview && jobs.find(j => j.id === preview.id);
    const previous = action;
    action = preview && ['window', 'desktop', 'notepad'].includes(preview.target) ? control : undefined;
    if (preview?.token !== active?.token) {
      const sameGroup = active && active.id === preview?.id && active.target === preview.target;
      active = preview;
      if (!sameGroup) folded = large = false;
      box.hidden = !active;
      box.dataset.frames = '0';
      layout();
      restart();
    } else if (
      action &&
      (previous?.executing !== action.executing ||
        previous?.count !== action.count ||
        previous?.revision !== action.revision)
    ) {
      // An action or resume can arrive halfway through a slow polling interval.
      unchanged = 0;
      if (timer && !folded && !document.hidden) {
        clearTimeout(timer);
        tick(version);
      }
    }
    if (!active) return;
    const read = active.target === 'read';
    title.textContent =
      active.target === 'retained'
        ? desk?.local
          ? '本机网页'
          : '当前网页'
        : read
          ? '网页阅读'
          : active.target === 'embedded'
            ? 'ZCode 内置浏览器'
            : active.target === 'browser'
              ? '浏览器实况'
              : active.target === 'desktop'
                ? '整屏实况'
                : '窗口实况';
    caption.textContent =
      active.target === 'retained' ? desk?.title || '' : control?.lastAction || job?.note || '';
    caption.title = caption.textContent;
    stop.hidden = !read || !job;
  };
}
