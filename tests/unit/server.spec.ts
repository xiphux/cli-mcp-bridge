import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import {
  Client as CurrentClient,
  StreamableHTTPClientTransport as CurrentTransport,
} from '@modelcontextprotocol/client';
import { Client as OlderClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport as OlderTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createBridgeServer } from '../../src/server.ts';
import {
  configure,
  contentOf,
  harness,
  scratchFile,
  TOKEN,
} from '../fixtures/setup.ts';

const TOOLS = `
[[cli.tool]]
name = "get"
description = "Gets one thing"
args = ["get", "{id}"]
read_only = true
params.id = { type = "string", pattern = "[a-z ]+" }

[[cli.tool]]
name = "remove"
description = "Removes everything"
args = ["remove"]
`;

const started = harness(configure(TOOLS));
const errors: Error[] = [];
const server = createBridgeServer(started.bridge, TOKEN, (error) =>
  errors.push(error),
);
let origin: string;

before(async () => {
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
  server.close();
  server.closeAllConnections();
});

const LIST = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };

function post(headers: Record<string, string>, body: unknown = LIST) {
  return fetch(`${origin}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}
const AUTHORIZED = { Authorization: `Bearer ${TOKEN}` };

describe('who may call', () => {
  for (const [name, headers] of [
    ['no token', {}],
    ['a wrong token', { Authorization: 'Bearer wrong' }],
    [
      'the start of the token',
      { Authorization: `Bearer ${TOKEN.slice(0, -1)}` },
    ],
    ['the token and more', { Authorization: `Bearer ${TOKEN}x` }],
    ['an empty token', { Authorization: 'Bearer ' }],
    ['another scheme', { Authorization: `Basic ${TOKEN}` }],
  ] as [string, Record<string, string>][]) {
    test(`${name} gets 401`, async () => {
      const response = await post(headers);
      assert.equal(response.status, 401);
      assert.doesNotMatch(await response.text(), /fake/);
    });
  }

  test('the right token gets the tools', async () => {
    const response = await post(AUTHORIZED);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /fake_get/);
  });

  for (const value of ['http://evil.example', 'http://127.0.0.1', 'null']) {
    test(`a page from ${value} gets 403, even with the token`, async () => {
      assert.equal((await post({ ...AUTHORIZED, Origin: value })).status, 403);
    });
  }
});

describe('requests that are not calls', () => {
  for (const method of ['GET', 'DELETE', 'PUT']) {
    test(`${method} gets 405`, async () => {
      const response = await fetch(`${origin}/mcp`, {
        method,
        headers: AUTHORIZED,
      });
      assert.equal(response.status, 405);
      assert.equal(response.headers.get('allow'), 'POST');
    });
  }

  test('other paths get 404', async () => {
    const response = await fetch(`${origin}/`, { headers: AUTHORIZED });
    assert.equal(response.status, 404);
  });

  test('the health check needs no token', async () => {
    assert.equal((await fetch(`${origin}/healthz`)).status, 200);
  });

  test('a body that is too large gets 413', async () => {
    const body = { ...LIST, params: { padding: 'x'.repeat(1024 * 1024) } };
    assert.equal((await post(AUTHORIZED, body)).status, 413);
  });

  test('a body that is not JSON gets 400', async () => {
    assert.equal((await post(AUTHORIZED, '{')).status, 400);
  });
});

interface AnyClient {
  listTools(): Promise<{ tools: { name: string }[] }>;
  callTool(call: {
    name: string;
    arguments?: Record<string, unknown>;
  }): Promise<unknown>;
  close(): Promise<void>;
}

async function older(url = origin): Promise<AnyClient> {
  const client = new OlderClient({ name: 'test', version: '1' });
  const requestInit = { headers: AUTHORIZED };
  await client.connect(
    new OlderTransport(new URL(`${url}/mcp`), { requestInit }),
  );
  return client as AnyClient;
}

async function current(url = origin): Promise<AnyClient> {
  const client = new CurrentClient({ name: 'test', version: '1' });
  const requestInit = { headers: AUTHORIZED };
  await client.connect(
    new CurrentTransport(new URL(`${url}/mcp`), { requestInit }),
  );
  return client;
}

for (const [name, connect] of [
  ['the older SDK client', older],
  ['the current SDK client', current],
] as const) {
  describe(name, () => {
    let client: AnyClient;
    before(async () => {
      client = await connect();
    });
    after(() => client.close());

    test('sees the tools', async () => {
      const { tools } = await client.listTools();
      assert.deepEqual(tools, [
        {
          name: 'fake_get',
          description: 'Gets one thing',
          inputSchema: {
            type: 'object',
            properties: {
              id: {
                type: 'string',
                maxLength: 1000,
                pattern: '^(?:[a-z ]+)$',
              },
            },
            required: ['id'],
            additionalProperties: false,
          },
          annotations: { readOnlyHint: true },
        },
        {
          name: 'fake_remove',
          description: 'Removes everything',
          inputSchema: {
            type: 'object',
            properties: {},
            required: [],
            additionalProperties: false,
          },
          annotations: { readOnlyHint: false },
        },
      ]);
    });

    test('gets the result of a call', async () => {
      const result = (await client.callTool({
        name: 'fake_get',
        arguments: { id: 'two words' },
      })) as { content: { text: string }[]; isError?: boolean };
      assert.ok(!result.isError);
      const report = JSON.parse(result.content[0]?.text ?? '');
      assert.deepEqual(report.argv, ['get', 'two words']);
    });

    test('may leave out the arguments of a tool without parameters', async () => {
      const result = (await client.callTool({ name: 'fake_remove' })) as {
        isError?: boolean;
      };
      assert.ok(!result.isError);
    });

    for (const input of [{ id: '-x' }, { id: 'a', extra: 1 }, {}]) {
      test(`is told that ${JSON.stringify(input)} is invalid`, async () => {
        const result = (await client.callTool({
          name: 'fake_get',
          arguments: input,
        })) as { content: { text: string }[]; isError?: boolean };
        assert.equal(result.isError, true);
        assert.match(result.content[0]?.text ?? '', /^Invalid arguments: /);
      });
    }

    test('gets an error for an unknown tool', async () => {
      await assert.rejects(client.callTool({ name: 'nope' }), /Unknown tool/);
    });
  });
}

test('a closed connection keeps a waiting call from running', async () => {
  const file = scratchFile();
  const busy = harness(
    configure(TOOLS, { env: { FAKE_MODE: 'append', FAKE_FILE: file } }),
  );
  const second = createBridgeServer(busy.bridge, TOKEN, () => {});
  await new Promise<void>((resolve) => {
    second.listen(0, '127.0.0.1', resolve);
  });
  try {
    const url = `http://127.0.0.1:${(second.address() as AddressInfo).port}/mcp`;
    const request = (id: string, signal?: AbortSignal) =>
      fetch(url, {
        method: 'POST',
        headers: {
          ...AUTHORIZED,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'fake_get', arguments: { id } },
        }),
        ...(signal && { signal }),
      });
    const gone = new AbortController();
    const first = request('first');
    await contentOf(file);
    const waiting = request('second', gone.signal);
    setTimeout(() => gone.abort(), 50);
    await assert.rejects(waiting, /abort/);
    await (await first).text();
    await (await request('third')).text();
    assert.equal(await contentOf(file), 'first\nthird\n');
  } finally {
    second.close();
    second.closeAllConnections();
  }
});
