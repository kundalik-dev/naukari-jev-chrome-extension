import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Queue, delay, withRetry } from '../src/background/queue.ts';

const tick = () => new Promise((r) => setImmediate(r));

function deferred<T>() {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('respects the concurrency limit', async () => {
  const q = new Queue(2);
  let live = 0, peak = 0;
  const gates = [0, 1, 2, 3, 4].map(() => deferred<string>());

  const runs = gates.map((g, i) =>
    q.push(`k${i}`, async () => {
      live++; peak = Math.max(peak, live);
      try { return await g.promise; } finally { live--; }
    }));

  await tick();
  assert.equal(peak, 2, 'only two tasks should ever be in flight');

  for (const g of gates) g.resolve('done');
  await Promise.all(runs);
  assert.equal(peak, 2);
});

test('runs newest-queued first (LIFO)', async () => {
  // You scroll faster than you read: the card that just appeared matters more
  // than one queued twenty cards ago.
  const q = new Queue(1);
  const order: string[] = [];
  const block = deferred<void>();

  const first = q.push('blocker', async () => { await block.promise; order.push('blocker'); });
  await tick();

  const a = q.push('a', async () => { order.push('a'); });
  const b = q.push('b', async () => { order.push('b'); });
  const c = q.push('c', async () => { order.push('c'); });

  block.resolve();
  await Promise.all([first, a, b, c]);
  assert.deepEqual(order, ['blocker', 'c', 'b', 'a']);
});

test('a duplicate key joins the queued task instead of paying twice', async () => {
  const q = new Queue(1);
  let calls = 0;
  const block = deferred<void>();
  const blocker = q.push('blocker', async () => { await block.promise; });
  await tick();

  const p1 = q.push('same', async () => { calls++; return 'v'; });
  const p2 = q.push('same', async () => { calls++; return 'v'; });

  block.resolve();
  const [r1, r2] = await Promise.all([p1, p2]);
  await blocker;

  assert.equal(calls, 1, 'the work must run once');
  assert.equal(r1, 'v');
  assert.equal(r2, 'v', 'both callers get the same result');
});

test('a duplicate key propagates rejection to every joined caller', async () => {
  const q = new Queue(1);
  const block = deferred<void>();
  const blocker = q.push('blocker', async () => { await block.promise; });
  await tick();

  const p1 = q.push('same', async () => { throw new Error('boom'); });
  const p2 = q.push('same', async () => { throw new Error('boom'); });
  block.resolve();

  await assert.rejects(p1, /boom/);
  await assert.rejects(p2, /boom/);
  await blocker;
});

test('cancel drops a queued task without running it', async () => {
  const q = new Queue(1);
  let ran = false;
  const block = deferred<void>();
  const blocker = q.push('blocker', async () => { await block.promise; });
  await tick();

  const pending = q.push('later', async () => { ran = true; });
  q.cancel('later');

  await assert.rejects(pending, (e: unknown) => e instanceof DOMException && e.name === 'AbortError');
  block.resolve();
  await blocker;
  assert.equal(ran, false, 'a cancelled task must never run, so it is never billed');
});

test('cancel aborts a task already in flight', async () => {
  const q = new Queue(1);
  let sawAbort = false;
  const p = q.push('live', (signal) =>
    new Promise<void>((_res, rej) => {
      signal.addEventListener('abort', () => { sawAbort = true; rej(new DOMException('x', 'AbortError')); });
    }));

  await tick();
  q.cancel('live');
  await assert.rejects(p);
  assert.equal(sawAbort, true);
});

test('size counts queued and in-flight work', async () => {
  const q = new Queue(1);
  const block = deferred<void>();
  const a = q.push('a', async () => { await block.promise; });
  await tick();
  const b = q.push('b', async () => {});
  assert.equal(q.size, 2);
  block.resolve();
  await Promise.all([a, b]);
  assert.equal(q.size, 0);
});

test('cancelAll clears everything', async () => {
  const q = new Queue(1);
  const block = deferred<void>();
  const a = q.push('a', (s) => new Promise<void>((_r, rej) =>
    s.addEventListener('abort', () => rej(new DOMException('x', 'AbortError')))));
  await tick();
  const b = q.push('b', async () => {});
  q.cancelAll();
  await assert.rejects(a);
  await assert.rejects(b);
  block.resolve();
});

// --- backoff --------------------------------------------------------------

test('withRetry retries a retryable failure and then succeeds', async () => {
  let n = 0;
  const out = await withRetry(
    async () => { if (++n < 3) throw new Error('429'); return 'ok'; },
    { signal: new AbortController().signal, retryable: () => true, attempts: 4, baseMs: 1 },
  );
  assert.equal(out, 'ok');
  assert.equal(n, 3);
});

test('withRetry does not retry a non-retryable failure', async () => {
  let n = 0;
  await assert.rejects(
    withRetry(async () => { n++; throw new Error('401'); },
      { signal: new AbortController().signal, retryable: () => false, attempts: 4, baseMs: 1 }),
    /401/);
  assert.equal(n, 1, 'a bad API key must not be retried three times');
});

test('withRetry gives up after the attempt budget', async () => {
  let n = 0;
  await assert.rejects(
    withRetry(async () => { n++; throw new Error('502'); },
      { signal: new AbortController().signal, retryable: () => true, attempts: 3, baseMs: 1 }),
    /502/);
  assert.equal(n, 3);
});

test('withRetry stops immediately on abort and does not retry', async () => {
  const ac = new AbortController();
  let n = 0;
  const p = withRetry(
    async () => { n++; ac.abort(); throw new DOMException('cancelled', 'AbortError'); },
    { signal: ac.signal, retryable: () => true, attempts: 5, baseMs: 1 },
  );
  await assert.rejects(p, (e: unknown) => e instanceof DOMException && e.name === 'AbortError');
  assert.equal(n, 1);
});

test('delay rejects promptly when aborted mid-wait', async () => {
  const ac = new AbortController();
  const p = delay(5_000, ac.signal);
  ac.abort();
  await assert.rejects(p, (e: unknown) => e instanceof DOMException && e.name === 'AbortError');
});

test('delay rejects at once if the signal is already aborted', async () => {
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(delay(5_000, ac.signal));
});
