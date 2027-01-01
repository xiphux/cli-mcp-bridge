import { readFileSync } from 'node:fs';
import { Bridge } from './bridge.ts';
import { ConfigError, loadConfig } from './config.ts';
import { createBridgeServer } from './server.ts';

/** Less than the 10 s that Docker waits before it kills the container. */
const SHUTDOWN_GRACE_MS = 6000;

/** One JSON object per line, so that no value can forge an entry. */
function log(entry: object): void {
  console.log(JSON.stringify({ time: new Date().toISOString(), ...entry }));
}

function start(): void {
  const path = process.env.BRIDGE_CONFIG ?? '/config/bridge.toml';
  const config = loadConfig(readFileSync(path, 'utf8'), process.env);
  for (const warning of config.warnings) log({ level: 'warning', warning });

  const bridge = new Bridge(config, log);
  const server = createBridgeServer(bridge, config.token, (error) =>
    log({ level: 'error', error: error.message }),
  );
  server.listen(config.port, () => {
    const tools = [...config.tools.keys()];
    log({ level: 'info', listening: server.address(), tools });
  });

  const shutDown = () => {
    server.close();
    server.closeIdleConnections();
    setTimeout(() => bridge.stop(), SHUTDOWN_GRACE_MS).unref();
  };
  process.once('SIGTERM', shutDown);
  process.once('SIGINT', shutDown);
}

try {
  start();
} catch (error) {
  const isExpected = error instanceof ConfigError || isMissingFile(error);
  if (!isExpected) throw error;
  console.error(`cli-mcp-bridge cannot start: ${(error as Error).message}`);
  process.exitCode = 1;
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
