import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

/**
 * Calls a tool through the image, with the restrictions that the documentation
 * recommends. Builds the image first, unless E2E_IMAGE names one. Creates one
 * container and removes only that one.
 */
const ROOT = join(import.meta.dirname, '../..');
const { E2E_IMAGE } = process.env;
const IMAGE = E2E_IMAGE || 'cli-mcp-bridge:e2e';
const NAME = `cli-mcp-bridge-e2e-${process.pid}`;
const TOKEN = 'test-bridge-token-0123456789abcdef';
const SECRET = 'test-service-secret';

const run = promisify(execFile);
const docker = async (...args: string[]) =>
  (await run('docker', args)).stdout.trim();

const scratch = mkdtempSync(join(tmpdir(), 'cli-mcp-bridge-e2e-'));
let client: Client;

before(async () => {
  if (!E2E_IMAGE) await docker('build', '--quiet', '--tag', IMAGE, ROOT);
  const config = join(scratch, 'bridge.toml');
  writeFileSync(
    config,
    `[server]
token_env = "BRIDGE_TOKEN"
[[cli]]
name = "fake"
command = "/opt/fake-cli.ts"
env_from = ["SERVICE_TOKEN"]
[[cli.tool]]
name = "get"
description = "Gets one thing"
args = ["get", "--", "{id}"]
params.id = { type = "string" }
`,
    { mode: 0o644 },
  );
  const fakeCli = join(ROOT, 'tests/fixtures/fake-cli.ts');
  await docker(
    ...['run', '--detach', '--name', NAME, '--init', '--read-only'],
    ...['--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true'],
    ...['--tmpfs', '/tmp', '--publish', '127.0.0.1::8080'],
    ...['--volume', `${config}:/config/bridge.toml:ro`],
    ...['--volume', `${fakeCli}:/opt/fake-cli.ts:ro`],
    ...['--env', `BRIDGE_TOKEN=${TOKEN}`, '--env', `SERVICE_TOKEN=${SECRET}`],
    IMAGE,
  );
  await healthy();
  const address = await docker('port', NAME, '8080');
  client = new Client({ name: 'e2e', version: '1' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://${address}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } },
    }),
  );
});

after(async () => {
  await client?.close();
  await docker('rm', '--force', '--volumes', NAME).catch(() => {});
  rmSync(scratch, { recursive: true, force: true });
});

async function healthy(): Promise<void> {
  const end = Date.now() + 20_000;
  while (Date.now() < end) {
    const status = await docker(
      ...['inspect', '--format', '{{.State.Health.Status}}', NAME],
    );
    if (status === 'healthy') return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`not healthy: ${await docker('logs', NAME)}`);
}

test('a tool call runs the CLI with only its own environment', async () => {
  const result = await client.callTool({
    name: 'fake_get',
    arguments: { id: 'two words' },
  });
  const [content] = result.content as { text: string }[];
  const report = JSON.parse(content?.text ?? '');
  assert.deepEqual(report.argv, ['get', '--', 'two words']);
  assert.equal(report.cwd, '/var/empty');
  assert.equal(report.env.SERVICE_TOKEN, '[redacted]');
  assert.deepEqual(Object.keys(report.env).sort(), [
    'HOME',
    'PATH',
    'SERVICE_TOKEN',
  ]);
});

test('the bridge is not root and can write only to /cache and /tmp', async () => {
  const script = `id -u; for d in /app /var/empty /home/node /cache /tmp; do
    touch $d/x 2>/dev/null && echo "$d writable"; done; true`;
  assert.equal(
    await docker('exec', NAME, 'sh', '-c', script),
    '1000\n/cache writable\n/tmp writable',
  );
});

test('it stops in time when asked to', async () => {
  const started = performance.now();
  await docker('stop', NAME);
  assert.ok(performance.now() - started < 9000);
  const code = await docker('inspect', '-f', '{{.State.ExitCode}}', NAME);
  assert.equal(code, '0');
});
