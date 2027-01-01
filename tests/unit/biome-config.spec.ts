import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const ROOT = join(import.meta.dirname, '../..');

const PLANTED = [
  ['nursery/noFloatingPromises', 'load();'],
  ['nursery/noMisusedPromises', 'if (promise) use(1);'],
] as const;

interface Report {
  diagnostics: { category: string }[];
}

/** Lints one file holding `code` with the project's configuration. */
function lint(code: string): string[] {
  const scratch = mkdtempSync(join(tmpdir(), 'biome-config-'));
  try {
    copyFileSync(join(ROOT, 'biome.jsonc'), join(scratch, 'biome.jsonc'));
    writeFileSync(
      join(scratch, 'planted.ts'),
      `declare const promise: Promise<number>;
declare function load(): Promise<number>;
declare function use(value: unknown): void;
use([promise, load]);
${code}
`,
    );
    const { stdout, stderr } = spawnSync(
      join(ROOT, 'node_modules/.bin/biome'),
      ['lint', '--reporter=json', '--vcs-enabled=false'],
      { cwd: scratch, encoding: 'utf8', timeout: 30_000 },
    );
    assert.ok(stdout, `biome gave no report: ${stderr}`);
    const report = JSON.parse(stdout) as Report;
    return report.diagnostics.map((d) => d.category);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

for (const [rule, code] of PLANTED) {
  test(`biome.jsonc still reports ${rule}`, () => {
    assert.ok(lint(code).includes(`lint/${rule}`));
  });
}

test('the planted code is clean apart from its violation', () => {
  assert.deepEqual(lint(''), []);
});
