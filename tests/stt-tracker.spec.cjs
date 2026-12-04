const test = require('node:test');
const assert = require('node:assert/strict');

const { TranscriptTracker } = require('../dist-electron/backend/stt/transcriptTracker.js');

function make(overrides = {}) {
  return new TranscriptTracker({ pauseAfterMs: 2000, maxChars: 2000, audioStartWallMs: 0, ...overrides });
}

function t(text, isFinal, start, duration, words = []) {
  return { type: 'transcript', text, isFinal, start, duration, words };
}

test('appends finals and replaces partials', () => {
  const tr = make();
  tr.applyTranscript(t('buka', false, 0, 0.5), 0);
  assert.deepEqual(
    { f: tr.snapshot().finalText, i: tr.snapshot().interimText },
    { f: '', i: 'buka' },
  );
  tr.applyTranscript(t('buka spotify', true, 0, 1), 0);
  assert.equal(tr.snapshot().finalText, 'buka spotify');
  assert.equal(tr.snapshot().interimText, '');
  tr.applyTranscript(t('terus', false, 1, 0.5), 0);
  assert.equal(tr.snapshot().interimText, 'terus');
  tr.applyTranscript(t('terus start', true, 1, 1), 0);
  assert.equal(tr.snapshot().finalText, 'buka spotify terus start');
  assert.equal(tr.snapshot().interimText, '');
});

test('computes latency from audio timeline', () => {
  const tr = make({ audioStartWallMs: 1000 });
  tr.applyTranscript(t('a', false, 1.0, 0.5), 2800);
  assert.equal(tr.snapshot().latencyMs, 300);
  assert.deepEqual(tr.metrics().partialLatencyMs, [300]);
});

test('latency readout is median of last 10 partials', () => {
  const tr = make();
  for (let i = 1; i <= 12; i++) tr.applyTranscript(t('a', false, 0, 0), i * 100);
  assert.equal(tr.snapshot().latencyMs, 750);
});

test('does not pause before the first word', () => {
  const tr = make();
  tr.onAudioProgress(5.0);
  assert.equal(tr.paused, false);
});

function pausedTracker() {
  const tr = make();
  tr.applyTranscript(t('halo', false, 0.5, 0.7, [{ word: 'halo', start: 0.5, end: 1.2 }]), 0);
  tr.onAudioProgress(3.1);
  assert.equal(tr.paused, false);
  tr.onAudioProgress(3.2);
  return tr;
}

test('pauses after 2 s of silence after last word', () => {
  const tr = pausedTracker();
  assert.equal(tr.paused, true);
  assert.deepEqual(tr.metrics().pauses, [{ startSec: 1.2, endSec: null }]);
});

test('resumes on new word and records pause', () => {
  const tr = pausedTracker();
  tr.applyTranscript(t('lagi', false, 4.0, 0.3, [{ word: 'lagi', start: 4.0, end: 4.3 }]), 0);
  assert.equal(tr.paused, false);
  assert.deepEqual(tr.metrics().pauses, [{ startSec: 1.2, endSec: 4.0 }]);
});

test('resumes on speech-started', () => {
  const tr = pausedTracker();
  tr.applySpeechStarted(3.9);
  assert.equal(tr.paused, false);
  assert.equal(tr.metrics().pauses[0].endSec, 3.9);
});

test('finalizeText includes trailing partial', () => {
  const tr = make();
  tr.applyTranscript(t('buka spotify', true, 0, 1), 0);
  tr.applyTranscript(t('terus start', false, 1, 1), 0);
  assert.equal(tr.finalizeText(), 'buka spotify terus start');
});

test('caps final text', () => {
  const tr = make({ maxChars: 10 });
  tr.applyTranscript(t('abcdefghijklmno', true, 0, 1), 0);
  assert.equal(tr.finalizeText().length, 10);
});

test('speech-started resume does not immediately re-pause', () => {
  const tr = pausedTracker();
  tr.applySpeechStarted(3.9);
  tr.onAudioProgress(4.0);
  assert.equal(tr.paused, false);
  assert.equal(tr.metrics().pauses.length, 1);
});

test('repeated audio progress while paused keeps a single pause entry', () => {
  const tr = pausedTracker();
  for (let s = 3.3; s < 5; s += 0.1) tr.onAudioProgress(s);
  assert.equal(tr.paused, true);
  assert.equal(tr.metrics().pauses.length, 1);
});

test('does not pause on a retracted interim with no text on screen', () => {
  const tr = make();
  tr.applyTranscript(t('halo', false, 0.5, 0.7, [{ word: 'halo', start: 0.5, end: 1.2 }]), 0);
  tr.applyTranscript(t('', false, 0.5, 1.0), 0);
  tr.onAudioProgress(3.5);
  assert.equal(tr.paused, false);
  assert.deepEqual(tr.metrics().pauses, []);

  // Once real text is on screen again, silence pauses as usual.
  tr.applyTranscript(t('halo', true, 3.0, 0.6, [{ word: 'halo', start: 3.0, end: 3.6 }]), 0);
  tr.onAudioProgress(5.6);
  assert.equal(tr.paused, true);
});

test('empty Results add no latency samples', () => {
  const tr = make({ audioStartWallMs: 0 });
  tr.applyTranscript(t('', false, 0, 1), 5000);
  tr.applyTranscript(t('   ', true, 0, 1), 5000);
  assert.deepEqual(tr.metrics().partialLatencyMs, []);
  assert.deepEqual(tr.metrics().finalLatencyMs, []);
  assert.equal(tr.snapshot().latencyMs, null);
  tr.applyTranscript(t('a', false, 0, 1), 1300);
  assert.deepEqual(tr.metrics().partialLatencyMs, [300]);
});
