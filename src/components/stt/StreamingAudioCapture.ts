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

const SAMPLE_RATE = 16000;

export class StreamingAudioCapture {
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private node: AudioWorkletNode | null = null;
  private generation = 0;

  public async start(onFrame: (pcm16: ArrayBuffer) => void): Promise<void> {
    this.stop();
    const generation = this.generation;

    if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === "undefined") {
      throw new Error("Perangkat atau lingkungan ini tidak mendukung perekaman audio.");
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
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

    try {
      const context = new AudioContext({ sampleRate: SAMPLE_RATE });
      this.context = context;
      await context.audioWorklet.addModule(workletUrl);
      if (generation !== this.generation) return;

      const source = context.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(context, "pcm-capture", {
        numberOfInputs: 1,
        numberOfOutputs: 0,
        channelCount: 1,
      });
      node.port.onmessage = (event: MessageEvent<ArrayBuffer>) => onFrame(event.data);
      source.connect(node);
      this.source = source;
      this.node = node;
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
