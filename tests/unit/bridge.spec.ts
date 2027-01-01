import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, test } from 'node:test';
import {
  configure,
  contentOf,
  harness,
  SECRET,
  scratchFile,
  TOKEN,
} from '../fixtures/setup.ts';

const SET = `
[[cli.tool]]
name = "set"
description = "Sets an amount"
args = ["set", { flag = "--data", json = { amount = "{amount}" } }, "--", "{id}"]
params.id = { type = "string" }
params.amount = { type = "integer", min = -50, max = -1 }
params.limit = { type = "string", flag = "--limit" }
`;
const RUN = `
[[cli.tool]]
name = "run"
description = "Runs"
args = []
`;
const READ = `${RUN}read_only = true\n`;

/** A harness whose fake CLI prints the given output. */
function printing(env: Record<string, string>, cli = '') {
  return harness(configure(RUN, { env: { FAKE_MODE: 'print', ...env }, cli }));
}

test('the CLI gets the arguments, its environment and nothing else', async () => {
  const { call } = harness(configure(SET));
  const { text, isError } = await call('fake_set', { id: 'a b', amount: -5 });
  const report = JSON.parse(text);
  assert.equal(isError, false);
  assert.deepEqual(report.argv, ['set', '--data={"amount":-5}', '--', 'a b']);
  assert.deepEqual(Object.keys(report.env).sort(), [
    'HOME',
    'PATH',
    'SERVICE_TOKEN',
    'SERVICE_URL',
  ]);
});

describe('a value cannot send the token to another host', () => {
  const evil = '--server-url=http://other-host';

  test('the fake CLI would do so if the flag got through', async () => {
    const config = configure(RUN.replace('[]', `["${evil}"]`));
    const { text } = await harness(config).call('fake_run', {});
    assert.equal(JSON.parse(text).sendsTokenTo, 'http://other-host');
  });

  test('as a bare argument it is refused, and nothing runs', async () => {
    const { call, log } = harness(configure(SET));
    const result = await call('fake_set', { id: evil, amount: -5 });
    assert.equal(result.isError, true);
    assert.match(result.text, /id must not start with "-".*Nothing was run/);
    assert.equal(log[0]?.outcome, 'rejected');
  });

  test('as an undeclared parameter it is refused', async () => {
    const { call } = harness(configure(SET));
    for (const name of ['server-url', '--server-url', 'args']) {
      const input = { id: 'a', amount: -5, [name]: 'http://other-host' };
      const result = await call('fake_set', input);
      assert.equal(result.isError, true);
      assert.match(result.text, /is not a parameter/);
    }
  });

  for (const limit of [evil, `1 ${evil}`, `1\n${evil}`, `1" ${evil}`]) {
    test(`as the value of another flag it stays there: ${JSON.stringify(limit)}`, async () => {
      const { call } = harness(configure(SET));
      const { text } = await call('fake_set', { id: 'a', amount: -5, limit });
      const report = JSON.parse(text);
      assert.equal(report.sendsTokenTo, 'http://configured-host');
      assert.equal(report.argv[2], `--limit=${limit}`);
    });
  }
});

describe('secrets are redacted', () => {
  test('from standard output, in every form', async () => {
    const { call } = printing({
      FAKE_STDOUT: `${SECRET} ${JSON.stringify({ SECRET })} ${encodeURIComponent(SECRET)} ${TOKEN}`,
    });
    const { text } = await call('fake_run', {});
    assert.equal(
      text,
      '[redacted] {"SECRET":"[redacted]"} [redacted] [redacted]',
    );
  });

  test('from errors', async () => {
    const { call } = printing({
      FAKE_STDERR: `login with ${SECRET} failed`,
      FAKE_EXIT: '3',
    });
    assert.deepEqual(await call('fake_run', {}), {
      text: 'The command exited with 3.\nlogin with [redacted] failed',
      isError: true,
    });
  });

  test('from the log', async () => {
    const { call, log } = harness(configure(SET));
    await call('fake_set', { id: SECRET, amount: -5 });
    await call('fake_set', { id: 'a', amount: -5, [SECRET]: 1 });
    assert.deepEqual(log[0]?.params, { id: '[redacted]', amount: -5 });
    assert.match(log[1]?.reason ?? '', /\[redacted\]/);
    assert.doesNotMatch(JSON.stringify(log), /secret/);
  });

  test('also where the size limit would cut one in half', async () => {
    for (let before = 0; before <= 50; before += 5) {
      const { call } = printing(
        { FAKE_STDOUT: `${'x'.repeat(before)}${SECRET}${'y'.repeat(200)}` },
        'max_output_bytes = 30',
      );
      const { text } = await call('fake_run', {});
      assert.doesNotMatch(text, /test-/, `after ${before} characters: ${text}`);
      assert.match(text, /\[Output truncated: the command wrote \d+ bytes/);
    }
  });

  test('also when earlier ones made the text shorter', async () => {
    for (let before = 0; before < SECRET.length; before += 4) {
      const { call } = printing(
        { FAKE_STDOUT: `${'x'.repeat(before)}${SECRET.repeat(10)}` },
        'max_output_bytes = 60',
      );
      const { text } = await call('fake_run', {});
      assert.doesNotMatch(text, /test-/, `after ${before} characters: ${text}`);
    }
  });
});

describe('output', () => {
  test('within the limit is complete', async () => {
    const { call } = printing(
      { FAKE_STDOUT: 'x'.repeat(30) },
      'max_output_bytes = 30',
    );
    assert.equal((await call('fake_run', {})).text, 'x'.repeat(30));
  });

  test('of a failure without an error message is shown instead', async () => {
    const { call } = printing({ FAKE_STDOUT: 'why', FAKE_EXIT: '1' });
    assert.equal(
      (await call('fake_run', {})).text,
      'The command exited with 1.\nwhy',
    );
  });

  test('is never logged', async () => {
    const { call, log } = printing({ FAKE_STDOUT: 'private balance' });
    await call('fake_run', {});
    const { duration_ms, ...entry } = log[0] ?? { duration_ms: -1 };
    assert.ok(duration_ms >= 0);
    assert.deepEqual(entry, {
      tool: 'fake_run',
      outcome: 'ok',
      params: {},
      exit_code: 0,
    });
  });
});

describe('a call that runs too long', () => {
  const hanging = (tool: string) =>
    harness(
      configure(tool, {
        env: { FAKE_MODE: 'hang', FAKE_FILE: scratchFile() },
        cli: 'timeout_seconds = 0.4',
      }),
    );

  test('says that a write may still have happened', async () => {
    const { call, log } = hanging(RUN);
    const { text, isError } = await call('fake_run', {});
    assert.equal(isError, true);
    assert.match(
      text,
      /Timed out after 0.4 s.*result is unknown.*may still take effect later/,
    );
    assert.equal(log[0]?.outcome, 'timeout');
    assert.equal(log.length, 1);
  });

  test('of a read-only tool says only that it timed out', async () => {
    const { text } = await hanging(READ).call('fake_run', {});
    assert.equal(text, 'Timed out after 0.4 s, and the command was stopped.');
  });

  test('counts the time spent waiting, and then never runs', async () => {
    const { call, log } = hanging(RUN);
    const started = performance.now();
    const results = await Promise.all(
      [1, 2, 3].map(() => call('fake_run', {})),
    );
    assert.ok(performance.now() - started < 1500);
    for (const { text } of results.slice(1)) {
      assert.match(text, /waiting for earlier calls. The command was not run/);
    }
    const waiting = log.filter(({ reason }) => reason === 'not started');
    assert.equal(waiting.length, 2);
  });
});

describe('a client that goes away', () => {
  const ARGS = RUN.replace('[]', '["{id}"]');
  const TOOL = `${ARGS}params.id = { type = "string" }\n`;

  test('keeps a waiting call from running, but not one under way', async () => {
    const file = scratchFile();
    const env = { FAKE_MODE: 'append', FAKE_FILE: file };
    const { call } = harness(configure(TOOL, { env }));
    const gone = new AbortController();
    const first = call('fake_run', { id: 'first' }, gone.signal);
    const second = call('fake_run', { id: 'second' }, gone.signal);
    await contentOf(file);
    gone.abort();
    assert.match((await second).text, /Cancelled before the command was run/);
    assert.equal((await first).isError, false);
    assert.equal(await readFile(file, 'utf8'), 'first\n');
  });
});

test('a write is run once, also when it fails', async () => {
  const { call, log } = printing({ FAKE_EXIT: '1' });
  await call('fake_run', {});
  assert.equal(log.length, 1);
});

test('stopping the bridge ends what runs and refuses what waits', async () => {
  const file = scratchFile();
  const env = { FAKE_MODE: 'hang', FAKE_FILE: file };
  const { bridge, call } = harness(configure(RUN, { env }));
  const running = call('fake_run', {});
  const waiting = call('fake_run', {});
  await contentOf(file);
  bridge.stop();
  assert.match((await running).text, /shutting down.*result is unknown/);
  assert.match((await waiting).text, /Cancelled before/);
});
