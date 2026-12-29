// Loaded by each ZCode Window Host. It owns no database, timers or credentials.
import { portChannel } from '../shared/channel.mjs';
import { projectServices } from './project-services.mjs';
import { sessionService } from './sessions.mjs';
import { ownerMessage, returnSummaries } from './direct.mjs';
import { serviceSkills } from '../shared/skills.mjs';
import { commands } from './extensions.mjs';
export { providerId } from './provider.mjs';

let services, peer;
export function register(
  projects,
  directory,
  files,
  skills,
  fallback,
  appControl,
  models,
  observer,
  extensions,
) {
  services = projectServices({ projects, directory, files });
  services.sessions = sessionService(appControl, models, projects, observer, extensions);
  const enabled = serviceSkills(skills, fallback);
  services.skills = a => (a.commands ? commands(extensions.commands, a.roots, a.name) : enabled(a));
  process.parentPort.postMessage({ type: 'galama:online' });
}
export function link(port) {
  if (!services || !port) return;
  peer?.dispose();
  peer = portChannel(port, services);
}
export async function direct(message, owner, group, post) {
  const input = ownerMessage(message, owner, group);
  if (!input) return;
  if (input.error) return input.error;
  if (!peer) return '小狐娘暂未连接，请检查电脑上的 ZCode。';
  try {
    const host = peer;
    const result = await host.call('direct', input, AbortSignal.timeout(25000));
    if (result.ticket && post) void returnSummaries(host, result.ticket, post);
    return result.text;
  } catch {
    return '小狐娘未能及时回报。请在本机核对，未自动重试。';
  }
}
