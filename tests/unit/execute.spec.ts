import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { execute } from '../../src/execute.ts';
import {
  contentOf,
  EMPTY_DIRECTORY,
  FAKE_CLI,
  scratchFile,
} from '../fixtures/setup.ts';

function run(mode: string, { args = [] as string[], env = {} } = {}) {
  const file = scratchFile();
  const abort = new AbortController();
  const outcome = execute({
    file: FAKE_CLI,
    args,
    env: {
      PATH: process.env.PATH ?? '',
      FAKE_MODE: mode,
      FAKE_FILE: file,
      ...env,
    },
    cwd: EMPTY_DIRECTORY,
    signal: abort.signal,
    keepBytes: 1000,
  });
  return { file, abort, outcome };
}

/** A process that ended but was not yet reaped counts as ended. */
function isRunning(pid: string): boolean {
  try {
    return !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8'));
  } catch {
    return false;
  }
}

/** A signal takes effect shortly after it is sent, not at once. */
async function hasEnded(pid: string): Promise<boolean> {
  const end = Date.now() + 2000;
  while (isRunning(pid) && Date.now() < end) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return !isRunning(pid);
}

test('arguments, directory and environment arrive as given', async () => {
  const args = ['a b', '"q" \'s\'', 'x\ny', '$(id);`id`', '*', ''];
  const { stdout, exitCode } = await run('report', { args }).outcome;
  const report = JSON.parse(stdout.text);
  assert.equal(exitCode, 0);
  assert.deepEqual(report.argv, args);
  assert.equal(report.cwd, EMPTY_DIRECTORY);
  assert.equal(report.stdin, '');
  assert.deepEqual(Object.keys(report.env).sort(), [
    'FAKE_FILE',
    'FAKE_MODE',
    'PATH',
  ]);
});

test('output past the limit is counted but not kept', async () => {
  const { stdout, stderr } = await run('print', {
    env: { FAKE_STDOUT: 'x'.repeat(5000), FAKE_STDERR: 'short' },
  }).outcome;
  assert.deepEqual(stdout, { text: 'x'.repeat(1000), totalBytes: 5000 });
  assert.deepEqual(stderr, { text: 'short', totalBytes: 5 });
});

test('a program that cannot be started rejects', async () => {
  await assert.rejects(
    execute({
      file: '/no/such/program',
      args: [],
      env: {},
      cwd: EMPTY_DIRECTORY,
      signal: new AbortController().signal,
      keepBytes: 1,
    }),
    /ENOENT/,
  );
});

describe('ending a process', () => {
  test('it gets the chance to clean up', async () => {
    const { file, abort, outcome } = run('clean-up');
    await contentOf(file);
    abort.abort();
    assert.equal((await outcome).terminated, true);
    assert.equal(await contentOf(file), 'cleaned up');
  });

  test('one that ignores SIGTERM is killed', async () => {
    const { file, abort, outcome } = run('ignore-sigterm');
    await contentOf(file);
    abort.abort();
    const { terminated, exitCode } = await outcome;
    assert.equal(terminated, true);
    assert.equal(exitCode, null);
  });

  test('its children end with it', async () => {
    const { file, abort, outcome } = run('hang-with-child');
    const child = await contentOf(file);
    assert.equal(isRunning(child), true);
    abort.abort();
    await outcome;
    assert.equal(await hasEnded(child), true);
  });

  test('a child left behind is ended and does not hold up the result', async () => {
    const { file, outcome } = run('leave-child-behind');
    const { stdout, exitCode, terminated } = await outcome;
    assert.equal(stdout.text, 'done\n');
    assert.equal(exitCode, 0);
    assert.equal(terminated, false);
    assert.equal(await hasEnded(await contentOf(file)), true);
  });
});
