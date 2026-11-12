/* Microphone input -> a smoothed 0..1 loudness level.
   Uses modern AudioWorkletNode for off-main-thread background ticking with clean lifecycle management. */
import { approach, clamp } from '../shared/math.ts';

const WORKLET_CODE = `
class TickProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._frames = 0;
  }
  process(inputs) {
    this._frames += 128;
    if (this._frames >= 2048) {
      this._frames = 0;
      this.port.postMessage(1);
    }
    return true;
  }
}
registerProcessor('easytuber-tick', TickProcessor);
`;

export const AudioEngine = {
  ctx: null as AudioContext | null,
  stream: null as MediaStream | null,
  analyser: null as AnalyserNode | null,
  workletNode: null as AudioNode | null,
  buf: null as Float32Array<ArrayBuffer> | null,
  running: false,
  level: 0,
  raw: 0,
  onTick: null as ((dt: number) => void) | null,

  async devices(): Promise<MediaDeviceInfo[]> {
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      return list.filter((d) => d.kind === 'audioinput');
    } catch {
      return [];
    }
  },

  async start(deviceId: string): Promise<void> {
    this.stop();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Microphone needs a secure page. Run start.bat and open http://localhost:8777');
    }
    const audio: MediaTrackConstraints = {
      echoCancellation: false,
      noiseSuppression: true,
      autoGainControl: false,
    };
    if (deviceId) audio.deviceId = { exact: deviceId };
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio });
    } catch (e) {
      const err = e as DOMException;
      if (deviceId && (err.name === 'OverconstrainedError' || err.name === 'NotFoundError')) {
        delete audio.deviceId;
        this.stream = await navigator.mediaDevices.getUserMedia({ audio });
      } else {
        throw e;
      }
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new AudioCtx();
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.buf = new Float32Array(new ArrayBuffer(this.analyser.fftSize * 4));
    src.connect(this.analyser);

    // P3: Prefer real-time AudioWorkletNode over deprecated ScriptProcessorNode
    let last = performance.now();
    const fireTick = (): void => {
      const now = performance.now();
      if (this.onTick) this.onTick(Math.min(0.1, (now - last) / 1000));
      last = now;
    };

    try {
      if (this.ctx.audioWorklet) {
        const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        try {
          await this.ctx.audioWorklet.addModule(url);
        } finally {
          URL.revokeObjectURL(url);
        }
        const node = new AudioWorkletNode(this.ctx, 'easytuber-tick');
        node.port.onmessage = fireTick;
        src.connect(node);
        node.connect(this.ctx.destination);
        this.workletNode = node;
      }
    } catch {
      /* fallback if CSP or browser blocks blob worklet */
      try {
        const proc = this.ctx.createScriptProcessor(2048, 1, 1);
        proc.onaudioprocess = fireTick;
        src.connect(proc);
        proc.connect(this.ctx.destination);
        this.workletNode = proc;
      } catch {
        /* no background relay */
      }
    }

    if (this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
      } catch {
        /* needs gesture */
      }
    }
    this.running = true;
  },

  get suspended(): boolean {
    return !!this.ctx && this.ctx.state === 'suspended';
  },

  resume(): Promise<void> | undefined {
    if (this.ctx) return this.ctx.resume();
    return undefined;
  },

  stop(): void {
    if (this.workletNode) {
      try {
        this.workletNode.disconnect();
      } catch {
        /* ignore */
      }
      this.workletNode = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
    }
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
    }
    this.stream = null;
    this.ctx = null;
    this.analyser = null;
    this.running = false;
    this.level = 0;
  },

  read(dt: number, sensitivity: number): number {
    if (!this.running || !this.analyser || !this.buf) {
      this.level = approach(this.level, 0, 12, dt);
      return this.level;
    }
    this.analyser.getFloatTimeDomainData(this.buf);
    let sum = 0;
    for (let i = 0; i < this.buf.length; i++) {
      const sample = this.buf[i] ?? 0;
      sum += sample * sample;
    }
    const rms = Math.sqrt(sum / this.buf.length);
    const db = 20 * Math.log10(rms + 1e-8) + (sensitivity - 50) * 0.6;
    this.raw = clamp((db + 60) / 50, 0, 1);
    this.level = this.raw > this.level ? this.raw : approach(this.level, this.raw, 9, dt);
    return this.level;
  },
};
