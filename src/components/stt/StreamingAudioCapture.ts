import workletUrl from "./pcmCaptureWorklet.js?url";

function mapMediaErrorMessage(err: unknown): string {
  if (err instanceof DOMException) {
    if (err.name === "NotAllowedError" || err.name === "PermissionDeniedError") {
      return "Izin mikrofon ditolak. Aktifkan akses mikrofon untuk aplikasi ini di pengaturan Windows.";
    }
    if (err.name === "NotFoundError" || err.name === "DevicesNotFoundError") {
      return "Perangkat mikrofon tidak ditemukan. Pastikan mikrofon terpasang dan aktif.";
    }
    if (err.name === "NotReadableError" || err.name === "TrackStartError") {
      return "Mikrofon sedang digunakan oleh aplikasi lain.";
    }
  }
  return "Gagal mengakses mikrofon perangkat.";
}

/** Shown when the mic track ends mid-session (e.g. the device was unplugged). */
export const MIC_DISCONNECTED_MESSAGE =
  "Mikrofon terputus. Pastikan mikrofon terpasang, lalu coba lagi.";

const SAMPLE_RATE = 16000;

/**
 * 7 voice-focused frequency bands across a 64-bin FFT (125 Hz per bin at 16 kHz).
 * Arranged symmetrically so core vocal formants energize the center bars while
 * lower fundamentals and upper harmonics animate the outer bars.
 */
const VOICE_BANDS: ReadonlyArray<readonly [number, number]> = [
  [1, 2],   // 125-250 Hz (low fundamental)
  [3, 5],   // 375-625 Hz (warmth)
  [6, 9],   // 750-1125 Hz (vowel formant 1)
  [10, 14], // 1250-1750 Hz (center speech energy)
  [15, 19], // 1875-2375 Hz (vowel formant 2)
  [20, 25], // 2500-3125 Hz (consonant clarity)
  [26, 32], // 3250-4000 Hz (air / sibilants)
];

const BAND_WEIGHTS = [0.78, 0.9, 0.98, 1.0, 0.98, 0.9, 0.78];
const NOISE_FLOOR = 0.08;

function extractVoiceBands(analyser: AnalyserNode, freqData: Uint8Array<ArrayBuffer>): number[] {
  analyser.getByteFrequencyData(freqData);
  return VOICE_BANDS.map(([start, end], index) => {
    let peak = 0;
    let sum = 0;
    const count = end - start + 1;
    for (let i = start; i <= end && i < freqData.length; i++) {
      const v = freqData[i] / 255;
      if (v > peak) peak = v;
      sum += v;
    }
    const blended = peak * 0.65 + (sum / count) * 0.35;
    if (blended <= NOISE_FLOOR) return 0;
    const gated = (blended - NOISE_FLOOR) / (1 - NOISE_FLOOR);
    return Math.min(1, Math.pow(gated, 0.75) * BAND_WEIGHTS[index]);
  });
}

export class StreamingAudioCapture {
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private node: AudioWorkletNode | null = null;
  private sink: GainNode | null = null;
  private generation = 0;

  /**
   * `onEnded` is called once if the mic track ends on its own (device unplugged or revoked),
   * not when stop() releases it.
   * `onAudioLevels` receives 7 normalized [0..1] voice-band levels at ~25 fps for live waveform UI.
   */
  public async start(
    onFrame: (pcm16: ArrayBuffer) => void,
    onEnded?: () => void,
    onAudioLevels?: (levels: number[]) => void,
    deviceId?: string,
  ): Promise<void> {
    this.stop();
    const generation = this.generation;

    if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === "undefined") {
      throw new Error("Perangkat atau lingkungan ini tidak mendukung perekaman audio.");
    }

    let stream: MediaStream;
    try {
      const audioConstraints: MediaTrackConstraints = {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      };
      if (deviceId) {
        audioConstraints.deviceId = { ideal: deviceId };
      }
      stream = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraints,
        video: false,
      });
    } catch (err) {
      throw new Error(mapMediaErrorMessage(err));
    }

    // stop() was called while waiting for permission: release immediately.
    if (generation !== this.generation) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    this.stream = stream;
    let endedReported = false;
    for (const track of stream.getAudioTracks()) {
      track.addEventListener("ended", () => {
        if (generation !== this.generation || endedReported) return;
        endedReported = true;
        onEnded?.();
      });
    }

    try {
      const context = new AudioContext({ sampleRate: SAMPLE_RATE });
      this.context = context;
      await context.audioWorklet.addModule(workletUrl);
      if (generation !== this.generation) return;

      const source = context.createMediaStreamSource(stream);
      let analyser: AnalyserNode | null = null;
      let freqData: Uint8Array<ArrayBuffer> | null = null;
      if (onAudioLevels) {
        analyser = context.createAnalyser();
        analyser.fftSize = 128;
        analyser.smoothingTimeConstant = 0.45;
        analyser.minDecibels = -80;
        analyser.maxDecibels = -20;
        freqData = new Uint8Array(analyser.frequencyBinCount);
        source.connect(analyser);
      }

      const node = new AudioWorkletNode(context, "pcm-capture", {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        channelCount: 1,
      });
      let lastFrameWasSilent = false;
      node.port.onmessage = (event: MessageEvent<ArrayBuffer | null>) => {
        if (event.data instanceof ArrayBuffer) {
          onFrame(event.data);
        }
        if (analyser && freqData && onAudioLevels) {
          const levels = extractVoiceBands(analyser, freqData);
          const isSilent = levels.every((v) => v === 0);
          if (isSilent && lastFrameWasSilent) return;
          lastFrameWasSilent = isSilent;
          onAudioLevels(levels);
        }
      };
      // Keep the node in a graph that reaches the destination so the engine keeps pulling it;
      // the zero gain keeps it silent.
      const sink = context.createGain();
      sink.gain.value = 0;
      source.connect(node);
      node.connect(sink);
      sink.connect(context.destination);
      this.source = source;
      this.analyser = analyser;
      this.node = node;
      this.sink = sink;
      if (context.state === "suspended") await context.resume();
    } catch {
      if (generation === this.generation) this.stop();
      throw new Error("Gagal memulai perekaman suara.");
    }
  }

  public stop(): void {
    this.generation++;
    if (this.node) {
      this.node.port.onmessage = null;
      this.node.disconnect();
      this.node = null;
    }
    if (this.analyser) {
      this.analyser.disconnect();
      this.analyser = null;
    }
    if (this.sink) {
      this.sink.disconnect();
      this.sink = null;
    }
    if (this.source) {
      this.source.disconnect();
      this.source = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    if (this.context) {
      const context = this.context;
      this.context = null;
      if (context.state !== "closed") void context.close().catch(() => undefined);
    }
  }
}

/**
 * Lightweight local mic monitor for Settings -> Mic Test.
 * Uses the exact same 7-band voice FFT as the Dynamic Island waveform, without connecting to STT.
 * Returns a stop() cleanup function.
 */
export async function startMicLevelTest(
  deviceId: string | undefined,
  onLevels: (levels: number[]) => void,
): Promise<() => void> {
  if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === "undefined") {
    throw new Error("Perangkat atau lingkungan ini tidak mendukung tes mikrofon.");
  }

  const audioConstraints: MediaTrackConstraints = {
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  };
  if (deviceId) {
    audioConstraints.deviceId = { ideal: deviceId };
  }

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints, video: false });
  } catch (err) {
    throw new Error(mapMediaErrorMessage(err));
  }

  const context = new AudioContext({ sampleRate: SAMPLE_RATE });
  const source = context.createMediaStreamSource(stream);
  const analyser = context.createAnalyser();
  analyser.fftSize = 128;
  analyser.smoothingTimeConstant = 0.45;
  analyser.minDecibels = -80;
  analyser.maxDecibels = -20;
  const freqData = new Uint8Array(analyser.frequencyBinCount);
  source.connect(analyser);
  if (context.state === "suspended") await context.resume();

  let rafId = 0;
  let stopped = false;
  const tick = () => {
    if (stopped) return;
    onLevels(extractVoiceBands(analyser, freqData));
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);

  return () => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(rafId);
    analyser.disconnect();
    source.disconnect();
    for (const track of stream.getTracks()) track.stop();
    if (context.state !== "closed") void context.close().catch(() => undefined);
    onLevels([0, 0, 0, 0, 0, 0, 0]);
  };
}
