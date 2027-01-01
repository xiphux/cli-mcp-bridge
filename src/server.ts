import { createHash, timingSafeEqual } from 'node:crypto';
import {
  createServer,
  type Server as HttpServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { toNodeHandler } from '@modelcontextprotocol/node';
import {
  createMcpHandler,
  ProtocolError,
  ProtocolErrorCode,
  Server,
} from '@modelcontextprotocol/server';
import packageJson from '../package.json' with { type: 'json' };
import type { Bridge } from './bridge.ts';
import type { Tool } from './config.ts';

const MAX_BODY_BYTES = 1024 * 1024;

/**
 * Serves the bridge's tools at /mcp, to callers that know the token. Every
 * request gets a fresh MCP server, so nothing is kept between calls.
 */
export function createBridgeServer(
  bridge: Bridge,
  token: string,
  onError: (error: Error) => void,
): HttpServer {
  const handler = createMcpHandler(
    ({ requestInfo }) => createMcpServer(bridge, requestInfo?.signal),
    { onerror: onError, maxRequestBodySize: MAX_BODY_BYTES },
  );
  const handleMcp = toNodeHandler(handler, {
    onerror: onError,
    maxRequestBodySize: MAX_BODY_BYTES,
  });
  const isAuthorized = authorizer(token);

  return createServer((request, response) => {
    const path = request.url?.split('?', 1)[0];
    if (path === '/healthz') return answer(response, 200, 'ok');
    if (path !== '/mcp') return answer(response, 404, 'Not found');
    // Only browsers send this, and no page has any business here.
    if (request.headers.origin !== undefined) {
      return answer(response, 403, 'Requests from web pages are refused');
    }
    if (!isAuthorized(request)) {
      response.setHeader('WWW-Authenticate', 'Bearer');
      return answer(response, 401, 'A valid bearer token is required');
    }
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST');
      return answer(response, 405, 'Method not allowed');
    }
    handleMcp(request, response).catch(onError);
  });
}

function createMcpServer(bridge: Bridge, disconnected?: AbortSignal): Server {
  const server = new Server(
    { name: 'cli-mcp-bridge', version: packageJson.version },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler('tools/list', () => ({
    tools: [...bridge.tools].map(describeTool),
  }));
  server.setRequestHandler('tools/call', async ({ params }, context) => {
    const tool = [...bridge.tools].find(({ name }) => name === params.name);
    if (!tool) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'Unknown tool');
    }
    const cancelled = disconnected
      ? AbortSignal.any([context.mcpReq.signal, disconnected])
      : context.mcpReq.signal;
    const result = await bridge.call(tool, params.arguments ?? {}, cancelled);
    return {
      content: [{ type: 'text', text: result.text }],
      isError: result.isError,
    };
  });
  return server;
}

function describeTool(tool: Tool) {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.arguments.inputSchema,
    annotations: { readOnlyHint: tool.readOnly },
  };
}

/** Compares digests, which have one length, so timing tells nothing. */
function authorizer(token: string): (request: IncomingMessage) => boolean {
  const digest = (text: string) => createHash('sha256').update(text).digest();
  const expected = digest(token);
  return (request) => {
    const given = /^Bearer +(\S+)$/i.exec(request.headers.authorization ?? '');
    return timingSafeEqual(digest(given?.[1] ?? ''), expected);
  };
}

function answer(response: ServerResponse, status: number, text: string): void {
  response.writeHead(status, { 'Content-Type': 'text/plain' }).end(`${text}\n`);
}
