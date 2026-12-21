// Downloads the quantized INT8 Indonesian streaming Zipformer2 model for sherpa-onnx.
//
// Usage:
//   npm run download:stt-model
//   node scripts/download-stt-model.cjs [--dest <dir>] [--force]

const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');

const REPO = 'spacewave/sherpa-onnx-streaming-zipformer2-id';
const BASE_URL = `https://huggingface.co/${REPO}/resolve/main`;
const DEFAULT_DEST = path.resolve(__dirname, '..', 'models', 'sherpa-onnx-streaming-zipformer2-id');

const MODEL_FILES = [
  'encoder-iter-100000-avg-15-chunk-32-left-256.int8.onnx',
  'decoder-iter-100000-avg-15-chunk-32-left-256.int8.onnx',
  'joiner-iter-100000-avg-15-chunk-32-left-256.int8.onnx',
  'tokens.txt',
];

function parseArgs(argv) {
  const opts = { dest: DEFAULT_DEST, force: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dest' && argv[i + 1]) {
      opts.dest = path.resolve(argv[++i]);
    } else if (argv[i] === '--force') {
      opts.force = true;
    }
  }
  return opts;
}

function downloadFile(url, destPath, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'flowy-desktop-model-downloader' } }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) {
          reject(new Error(`Too many redirects for ${url}`));
          return;
        }
        const nextUrl = new URL(res.headers.location, url).toString();
        resolve(downloadFile(nextUrl, destPath, redirectsLeft - 1));
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode} downloading ${url}`));
        return;
      }

      const tmpPath = `${destPath}.part`;
      const out = fs.createWriteStream(tmpPath);
      const total = Number(res.headers['content-length'] || 0);
      let downloaded = 0;

      res.on('data', (chunk) => {
        downloaded += chunk.length;
      });
      res.pipe(out);

      out.on('finish', () => {
        out.close((err) => {
          if (err) {
            reject(err);
            return;
          }
          fs.renameSync(tmpPath, destPath);
          resolve({ bytes: downloaded || total });
        });
      });

      const fail = (err) => {
        out.destroy();
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {
          // ignore
        }
        reject(err);
      };
      res.on('error', fail);
      out.on('error', fail);
    });
    req.on('error', reject);
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  fs.mkdirSync(opts.dest, { recursive: true });
  console.log(`Downloading ${REPO} (INT8) -> ${opts.dest}`);

  for (const file of MODEL_FILES) {
    const target = path.join(opts.dest, file);
    if (!opts.force && fs.existsSync(target) && fs.statSync(target).size > 0) {
      const mb = (fs.statSync(target).size / (1024 * 1024)).toFixed(2);
      console.log(`  [skip] ${file} (${mb} MB already exists)`);
      continue;
    }
    process.stdout.write(`  [get]  ${file} ... `);
    const { bytes } = await downloadFile(`${BASE_URL}/${encodeURIComponent(file)}`, target);
    console.log(`${(bytes / (1024 * 1024)).toFixed(2)} MB`);
  }

  console.log('Done! Zipformer2 ID local model is ready.');
}

main().catch((err) => {
  console.error(`\nFailed to download model: ${err.message}`);
  process.exit(1);
});
