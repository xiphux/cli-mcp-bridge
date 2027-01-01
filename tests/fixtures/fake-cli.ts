#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

/**
 * Stands in for a real CLI. FAKE_MODE picks what it does. By default it
 * reports exactly what it received, and, like many CLIs, it accepts the global
 * option --server-url anywhere on the command line.
 */
const { FAKE_MODE: mode = 'report', FAKE_FILE: file = '' } = process.env;
const forever = () => setInterval(() => {}, 1000);

switch (mode) {
  case 'report': {
    const { values, positionals } = parseArgs({
      strict: false,
      allowPositionals: true,
      options: {
        'server-url': { type: 'string' },
        data: { type: 'string' },
        limit: { type: 'string' },
      },
    });
    console.log(
      JSON.stringify({
        argv: process.argv.slice(2),
        positionals,
        data: values.data,
        sendsTokenTo: values['server-url'] ?? process.env.SERVICE_URL,
        env: process.env,
        cwd: process.cwd(),
        stdin: readFileSync(0, 'utf8'),
      }),
    );
    break;
  }
  case 'hang':
    writeFileSync(file, 'started');
    forever();
    break;
  case 'clean-up':
    process.on('SIGTERM', () => {
      writeFileSync(file, 'cleaned up');
      process.exit(0);
    });
    writeFileSync(file, 'started');
    forever();
    break;
  case 'ignore-sigterm':
    process.on('SIGTERM', () => {});
    writeFileSync(file, 'started');
    forever();
    break;
  case 'hang-with-child': {
    const child = spawn('sleep', ['300'], { stdio: 'inherit' });
    writeFileSync(file, String(child.pid));
    forever();
    break;
  }
  case 'leave-child-behind': {
    const child = spawn('sleep', ['300'], { stdio: 'inherit' });
    writeFileSync(file, String(child.pid));
    console.log('done');
    process.exit(0);
    break;
  }
  case 'append':
    writeFileSync(file, `${process.argv.at(-1)}\n`, { flag: 'a' });
    await new Promise((resolve) => setTimeout(resolve, 300));
    break;
  case 'print':
    process.stdout.write(process.env.FAKE_STDOUT ?? '');
    process.stderr.write(process.env.FAKE_STDERR ?? '');
    process.exitCode = Number(process.env.FAKE_EXIT ?? 0);
    break;
  default:
    throw new Error(`unknown FAKE_MODE ${mode}`);
}
