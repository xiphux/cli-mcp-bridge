import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { ConfigError, loadConfig, readPort } from '../../src/config.ts';
import {
  EMPTY_DIRECTORY,
  ENV,
  FAKE_CLI,
  SECRET,
  scratchFile,
  TOKEN,
} from '../fixtures/setup.ts';

const SERVER = `[server]
token_env = "BRIDGE_TOKEN"
working_directory = "${EMPTY_DIRECTORY}"
`;
const CLI = `[[cli]]
name = "fake"
command = "${FAKE_CLI}"
`;
const TOOL = `[[cli.tool]]
name = "list"
description = "Lists things"
args = ["list"]
`;
const VALID = SERVER + CLI + TOOL;

const load = (text: string, env: Record<string, string | undefined> = ENV) =>
  loadConfig(text, env);

function refuses(text: string, message: RegExp, env?: typeof ENV): void {
  assert.throws(
    () => load(text, env),
    (error) => error instanceof ConfigError && message.test(error.message),
  );
}

test('a minimal configuration gets the defaults', () => {
  const config = load(VALID);
  assert.equal(config.port, 8080);
  assert.equal(config.token, TOKEN);
  assert.deepEqual(config.warnings, []);
  const tool = config.tools.get('fake_list');
  assert.equal(tool?.readOnly, false);
  assert.equal(tool?.cli.timeoutMs, 25_000);
  assert.equal(tool?.cli.maxConcurrent, 1);
});

describe('unknown keys stop startup', () => {
  for (const [where, text] of [
    ['top level', `discover = true\n${VALID}`],
    ['server', VALID.replace('token_env', 'host = "x"\ntoken_env')],
    ['cli', `${SERVER}${CLI}shell = true\n${TOOL}`],
    ['tool', `${VALID}readonly = true\n`],
    [
      'param',
      `${VALID}params.a = { type = "string", flag = "--a", regex = "x" }\n`,
    ],
    [
      'limit of another type',
      `${VALID}params.a = { type = "string", flag = "--a", min = 1 }\n`,
    ],
    [
      'args',
      VALID.replace('["list"]', '[{ flag = "--a", json = 1, text = "x" }]'),
    ],
  ] as const) {
    test(where, () => refuses(text, /nrecognized key|nvalid input/));
  }
});

describe('invalid definitions stop startup', () => {
  for (const [name, text, message] of [
    ['broken TOML', 'a = ', /not valid TOML/],
    ['no cli', SERVER, /cli/],
    ['no tools', SERVER + CLI, /tool/],
    ['same tool twice', VALID + TOOL, /"fake_list": defined twice/],
    ['same cli twice', VALID + CLI + TOOL, /"fake": defined twice/],
    [
      'too long a name',
      VALID.replace('"list"', `"${'a'.repeat(60)}"`),
      /longer than 64/,
    ],
    ['name clients would change', VALID.replace('"list"', '"a.b"'), /name/],
    [
      'undeclared placeholder',
      VALID.replace('["list"]', '["{id}"]'),
      /"fake_list": \{id\} is not in params/,
    ],
    [
      'short optional flag',
      `${VALID}params.a = { type = "string", flag = "-a" }\n`,
      /must look like/,
    ],
    [
      'unknown command',
      VALID.replace(FAKE_CLI, 'no-such-program'),
      /neither an absolute path/,
    ],
    [
      'relative command',
      VALID.replace(FAKE_CLI, './fake-cli'),
      /neither an absolute path/,
    ],
    [
      'a command that is a directory',
      VALID.replace(FAKE_CLI, '/usr'),
      /neither an absolute path/,
    ],
  ] as const) {
    test(name, () => refuses(text, message));
  }
});

describe('the bridge token', () => {
  for (const token of [undefined, '', 'too-short']) {
    test(`${JSON.stringify(token)} stops startup, without being shown`, () => {
      const env = { ...ENV, BRIDGE_TOKEN: token } as typeof ENV;
      refuses(
        VALID,
        /^the bridge token BRIDGE_TOKEN is (not set|shorter than 32 characters)$/,
        env,
      );
    });
  }

  test('cannot be passed on to a CLI', () => {
    refuses(
      `${SERVER}${CLI}env_from = ["BRIDGE_TOKEN"]\n${TOOL}`,
      /must not pass on the bridge token/,
    );
  });
});

describe('the environment of a CLI', () => {
  const withEnv = (lines: string) => SERVER + CLI + lines + TOOL;

  test('holds PATH, HOME and what the configuration names', () => {
    const config = load(
      withEnv('env_from = ["SERVICE_TOKEN"]\nenv = { CACHE = "/cache" }\n'),
    );
    assert.deepEqual(config.tools.get('fake_list')?.cli.env, {
      PATH: ENV.PATH,
      HOME: ENV.HOME,
      SERVICE_TOKEN: SECRET,
      CACHE: '/cache',
    });
    assert.deepEqual(config.secrets, [TOKEN, SECRET]);
  });

  test('a missing variable stops startup', () => {
    refuses(withEnv('env_from = ["MISSING"]\n'), /MISSING is not set/);
  });

  test('a variable set twice stops startup', () => {
    refuses(
      withEnv('env_from = ["SERVICE_TOKEN"]\nenv = { SERVICE_TOKEN = "x" }\n'),
      /SERVICE_TOKEN is set more than once/,
    );
  });

  test('a short secret gives a warning that does not show it', () => {
    const { warnings } = load(withEnv('env_from = ["SHORT"]\n'), {
      ...ENV,
      SHORT: 'zq9',
    });
    assert.equal(warnings.length, 1);
    assert.match(warnings[0] ?? '', /SHORT is so short/);
    assert.doesNotMatch(warnings[0] ?? '', /zq9/);
  });
});

describe('the working directory', () => {
  const inDirectory = (path: string) => VALID.replace(EMPTY_DIRECTORY, path);

  test('must exist', () => refuses(inDirectory('/no/such'), /not a readable/));

  test('must be absolute', () => refuses(inDirectory('.'), /absolute path/));

  test('must not be writable', () => {
    const path = scratchFile();
    mkdirSync(path);
    refuses(inDirectory(path), /is writable/);
  });

  test('must be empty', () => {
    const path = scratchFile();
    mkdirSync(path);
    writeFileSync(join(path, 'config.json'), '{}');
    chmodSync(path, 0o555);
    try {
      refuses(inDirectory(path), /is not empty/);
    } finally {
      chmodSync(path, 0o755);
    }
  });
});

test('a long tool name gives a warning', () => {
  const { warnings } = load(VALID.replace('"list"', `"${'a'.repeat(40)}"`));
  assert.match(warnings.join(), /may cut this name/);
});

test('the port can be read without any secret', () => {
  assert.equal(
    readPort(VALID.replace('token_env', 'port = 9000\ntoken_env')),
    9000,
  );
});
