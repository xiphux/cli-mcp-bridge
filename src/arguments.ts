import type { ArgDefinition, ParamDefinition } from './config.ts';

/**
 * The security boundary: turns the values a model supplies into the argument
 * array of one process. A value can only ever become the content of an
 * argument the definition already has, never another argument or a flag.
 *
 * Definitions are checked once, by compileArguments, which throws on anything
 * that could weaken that. Values are checked on every call, by build.
 */
export interface ToolArguments {
  /** What the client is told to send. `build` enforces all of it itself. */
  inputSchema: InputSchema;
  /** Throws an ArgumentError unless `input` fits the definition exactly. */
  build(input: unknown): string[];
}

type PropertySchema = Record<string, string | number | (string | number)[]>;

interface InputSchema {
  type: 'object';
  properties: Record<string, PropertySchema>;
  required: string[];
  additionalProperties: false;
  [key: string]: unknown;
}

/** A value the caller has to correct. The message is safe to send back. */
export class ArgumentError extends Error {}

type Value = string | number | boolean;
type Values = ReadonlyMap<string, Value>;
type Json = Exclude<ArgDefinition, string>['json'];
/** Renders one argument, or none for an optional flag that was left out. */
type Part = (values: Values) => string | undefined;

const WHOLE_PLACEHOLDER = /^\{(\w+)\}$/;
const FLAG_PLACEHOLDER = /^(--[A-Za-z0-9][A-Za-z0-9-]*)=\{(\w+)\}$/;
const ANY_PLACEHOLDER = /\{\w+\}/;

export function compileArguments(
  args: readonly ArgDefinition[],
  definitions: Readonly<Record<string, ParamDefinition>>,
): ToolArguments {
  const params = new Map(Object.entries(definitions));
  const required = new Set<string>();
  const flags: string[] = [];

  const use = (name: string) => {
    const param = params.get(name);
    if (!param) throw new Error(`{${name}} is not in params`);
    if (param.flag) {
      throw new Error(`{${name}} is used in args, so it cannot have a flag`);
    }
    required.add(name);
  };

  const compileArg = (arg: ArgDefinition): Part => {
    if (typeof arg !== 'string') {
      flags.push(arg.flag);
      for (const name of placeholdersIn(arg.json)) use(name);
      return (values) =>
        `${arg.flag}=${JSON.stringify(fill(arg.json, values))}`;
    }
    const bare = WHOLE_PLACEHOLDER.exec(arg)?.[1];
    if (bare !== undefined) {
      use(bare);
      return (values) => renderBare(bare, requireValue(values, bare));
    }
    const [, flag, name] = FLAG_PLACEHOLDER.exec(arg) ?? [];
    if (flag !== undefined && name !== undefined) {
      use(name);
      flags.push(flag);
      return (values) => `${flag}=${requireValue(values, name)}`;
    }
    if (ANY_PLACEHOLDER.test(arg)) {
      throw new Error(
        `"${arg}": a placeholder must be a whole argument or follow "--flag="`,
      );
    }
    return () => arg;
  };

  // After "--" a flag would be read as a positional argument.
  const end = args.indexOf('--');
  const beforeEnd = end === -1 ? args : args.slice(0, end);
  const afterEnd = end === -1 ? [] : args.slice(end);
  const head = beforeEnd.map(compileArg);
  const flagsBeforeEnd = flags.length;
  const tail = afterEnd.map(compileArg);
  if (flags.length > flagsBeforeEnd) {
    throw new Error(`${flags.at(-1)} comes after "--"`);
  }

  for (const [name, param] of params) {
    checkLimits(name, param);
    if (required.has(name)) continue;
    const { flag } = param;
    if (!flag) throw new Error(`param "${name}" is not used in args`);
    flags.push(flag);
    head.push((values) => renderOptional(flag, values.get(name)));
  }
  checkFlagsAreUnique(flags, args);

  const parts = [...head, ...tail];
  return {
    inputSchema: {
      type: 'object',
      properties: Object.fromEntries(
        [...params].map(([name, param]) => [name, describe(param)]),
      ),
      required: [...required],
      additionalProperties: false,
    },
    build(input) {
      const values = checkInput(input, params, required);
      return parts
        .map((part) => part(values))
        .filter((argument) => argument !== undefined);
    },
  };
}

function checkInput(
  input: unknown,
  params: ReadonlyMap<string, ParamDefinition>,
  required: ReadonlySet<string>,
): Values {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new ArgumentError('the arguments must be an object');
  }
  const values = new Map<string, Value>();
  for (const [name, value] of Object.entries(input)) {
    const param = params.get(name);
    if (!param) {
      const known = [...params.keys()].join(', ') || 'none';
      throw new ArgumentError(
        `${JSON.stringify(name.slice(0, 100))} is not a parameter of this tool (parameters: ${known})`,
      );
    }
    values.set(name, checkValue(name, param, value));
  }
  for (const name of required) {
    if (!values.has(name)) throw new ArgumentError(`${name} is required`);
  }
  return values;
}

type DecimalDefinition = Extract<ParamDefinition, { type: 'decimal' }>;

/**
 * Turns "84.32" into 8432, or -8432 if negated. The digits after the point must
 * all be there, so that nobody can mistake the unit: 8432 cents is refused, and
 * not taken for 8432.00.
 */
function parseDecimal(
  name: string,
  param: DecimalDefinition,
  value: unknown,
): number {
  const { decimals, negate } = param;
  const fail = (why: string) => new ArgumentError(`${name} ${why}`);
  if (typeof value !== 'string' || !decimalPattern(decimals).test(value)) {
    throw fail(
      `must be text with exactly ${decimals} decimals, such as "${(12).toFixed(decimals)}"`,
    );
  }
  const units = Number(value.replace('.', ''));
  if (!Number.isSafeInteger(units)) throw fail('is too large');
  if (param.min !== undefined && units < toUnits(param.min, decimals)) {
    throw fail(`must be at least ${param.min.toFixed(decimals)}`);
  }
  if (param.max !== undefined && units > toUnits(param.max, decimals)) {
    throw fail(`must be at most ${param.max.toFixed(decimals)}`);
  }
  return negate ? -units : units;
}

function decimalPattern(decimals: number): RegExp {
  return new RegExp(`^-?(?:0|[1-9][0-9]*)\\.[0-9]{${decimals}}$`);
}

function toUnits(limit: number, decimals: number): number {
  return Number(limit.toFixed(decimals).replace('.', ''));
}

/**
 * Apart from decimals, values are never converted: "5" is not an integer and
 * null is not absent.
 */
function checkValue(
  name: string,
  param: ParamDefinition,
  value: unknown,
): Value {
  const fail = (why: string) => new ArgumentError(`${name} ${why}`);
  switch (param.type) {
    case 'boolean':
      if (typeof value !== 'boolean') throw fail('must be a boolean');
      return value;
    case 'decimal':
      return parseDecimal(name, param, value);
    case 'integer':
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw fail(
          `must be ${param.type === 'integer' ? 'an' : 'a'} ${param.type}`,
        );
      }
      if (param.type === 'integer' && !Number.isSafeInteger(value)) {
        throw fail('must be an integer');
      }
      if (param.min !== undefined && value < param.min) {
        throw fail(`must be at least ${param.min}`);
      }
      if (param.max !== undefined && value > param.max) {
        throw fail(`must be at most ${param.max}`);
      }
      if (param.enum && !param.enum.includes(value)) {
        throw fail(`must be one of: ${param.enum.join(', ')}`);
      }
      return value;
    case 'string':
      if (typeof value !== 'string') throw fail('must be a string');
      // A process cannot receive either, so the CLI would see another value
      // than the one checked here.
      if (value.includes('\0') || !value.isWellFormed()) {
        throw fail('holds a character that cannot be passed on');
      }
      if ([...value].length > param.max_length) {
        throw fail(`must be at most ${param.max_length} characters`);
      }
      if (param.pattern && !wholePattern(param.pattern).test(value)) {
        throw fail(`must match ${param.pattern}`);
      }
      if (param.enum && !param.enum.includes(value)) {
        throw fail(`must be one of: ${param.enum.join(', ')}`);
      }
      return value;
  }
}

/**
 * Applies to numbers as well: a CLI reads "-5" as a flag too. Also applies
 * after "--", since not every CLI honors it.
 */
function renderBare(name: string, value: Value): string {
  const text = String(value);
  if (text.startsWith('-')) {
    throw new ArgumentError(`${name} must not start with "-"`);
  }
  return text;
}

function renderOptional(flag: string, value?: Value): string | undefined {
  if (value === undefined || value === false) return undefined;
  return value === true ? flag : `${flag}=${value}`;
}

function requireValue(values: Values, name: string): Value {
  const value = values.get(name);
  if (value === undefined) throw new ArgumentError(`${name} is required`);
  return value;
}

/** Limits hold for the whole value, also if the pattern forgets ^ and $. */
function wholePattern(pattern: string): RegExp {
  return new RegExp(`^(?:${pattern})$`, 'u');
}

function placeholdersIn(json: Json): string[] {
  if (typeof json === 'string') {
    const name = WHOLE_PLACEHOLDER.exec(json)?.[1];
    if (name !== undefined) return [name];
    if (ANY_PLACEHOLDER.test(json)) {
      throw new Error(`"${json}": a placeholder must be a whole JSON value`);
    }
    return [];
  }
  if (typeof json !== 'object' || json === null) return [];
  const key = Object.keys(json).find((name) => ANY_PLACEHOLDER.test(name));
  if (key !== undefined && !Array.isArray(json)) {
    throw new Error(`"${key}": a placeholder cannot be a JSON key`);
  }
  return Object.values(json).flatMap(placeholdersIn);
}

function fill(json: Json, values: Values): Json {
  if (typeof json === 'string') {
    const name = WHOLE_PLACEHOLDER.exec(json)?.[1];
    return name === undefined ? json : requireValue(values, name);
  }
  if (typeof json !== 'object' || json === null) return json;
  if (Array.isArray(json)) return json.map((item) => fill(item, values));
  return Object.fromEntries(
    Object.entries(json).map(([key, item]) => [key, fill(item, values)]),
  );
}

function checkLimits(name: string, param: ParamDefinition): void {
  if (param.type === 'string' && param.pattern) {
    try {
      // On its own first, so that "a)|(b" cannot escape the group around it.
      new RegExp(param.pattern, 'u');
      wholePattern(param.pattern);
    } catch {
      throw new Error(`param "${name}": the pattern is not a valid expression`);
    }
  }
  if (param.type === 'decimal') {
    for (const limit of [param.min, param.max]) {
      if (limit === undefined) continue;
      if (
        Number(limit.toFixed(param.decimals)) !== limit ||
        !Number.isSafeInteger(toUnits(limit, param.decimals))
      ) {
        throw new Error(
          `param "${name}": the limit ${limit} does not fit ${param.decimals} decimals`,
        );
      }
    }
  }
  if (param.type !== 'string' && param.type !== 'boolean') {
    const { min = Number.NEGATIVE_INFINITY, max = Number.POSITIVE_INFINITY } =
      param;
    if (min > max) throw new Error(`param "${name}": min is above max`);
  }
  if (param.type === 'boolean' || param.type === 'decimal') return;
  for (const value of param.enum ?? []) {
    try {
      checkValue(name, param, value);
    } catch {
      throw new Error(`param "${name}": enum value ${value} breaks its limits`);
    }
  }
}

/** Given twice, which value counts is up to the CLI. */
function checkFlagsAreUnique(
  flags: readonly string[],
  args: readonly ArgDefinition[],
): void {
  const literal = args
    .filter((arg) => typeof arg === 'string')
    .filter((arg) => arg.startsWith('--') && !ANY_PLACEHOLDER.test(arg))
    .map((arg) => arg.split('=', 1)[0]);
  const twice = flags.find(
    (flag, index) => flags.indexOf(flag) !== index || literal.includes(flag),
  );
  if (twice) throw new Error(`${twice} is given twice`);
}

/** A schema cannot limit a number that is sent as text, so the words do it. */
function describeDecimal(param: DecimalDefinition): PropertySchema {
  const { decimals, min, max } = param;
  const example = (12).toFixed(decimals);
  const rules = [
    `Text with exactly ${decimals} decimals, such as "${example}"`,
  ];
  if (min !== undefined) rules.push(`at least ${min.toFixed(decimals)}`);
  if (max !== undefined) rules.push(`at most ${max.toFixed(decimals)}`);
  return {
    type: 'string',
    description: [param.description, `${rules.join(', ')}.`]
      .filter(Boolean)
      .join(' '),
    pattern: decimalPattern(decimals).source,
  };
}

function describe(param: ParamDefinition): PropertySchema {
  if (param.type === 'decimal') return describeDecimal(param);
  const schema: PropertySchema = { type: param.type };
  if (param.description) schema.description = param.description;
  if (param.type === 'boolean') return schema;
  if (param.enum) schema.enum = param.enum;
  if (param.type === 'string') {
    schema.maxLength = param.max_length;
    if (param.pattern) schema.pattern = wholePattern(param.pattern).source;
    return schema;
  }
  if (param.min !== undefined) schema.minimum = param.min;
  if (param.max !== undefined) schema.maximum = param.max;
  return schema;
}
