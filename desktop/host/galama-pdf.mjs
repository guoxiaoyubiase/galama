// Short-lived local parser. No DOM, URL, link following, scripts, file paths,
// OCR or form values. Return a complete text preview or a fixed error code.
import { parentPort, workerData } from 'node:worker_threads';
import { getDocument } from 'unpdf/pdfjs';

async function extract(data) {
  const task = getDocument({
    data,
    verbosity: 0,
    useWorkerFetch: false,
    useWasm: false,
    disableFontFace: true,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    enableXfa: false,
    stopAtErrors: true,
    maxImageSize: 0,
  });
  try {
    const doc = await task.promise;
    if (doc.numPages > 50) return { error: 'limit' };
    const pages = [];
    let chars = 0,
      found = false;
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const stream = page.streamTextContent().getReader();
      let text = '';
      for (;;) {
        const { done, value } = await stream.read();
        if (done) break;
        for (const item of value.items) {
          if (typeof item.str !== 'string') continue;
          text += item.str + (item.hasEOL ? '\n' : '');
          if (text.length + chars > 42000) return { error: 'limit' };
        }
      }
      page.cleanup();
      text = text.trim();
      if (text) found = true;
      const part = '第 ' + i + ' 页\n' + (text || '[未提取到文字]');
      chars += part.length + (i > 1 ? 2 : 0);
      pages.push(part);
    }
    if (!found) return { error: 'empty' };
    return chars <= 42000 ? { content: pages.join('\n\n') } : { error: 'limit' };
  } finally {
    await task.destroy();
  }
}

try {
  parentPort.postMessage(await extract(workerData));
} catch (e) {
  parentPort.postMessage({ error: e?.name === 'PasswordException' ? 'locked' : 'invalid' });
}
