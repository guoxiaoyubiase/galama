// This sandbox has no workspace API. Only one verified PET document may
// connect its existing MessageChannel to the PET-specific IPC handler.
if (
  process.isMainFrame &&
  location.protocol === 'file:' &&
  location.pathname.endsWith('/out/renderer/galama/index.html') &&
  location.hash === '#desktop-pet'
) {
  const { ipcRenderer } = require('electron');
  let port;
  ipcRenderer.on('galama:pet:event', (_e, event, value) => port?.postMessage({ event, value }));
  window.addEventListener('message', e => {
    if (port || e.source !== window || e.data !== 'galama:mount' || e.ports.length !== 1) return;
    port = e.ports[0];
    port.onmessage = async ({ data }) => {
      const { id, name, input } = data;
      if (!['action', 'mini'].includes(name)) {
        if (id) port.postMessage({ id, ok: false, error: '请在小狐娘主界面添加附件。' });
        return;
      }
      try {
        const result = await ipcRenderer.invoke('galama:pet', { name, input });
        if (id) port.postMessage({ ...result, id });
      } catch {
        if (id) port.postMessage({ id, ok: false, error: '小狐娘暂时离线。' });
      }
    };
  });
}
