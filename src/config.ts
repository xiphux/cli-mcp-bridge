import { accessSync, constants, readdirSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { parse } from 'smol-toml';
import { z } from 'zod';
import { compileArguments, type ToolArguments } from './arguments.ts';

/** A startup problem the operator has to fix. The message never holds a secret. */
export class ConfigError extends Error {}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MIN_TOKEN_LENGTH = 32;
/** Redacting a value shorter than this would also mangle unrelated output. */
const SHORT_SECRET_LENGTH = 8;
/** What clients accept in a tool name. */
const MAX_TOOL_NAME_LENGTH = 64;
/** Leaves 24 characters for the prefix a client may put before the name. */
const LONG_TOOL_NAME_LENGTH = 40;

const noNul = (text: string) => !text.includes('\0');
const envName = z.string().regex(ENV_NAME, 'not a variable name');
const description = z.string().min(1);
const flag = z
  .string()
  .regex(/^--[A-Za-z0-9][A-Za-z0-9-]*$/, 'must look like "--name"');

const paramSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('string'),
    description: description.optional(),
    flag: flag.optional(),
    enum: z.array(z.string()).min(1).optional(),
    pattern: z.string().min(1).optional(),
    max_length: z.int().min(1).default(1000),
  }),
  z.strictObject({
    type: z.enum(['integer', 'number']),
    description: description.optional(),
    flag: flag.optional(),
    enum: z.array(z.number()).min(1).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
  }),
  z.strictObject({
    type: z.literal('decimal'),
    description: description.optional(),
    flag: flag.optional(),
    /** The CLI gets the value in units this many places smaller. */
    decimals: z.int().min(1).max(8),
    negate: z.boolean().default(false),
    // In the units and with the sign that the model uses.
    min: z.number().optional(),
    max: z.number().optional(),
  }),
  z.strictObject({
    type: z.literal('boolean'),
    description: description.optional(),
    flag: flag.optional(),
  }),
]);

const argSchema = z.union([
  z.string().refine(noNul, 'holds a NUL character'),
  z.strictObject({ flag, json: z.json() }),
]);

const toolSchema = z.strictObject({
  name: z.string().regex(/^[a-z][a-z0-9_]*$/),
  description,
  args: z.array(argSchema),
  read_only: z.boolean().default(false),
  params: z
    .record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/), paramSchema)
    .default({}),
});

const cliSchema = z.strictObject({
  name: z.string().regex(/^[a-z][a-z0-9_]*$/),
  command: z.string().min(1).refine(noNul, 'holds a NUL character'),
  env: z
    .record(envName, z.string().refine(noNul, 'holds a NUL character'))
    .default({}),
  env_from: z.array(envName).default([]),
  timeout_seconds: z.number().positive().max(3600).default(25),
  max_concurrent: z.int().min(1).default(1),
  max_output_bytes: z.int().min(1).default(100_000),
  tool: z.array(toolSchema).min(1),
});

const configSchema = z.strictObject({
  server: z.strictObject({
    port: z.int().min(0).max(65535).default(8080),
    token_env: envName,
    working_directory: z
      .string()
      .refine(isAbsolute, 'must be an absolute path')
      .default('/var/empty'),
  }),
  cli: z.array(cliSchema).min(1),
});

export type ParamDefinition = z.infer<typeof paramSchema>;
export type ArgDefinition = z.infer<typeof argSchema>;

interface Cli {
  name: string;
  /** Absolute path. */
  command: string;
  /** The child's whole environment. */
  env: Record<string, string>;
  /** From the arrival of a call, including any wait for a free slot. */
  timeoutMs: number;
  maxConcurrent: number;
  maxOutputBytes: number;
}

export interface Tool {
  /** As advertised: `<cli>_<tool>`. */
  name: string;
  description: string;
  readOnly: boolean;
  arguments: ToolArguments;
  cli: Cli;
}

export interface Config {
  port: number;
  token: string;
  workingDirectory: string;
  tools: Map<string, Tool>;
  /** Every value that must not appear in output or logs. */
  secrets: string[];
  warnings: string[];
}

type Env = Readonly<Record<string, string | undefined>>;

/** Parses and checks the configuration, taking secrets from `env`. */
export function loadConfig(text: string, env: Env): Config {
  const raw = parseConfig(text);
  const warnings: string[] = [];
  const token = readToken(raw.server.token_env, env);
  checkWorkingDirectory(raw.server.working_directory);

  const secrets = new Set([token]);
  const tools = new Map<string, Tool>();
  const cliNames = new Set<string>();
  for (const rawCli of raw.cli) {
    const at = `cli "${rawCli.name}"`;
    if (cliNames.has(rawCli.name))
      throw new ConfigError(`${at}: defined twice`);
    cliNames.add(rawCli.name);
    if (rawCli.env_from.includes(raw.server.token_env)) {
      throw new ConfigError(
        `${at}: env_from must not pass on the bridge token`,
      );
    }

    const childEnv: Record<string, string> = {
      PATH: env.PATH ?? '',
      HOME: env.HOME ?? '/',
      ...rawCli.env,
    };
    for (const name of rawCli.env_from) {
      if (Object.hasOwn(childEnv, name)) {
        throw new ConfigError(`${at}: ${name} is set more than once`);
      }
      const value = env[name];
      if (!value) throw new ConfigError(`${at}: ${name} is not set`);
      if (value.length < SHORT_SECRET_LENGTH) {
        warnings.push(
          `${at}: ${name} is so short that redacting it may garble output. If it is not a secret, move it to env.`,
        );
      }
      childEnv[name] = value;
      secrets.add(value);
    }

    const cli: Cli = {
      name: rawCli.name,
      command: findCommand(rawCli.command, childEnv.PATH ?? '', at),
      env: childEnv,
      timeoutMs: rawCli.timeout_seconds * 1000,
      maxConcurrent: rawCli.max_concurrent,
      maxOutputBytes: rawCli.max_output_bytes,
    };
    for (const rawTool of rawCli.tool) {
      const name = `${cli.name}_${rawTool.name}`;
      if (tools.has(name))
        throw new ConfigError(`tool "${name}": defined twice`);
      if (name.length > MAX_TOOL_NAME_LENGTH) {
        throw new ConfigError(
          `tool "${name}": longer than ${MAX_TOOL_NAME_LENGTH} characters`,
        );
      }
      if (name.length > LONG_TOOL_NAME_LENGTH) {
        warnings.push(
          `tool "${name}": a client that adds a prefix may cut this name at ${MAX_TOOL_NAME_LENGTH} characters`,
        );
      }
      tools.set(name, {
        name,
        description: rawTool.description,
        readOnly: rawTool.read_only,
        arguments: compile(rawTool.args, rawTool.params, name),
        cli,
      });
    }
  }

  return {
    port: raw.server.port,
    token,
    workingDirectory: raw.server.working_directory,
    tools,
    secrets: [...secrets],
    warnings,
  };
}

/** The port alone, for the health check, which has no secrets to load. */
export function readPort(text: string): number {
  return parseConfig(text).server.port;
}

function parseConfig(text: string): z.infer<typeof configSchema> {
  let data: unknown;
  try {
    data = parse(text);
  } catch (cause) {
    throw new ConfigError(`not valid TOML: ${messageOf(cause)}`, { cause });
  }
  const result = configSchema.safeParse(data);
  if (!result.success) throw new ConfigError(z.prettifyError(result.error));
  return result.data;
}

function readToken(name: string, env: Env): string {
  const token = env[name];
  if (!token) throw new ConfigError(`the bridge token ${name} is not set`);
  if (token.length < MIN_TOKEN_LENGTH) {
    throw new ConfigError(
      `the bridge token ${name} is shorter than ${MIN_TOKEN_LENGTH} characters`,
    );
  }
  return token;
}

/**
 * CLIs search their working directory for configuration, so it must hold
 * nothing and accept nothing.
 */
function checkWorkingDirectory(path: string): void {
  const fail = (why: string) =>
    new ConfigError(`working_directory ${path} ${why}`);
  let entries: string[];
  try {
    entries = readdirSync(path);
  } catch {
    throw fail('is not a readable directory');
  }
  if (entries.length > 0) throw fail('is not empty');
  if (canAccess(path, constants.W_OK)) throw fail('is writable');
}

function findCommand(command: string, path: string, at: string): string {
  const candidates = isAbsolute(command)
    ? [command]
    : command.includes('/')
      ? []
      : path
          .split(delimiter)
          .filter(isAbsolute)
          .map((directory) => join(directory, command));
  const found = candidates.find(
    (file) =>
      canAccess(file, constants.X_OK) &&
      statSync(file, { throwIfNoEntry: false })?.isFile(),
  );
  if (!found) {
    throw new ConfigError(
      `${at}: command "${command}" is neither an absolute path to a program nor one on PATH`,
    );
  }
  return found;
}

function canAccess(path: string, mode: number): boolean {
  try {
    accessSync(path, mode);
    return true;
  } catch {
    return false;
  }
}

function compile(
  args: ArgDefinition[],
  params: Record<string, ParamDefinition>,
  tool: string,
): ToolArguments {
  try {
    return compileArguments(args, params);
  } catch (cause) {
    throw new ConfigError(`tool "${tool}": ${messageOf(cause)}`, { cause });
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
