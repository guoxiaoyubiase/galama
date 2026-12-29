// Only ZCode's authorized, bound owner can address a pair. Never forward a
// provider context, account address, bot object or attachment over the port.
import { digest, sensitive } from '../shared/content.mjs';
const providers = new Set(['weixin', 'feishu', 'lark', 'telegram']);
export function ownerMessage(message, owner, group) {
  const a = message.actor;
  if (
    !a ||
    group ||
    a.chatType !== 'private' ||
    message.senderType === 'app' ||
    a.threadId ||
    message.botId !== a.botId ||
    !a.botId ||
    !a.providerUserId ||
    owner !== a.providerUserId ||
    !providers.has(a.provider) ||
    typeof message.text !== 'string'
  )
    return;
  const match = /^\s*小狐娘(?:\s+|[，,:：]\s*|$)([\s\S]*)$/u.exec(message.text);
  if (!match) return;
  if (
    message.attachments?.length ||
    message.elicitationResponse ||
    message.groupCard ||
    message.contentParts?.some(part => part.type !== 'text' && part.kind !== 'text')
  )
    return { error: '请单独发送文字，附件和审批请在本机处理。' };
  const goal = match[1].trim();
  if (!a.providerMessageId || !goal || goal.length > 3000 || sensitive(goal))
    return { error: '请发送有消息编号的普通文字，最多 3000 字，不要包含凭证。' };
  const peer = digest(JSON.stringify([a.provider, a.botId, a.providerUserId, a.chatId || '']));
  return {
    provider: a.provider,
    peer,
    event: digest(JSON.stringify([peer, a.providerMessageId])),
    goal,
    at: message.receivedAt,
  };
}

// A reply goes through the caller's native bot service only. Never queue
// provider retries: losing this window or revoking consent ends the route.
export async function returnSummaries(host, ticket, post) {
  try {
    for (let i = 0; i < 3 && ticket; i++) {
      const update = await host.call('nextReply', ticket, AbortSignal.timeout(121 * 60000));
      if (
        !update?.text ||
        typeof update.text !== 'string' ||
        update.text.length > 1900 ||
        sensitive(update.text)
      )
        return;
      const allowed = () => host.call('canReply', ticket, AbortSignal.timeout(3000));
      if (!(await allowed())) return;
      if (!(await post(update.text, allowed)) || update.done) return;
      ticket = update.ticket;
    }
  } catch {
    /* Expired grants and closed ports leave the result on the desktop. */
  }
}
