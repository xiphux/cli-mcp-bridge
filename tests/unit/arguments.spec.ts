import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ArgumentError, compileArguments } from '../../src/arguments.ts';
import type { ArgDefinition, ParamDefinition } from '../../src/config.ts';

const text = (limits: object = {}): ParamDefinition => ({
  type: 'string',
  max_length: 1000,
  ...limits,
});
const integer = (limits: object = {}): ParamDefinition => ({
  type: 'integer',
  ...limits,
});

const money = (limits: object = {}): ParamDefinition => ({
  type: 'decimal',
  decimals: 2,
  negate: true,
  ...limits,
});

function build(
  args: ArgDefinition[],
  params: Record<string, ParamDefinition>,
  input: unknown,
): string[] {
  return compileArguments(args, params).build(input);
}

function refuses(
  params: Record<string, ParamDefinition>,
  input: unknown,
  message: RegExp,
  args: ArgDefinition[] = Object.keys(params).map((name) => `{${name}}`),
): void {
  assert.throws(
    () => build(args, params, input),
    (error) => error instanceof ArgumentError && message.test(error.message),
  );
}

const HOSTILE = [
  '-x',
  '--server-url=http://other-host',
  '--server-url http://other-host',
  'two words',
  `"double" and 'single'`,
  'line one\nline two\r\n--server-url=http://other-host',
  '$(id) `id` ; id && id | id > /tmp/x',
  '{id}',
  '\\',
  '',
  '＿ünïcödé 💧',
];

describe('a value stays inside its argument', () => {
  for (const value of HOSTILE) {
    const shown = JSON.stringify(value);

    test(`after --flag=: ${shown}`, () => {
      assert.deepEqual(
        build(['set', '--name={v}', '--', 'end'], { v: text() }, { v: value }),
        ['set', `--name=${value}`, '--', 'end'],
      );
    });

    test(`as an optional flag: ${shown}`, () => {
      assert.deepEqual(
        build(['set'], { v: text({ flag: '--name' }) }, { v: value }),
        ['set', `--name=${value}`],
      );
    });

    test(`in JSON: ${shown}`, () => {
      const args = build(
        [{ flag: '--data', json: { fixed: 1, list: ['{v}'], name: '{v}' } }],
        { v: text() },
        { v: value },
      );
      assert.equal(args.length, 1);
      const json = args[0]?.replace(/^--data=/, '') ?? '';
      assert.deepEqual(JSON.parse(json), {
        fixed: 1,
        list: [value],
        name: value,
      });
    });

    test(`bare: ${shown}`, () => {
      const params = { v: text() };
      if (value.startsWith('-')) {
        refuses(params, { v: value }, /must not start with "-"/, ['{v}']);
        refuses(params, { v: value }, /must not start with "-"/, ['--', '{v}']);
      } else {
        assert.deepEqual(build(['get', '{v}'], params, { v: value }), [
          'get',
          value,
        ]);
      }
    });
  }

  test('a JSON value cannot add a field', () => {
    const [argument] = build(
      [{ flag: '--data', json: { note: '{v}' } }],
      { v: text() },
      { v: '","amount":-1,"x":"' },
    );
    assert.deepEqual(
      Object.keys(JSON.parse(argument?.slice('--data='.length) ?? '')),
      ['note'],
    );
  });

  test('a bare negative number is refused, since it reads as a flag', () => {
    refuses({ n: integer() }, { n: -5 }, /must not start with "-"/);
  });
});

describe('only declared parameters', () => {
  const params = { id: text(), limit: integer({ flag: '--limit' }) };
  const args = ['get', '{id}'];

  for (const name of [
    'args',
    'ID',
    '--server-url',
    'toString',
    'constructor',
  ]) {
    test(`${name} is rejected, not ignored`, () => {
      refuses(params, { id: 'a', [name]: 'x' }, /is not a parameter/, args);
    });
  }

  test('__proto__ is rejected', () => {
    const input = JSON.parse('{"id":"a","__proto__":{"limit":1}}');
    refuses(params, input, /is not a parameter/, args);
  });

  test('a missing required parameter is rejected', () => {
    refuses(params, {}, /id is required/, args);
  });

  for (const input of [null, [], ['a'], 'id', 1, undefined]) {
    test(`${JSON.stringify(input)} instead of an object is rejected`, () => {
      refuses(params, input, /must be an object/, args);
    });
  }
});

describe('types are checked and never converted', () => {
  for (const value of ['5', 1.5, null, true, [5], Number.NaN, 2 ** 53]) {
    test(`integer refuses ${JSON.stringify(value)}`, () => {
      refuses({ v: integer() }, { v: value }, /must be an integer/);
    });
  }
  for (const value of ['5', Number.POSITIVE_INFINITY, null]) {
    test(`number refuses ${String(value)}`, () => {
      refuses({ v: { type: 'number' } }, { v: value }, /must be a number/);
    });
  }
  for (const value of ['true', 0, null]) {
    test(`boolean refuses ${JSON.stringify(value)}`, () => {
      refuses({ v: { type: 'boolean' } }, { v: value }, /must be a boolean/);
    });
  }
  for (const value of [5, null, ['a'], { a: 1 }, true]) {
    test(`string refuses ${JSON.stringify(value)}`, () => {
      refuses({ v: text() }, { v: value }, /must be a string/);
    });
  }
  for (const value of ['a\0b', 'a\ud800b']) {
    test(`string refuses ${JSON.stringify(value)}`, () => {
      refuses({ v: text() }, { v: value }, /cannot be passed on/);
    });
  }
});

describe('limits', () => {
  test('min and max include their own value', () => {
    const params = { n: integer({ min: -50, max: -1 }) };
    const args = ['--n={n}'];
    assert.deepEqual(build(args, params, { n: -50 }), ['--n=-50']);
    assert.deepEqual(build(args, params, { n: -1 }), ['--n=-1']);
    refuses(params, { n: -51 }, /at least -50/, args);
    refuses(params, { n: 0 }, /at most -1/, args);
  });

  test('enum allows only what it lists', () => {
    const params = { id: text({ enum: ['one', 'two'] }) };
    assert.deepEqual(build(['{id}'], params, { id: 'two' }), ['two']);
    refuses(params, { id: 'three' }, /one of: one, two/);
    refuses(params, { id: 'One' }, /one of/);
    refuses({ n: integer({ enum: [1, 2] }) }, { n: 3 }, /one of: 1, 2/);
  });

  test('a pattern has to match the whole value', () => {
    for (const pattern of ['[a-z]+', '^[a-z]+$', '^[a-z]+', 'b|[a-z]+']) {
      const params = { id: text({ pattern }) };
      assert.deepEqual(build(['{id}'], params, { id: 'abc' }), ['abc']);
      refuses(params, { id: 'abc 1' }, /must match/);
      refuses(params, { id: 'abc\n' }, /must match/);
    }
  });

  test('max_length counts characters', () => {
    const params = { id: text({ max_length: 2 }) };
    assert.deepEqual(build(['{id}'], params, { id: '💧💧' }), ['💧💧']);
    refuses(params, { id: 'abc' }, /at most 2 characters/);
  });
});

describe('a decimal', () => {
  const args = [{ flag: '--data', json: { amount: '{v}' } }];
  const sent = (value: unknown, limits?: object) =>
    build(args, { v: money(limits) }, { v: value })[0];

  for (const [value, units] of [
    ['440.00', -44000],
    ['0.07', -7],
    ['1.10', -110],
    ['-5.00', 500],
    ['0.00', 0],
    ['-0.00', 0],
    ['90071992547409.91', -Number.MAX_SAFE_INTEGER],
  ] as const) {
    test(`${value} becomes ${units}`, () => {
      assert.equal(sent(value), `--data={"amount":${units}}`);
    });
  }

  test('keeps its sign unless it is negated', () => {
    assert.equal(sent('4.50', { negate: false }), '--data={"amount":450}');
  });

  for (const value of [
    440,
    -44000,
    '44000',
    '440',
    '440.0',
    '440.000',
    '.50',
    '007.00',
    '+1.00',
    '1,000.00',
    '$1.00',
    '1e2.00',
    ' 1.00',
    '1.00\n',
    '٤.٠٠',
    '',
    null,
  ]) {
    test(`refuses ${JSON.stringify(value)}`, () => {
      refuses({ v: money() }, { v: value }, /exactly 2 decimals/, args);
    });
  }

  test('refuses what a number cannot hold exactly', () => {
    const value = '90071992547409.92';
    refuses({ v: money() }, { v: value }, /too large/, args);
  });

  test('has limits in the units of the model', () => {
    const limits = { min: 1.15, max: 300 };
    assert.equal(sent('1.15', limits), '--data={"amount":-115}');
    assert.equal(sent('300.00', limits), '--data={"amount":-30000}');
    const params = { v: money(limits) };
    refuses(params, { v: '1.14' }, /at least 1\.15/, args);
    refuses(params, { v: '300.01' }, /at most 300\.00/, args);
    refuses(params, { v: '-5.00' }, /at least 1\.15/, args);
  });

  test('is refused bare when the CLI would read it as a flag', () => {
    refuses({ v: money() }, { v: '5.00' }, /must not start with "-"/);
  });

  test('tells the client its format and limits', () => {
    const { inputSchema } = compileArguments(['--v={v}'], {
      v: money({ min: 1, max: 300, description: 'In dollars.' }),
    });
    assert.deepEqual(inputSchema.properties.v, {
      type: 'string',
      description:
        'In dollars. Text with exactly 2 decimals, such as "12.00", at least 1.00, at most 300.00.',
      pattern: '^-?(?:0|[1-9][0-9]*)\\.[0-9]{2}$',
    });
  });
});

describe('optional parameters', () => {
  const params: Record<string, ParamDefinition> = {
    limit: integer({ flag: '--limit' }),
    all: { type: 'boolean', flag: '--all' },
    id: text(),
  };
  const args = ['list', '--', '{id}'];

  test('are left out when not supplied', () => {
    assert.deepEqual(build(args, params, { id: 'a' }), ['list', '--', 'a']);
  });

  test('go before "--", where they are still flags', () => {
    assert.deepEqual(build(args, params, { id: 'a', limit: -5, all: true }), [
      'list',
      '--limit=-5',
      '--all',
      '--',
      'a',
    ]);
  });

  test('a false boolean gives no flag', () => {
    assert.deepEqual(
      build(args, params, { id: 'a', all: false }),
      args.with(2, 'a'),
    );
  });
});

describe('definitions that weaken the rules are refused', () => {
  const cases: [
    string,
    ArgDefinition[],
    Record<string, ParamDefinition>,
    RegExp,
  ][] = [
    ['undeclared placeholder', ['{id}'], {}, /\{id\} is not in params/],
    [
      'undeclared placeholder in JSON',
      [{ flag: '--d', json: ['{x}'] }],
      {},
      /not in params/,
    ],
    ['unused parameter', ['get'], { id: text() }, /"id" is not used/],
    ['value that picks the flag', ['--{id}'], { id: text() }, /whole argument/],
    [
      'value that picks the flag name',
      ['--{id}=x'],
      { id: text() },
      /whole argument/,
    ],
    ['short flag', ['-n={id}'], { id: text() }, /whole argument/],
    ['value within an argument', ['a{id}'], { id: text() }, /whole argument/],
    [
      'two values in an argument',
      ['--a={id}{id}'],
      { id: text() },
      /whole argument/,
    ],
    [
      'value within a JSON string',
      [{ flag: '--d', json: 'a {id}' }],
      { id: text() },
      /whole JSON value/,
    ],
    [
      'JSON key',
      [{ flag: '--d', json: { '{id}': 1 } }],
      { id: text() },
      /JSON key/,
    ],
    [
      'flag on a required parameter',
      ['{id}'],
      { id: text({ flag: '--id' }) },
      /cannot have a flag/,
    ],
    [
      'flag after "--"',
      ['--', '--a={id}'],
      { id: text() },
      /--a comes after "--"/,
    ],
    [
      'flag given twice',
      ['--a=1'],
      { id: text({ flag: '--a' }) },
      /--a is given twice/,
    ],
    [
      'optional flag given twice',
      [],
      { a: text({ flag: '--a' }), b: text({ flag: '--a' }) },
      /given twice/,
    ],
    [
      'invalid pattern',
      ['{id}'],
      { id: text({ pattern: '[' }) },
      /not a valid expression/,
    ],
    [
      'pattern that closes its group',
      ['{id}'],
      { id: text({ pattern: 'a)|(.*' }) },
      /not a valid expression/,
    ],
    [
      'empty range',
      ['{n}'],
      { n: integer({ min: 2, max: 1 }) },
      /min is above max/,
    ],
    [
      'empty range of decimals',
      ['{n}'],
      { n: money({ min: 2, max: 1 }) },
      /min is above max/,
    ],
    [
      'limit with too many decimals',
      ['{n}'],
      { n: money({ max: 1.005 }) },
      /does not fit 2 decimals/,
    ],
    [
      'limit beyond what is exact',
      ['{n}'],
      { n: money({ max: 1e20 }) },
      /does not fit 2 decimals/,
    ],
    [
      'enum outside its limits',
      ['{n}'],
      { n: integer({ max: 1, enum: [2] }) },
      /breaks its limits/,
    ],
  ];
  for (const [name, args, params, message] of cases) {
    test(name, () => {
      assert.throws(() => compileArguments(args, params), message);
    });
  }
});

test('the schema tells the client every limit', () => {
  const { inputSchema } = compileArguments(['{id}', '--n={n}'], {
    id: text({ pattern: '[a-z]+', enum: ['a'], description: 'An ID' }),
    n: integer({ min: 1, max: 9 }),
    all: { type: 'boolean', flag: '--all' },
  });
  assert.deepEqual(inputSchema, {
    type: 'object',
    properties: {
      id: {
        type: 'string',
        description: 'An ID',
        enum: ['a'],
        maxLength: 1000,
        pattern: '^(?:[a-z]+)$',
      },
      n: { type: 'integer', minimum: 1, maximum: 9 },
      all: { type: 'boolean' },
    },
    required: ['id', 'n'],
    additionalProperties: false,
  });
});
