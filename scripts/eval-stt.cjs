// Offline WER + latency evaluation for Flowy live speech-to-text.
//
//   npm run eval:stt -- --data <dir> [--keyterms on|off] [--keyterm-file <txt>] [--out <csv>]
//
// Layout: <dir>/<condition>/<clip>.wav + <clip>.txt (reference transcript).
// WAV must be RIFF PCM 16-bit mono 16 kHz; anything else is skipped with an
// ffmpeg hint. Needs FLOWY_DEEPGRAM_API_KEY (real runs) and a compiled
// dist-electron (the npm script runs tsc first).
//
// WER normalization (electron/backend/stt/wer.ts, normalizeForWer): lowercase,
// every character that is not a Unicode letter/digit/whitespace becomes a
// space, whitespace is collapsed, then the text is split on spaces. So
// punctuation and casing never count as errors; digits vs spelled-out numbers
// do. Reference and hypothesis go through the same rule.
//
// Caveat: file-based evaluation bypasses the app's microphone processing
// (browser noise suppression, auto gain control), so results describe the
// recognizer on the recorded audio, not the full in-app capture chain.
//
// Sessions run through the real SttStreamManager (owner 0, trigger "hotkey",
// which is a valid SttTrigger; the eval has no UI trigger of its own). Audio is
// paced in real time (3,200 bytes = 100 ms every 100 ms) from the first push;
// frames sent before the socket opens are buffered by the manager. Latencies
// come from the SttSessionRecord handed to a logger stub.
//
// --keyterms off: the provider is wrapped so connect() always gets keyterms: [],
// which also drops the built-in app names. --keyterms on (default): the lines
// of --keyterm-file (if any) are passed as routineNames, plus the built-ins.
//
// --dry-run: pipeline self-test with a FAKE provider that echoes the reference
// and reports fixed latencies. No network, no key. Output is labelled DRY RUN
// (file name, every hypothesis cell, banner) and must never be used as results.

const fs = require('node:fs');
const path = require('node:path');

function loadLocalEnv() {
  const envPath = path.resolve(__dirname, '..', '.env');
  if (!fs.existsSync(envPath)) return;
  for (const rawLine of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key && !process.env[key]) process.env[key] = val;
  }
}
loadLocalEnv();

const STT = '../dist-electron/backend/stt/';
const FRAME_BYTES = 3200;
const FRAME_MS = 100;
const SKIP_HINT = 'convert with ffmpeg -i in -ac 1 -ar 16000 -sample_fmt s16 out.wav';
const DEFAULT_OUT = 'eval-stt-results.csv';
const DRY_DEFAULT_OUT = 'eval-stt-DRY-RUN.csv';
const COLUMNS = [
  'provider', 'condition', 'clip', 'keyterms', 'reference', 'hypothesis', 'wer',
  'substitutions', 'deletions', 'insertions', 'refWords',
  'partialLatencyMedianMs', 'partialLatencyP95Ms', 'finalLatencyMedianMs',
  'audioSec', 'wallSec', 'rtf',
];

function usage() {
  return [
    'Usage: npm run eval:stt -- --data <dir> [--provider deepgram|sherpa-local|auto] [--model-dir <dir>] [--keyterms on|off] [--keyterm-file <txt>] [--out <csv>] [--dry-run]',
    '  --data <dir>          <dir>/<condition>/<clip>.wav + <clip>.txt',
    '  --provider <mode>     deepgram (default), sherpa-local (offline Zipformer2), or auto',
    '  --model-dir <dir>     optional Sherpa-ONNX model directory (overrides auto-detect)',
    '  --keyterms on|off     default on; off sends no key terms (built-ins included)',
    '  --keyterm-file <txt>  one key term (e.g. routine name) per line',
    `  --out <csv>           default ${DEFAULT_OUT}`,
    '  --dry-run             SELF-TEST ONLY: fake provider echoing the reference with fixed',
    `                        latencies, no network/key. Writes ${DRY_DEFAULT_OUT}; output is`,
    '                        labelled DRY RUN and is NOT real evaluation data.',
  ].join('\n');
}

function parseArgs(argv) {
  const o = { provider: 'deepgram', keyterms: 'on', dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => argv[++i];
    if (a === '--data') o.data = val();
    else if (a === '--provider') o.provider = val();
    else if (a === '--model-dir') o.modelDir = val();
    else if (a === '--keyterms') o.keyterms = val();
    else if (a === '--keyterm-file') o.keytermFile = val();
    else if (a === '--out') o.out = val();
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--help' || a === '-h') o.help = true;
    else throw new Error(`unknown argument ${a}`);
  }
  if (!['deepgram', 'sherpa-local', 'auto'].includes(o.provider)) {
    throw new Error('--provider must be deepgram, sherpa-local, or auto');
  }
  if (o.keyterms !== 'on' && o.keyterms !== 'off') throw new Error('--keyterms must be on or off');
  return o;
}

/** Returns { pcm } or { error } for a RIFF PCM16 mono 16 kHz WAV. */
function readWav(file) {
  const buf = fs.readFileSync(file);
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    return { error: 'not a RIFF/WAVE file' };
  }
  let fmt = null;
  let pos = 12;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (id === 'fmt ' && body + 16 <= buf.length) {
      fmt = {
        format: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        rate: buf.readUInt32LE(body + 4),
        bits: buf.readUInt16LE(body + 14),
      };
    } else if (id === 'data') {
      if (!fmt) return { error: 'data chunk before fmt chunk' };
      if (fmt.format !== 1 || fmt.channels !== 1 || fmt.rate !== 16000 || fmt.bits !== 16) {
        return { error: `format is ${fmt.format === 1 ? 'PCM' : 'tag ' + fmt.format} ${fmt.channels}ch ${fmt.rate} Hz ${fmt.bits}-bit` };
      }
      const end = Math.min(buf.length, body + size);
      return { pcm: buf.subarray(body, end - ((end - body) % 2)) };
    }
    pos = body + size + (size % 2);
  }
  return { error: 'no data chunk' };
}

const sorted = (xs) => [...xs].sort((a, b) => a - b);
function median(xs) {
  if (!xs.length) return null;
  const s = sorted(xs);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function percentile(xs, p) {
  if (!xs.length) return null;
  const s = sorted(xs);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
}
const fmt = (n, d = 3) => (n === null || n === undefined ? '' : Number(n.toFixed(d)).toString());
const csvCell = (v) => {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** FAKE provider for --dry-run. Echoes the reference with fixed latencies (partial ~250 ms, final ~400 ms). */
function makeFakeProvider(getReference) {
  return {
    name: 'dry-run-fake',
    isConfigured: () => true,
    connect: async (_opts, onEvent) => {
      let bytes = 0;
      return {
        sendAudio: (f) => { bytes += f.length; },
        finish: async () => {
          const sec = bytes / 32000;
          const text = getReference();
          const words = text.split(/\s+/).filter(Boolean);
          const half = words.slice(0, Math.ceil(words.length / 2)).join(' ');
          const mk = (t, isFinal, lagSec) => ({
            type: 'transcript', text: t, isFinal, start: 0,
            duration: Math.max(0, sec - lagSec), words: [],
          });
          onEvent(mk(half, false, 0.25));
          onEvent(mk(text, true, 0.4));
        },
        abort: () => {},
      };
    },
  };
}

async function runClip({ manager, routineNames, pcm }) {
  let failure = null;
  const started = manager.start(0, { trigger: 'hotkey', routineNames }, (u) => {
    if (u.state === 'error') failure = u.error || u.code || 'error';
  });
  if (!started.ok) return { error: started.error };
  const t0 = Date.now();
  let i = 0;
  for (let off = 0; off < pcm.length; off += FRAME_BYTES, i++) {
    const wait = t0 + i * FRAME_MS - Date.now();
    if (wait > 0) await sleep(wait);
    manager.pushAudio(0, started.sessionId, pcm.subarray(off, off + FRAME_BYTES));
  }
  const stopped = await manager.stop(0, started.sessionId);
  const wallSec = (Date.now() - t0) / 1000;
  return { stopped, failure, wallSec };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) { console.log(usage()); return 0; }

  const { SttStreamManager } = require(STT + 'sttStreamManager.js');
  const { DeepgramStreamingProvider } = require(STT + 'providers/deepgramStreaming.js');
  const { SherpaOnnxStreamingProvider } = require(STT + 'providers/sherpaOnnxStreaming.js');
  const { FallbackSttProvider } = require(STT + 'providers/fallbackProvider.js');
  const { computeWer } = require(STT + 'wer.js');

  let currentReference = '';
  let localProvider = null;
  let baseProvider;
  if (opts.dryRun) {
    baseProvider = makeFakeProvider(() => currentReference);
  } else if (opts.provider === 'sherpa-local') {
    localProvider = new SherpaOnnxStreamingProvider({ modelDir: opts.modelDir });
    baseProvider = localProvider;
  } else if (opts.provider === 'auto') {
    localProvider = new SherpaOnnxStreamingProvider({ modelDir: opts.modelDir });
    baseProvider = new FallbackSttProvider({
      primary: new DeepgramStreamingProvider(),
      fallback: localProvider,
      getMode: () => 'auto',
    });
  } else {
    baseProvider = new DeepgramStreamingProvider();
  }

  if (!baseProvider.isConfigured()) {
    if (opts.provider === 'sherpa-local') {
      console.error('Local Zipformer2 model not found. Run `npm run download:stt-model` or pass --model-dir <dir>.');
    } else {
      console.error('Set FLOWY_DEEPGRAM_API_KEY before running this script (or use --provider sherpa-local / --dry-run).');
    }
    return 1;
  }
  if (!opts.data) { console.error(usage()); return 1; }
  const dataDir = path.resolve(opts.data);
  if (!fs.existsSync(dataDir) || !fs.statSync(dataDir).isDirectory()) {
    console.error(`--data directory not found: ${dataDir}`);
    return 1;
  }

  let out = opts.out;
  if (opts.dryRun) {
    if (out && !/DRY-RUN/.test(path.basename(out))) {
      console.error('Refusing --out in --dry-run: the file name must contain "DRY-RUN" so it cannot be mistaken for real results.');
      return 1;
    }
    out = out || DRY_DEFAULT_OUT;
  } else {
    out = out || DEFAULT_OUT;
  }

  const keytermsOn = opts.keyterms === 'on';
  let routineNames = [];
  if (keytermsOn && opts.keytermFile) {
    routineNames = fs.readFileSync(path.resolve(opts.keytermFile), 'utf8')
      .split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  }
  // With keyterms off the provider never sees any, built-in app names included.
  const provider = keytermsOn ? baseProvider : {
    name: baseProvider.name,
    isConfigured: () => baseProvider.isConfigured(),
    connect: (o, onEvent) => baseProvider.connect({ ...o, keyterms: [] }, onEvent),
  };

  let captured = null;
  const logger = { append: async (r) => { captured = r; } };
  const manager = new SttStreamManager({ provider, logger });
  
  if (opts.dryRun) console.log('*** DRY RUN: fake provider, NOT real recognition results. Do not report these numbers. ***');
  if (localProvider && opts.provider === 'sherpa-local') {
    process.stdout.write('Warming up local Sherpa-ONNX Zipformer2 model ... ');
    const tWarm = Date.now();
    await localProvider.warmup();
    console.log(`ready (${Date.now() - tWarm} ms)`);
  }

  const conditions = fs.readdirSync(dataDir, { withFileTypes: true })
    .filter((d) => d.isDirectory()).map((d) => d.name).sort();
  const rows = [COLUMNS.join(',')];
  const stats = new Map(); // condition -> { wers, errors, refWords, partials }

  for (const condition of conditions) {
    const dir = path.join(dataDir, condition);
    const wavs = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.wav')).sort();
    for (const wavName of wavs) {
      const wavPath = path.join(dir, wavName);
      const clip = wavName.replace(/\.wav$/i, '');
      const txtPath = path.join(dir, `${clip}.txt`);
      if (!fs.existsSync(txtPath)) { console.log(`skip ${wavPath}: no reference ${clip}.txt`); continue; }
      const wav = readWav(wavPath);
      if (wav.error) { console.log(`skip ${wavPath}: ${SKIP_HINT} (${wav.error})`); continue; }
      const reference = fs.readFileSync(txtPath, 'utf8').trim();
      currentReference = reference;
      captured = null;

      const run = await runClip({ manager, routineNames, pcm: wav.pcm });
      if (run.error || !run.stopped.ok) {
        console.log(`fail ${wavPath}: ${run.error || run.stopped.error}`);
        continue;
      }
      if (run.failure) { console.log(`fail ${wavPath}: ${run.failure}`); continue; }

      const hypothesis = run.stopped.text;
      const w = computeWer(reference, hypothesis);
      const partials = captured ? captured.partialLatencyMs : [];
      const finals = captured ? captured.finalLatencyMs : [];
      const audioSec = wav.pcm.length / 32000;
      const row = {
        provider: baseProvider.name,
        condition, clip, keyterms: opts.keyterms, reference,
        hypothesis: opts.dryRun ? `[DRY RUN] ${hypothesis}` : hypothesis,
        wer: fmt(w.wer, 4), substitutions: w.substitutions, deletions: w.deletions,
        insertions: w.insertions, refWords: w.refWords,
        partialLatencyMedianMs: fmt(median(partials), 0),
        partialLatencyP95Ms: fmt(percentile(partials, 95), 0),
        finalLatencyMedianMs: fmt(median(finals), 0),
        audioSec: fmt(audioSec, 2), wallSec: fmt(run.wallSec, 2),
        rtf: audioSec > 0 ? fmt(run.wallSec / audioSec, 3) : '',
      };
      rows.push(COLUMNS.map((c) => csvCell(row[c])).join(','));

      const s = stats.get(condition) || { wers: [], errors: 0, refWords: 0, partials: [], clips: 0 };
      s.wers.push(w.wer);
      s.errors += w.substitutions + w.deletions + w.insertions;
      s.refWords += w.refWords;
      s.partials.push(...partials);
      s.clips += 1;
      stats.set(condition, s);
      console.log(`ok ${condition}/${clip}: WER ${fmt(w.wer, 4)}`);
    }
  }

  fs.writeFileSync(path.resolve(out), rows.join('\n') + '\n', 'utf8');
  if (localProvider) localProvider.dispose();
  console.log(`\n${opts.dryRun ? 'DRY RUN ' : ''}summary (provider=${baseProvider.name}, keyterms=${opts.keyterms}); csv: ${path.resolve(out)}`);
  for (const [condition, s] of stats) {
    const mean = s.wers.reduce((a, b) => a + b, 0) / s.wers.length;
    const pooled = s.refWords ? s.errors / s.refWords : 0;
    console.log(
      `  ${condition}: clips=${s.clips} meanWER=${fmt(mean, 4)} pooledWER=${fmt(pooled, 4)} ` +
      `(${s.errors}/${s.refWords}) medianPartialLatencyMs=${fmt(median(s.partials), 0) || 'n/a'}`,
    );
  }
  if (stats.size === 0) { console.log('  no clips evaluated'); return 2; }
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    const status = err.statusCode !== undefined ? ` [HTTP ${err.statusCode}]` : '';
    console.error(`${err.code ?? 'ERROR'}${status}: ${err.message}`);
    process.exit(1);
  },
);
