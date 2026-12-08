/**
 * The video export's audio: the Simulator's own Web Audio backend plays on an OfflineAudioContext that the export
 * clock advances one frame at a time, so what the engine observes (the BGM ending, a voice finishing) happens at the
 * same song time as in a live run, and the rendered buffer is the soundtrack.
 */
export class ExportAudioClock {
  private rendering: OfflineAudioContext | null = null;
  /** Decodes for the run; its buffers play in the render context. */
  private readonly decoder: OfflineAudioContext;
  private longestDecodedSeconds = 0;
  private started = false;
  private finished: Promise<AudioBuffer> | null = null;
  private renderedTo = 0;

  /** The AudioContext the backend and the resource preflight see: always running until the export is over. */
  readonly facade: AudioContext;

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
      this.started = true;
      this.finished = this.context.startRendering();
    } else {
      void this.context.resume();
    }
    await reached;
    this.renderedTo = seconds;
    // An AudioBufferSourceNode's `ended` is a task queued after the render; let it run before the next step.
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  }

  /** Renders the rest and returns the soundtrack cut at `seconds`. */
  async finish(seconds: number): Promise<AudioBuffer> {
    if (!this.started) {
      this.started = true;
      this.finished = this.context.startRendering();
    } else {
      void this.context.resume();
    }
    const full = await this.finished!;
    const length = Math.min(full.length, Math.max(1, Math.round(seconds * this.sampleRate)));
    const cut = new AudioBuffer({ numberOfChannels: full.numberOfChannels, length, sampleRate: full.sampleRate });
    for (let channel = 0; channel < full.numberOfChannels; channel++) {
      cut.copyToChannel(full.getChannelData(channel).subarray(0, length), channel);
    }
    return cut;
  }
}

function createFacade(clock: ExportAudioClock): AudioContext {
  const facade = {
    get state(): AudioContextState { return "running"; },
    get currentTime() { return clock.context.currentTime; },
    get sampleRate() { return clock.sampleRate; },
    get destination() { return clock.context.destination; },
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
