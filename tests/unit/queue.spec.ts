import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Queue } from '../../src/queue.ts';

const never = new AbortController().signal;

test('tasks run in order, no more at once than the limit', async () => {
  const queue = new Queue(2);
  const started: number[] = [];
  let running = 0;
  let most = 0;
  await Promise.all(
    [0, 1, 2, 3, 4].map((n) =>
      queue.run(never, async () => {
        started.push(n);
        most = Math.max(most, ++running);
        await new Promise((resolve) => setImmediate(resolve));
        running--;
      }),
    ),
  );
  assert.deepEqual(started, [0, 1, 2, 3, 4]);
  assert.equal(most, 2);
});

test('a task that fails frees its slot', async () => {
  const queue = new Queue(1);
  await assert.rejects(queue.run(never, () => Promise.reject(new Error('no'))));
  assert.equal(await queue.run(never, async () => 'ran'), 'ran');
});

test('a waiting task that is aborted never starts and takes no slot', async () => {
  const queue = new Queue(1);
  const first = Promise.withResolvers<void>();
  const abort = new AbortController();
  const running = queue.run(never, () => first.promise);
  let isStarted = false;
  const waiting = queue.run(abort.signal, async () => {
    isStarted = true;
  });
  const last = queue.run(never, async () => 'ran');
  abort.abort(new Error('gone'));
  await assert.rejects(waiting, /gone/);
  first.resolve();
  await running;
  assert.equal(await last, 'ran');
  assert.equal(isStarted, false);
});

test('a task whose signal has already aborted never starts', async () => {
  const queue = new Queue(1);
  await assert.rejects(
    queue.run(AbortSignal.abort(new Error('gone')), async () => 'ran'),
    /gone/,
  );
});
