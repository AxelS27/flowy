const test = require('node:test');
const assert = require('node:assert/strict');

const {
  buildDeepgramListenUrl,
  parseDeepgramMessage,
  DeepgramStreamingProvider,
  mapConnectError,
  describeSocketDrop,
} = require('../dist-electron/backend/stt/providers/deepgramStreaming.js');

test('buildDeepgramListenUrl includes streaming params and one keyterm per term', () => {
  const url = buildDeepgramListenUrl({
    model: 'nova-3',
    language: 'id',
    sampleRate: 16000,
    keyterms: ['Start Work', 'VS Code'],
  });
  assert.ok(url.startsWith('wss://api.deepgram.com/v1/listen?'));
  for (const part of [
    'model=nova-3',
    'language=id',
    'encoding=linear16',
    'sample_rate=16000',
    'channels=1',
    'interim_results=true',
    'smart_format=true',
    'vad_events=true',
    'utterance_end_ms=1000',
    'keyterm=Start%20Work',
    'keyterm=VS%20Code',
  ]) {
    assert.ok(url.includes(part), `missing ${part} in ${url}`);
  }
});

test('parseDeepgramMessage maps a Results message to a transcript event', () => {
  const raw = JSON.stringify({
    type: 'Results',
    start: 1.5,
    duration: 0.9,
    is_final: false,
    channel: {
      alternatives: [
        {
          transcript: 'buka spotify',
          words: [
            { word: 'buka', punctuated_word: 'Buka', start: 1.5, end: 1.8 },
            { word: 'spotify', start: 1.9, end: 2.4 },
          ],
        },
      ],
    },
  });
  assert.deepEqual(parseDeepgramMessage(raw), {
    type: 'transcript',
    text: 'buka spotify',
    isFinal: false,
    start: 1.5,
    duration: 0.9,
    words: [
      { word: 'Buka', start: 1.5, end: 1.8 },
      { word: 'spotify', start: 1.9, end: 2.4 },
    ],
  });
});

test('parseDeepgramMessage maps SpeechStarted and UtteranceEnd', () => {
  assert.deepEqual(
    parseDeepgramMessage(JSON.stringify({ type: 'SpeechStarted', timestamp: 3.2 })),
    { type: 'speech-started', timestamp: 3.2 },
  );
  assert.deepEqual(
    parseDeepgramMessage(JSON.stringify({ type: 'UtteranceEnd', last_word_end: 4.1 })),
    { type: 'utterance-end', lastWordEnd: 4.1 },
  );
});

test('parseDeepgramMessage returns null for Metadata, unknown types and invalid JSON', () => {
  assert.equal(parseDeepgramMessage('{"type":"Metadata"}'), null);
  assert.equal(parseDeepgramMessage('{"type":"Whatever"}'), null);
  assert.equal(parseDeepgramMessage('not json'), null);
});

test('DeepgramStreamingProvider.isConfigured reflects the api key', () => {
  assert.equal(new DeepgramStreamingProvider({ apiKey: '' }).isConfigured(), false);
  assert.equal(new DeepgramStreamingProvider({ apiKey: 'k' }).isConfigured(), true);
});

test('mapConnectError keeps the HTTP status for unmapped codes', () => {
  const e = mapConnectError(undefined, 400, 'bad keyterm');
  assert.equal(e.code, 'PROVIDER_ERROR');
  assert.equal(e.statusCode, 400);
  assert.match(e.message, /400/);
  assert.match(e.message, /bad keyterm/);
  assert.doesNotMatch(e.message, /undefined/);
});

test('mapConnectError maps auth, rate limit and offline', () => {
  assert.equal(mapConnectError(undefined, 401).code, 'AUTHENTICATION');
  assert.equal(mapConnectError(undefined, 403).statusCode, 403);
  assert.equal(mapConnectError(undefined, 429).code, 'RATE_LIMITED');
  assert.equal(mapConnectError({ code: 'ENOTFOUND' }).code, 'OFFLINE');
});

test('describeSocketDrop reads as a dropped connection for raw socket errors', () => {
  const err = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
  const msg = describeSocketDrop(err);
  assert.ok(msg.startsWith('Koneksi Deepgram terputus'), msg);
  assert.ok(msg.includes('ECONNRESET'));
  assert.equal(describeSocketDrop(new Error('')), 'Koneksi Deepgram terputus.');
});
