// AudioWorklet processor: converts Float32 mic samples to PCM16 LE and posts
// one ArrayBuffer per FRAME_SAMPLES samples (100 ms at 16 kHz). Also posts a
// lightweight null tick every LEVEL_TICK_SAMPLES (40 ms / 25 fps) so the
// renderer can sample AnalyserNode even when the main window is hidden in tray.
const FRAME_SAMPLES = 1600;
const LEVEL_TICK_SAMPLES = 640;

class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Int16Array(FRAME_SAMPLES);
    this.filled = 0;
    this.levelSamples = 0;
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel) return true;

    for (let i = 0; i < channel.length; i++) {
      const s = Math.max(-1, Math.min(1, channel[i]));
      this.buffer[this.filled++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      this.levelSamples++;
      if (this.filled === FRAME_SAMPLES) {
        const out = this.buffer.buffer;
        this.port.postMessage(out, [out]);
        this.buffer = new Int16Array(FRAME_SAMPLES);
        this.filled = 0;
        this.levelSamples = 0;
      } else if (this.levelSamples >= LEVEL_TICK_SAMPLES) {
        this.port.postMessage(null);
        this.levelSamples = 0;
      }
    }
    return true;
  }
}

registerProcessor("pcm-capture", PcmCaptureProcessor);
