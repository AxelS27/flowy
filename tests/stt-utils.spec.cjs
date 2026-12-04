const test = require('node:test');
const assert = require('node:assert/strict');

const { BUILTIN_APP_KEYTERMS, MAX_KEYTERMS, buildKeyterms } = require('../dist-electron/backend/stt/keyterms.js');
const { normalizeForWer, computeWer } = require('../dist-electron/backend/stt/wer.js');

test('buildKeyterms puts routine names first, dedupes case-insensitively, ignores non-strings', () => {
  assert.deepEqual(
    buildKeyterms(['Start Work', ' start  work ', 'Tidur', 42]),
    ['Start Work', 'Tidur', ...BUILTIN_APP_KEYTERMS],
  );
});

test('buildKeyterms falls back to built-ins for non-arrays', () => {
  assert.deepEqual(buildKeyterms(null), [...BUILTIN_APP_KEYTERMS]);
  assert.deepEqual(buildKeyterms('x'), [...BUILTIN_APP_KEYTERMS]);
});

test('buildKeyterms drops empty and overlong entries', () => {
  assert.deepEqual(buildKeyterms(['', '   ', 'x'.repeat(51)]), [...BUILTIN_APP_KEYTERMS]);
  assert.ok(buildKeyterms(['x'.repeat(50)]).includes('x'.repeat(50)));
});

test('buildKeyterms caps at MAX_KEYTERMS', () => {
  const names = Array.from({ length: 60 }, (_, i) => `routine ${i}`);
  assert.equal(MAX_KEYTERMS, 50);
  assert.equal(buildKeyterms(names).length, 50);
});

test('normalizeForWer lowercases and strips punctuation', () => {
  assert.deepEqual(normalizeForWer('Buka  Spotify!'), ['buka', 'spotify']);
  assert.deepEqual(normalizeForWer('  '), []);
});

test('computeWer identical text is 0', () => {
  assert.equal(computeWer('speech recognition', 'speech recognition').wer, 0);
});

test('computeWer substitution', () => {
  const r = computeWer('artificial intelligence', 'artificial intelligent');
  assert.equal(r.wer, 0.5);
  assert.equal(r.substitutions, 1);
  assert.equal(r.deletions, 0);
  assert.equal(r.insertions, 0);
});

test('computeWer deletion', () => {
  const r = computeWer('natural language processing', 'natural processing');
  assert.equal(r.deletions, 1);
  assert.ok(Math.abs(r.wer - 1 / 3) < 1e-9);
});

test('computeWer ignores punctuation and case', () => {
  assert.equal(computeWer('buka Spotify!', 'buka spotify').wer, 0);
});

test('computeWer insertion', () => {
  assert.equal(computeWer('a b', 'a x b').insertions, 1);
});

test('computeWer empty reference', () => {
  assert.equal(computeWer('', '').wer, 0);
  assert.equal(computeWer('', 'hi').wer, 1);
});
