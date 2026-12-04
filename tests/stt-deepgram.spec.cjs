const test = require('node:test');
const assert = require('node:assert/strict');

const {
  buildDeepgramListenUrl,
  parseDeepgramMessage,
  DeepgramStreamingProvider,
  mapConnectError,
  describeSocketDrop,
  describeSocketClose,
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

test('buildDeepgramListenUrl sends keyterm only for nova-3 models', () => {
  const base = { language: 'id', sampleRate: 16000, keyterms: ['Start Work', 'Spotify'] };
  const v3 = buildDeepgramListenUrl({ ...base, model: 'nova-3-general' });
  assert.ok(v3.includes('keyterm=Start%20Work') && v3.includes('keyterm=Spotify'), v3);
  assert.ok(!v3.includes('keywords='), v3);
});

test('buildDeepgramListenUrl sends keywords with boost 2 for non nova-3 models', () => {
  const url = buildDeepgramListenUrl({
    model: 'nova-2',
    language: 'id',
    sampleRate: 16000,
    keyterms: ['Start Work', 'VS Code'],
  });
  assert.ok(url.includes('model=nova-2'), url);
  assert.ok(url.includes('keywords=Start%20Work:2'), url);
  assert.ok(url.includes('keywords=VS%20Code:2'), url);
  assert.ok(!url.includes('keyterm='), url);
});

test('describeSocketClose includes the close code and reason', () => {
  assert.equal(
    describeSocketClose(1011, Buffer.from('NET-0001')),
    'Koneksi Deepgram terputus (1011 NET-0001).',
  );
  assert.equal(describeSocketClose(1006, Buffer.alloc(0)), 'Koneksi Deepgram terputus (1006).');
  assert.equal(describeSocketClose(undefined, undefined), 'Koneksi Deepgram terputus.');
});

test('an unexpected close after open is reported as CONNECTION_LOST with code and reason', async () => {
  const { WebSocketServer } = require('ws');
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise((resolve) => server.once('listening', resolve));
  server.on('connection', (socket) => {
    setTimeout(() => socket.close(1011, 'DATA-0000 no audio'), 10);
  });
  try {
    const provider = new DeepgramStreamingProvider({
      apiKey: 'test-key',
      listenUrl: `ws://127.0.0.1:${server.address().port}/v1/listen`,
    });
    const events = [];
    const closed = new Promise((resolve) => {
      provider
        .connect({ language: 'id', sampleRate: 16000, keyterms: [] }, (e) => {
          events.push(e);
          if (e.type === 'closed') resolve();
        })
        .catch(resolve);
    });
    await closed;
    const errors = events.filter((e) => e.type === 'error');
    assert.equal(errors.length, 1);
    assert.equal(errors[0].code, 'CONNECTION_LOST');
    assert.equal(errors[0].message, 'Koneksi Deepgram terputus (1011 DATA-0000 no audio).');
  } finally {
    for (const c of server.clients) c.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
});
