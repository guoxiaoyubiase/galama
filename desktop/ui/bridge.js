// The main view is an opaque sandbox. It has no Node API or direct access to ZCode.
export const desktopPet =
  window === window.top &&
  location.protocol === 'file:' &&
  location.hash === '#desktop-pet' &&
  location.pathname.endsWith('/out/renderer/galama/index.html');
if (window === window.top && !desktopPet) throw new Error('请在 ZCode 窗口中打开。');
const pipe = new MessageChannel(),
  pending = new Map(),
  listeners = new Map();
const on = (event, fn) => listeners.set(event, fn);
let seq = 0;
function request(name, input) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    pipe.port1.postMessage({ id, name, input });
  });
}
export const bridge = {
  market: () => pipe.port1.postMessage({ name: 'market' }),
  mini: input => pipe.port1.postMessage({ name: 'mini', input }),
  act: (action, args = {}) => request('action', { ...args, action }),
  files: (space, files) => request('files', { space, files }),
  onChange: fn => on('update', fn),
  onPick: fn => on('pick', fn),
  onPet: fn => on('pet', fn),
  onDraft: fn => on('draft', fn),
  onTheme: fn => on('theme', fn),
};
pipe.port1.onmessage = ({ data: r }) => {
  if (r.event) {
    if (r.event === 'theme') bridge.theme = r.value;
    listeners.get(r.event)?.(r.value);
    return;
  }
  const item = pending.get(r.id);
  if (!item) return;
  pending.delete(r.id);
  if (r.ok) item.resolve(r.value);
  else item.reject(new Error(r.error || '桌面通信失败。'));
};
window.parent.postMessage('galama:mount', '*', [pipe.port2]);
export const { act } = bridge;
