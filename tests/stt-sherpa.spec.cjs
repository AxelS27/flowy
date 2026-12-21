const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { SttStreamManager } = require('../dist-electron/backend/stt/sttStreamManager.js');
const { StreamingConnectError } = require('../dist-electron/backend/stt/providers/deepgramStreaming.js');
const {
  SherpaOnnxStreamingProvider,
  resolveSherpaModelFiles,
  pcm16ToFloat32,
  normalizeSherpaText,
  buildWordsFromSherpaTokens,
} = require('../dist-electron/backend/stt/providers/sherpaOnnxStreaming.js');
const {
  FallbackSttProvider,
  parseSttProviderMode,
} = require('../dist-electron/backend/stt/providers/fallbackProvider.js');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'flowy-sherpa-test-'));
}

function touch(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, 'stub');
}

test('resolveSherpaModelFiles prefers INT8 quantized weights and detects nested model folders', () => {
  const root = makeTempDir();
  const sub = path.join(root, 'custom-zipformer');
  touch(path.join(sub, 'encoder-epoch-1.onnx'));
  touch(path.join(sub, 'encoder-epoch-1.int8.onnx'));
  touch(path.join(sub, 'decoder-epoch-1.fp16.onnx'));
  touch(path.join(sub, 'decoder-epoch-1.int8.onnx'));
  touch(path.join(sub, 'joiner-epoch-1.onnx'));
  touch(path.join(sub, 'tokens.txt'));

  const found = resolveSherpaModelFiles([root]);
  assert.ok(found);
  assert.equal(found.dir, sub);
  assert.match(found.encoder, /\.int8\.onnx$/);
  assert.match(found.decoder, /\.int8\.onnx$/);
  assert.match(found.joiner, /joiner-epoch-1\.onnx$/);
  assert.equal(path.basename(found.tokens), 'tokens.txt');
});

test('resolveSherpaModelFiles returns null when required files are missing', () => {
  const root = makeTempDir();
  touch(path.join(root, 'encoder.int8.onnx'));
  touch(path.join(root, 'tokens.txt'));
  assert.equal(resolveSherpaModelFiles([root]), null);
});

test('pcm16ToFloat32 converts signed 16-bit LE samples to normalized [-1, 1]', () => {
  const buf = Buffer.alloc(6);
  buf.writeInt16LE(-32768, 0);
  buf.writeInt16LE(0, 2);
  buf.writeInt16LE(32767, 4);
  const floats = pcm16ToFloat32(buf);
  assert.equal(floats.length, 3);
  assert.equal(floats[0], -1);
  assert.equal(floats[1], 0);
  assert.ok(Math.abs(floats[2] - 1) < 1e-6);
});

test('normalizeSherpaText lowercases and collapses whitespace', () => {
  assert.equal(normalizeSherpaText('  BUKA   SPOTIFY  SEKARANG '), 'buka spotify sekarang');
});

test('buildWordsFromSherpaTokens groups BPE subwords and offsets timestamps', () => {
  const words = buildWordsFromSherpaTokens(
    [' BU', 'KA', ' SPO', 'TI', 'FY'],
    [0.1, 0.2, 0.5, 0.65, 0.8],
    1.0,
    2.5,
  );
  assert.deepEqual(words, [
    { word: 'buka', start: 1.1, end: 1.2 },
    { word: 'spotify', start: 1.5, end: 1.8 },
  ]);
});

test('parseSttProviderMode validates allowed modes', () => {
  assert.equal(parseSttProviderMode('auto'), 'auto');
  assert.equal(parseSttProviderMode('deepgram'), 'deepgram');
  assert.equal(parseSttProviderMode('sherpa-local'), 'sherpa-local');
  assert.equal(parseSttProviderMode('unknown', 'sherpa-local'), 'sherpa-local');
});

function makeStubProvider(name, { configured = true, connectImpl } = {}) {
  const calls = [];
  return {
    name,
    calls,
    isConfigured: () => configured,
    connect: async (opts, onEvent) => {
      calls.push(opts);
      if (connectImpl) return connectImpl(opts, onEvent);
      return {
        sendAudio() {},
        finish: async () => {},
        abort() {},
      };
    },
  };
}

test('FallbackSttProvider auto mode falls back to local on OFFLINE error', async () => {
  const primary = makeStubProvider('deepgram', {
    configured: true,
    connectImpl: async () => {
      throw new StreamingConnectError('OFFLINE', 'No internet');
    },
  });
  const fallback = makeStubProvider('sherpa-onnx', { configured: true });
  const reasons = [];
  const provider = new FallbackSttProvider({
    primary,
    fallback,
    getMode: () => 'auto',
    onFallback: (r) => reasons.push(r),
  });

  assert.equal(provider.isConfigured(), true);
  await provider.connect({ language: 'id', sampleRate: 16000, keyterms: [] }, () => {});
  assert.equal(primary.calls.length, 1);
  assert.equal(fallback.calls.length, 1);
  assert.equal(provider.name, 'sherpa-onnx');
  assert.equal(reasons.length, 1);
  assert.match(reasons[0], /OFFLINE/);
});

test('FallbackSttProvider auto mode skips directly to local when primary is unconfigured', async () => {
  const primary = makeStubProvider('deepgram', { configured: false });
  const fallback = makeStubProvider('sherpa-onnx', { configured: true });
  const provider = new FallbackSttProvider({
    primary,
    fallback,
    getMode: () => 'auto',
  });

  assert.equal(provider.isConfigured(), true);
  await provider.connect({ language: 'id', sampleRate: 16000, keyterms: [] }, () => {});
  assert.equal(primary.calls.length, 0);
  assert.equal(fallback.calls.length, 1);
});

test('FallbackSttProvider auto mode does not hide AUTHENTICATION error', async () => {
  const primary = makeStubProvider('deepgram', {
    configured: true,
    connectImpl: async () => {
      throw new StreamingConnectError('AUTHENTICATION', 'Bad key', 401);
    },
  });
  const fallback = makeStubProvider('sherpa-onnx', { configured: true });
  const provider = new FallbackSttProvider({
    primary,
    fallback,
    getMode: () => 'auto',
  });

  await assert.rejects(
    () => provider.connect({ language: 'id', sampleRate: 16000, keyterms: [] }, () => {}),
    (err) => err instanceof StreamingConnectError && err.code === 'AUTHENTICATION',
  );
  assert.equal(fallback.calls.length, 0);
});

test('FallbackSttProvider respects explicit deepgram and sherpa-local modes', async () => {
  let mode = 'sherpa-local';
  const primary = makeStubProvider('deepgram', { configured: true });
  const fallback = makeStubProvider('sherpa-onnx', { configured: true });
  const provider = new FallbackSttProvider({
    primary,
    fallback,
    getMode: () => mode,
  });

  await provider.connect({ language: 'id', sampleRate: 16000, keyterms: [] }, () => {});
  assert.equal(primary.calls.length, 0);
  assert.equal(fallback.calls.length, 1);

  mode = 'deepgram';
  await provider.connect({ language: 'id', sampleRate: 16000, keyterms: [] }, () => {});
  assert.equal(primary.calls.length, 1);
  assert.equal(fallback.calls.length, 1);
});

test('SherpaOnnxStreamingProvider integrates with SttStreamManager end-to-end when model is present', async (t) => {
  const provider = new SherpaOnnxStreamingProvider();
  if (!provider.isConfigured()) {
    t.skip('Local Zipformer2 model not downloaded');
    return;
  }

  const updates = [];
  const manager = new SttStreamManager({ provider });
  try {
    const started = manager.start(1, { trigger: 'hotkey', routineNames: ['Mode Belajar'] }, (u) =>
      updates.push(u),
    );
    assert.equal(started.ok, true);

    // Push 500 ms of 16 kHz PCM16 silence frames (100 ms each).
    const frame = Buffer.alloc(3200);
    for (let i = 0; i < 5; i++) {
      manager.pushAudio(1, started.sessionId, frame);
    }

    const stopped = await manager.stop(1, started.sessionId);
    assert.equal(stopped.ok, true);
    assert.equal(typeof stopped.text, 'string');
    assert.ok(updates.some((u) => u.state === 'stopped'));
  } finally {
    provider.dispose();
  }
});
