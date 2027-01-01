import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Redactor } from '../../src/redact.ts';

test('every occurrence is removed', () => {
  const redactor = new Redactor(['hunter22']);
  assert.equal(
    redactor.redact('hunter22 and xhunter22x'),
    '[redacted] and x[redacted]x',
  );
});

test('a secret is found inside JSON and URLs', () => {
  const secret = 'a"b/c d\n';
  const redactor = new Redactor([secret]);
  assert.equal(
    redactor.redact(JSON.stringify({ token: secret })),
    '{"token":"[redacted]"}',
  );
  assert.equal(
    redactor.redact(`http://host/?t=${encodeURIComponent(secret)}`),
    'http://host/?t=[redacted]',
  );
});

test('characters with a meaning in expressions are taken literally', () => {
  const redactor = new Redactor(['a.c+(x)|$&']);
  assert.equal(redactor.redact('abc a.c+(x)|$&'), 'abc [redacted]');
});

test('a secret that begins with another is removed whole', () => {
  const redactor = new Redactor(['secret', 'secret-and-more']);
  assert.equal(redactor.redact('secret-and-more'), '[redacted]');
});

test('a secret that is part of the marker does not garble it', () => {
  const redactor = new Redactor(['topsecret', 'redacted']);
  assert.equal(redactor.redact('topsecret'), '[redacted]');
});

test('without secrets the text is unchanged', () => {
  const redactor = new Redactor(['']);
  assert.equal(redactor.redact('text'), 'text');
  assert.equal(redactor.longest, 0);
});
