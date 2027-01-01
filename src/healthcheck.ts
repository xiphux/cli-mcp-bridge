import { readFileSync } from 'node:fs';
import { readPort } from './config.ts';

/** The image's health check: fails unless the configured port answers. */
const path = process.env.BRIDGE_CONFIG ?? '/config/bridge.toml';
const port = readPort(readFileSync(path, 'utf8'));
const response = await fetch(`http://127.0.0.1:${port}/healthz`, {
  signal: AbortSignal.timeout(3000),
});
if (!response.ok) process.exitCode = 1;
