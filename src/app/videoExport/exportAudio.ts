import { appLog } from "../../logging/applicationLogger";

/** Takes one run of soundtrack samples (one plane per channel) that start `frameOffset` samples into the video. */
export type ExportAudioSink = (planes: readonly Float32Array[], frameOffset: number) => Promise<void>;

/** Passes its input through and posts a copy of every render quantum (the input buffers are reused). */
const CAPTURE_WORKLET = `
class GarupaExportCapture extends AudioWorkletProcessor {
  process(inputs, outputs) {
    const input = inputs[0], output = outputs[0], frames = output[0].length;
    const left = new Float32Array(frames), right = new Float32Array(frames);
    if (input.length > 0) { left.set(input[0]); right.set(input[input.length > 1 ? 1 : 0]); }
    output[0].set(left);
    if (output.length > 1) output[1].set(right);
    this.port.postMessage([left, right], [left.buffer, right.buffer]);
    return true;
  }
}
registerProcessor("garupa-export-capture", GarupaExportCapture);
`;

/** How long the captured samples of one step may take to arrive before the recording is failed. */
const CAPTURE_TIMEOUT_MILLISECONDS = 10_000;

/**
 * The fewest samples the first run sent to the encoder may hold: one AAC frame. WebKit's AAC encoding, given a first
 * run shorter than a frame, makes the whole soundtrack start early and end short (a first run of 800 samples, one
 * 60 fps step at 48 kHz, put it 512 samples ahead of the picture); Chromium's does not. Later runs may be any length.
 */
const ENCODER_FIRST_RUN_SAMPLES = 1024;

/**
 * The video export's audio: the Simulator's own Web Audio backend plays on an OfflineAudioContext that the export
 * clock advances one frame at a time, so what the engine observes (the BGM ending, a voice finishing) happens at the
 * same song time as in a live run.
 *
 * The soundtrack goes to the sink as it is rendered (an AudioWorklet copies each render quantum), so the encoder gets
 * sound and picture together and the muxer can write the file as it goes: with the sound only at the end it keeps the
 * whole encoded video in memory. Without AudioWorklet the whole soundtrack is rendered and sent in slices at the end.
 */
export class ExportAudioClock {
  private rendering: OfflineAudioContext | null = null;
  /** Where the run's sound goes in (its `destination`): the capture is put after it before rendering starts. */
  private inputNode: GainNode | null = null;
  /** Decodes for the run; its buffers play in the render context. */
  private readonly decoder: OfflineAudioContext;
  private longestDecodedSeconds = 0;
  private started = false;
  private finished: Promise<AudioBuffer> | null = null;
  private renderedTo = 0;
  private capture: "stream" | "after" | null = null;
  /** Captured quanta not yet sent, and how many samples have arrived / been sent. */
  private readonly pending: Float32Array[][] = [];
  private received = 0;
  private sent = 0;
  private arrival: (() => void) | null = null;
  private sending: Promise<void> = Promise.resolve();

  /** The AudioContext the backend and the resource preflight see: always running until the export is over. */
  readonly facade: AudioContext;
  /** Set by the export before the run plays. */
  sink: ExportAudioSink | null = null;

  /**
   * `minimumSeconds`: the shortest the run can be (the chart's last note); `extraSeconds`: room for the opening and
   * the exit. The render length is fixed when the run first plays: the longer of the two plus the extra.
   */
  constructor(readonly sampleRate: number, private readonly minimumSeconds: number, private readonly extraSeconds: number) {
    this.decoder = new OfflineAudioContext({ numberOfChannels: 1, length: 1, sampleRate });
    this.facade = createFacade(this);
  }

  /** The length of the soundtrack buffer, once the run has started playing. */
  get maximumSeconds(): number { return this.context.length / this.sampleRate; }

  /** The render context, created when the run first plays, after its BGM and SEs are decoded. */
  get context(): OfflineAudioContext {
    this.rendering ??= new OfflineAudioContext({
      numberOfChannels: 2,
      length: Math.ceil((Math.max(this.minimumSeconds, this.longestDecodedSeconds) + this.extraSeconds) * this.sampleRate),
      sampleRate: this.sampleRate,
    });
    return this.rendering;
  }

  /** The run's output: a node made with the context, connected to the capture (or the destination) before rendering. */
  get input(): GainNode {
    this.inputNode ??= this.context.createGain();
    return this.inputNode;
  }

  /** Decodes as the run's context would; the longest sound decoded (the BGM) sets the soundtrack length. */
  async decode(data: ArrayBuffer): Promise<AudioBuffer> {
    const buffer = await this.decoder.decodeAudioData(data);
    if (this.rendering === null) this.longestDecodedSeconds = Math.max(this.longestDecodedSeconds, buffer.duration);
    return buffer;
  }

  /** Renders up to `seconds` and stops there, with the events of what ended before it delivered. */
  async advanceTo(seconds: number): Promise<void> {
    if (!(seconds > this.renderedTo)) return;
    if (seconds >= this.maximumSeconds) throw new Error(`The export ran past its ${this.maximumSeconds} s audio length.`);
    const reached = this.context.suspend(seconds);
    if (!this.started) {
      await this.attachCapture();
      this.started = true;
      this.finished = this.context.startRendering();
    } else {
      void this.context.resume();
    }
    await reached;
    this.renderedTo = seconds;
    if (this.capture === "stream") {
      // The quanta rendered so far arrive by message, in no fixed order with the suspension: wait for all of them.
      await this.awaitReceived(Math.round(this.context.currentTime * this.sampleRate));
      this.sendUpTo(Math.round(seconds * this.sampleRate));
      // The encoder's backpressure: the next frame waits for this sound to be taken.
      await this.sending;
    }
    // An AudioBufferSourceNode's `ended` is a task queued after the render; let it run before the next step.
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  }

  /** Renders the rest and sends the soundtrack up to `seconds` (nothing after it). */
  async finish(seconds: number): Promise<void> {
    const end = Math.round(seconds * this.sampleRate);
    if (this.capture === "stream") {
      this.sendUpTo(end, true);
      await this.sending;
      if (this.sent !== end) throw new Error(`The soundtrack capture ended at ${this.sent} of ${end} samples.`);
      return;
    }
    if (!this.started) {
      await this.attachCapture();
      this.started = true;
      this.finished = this.context.startRendering();
    } else {
      void this.context.resume();
    }
    const full = await this.finished!;
    const length = Math.min(full.length, Math.max(1, end));
    // One second copied at a time, not the whole soundtrack (a five-minute song is some 140 MB of samples already).
    for (let start = 0; start < length; start += this.sampleRate) {
      const count = Math.min(this.sampleRate, length - start);
      const planes = Array.from({ length: full.numberOfChannels }, (_, channel) =>
        full.getChannelData(channel).slice(start, start + count));
      await this.send(planes, start);
    }
  }

  /** Lets the rendered soundtrack go once it has been encoded. */
  release(): void {
    this.rendering = null;
    this.inputNode = null;
    this.finished = null;
    this.pending.length = 0;
  }

  private async attachCapture(): Promise<void> {
    if (this.capture !== null) return;
    const context = this.context;
    try {
      if (!context.audioWorklet) throw new Error("AudioWorklet is not available.");
      const url = URL.createObjectURL(new Blob([CAPTURE_WORKLET], { type: "text/javascript" }));
      try { await context.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
      const node = new AudioWorkletNode(context, "garupa-export-capture", {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: "explicit",
      });
      node.port.onmessage = (event: MessageEvent<Float32Array[]>) => {
        this.pending.push(event.data);
        this.received += event.data[0]!.length;
        this.arrival?.();
      };
      this.input.connect(node);
      node.connect(context.destination);
      this.capture = "stream";
    } catch (error) {
      appLog("warn", "video-export.audio-capture-unavailable", { error });
      this.input.connect(context.destination);
      this.capture = "after";
    }
  }

  private async awaitReceived(samples: number): Promise<void> {
    const deadline = performance.now() + CAPTURE_TIMEOUT_MILLISECONDS;
    while (this.received < samples) {
      const left = deadline - performance.now();
      if (left <= 0) throw new Error(`The soundtrack capture stopped at ${this.received} of ${samples} samples.`);
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, left);
        this.arrival = () => { clearTimeout(timer); resolve(); };
      });
      this.arrival = null;
    }
  }

  /**
   * Sends the captured samples up to `limit` (a sample count from the start) as one run; the rest waits for the next
   * step. The first run waits until it holds ENCODER_FIRST_RUN_SAMPLES, unless it is the `final` one.
   */
  private sendUpTo(limit: number, final = false): void {
    if (!final && this.sent === 0 && limit < ENCODER_FIRST_RUN_SAMPLES) return;
    const start = this.sent;
    const parts: Float32Array[][] = [];
    while (this.sent < limit && this.pending.length > 0) {
      const quantum = this.pending[0]!;
      const take = Math.min(quantum[0]!.length, limit - this.sent);
      if (take === quantum[0]!.length) {
        this.pending.shift();
        parts.push(quantum);
      } else {
        parts.push(quantum.map(plane => plane.subarray(0, take)));
        this.pending[0] = quantum.map(plane => plane.slice(take));
      }
      this.sent += take;
    }
    if (parts.length === 0) return;
    const length = this.sent - start;
    const planes = parts[0]!.map((_, channel) => {
      const plane = new Float32Array(length);
      let offset = 0;
      for (const part of parts) { plane.set(part[channel]!, offset); offset += part[channel]!.length; }
      return plane;
    });
    void this.send(planes, start);
  }

  /** Queues samples for the sink, one after another; a sink failure fails the next step. */
  private send(planes: readonly Float32Array[], frameOffset: number): Promise<void> {
    const sink = this.sink;
    if (sink === null) throw new Error("The export audio has no sink.");
    this.sending = this.sending.then(() => sink(planes, frameOffset));
    // Seen by the next step's await; this keeps it from counting as unhandled until then.
    this.sending.catch(() => {});
    return this.sending;
  }
}

function createFacade(clock: ExportAudioClock): AudioContext {
  const facade = {
    get state(): AudioContextState { return "running"; },
    get currentTime() { return clock.context.currentTime; },
    get sampleRate() { return clock.sampleRate; },
    get destination() { return clock.input; },
    createGain: () => clock.context.createGain(),
    createBufferSource: () => clock.context.createBufferSource(),
    decodeAudioData: (data: ArrayBuffer) => clock.decode(data),
    // A live context can be suspended or closed by the system; this one never is.
    addEventListener: () => {},
    removeEventListener: () => {},
    resume: async () => {},
    suspend: async () => {},
    close: async () => {},
  };
  return facade as unknown as AudioContext;
}
