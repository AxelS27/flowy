// Manual gate: node scripts/deepgram-smoke.cjs <clip.wav>
// Needs `npm run build:electron` (or tsc -p tsconfig.electron.json) first and
// FLOWY_DEEPGRAM_API_KEY set. Clip: 16 kHz mono PCM16 WAV (44-byte header).
const fs = require('node:fs');
const path = require('node:path');
const {
  DeepgramStreamingProvider,
} = require('../dist-electron/backend/stt/providers/deepgramStreaming.js');

const FRAME_BYTES = 3200;
const FRAME_MS = 100;

async function main() {
  const file = process.argv[2];
  const provider = new DeepgramStreamingProvider();
  if (!provider.isConfigured()) {
    console.error('Set FLOWY_DEEPGRAM_API_KEY before running this script.');
    process.exit(1);
  }
  if (!file) {
    console.error('Usage: node scripts/deepgram-smoke.cjs <clip.wav>');
    process.exit(1);
  }
  const pcm = fs.readFileSync(path.resolve(file)).subarray(44);
  let transcripts = 0;
  const conn = await provider.connect(
    { language: 'id', sampleRate: 16000, keyterms: ['Start Work', 'Spotify'] },
    (e) => {
      if (e.type === 'transcript') transcripts += 1;
      console.log(JSON.stringify(e));
    },
  );
  for (let off = 0; off < pcm.length; off += FRAME_BYTES) {
    conn.sendAudio(pcm.subarray(off, off + FRAME_BYTES));
    await new Promise((r) => setTimeout(r, FRAME_MS));
  }
  await conn.finish(5000);
  console.log(`done: ${transcripts} transcript events`);
  process.exit(transcripts > 0 ? 0 : 2);
}

main().catch((err) => {
  const status = err.statusCode !== undefined ? ` [HTTP ${err.statusCode}]` : '';
  console.error(`${err.code ?? 'ERROR'}${status}: ${err.message}`);
  process.exit(1);
});
