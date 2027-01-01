import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { loadConfig } from '../../src/config.ts';
import {
  EMPTY_DIRECTORY,
  ENV,
  FAKE_CLI,
  scratchFile,
  TOKEN,
} from '../fixtures/setup.ts';

const ROOT = join(import.meta.dirname, '../..');
const MAIN = join(ROOT, 'src/main.ts');
const HEALTHCHECK = join(ROOT, 'src/healthcheck.ts');

async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  server.close();
  return typeof address === 'object' && address ? address.port : 0;
}

function writeConfig(port: number): string {
  const path = scratchFile();
  writeFileSync(
    path,
    `[server]
port = ${port}
token_env = "BRIDGE_TOKEN"
working_directory = "${EMPTY_DIRECTORY}"
[[cli]]
name = "fake"
command = "${FAKE_CLI}"
[[cli.tool]]
name = "list"
description = "Lists"
args = ["list"]
`,
  );
  return path;
}

test('starts, reports healthy, and stops on SIGTERM', async () => {
  const env = { ...ENV, BRIDGE_CONFIG: writeConfig(await freePort()) };
  const unhealthy = spawnSync(process.execPath, [HEALTHCHECK], { env });
  assert.notEqual(unhealthy.status, 0);

  const child = spawn(process.execPath, [MAIN], {
    env,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    const [line] = await once(createInterface(child.stdout), 'line');
    const entry = JSON.parse(line);
    assert.deepEqual(entry.tools, ['fake_list']);
    assert.ok(!line.includes(TOKEN));
    const healthy = spawnSync(process.execPath, [HEALTHCHECK], { env });
    assert.equal(healthy.status, 0);
    child.kill('SIGTERM');
    const [code] = await once(child, 'exit');
    assert.equal(code, 0);
  } finally {
    child.kill('SIGKILL');
  }
});

test('refuses to start without a token, in one line', () => {
  const { BRIDGE_TOKEN: _, ...env } = ENV;
  const { status, stderr } = spawnSync(process.execPath, [MAIN], {
    env: { ...env, BRIDGE_CONFIG: writeConfig(0) },
    encoding: 'utf8',
  });
  assert.equal(status, 1);
  assert.equal(
    stderr,
    'cli-mcp-bridge cannot start: the bridge token BRIDGE_TOKEN is not set\n',
  );
});

test('refuses to start without a configuration', () => {
  const { status, stderr } = spawnSync(process.execPath, [MAIN], {
    env: { ...ENV, BRIDGE_CONFIG: '/no/such/file' },
    encoding: 'utf8',
  });
  assert.equal(status, 1);
  assert.match(stderr, /^cli-mcp-bridge cannot start: ENOENT.*\n$/);
});

test('the Actual example gives the documented commands', () => {
  const example = readFileSync(
    join(ROOT, 'examples/actual/bridge.toml'),
    'utf8',
  )
    .replace('command = "actual"', `command = "${FAKE_CLI}"`)
    .replace('[server]', `[server]\nworking_directory = "${EMPTY_DIRECTORY}"`);
  const { tools, warnings } = loadConfig(example, {
    ...ENV,
    ACTUAL_SESSION_TOKEN: 'test-session-token',
    ACTUAL_SYNC_ID: 'test-sync-id',
  });
  assert.deepEqual(warnings, []);
  assert.deepEqual(tools.get('actual_schedules_list')?.arguments.build({}), [
    'schedules',
    'list',
  ]);
  const set = tools.get('actual_schedule_set_amount')?.arguments;
  const id = '00000000-0000-4000-8000-000000000001';
  assert.deepEqual(set?.build({ id, amount: '84.32' }), [
    'schedules',
    'update',
    '--data={"amount":-8432}',
    '--',
    id,
  ]);
  for (const input of [
    { id: '00000000-0000-4000-8000-000000000002', amount: '84.32' },
    { id, amount: -8432 },
    { id, amount: '8432' },
    { id, amount: '-84.32' },
    { id, amount: '0.00' },
    { id, amount: '500.01' },
    { id, amount: '84.32', amountOp: 'is' },
  ]) {
    assert.throws(() => set?.build(input));
  }
});

test('the source knows no particular CLI or client', () => {
  for (const name of readdirSync(join(ROOT, 'src'))) {
    const source = readFileSync(join(ROOT, 'src', name), 'utf8');
    assert.doesNotMatch(source, /actual|schedule|glyphstream/i, name);
  }
});
