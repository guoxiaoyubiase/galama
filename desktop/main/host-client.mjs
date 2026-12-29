// One application service, shared by all ZCode Window Hosts. Its lifetime
// follows the desktop (including the tray), never the selected workspace.
import { utilityProcess, MessageChannelMain } from 'electron';
import { join } from 'node:path';
import { channel } from '../shared/channel.mjs';
import { InputError } from '../shared/spec.mjs';

function hostEnv() {
  const env = {};
  for (const k of [
    'SystemRoot',
    'SystemDrive',
    'WINDIR',
    'USERPROFILE',
    'LOCALAPPDATA',
    'APPDATA',
    'TEMP',
    'TMP',
    'PATH',
    'PATHEXT',
    'ProgramFiles',
    'ProgramFiles(x86)',
    'ProgramW6432',
    'CommonProgramFiles',
    'ProgramData',
    'HOMEDRIVE',
    'HOMEPATH',
    'USERNAME',
    'COMPUTERNAME',
    'PROCESSOR_ARCHITECTURE',
    'COMSPEC',
    'LANG',
    'TZ',
    'OPENAI_API_KEY',
  ])
    if (process.env[k]) env[k] = process.env[k];
  return env;
}
export function startHost({ base, methods, onEvent, onExit, init }) {
  const child = utilityProcess.fork(join(base, 'out', 'host', 'galama.mjs'), [], {
    serviceName: 'ZCode · Galama',
    env: hostEnv(),
    execArgv: ['--no-warnings'],
  });
  let ending = false,
    ready,
    timeout;
  const rpc = channel(data => child.postMessage(data), methods, onEvent);
  child.on('message', rpc.receive);
  const spawned = new Promise((resolve, reject) => {
    const fail = () => reject(new InputError('未能启动小狐娘运行时。'));
    timeout = setTimeout(() => {
      fail();
      child.kill();
    }, 20000);
    child.once('spawn', resolve);
    child.once('exit', () => {
      clearTimeout(timeout);
      fail();
      rpc.dispose();
      onExit(ending);
    });
  });
  ready = spawned
    .then(() => rpc.call('start', init))
    .then(value => {
      clearTimeout(timeout);
      return value;
    })
    .catch(error => {
      clearTimeout(timeout);
      child.kill();
      throw error;
    });
  return {
    ready,
    link(id, windowHost) {
      if (ending) return;
      const { port1, port2 } = new MessageChannelMain();
      try {
        child.postMessage({ type: 'galama:window', id }, [port1]);
        windowHost.postMessage({ type: 'galama:window' }, [port2]);
      } catch {
        port1.close();
        port2.close();
      }
    },
    async call(name, data, signal) {
      await ready;
      return rpc.call(name, data, signal);
    },
    async close() {
      if (ending) return;
      ending = true;
      const deadline = setTimeout(() => child.kill(), 8000);
      try {
        await rpc.call('close');
      } catch {
      } finally {
        clearTimeout(deadline);
        rpc.dispose();
        child.kill();
      }
    },
  };
}
