// Local-only pixel channel. Only the active, approved surface can deliver
// frames. Snapshots carry a short-lived reference, never the pixels.
import { randomUUID } from 'node:crypto';

export class Previews {
  #views = new Map();
  open(job, signal, frame) {
    if (
      typeof frame !== 'function' ||
      !job.payload.approved ||
      signal.aborted ||
      !['computer', 'browse'].includes(job.kind)
    )
      return;
    const { space, id, kind, payload } = job;
    const ref = { space, id, token: randomUUID(), target: kind === 'browse' ? 'read' : payload.target };
    const item = { ref, frame, signal };
    this.#views.set(ref.token, item);
    return () => {
      this.#views.delete(ref.token);
    };
  }

  current(space, control) {
    // An active controller, even while selecting, takes priority over readers.
    for (const { ref, signal } of this.#views.values()) {
      if (ref.space === space && !signal.aborted && (control ? control.id === ref.id : ref.target === 'read'))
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
    if (item.pending) return { waiting: true };
    item.pending = true;
    try {
      const frame = await item.frame(Number.isSafeInteger(input.since) ? input.since : 0);
      return valid() ? frame : { hidden: true };
    } catch {
      return valid() ? { unavailable: true } : { hidden: true };
    } finally {
      item.pending = false;
    }
  }
}
