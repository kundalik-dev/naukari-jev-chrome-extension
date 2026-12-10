// ---------------------------------------------------------------------------
// A tiny LIFO work queue with a concurrency cap.
//
// LIFO, not FIFO, is the deliberate choice: you scroll faster than you read,
// so the card that just entered the viewport matters more than one queued
// twenty cards ago. Jobs you have already scrolled past get cancelled rather
// than paid for.
// ---------------------------------------------------------------------------

export interface Task<T> {
  key: string;
  run: (signal: AbortSignal) => Promise<T>;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
  controller: AbortController;
}

export class Queue {
  private readonly limit: number;
  private pending: Task<any>[] = [];
  private active = new Map<string, Task<any>>();

  constructor(limit = 4) {
    this.limit = limit;
  }

  /** Enqueue, or join an identical in-flight task rather than paying twice. */
  push<T>(key: string, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const existing = this.pending.find((t) => t.key === key);
    if (existing) return new Promise<T>((res, rej) => {
      const original = existing.resolve, originalRej = existing.reject;
      existing.resolve = (v) => { original(v); res(v as T); };
      existing.reject = (e) => { originalRej(e); rej(e); };
    });

    return new Promise<T>((resolve, reject) => {
      const controller = new AbortController();
      this.pending.push({ key, run, resolve, reject, controller } as Task<any>);
      this.drain();
    });
  }

  /** Drop a queued task. In-flight tasks are aborted too. */
  cancel(key: string): void {
    const i = this.pending.findIndex((t) => t.key === key);
    if (i > -1) {
      const [t] = this.pending.splice(i, 1);
      t?.reject(new DOMException('cancelled', 'AbortError'));
    }
    const live = this.active.get(key);
    if (live) live.controller.abort();
  }

  cancelAll(): void {
    for (const t of this.pending.splice(0)) t.reject(new DOMException('cancelled', 'AbortError'));
    for (const t of this.active.values()) t.controller.abort();
  }

  get size(): number {
    return this.pending.length + this.active.size;
  }

  private drain(): void {
    while (this.active.size < this.limit && this.pending.length) {
      const task = this.pending.pop(); // LIFO: newest-visible first
      if (!task) break;
      this.active.set(task.key, task);
      task.run(task.controller.signal)
        .then(task.resolve, task.reject)
        .finally(() => {
          this.active.delete(task.key);
          this.drain();
        });
    }
  }
}

/** Sleep that rejects promptly if the caller aborts. */
export function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('aborted', 'AbortError'));
    const id = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(id);
      reject(new DOMException('aborted', 'AbortError'));
    }, { once: true });
  });
}

/**
 * Retry with exponential backoff plus jitter. Jitter matters: without it, a
 * screenful of cards that all hit a 429 together would retry in lockstep and
 * trip the limit again.
 */
export async function withRetry<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  opts: { attempts?: number; baseMs?: number; signal: AbortSignal; retryable: (e: unknown) => boolean },
): Promise<T> {
  const attempts = opts.attempts ?? 3;
  const base = opts.baseMs ?? 600;
  let lastErr: unknown;

  for (let i = 0; i < attempts; i++) {
    try {
      return await fn(opts.signal);
    } catch (e) {
      lastErr = e;
      if (e instanceof DOMException && e.name === 'AbortError') throw e;
      if (!opts.retryable(e) || i === attempts - 1) throw e;
      const wait = base * 2 ** i + Math.random() * base;
      await delay(wait, opts.signal);
    }
  }
  throw lastErr;
}
