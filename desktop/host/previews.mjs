// Local-only pixel channel. Only the active, approved surface can deliver
// frames. Snapshots carry a short-lived reference, never the pixels.
import { randomUUID } from 'node:crypto';

function discard(item) {
  clearTimeout(item.idle);
  item.last = undefined;
}

// Ask the source about its latest frame, not an individual viewer's copy.
// A slower window can catch up without forcing a new sequence for everyone.
async function capture(item) {
  const last = item.last;
  discard(item);
  const next = await item.frame(last?.sequence ?? 0);
  return next.same && last ? last : next;
}

export class Previews {
  #views = new Map();
  open(job, signal, frame) {
    const native =
      job.kind === 'session' && job.payload.browser && job.payload.command && job.state === 'scheduled';
    if (
      typeof frame !== 'function' ||
      !job.payload.approved ||
      signal.aborted ||
      (!native && !['computer', 'browse'].includes(job.kind))
    )
      return;
    const { space, id, kind, payload } = job;
    const ref = {
      space,
      id,
      token: randomUUID(),
      target: native ? 'embedded' : kind === 'browse' ? 'read' : payload.target,
    };
    const item = { ref, frame, signal };
    this.#views.set(ref.token, item);
    return () => {
      discard(item);
      this.#views.delete(ref.token);
    };
  }

  current(space, control) {
    // An active controller, even while selecting, takes priority over readers.
    for (const { ref, signal } of this.#views.values()) {
      if (
        ref.space === space &&
        !signal.aborted &&
        (control ? control.id === ref.id : ref.target === 'read' || ref.target === 'embedded')
      )
        return ref;
    }
  }

  async pull(input, current) {
    const item = this.#views.get(input.token);
    const valid = () =>
      item &&
      item.ref.id === input.id &&
      item.ref.space === input.space &&
      !item.signal.aborted &&
      this.#views.get(input.token) === item &&
      current() === item.ref;
    if (!valid()) return { hidden: true };
    const since = Number.isSafeInteger(input.since) && input.since > 0 ? input.since : 0;
    const pending = (item.pending ??= capture(item));
    try {
      const frame = await pending;
      if (!valid()) return { hidden: true };
      if (frame.bytes && item.pending === pending) {
        item.last = frame;
        item.idle = setTimeout(() => discard(item), 1200);
      }
      return frame.bytes && frame.sequence === since ? { same: true } : frame;
    } catch {
      return valid() ? { unavailable: true } : { hidden: true };
    } finally {
      if (item.pending === pending) item.pending = undefined;
    }
  }
}
