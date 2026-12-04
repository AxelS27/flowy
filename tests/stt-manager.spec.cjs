const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { SttStreamManager } = require('../dist-electron/backend/stt/sttStreamManager.js');
const { SttSessionLogger } = require('../dist-electron/backend/stt/sessionLogger.js');
const { StreamingConnectError } = require('../dist-electron/backend/stt/providers/deepgramStreaming.js');

const OWNER = 1;
const BYTES_PER_MS = 32;

// Lets pending promise callbacks (connect resolution, stop flush) run.
function tick() {
  return new Promise((resolve) => setImmediate(resolve));
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// connect() returns a deferred the test settles by hand; nothing happens on a timer.
class FakeProvider {
  constructor({ configured = true } = {}) {
    this.name = 'fake';
    this.configured = configured;
    this.connects = [];
  }

  isConfigured() {
    return this.configured;
  }

  connect(opts, onEvent) {
    const d = deferred();
    const conn = {
      sent: [],
      finished: false,
      aborted: false,
      sendAudio(frame) {
        this.sent.push(frame);
      },
      finish() {
        this.finished = true;
        return Promise.resolve();
      },
      abort() {
        this.aborted = true;
      },
    };
    const handle = {
      opts,
      conn,
      emit: (event) => onEvent(event),
      async open() {
        d.resolve(conn);
        await tick();
      },
      async fail(err) {
        d.reject(err);
        await tick();
      },
    };
    this.connects.push(handle);
    return d.promise;
  }

  get last() {
    return this.connects[this.connects.length - 1];
  }
}

class RecordingLogger extends SttSessionLogger {
  constructor(filePath, opts) {
    super(filePath, opts);
    this.records = [];
    this.pending = [];
  }

  append(record) {
    this.records.push(record);
    const p = super.append(record);
    this.pending.push(p);
    return p;
  }

  async drain() {
    await Promise.all(this.pending);
  }
}

function tmpLogPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowy-stt-'));
  return path.join(dir, 'nested', 'stt-sessions.jsonl');
}

function frame(ms = 100, fill = 0) {
  return Buffer.alloc(ms * BYTES_PER_MS, fill);
}

function setup(opts = {}) {
  const clock = { t: 1_000 };
  const provider = new FakeProvider(opts.provider);
  const logger = new RecordingLogger(tmpLogPath(), opts.logger);
  const manager = new SttStreamManager({
    provider,
    logger,
    now: () => clock.t,
    limits: opts.limits,
  });
  const updates = [];
  const start = (owner = OWNER, routineNames = []) =>
    manager.start(owner, { trigger: 'hotkey', routineNames }, (u) => updates.push(u));
  return { clock, provider, logger, manager, updates, start };
}

function transcript(text, isFinal, start, duration, words = []) {
  return { type: 'transcript', text, isFinal, start, duration, words };
}

test('returns NOT_CONFIGURED when provider not configured', () => {
  const { manager, provider, updates, start } = setup({ provider: { configured: false } });
  const res = start();
  assert.equal(res.ok, false);
  assert.equal(res.code, 'NOT_CONFIGURED');
  assert.match(res.error, /FLOWY_DEEPGRAM_API_KEY/);
  assert.equal(provider.connects.length, 0);
  assert.equal(updates.length, 0);
  assert.deepEqual(manager.getConfiguration(), {
    configured: false,
    provider: 'fake',
    maxSessionMs: 300_000,
  });
});

test('buffers audio while connecting and flushes on open in order', async () => {
  const { manager, provider, updates, start } = setup();
  const res = start(OWNER, ['Start Work']);
  assert.equal(res.ok, true);
  assert.match(res.sessionId, /^[0-9a-f-]{36}$/);
  assert.equal(updates[0].state, 'connecting');
  assert.deepEqual(provider.last.opts.keyterms.slice(0, 2), ['Start Work', 'Spotify']);
  assert.equal(provider.last.opts.language, 'id');
  assert.equal(provider.last.opts.sampleRate, 16000);

  const frames = [frame(100, 1), frame(100, 2), frame(100, 3)];
  for (const f of frames) manager.pushAudio(OWNER, res.sessionId, f);
  assert.equal(provider.last.conn.sent.length, 0);

  await provider.last.open();
  assert.deepEqual(provider.last.conn.sent, frames);
  assert.deepEqual(
    updates.map((u) => u.state),
    ['connecting', 'listening'],
  );
  assert.equal(updates[1].elapsedMs, 300);

  const after = frame(100, 4);
  manager.pushAudio(OWNER, res.sessionId, after);
  assert.equal(provider.last.conn.sent.length, 4);
  assert.deepEqual(provider.last.conn.sent[3], after);
});

test('pre-connect buffer keeps only the newest PRECONNECT_BUFFER_MS of audio', async () => {
  const { manager, provider, start } = setup({ limits: { PRECONNECT_BUFFER_MS: 200 } });
  const { sessionId } = start();
  for (let i = 1; i <= 4; i++) manager.pushAudio(OWNER, sessionId, frame(100, i));
  await provider.last.open();
  assert.deepEqual(provider.last.conn.sent, [frame(100, 3), frame(100, 4)]);
});

test('drops frames from other owners, wrong session, odd length, and oversize', async () => {
  const { manager, provider, start } = setup();
  const { sessionId } = start();
  await provider.last.open();
  const sent = provider.last.conn.sent;

  manager.pushAudio(2, sessionId, frame());
  manager.pushAudio(OWNER, 'not-the-session', frame());
  manager.pushAudio(OWNER, sessionId, Buffer.alloc(3201));
  manager.pushAudio(OWNER, sessionId, Buffer.alloc(16_002));
  manager.pushAudio(OWNER, sessionId, Buffer.alloc(0));
  manager.pushAudio(OWNER, sessionId, 'not audio');
  manager.pushAudio(OWNER, sessionId, [0, 0]);
  assert.equal(sent.length, 0);

  manager.pushAudio(OWNER, sessionId, new Uint8Array(16_000));
  manager.pushAudio(OWNER, sessionId, new ArrayBuffer(3200));
  assert.equal(sent.length, 2);
  assert.ok(Buffer.isBuffer(sent[0]) && Buffer.isBuffer(sent[1]));
  assert.deepEqual([sent[0].length, sent[1].length], [16_000, 3200]);
});

test('emits paused after 2 s of audio past last word and listening on resume', async () => {
  const { manager, provider, updates, start } = setup();
  const { sessionId } = start();
  await provider.last.open();

  for (let i = 0; i < 10; i++) manager.pushAudio(OWNER, sessionId, frame());
  provider.last.emit(transcript('buka', false, 0, 1, [{ word: 'buka', start: 0.1, end: 0.5 }]));
  assert.equal(updates.at(-1).state, 'listening');
  assert.equal(updates.at(-1).interimText, 'buka');

  for (let i = 0; i < 16; i++) manager.pushAudio(OWNER, sessionId, frame());
  assert.equal(updates.at(-1).state, 'paused');
  assert.equal(updates.at(-1).elapsedMs, 2500);
  assert.equal(updates.filter((u) => u.state === 'paused').length, 1);

  provider.last.emit(transcript('spotify', false, 2.6, 0.4, [{ word: 'spotify', start: 2.8, end: 3.0 }]));
  assert.equal(updates.at(-1).state, 'listening');
});

test('stop returns final text plus trailing partial', async () => {
  const { manager, provider, updates, start, logger } = setup();
  const { sessionId } = start();
  await provider.last.open();
  manager.pushAudio(OWNER, sessionId, frame());
  provider.last.emit(transcript('buka spotify', true, 0, 1));
  provider.last.emit(transcript('terus', false, 1, 0.5));

  const res = await manager.stop(OWNER, sessionId);
  assert.deepEqual(res, { ok: true, sessionId, text: 'buka spotify terus' });
  assert.equal(provider.last.conn.finished, true);
  assert.deepEqual(
    updates.slice(-2).map((u) => [u.state, u.endReason]),
    [
      ['stopping', undefined],
      ['stopped', 'stop'],
    ],
  );
  assert.equal(updates.at(-1).finalText, 'buka spotify terus');
  assert.equal(logger.records.length, 1);
  assert.equal(logger.records[0].endReason, 'stop');

  assert.deepEqual(await manager.stop(OWNER, sessionId), res);
  assert.equal(logger.records.length, 1);
  const unknown = await manager.stop(OWNER, 'unknown');
  assert.equal(unknown.ok, false);
  assert.equal(unknown.code, 'INVALID_REQUEST');
});

test('stop while connecting waits for the connection and keeps the buffered speech', async () => {
  const { manager, provider, updates, start, logger } = setup();
  const { sessionId } = start();
  const spoken = frame(100, 7);
  manager.pushAudio(OWNER, sessionId, spoken);

  const handle = provider.last;
  handle.conn.finish = function finish() {
    this.finished = true;
    handle.emit(transcript('buka spotify', true, 0, 0.1));
    return Promise.resolve();
  };

  let settled = false;
  const pending = manager.stop(OWNER, sessionId).then((r) => {
    settled = true;
    return r;
  });
  await tick();
  assert.equal(settled, false, 'stop must wait for the pending connect');

  await handle.open();
  const res = await pending;
  assert.deepEqual(res, { ok: true, sessionId, text: 'buka spotify' });
  assert.deepEqual(handle.conn.sent, [spoken]);
  assert.equal(handle.conn.finished, true);
  assert.equal(handle.conn.aborted, false);
  // The flushed final arrives during the stop, as a 'stopping' update carrying the text.
  assert.deepEqual(
    updates.map((u) => u.state),
    ['connecting', 'stopping', 'stopping', 'stopped'],
  );
  assert.equal(updates.at(-1).finalText, 'buka spotify');
  assert.deepEqual(await manager.stop(OWNER, sessionId), res);
  assert.equal(logger.records.length, 1);
  assert.equal(logger.records[0].endReason, 'stop');
});

test('stop while connecting returns empty text when the connect then fails', async () => {
  const { manager, provider, updates, start, logger } = setup();
  const { sessionId } = start();
  manager.pushAudio(OWNER, sessionId, frame());

  const pending = manager.stop(OWNER, sessionId);
  await provider.last.fail(new StreamingConnectError('TIMEOUT', 'Koneksi habis waktu'));
  assert.deepEqual(await pending, { ok: true, sessionId, text: '' });
  assert.deepEqual(
    updates.map((u) => u.state),
    ['connecting', 'stopping', 'stopped'],
  );
  assert.equal(logger.records[0].endReason, 'stop');
});

test('stop while connecting gives up after the connect timeout and closes a late connection', async () => {
  const { manager, provider, updates, start } = setup({ limits: { CONNECT_TIMEOUT_MS: 20 } });
  const { sessionId } = start();
  manager.pushAudio(OWNER, sessionId, frame());

  const res = await manager.stop(OWNER, sessionId);
  assert.deepEqual(res, { ok: true, sessionId, text: '' });
  assert.deepEqual(
    updates.map((u) => u.state),
    ['connecting', 'stopping', 'stopped'],
  );

  // A connection that opens after the stop gave up is closed straight away.
  await provider.last.open();
  assert.equal(provider.last.conn.aborted, true);
  assert.equal(provider.last.conn.sent.length, 0);
  assert.equal(updates.length, 3);
});

test('latency clock starts where the audio of the first frame began, not when it arrived', async () => {
  const { manager, provider, updates, start, clock } = setup();
  const { sessionId } = start();
  await provider.last.open();
  manager.pushAudio(OWNER, sessionId, frame(100)); // arrives at t=1000, audio began at t=900
  clock.t = 1_600;
  provider.last.emit(transcript('buka', false, 0, 0.5));
  // 1600 - (900 + 500) = 200; arrival-time clock would give 100.
  assert.equal(updates.at(-1).latencyMs, 200);
});

test('emits an update each time elapsed time crosses a whole second, even in silence', async () => {
  const { manager, provider, updates, start } = setup();
  const { sessionId } = start();
  await provider.last.open();
  const base = updates.length;
  for (let i = 0; i < 9; i++) manager.pushAudio(OWNER, sessionId, frame());
  assert.equal(updates.length, base);
  manager.pushAudio(OWNER, sessionId, frame());
  assert.equal(updates.length, base + 1);
  assert.deepEqual([updates.at(-1).state, updates.at(-1).elapsedMs], ['listening', 1000]);
  for (let i = 0; i < 9; i++) manager.pushAudio(OWNER, sessionId, frame());
  assert.equal(updates.length, base + 1);
  manager.pushAudio(OWNER, sessionId, frame());
  assert.equal(updates.length, base + 2);
  assert.equal(updates.at(-1).elapsedMs, 2000);
});

test('provider error keeps text and ends session', async () => {
  const { manager, provider, updates, start, logger } = setup();
  const { sessionId } = start();
  await provider.last.open();
  manager.pushAudio(OWNER, sessionId, frame());
  provider.last.emit(transcript('buka spotify', true, 0, 1));

  // The Deepgram provider can report an unexpected close twice (error + close).
  provider.last.emit({ type: 'error', code: 'PROVIDER_ERROR', message: 'Koneksi Deepgram terputus.' });
  provider.last.emit({ type: 'error', code: 'PROVIDER_ERROR', message: 'Koneksi Deepgram terputus.' });
  provider.last.emit({ type: 'closed' });

  const errors = updates.filter((u) => u.state === 'error');
  assert.equal(errors.length, 1);
  assert.equal(updates.at(-1), errors[0]);
  assert.equal(errors[0].code, 'PROVIDER_ERROR');
  assert.equal(errors[0].endReason, 'error');
  assert.equal(errors[0].finalText, 'buka spotify');
  assert.equal(errors[0].interimText, '');
  assert.equal(provider.last.conn.aborted, true);
  assert.equal(logger.records.length, 1);
  assert.equal(logger.records[0].endReason, 'error');

  const count = updates.length;
  manager.pushAudio(OWNER, sessionId, frame());
  assert.equal(provider.last.conn.sent.length, 1);
  assert.equal(updates.length, count);
});

test('connect failure maps StreamingConnectError and other errors to an error update', async () => {
  const a = setup();
  a.start();
  await a.provider.last.fail(new StreamingConnectError('AUTHENTICATION', 'Kunci ditolak', 401));
  assert.deepEqual(
    [a.updates.at(-1).state, a.updates.at(-1).code, a.updates.at(-1).error, a.updates.at(-1).endReason],
    ['error', 'AUTHENTICATION', 'Kunci ditolak', 'error'],
  );
  assert.equal(a.logger.records.length, 1);

  const b = setup();
  b.start();
  await b.provider.last.fail(new Error('boom'));
  assert.equal(b.updates.at(-1).state, 'error');
  assert.equal(b.updates.at(-1).code, 'PROVIDER_ERROR');
});

test('auto-stops at session cap', async () => {
  const { manager, provider, updates, start, logger } = setup({ limits: { MAX_SESSION_MS: 1000 } });
  const { sessionId } = start();
  await provider.last.open();
  for (let i = 0; i < 11; i++) manager.pushAudio(OWNER, sessionId, frame());
  await tick();

  assert.equal(provider.last.conn.sent.length, 10);
  assert.equal(provider.last.conn.finished, true);
  assert.equal(updates.at(-1).state, 'stopped');
  assert.equal(updates.at(-1).endReason, 'cap');
  assert.equal(updates.at(-1).elapsedMs, 1000);
  assert.equal(logger.records[0].endReason, 'cap');

  const res = await manager.stop(OWNER, sessionId);
  assert.deepEqual(res, { ok: true, sessionId, text: '' });
  assert.equal(updates.filter((u) => u.state === 'stopped').length, 1);
});

test('starting again cancels the previous session for that owner', async () => {
  const { manager, provider, updates, start, logger } = setup();
  const first = start();
  await provider.last.open();
  const firstConn = provider.last.conn;
  const second = start();
  assert.notEqual(second.sessionId, first.sessionId);
  assert.equal(firstConn.aborted, true);
  assert.equal(logger.records[0].endReason, 'cancel');
  assert.equal(updates.filter((u) => u.sessionId === first.sessionId).length, 2);
  manager.pushAudio(OWNER, first.sessionId, frame());
  assert.equal(firstConn.sent.length, 0);
});

test('cancelAll aborts open connections', async () => {
  const { manager, provider, updates, start, logger } = setup();
  start(1);
  await provider.last.open();
  const open = provider.last;
  start(2);
  const connecting = provider.last;
  const count = updates.length;

  manager.cancelAll();
  assert.equal(open.conn.aborted, true);
  assert.equal(updates.length, count);
  assert.deepEqual(
    logger.records.map((r) => r.endReason),
    ['cancel', 'cancel'],
  );

  await connecting.open();
  assert.equal(connecting.conn.aborted, true);
  assert.equal(updates.length, count);
});

test('logger writes one JSONL record without transcript by default and with it when enabled', async () => {
  for (const includeTranscript of [false, true]) {
    const { manager, provider, start, logger, clock } = setup({ logger: { includeTranscript } });
    const { sessionId } = start(OWNER, ['Start Work']);
    await provider.last.open();
    for (let i = 0; i < 10; i++) manager.pushAudio(OWNER, sessionId, frame());
    clock.t += 1_050;
    provider.last.emit(transcript('buka spotify', true, 0, 0.5, [{ word: 'buka', start: 0.1, end: 0.5 }]));
    for (let i = 0; i < 16; i++) manager.pushAudio(OWNER, sessionId, frame());
    clock.t += 1_000;
    await manager.stop(OWNER, sessionId);
    await logger.drain();

    const lines = fs.readFileSync(logger.filePath, 'utf8').split('\n').filter(Boolean);
    assert.equal(lines.length, 1);
    const rec = JSON.parse(lines[0]);
    assert.equal(rec.sessionId, sessionId);
    assert.equal(rec.trigger, 'hotkey');
    assert.equal(rec.endReason, 'stop');
    assert.equal(rec.durationMs, 2_050);
    assert.equal(rec.keytermCount, 11);
    assert.deepEqual(rec.pauses, [{ startSec: 0.5, endSec: null }]);
    // Audio clock starts 100 ms (one frame) before the first frame arrived at t=1000.
    assert.deepEqual(rec.finalLatencyMs, [650]);
    assert.equal('errorCode' in rec, false);
    assert.equal('errorMessage' in rec, false);
    if (includeTranscript) assert.equal(rec.transcript, 'buka spotify');
    else assert.equal('transcript' in rec, false);
  }
});

test('error sessions log errorCode and errorMessage', async () => {
  const { manager, provider, start, logger } = setup();
  const { sessionId } = start();
  await provider.last.open();
  manager.pushAudio(OWNER, sessionId, frame());
  provider.last.emit({ type: 'error', code: 'CONNECTION_LOST', message: 'Koneksi Deepgram terputus (1011 NET-0001).' });
  await logger.drain();

  const rec = JSON.parse(fs.readFileSync(logger.filePath, 'utf8').trim());
  assert.equal(rec.endReason, 'error');
  assert.equal(rec.errorCode, 'CONNECTION_LOST');
  assert.equal(rec.errorMessage, 'Koneksi Deepgram terputus (1011 NET-0001).');

  const b = setup();
  b.start();
  await b.provider.last.fail(new StreamingConnectError('PROVIDER_ERROR', 'Koneksi Deepgram gagal (HTTP 400): bad keyterm', 400));
  await b.logger.drain();
  const rec2 = JSON.parse(fs.readFileSync(b.logger.filePath, 'utf8').trim());
  assert.equal(rec2.errorCode, 'PROVIDER_ERROR');
  assert.match(rec2.errorMessage, /HTTP 400/);
});

test('logger writes error fields only for error records', async () => {
  const logger = new SttSessionLogger(tmpLogPath());
  await logger.append({ sessionId: 'a', endReason: 'stop', errorCode: 'OFFLINE', errorMessage: 'x' });
  await logger.append({ sessionId: 'b', endReason: 'error', errorCode: 'OFFLINE', errorMessage: 'x' });
  const [a, b] = fs.readFileSync(logger.filePath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal('errorCode' in a, false);
  assert.equal('errorMessage' in a, false);
  assert.deepEqual([b.errorCode, b.errorMessage], ['OFFLINE', 'x']);
});

test('logger swallows write errors', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowy-stt-'));
  const blocker = path.join(dir, 'file');
  fs.writeFileSync(blocker, '');
  const logger = new SttSessionLogger(path.join(blocker, 'x.jsonl'));
  await logger.append({ sessionId: 's', endReason: 'stop' });
});
