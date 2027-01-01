import { chmodSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import { Bridge, type LogEntry, type ToolResult } from '../../src/bridge.ts';
import { type Config, loadConfig } from '../../src/config.ts';

export const FAKE_CLI = join(import.meta.dirname, 'fake-cli.ts');
export const TOKEN = 'test-bridge-token-0123456789abcdef';
export const SECRET = 'test-"service"-secret/+value';

const scratch = mkdtempSync(join(tmpdir(), 'cli-mcp-bridge-'));
/** Empty and read-only, as the configuration demands. */
export const EMPTY_DIRECTORY = join(scratch, 'empty');
mkdirSync(EMPTY_DIRECTORY);
chmodSync(EMPTY_DIRECTORY, 0o555);
after(() => rmSync(scratch, { recursive: true, force: true }));

let files = 0;
export function scratchFile(): string {
  return join(scratch, `file-${files++}`);
}

export const ENV = {
  PATH: process.env.PATH,
  HOME: EMPTY_DIRECTORY,
  BRIDGE_TOKEN: TOKEN,
  SERVICE_TOKEN: SECRET,
  UNRELATED_VARIABLE: 'must not reach the CLI',
};

/** The names in an environment, without the one Node adds for coverage. */
export function namesIn(env: object): string[] {
  return Object.keys(env)
    .filter((name) => name !== 'NODE_V8_COVERAGE')
    .sort();
}

/** A configuration with one CLI, `fake`, and the given tools. */
export function configure(
  tools: string,
  { env = {}, cli = '' }: { env?: Record<string, string>; cli?: string } = {},
): Config {
  const variables = Object.entries({
    SERVICE_URL: 'http://configured-host',
    ...env,
  }).map(([name, value]) => `${name} = ${JSON.stringify(value)}`);
  return loadConfig(
    `
[server]
port = 0
token_env = "BRIDGE_TOKEN"
working_directory = ${JSON.stringify(EMPTY_DIRECTORY)}

[[cli]]
name = "fake"
command = ${JSON.stringify(FAKE_CLI)}
env_from = ["SERVICE_TOKEN"]
env = { ${variables.join(', ')} }
${cli}
${tools}`,
    ENV,
  );
}

export interface Harness {
  log: LogEntry[];
  bridge: Bridge;
  call(name: string, input: unknown, signal?: AbortSignal): Promise<ToolResult>;
}

export function harness(config: Config): Harness {
  const log: LogEntry[] = [];
  const bridge = new Bridge(config, (entry) => log.push(entry));
  return {
    log,
    bridge,
    call(name, input, signal = new AbortController().signal) {
      const tool = config.tools.get(name);
      if (!tool) throw new Error(`no tool ${name}`);
      return bridge.call(tool, input, signal);
    },
  };
}

/** Waits for the fake CLI to write `path`, which it does once it is ready. */
export async function contentOf(path: string): Promise<string> {
  const end = Date.now() + 10_000;
  while (Date.now() < end) {
    const text = await readFile(path, 'utf8').catch(() => '');
    if (text) return text;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`${path} was not written`);
}
