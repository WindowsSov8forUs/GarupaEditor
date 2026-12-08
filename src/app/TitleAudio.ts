import cueUrl from "../assets/game/title/title-start.wav?url";
import { loadEditorSettingsCache } from "./editorSettingsCache";
import { restoreSimulatorMenuSettings } from "./simulator/menuSettings";

/** Bundled title cue is ready before input, independently of resource bootstrap. */
export class TitleAudio {
  private readonly context = new AudioContext({ latencyHint: "interactive" });
  private buffer: AudioBuffer | null = null;
  private gain = 0;
  private disposed = false;
  private playing = false;
  async prepare() {
    const [buffer, json] = await Promise.all([
      fetch(cueUrl).then(response => {
        if (!response.ok) throw new Error(`Title SE: ${response.status}`);
        return response.arrayBuffer();
      }).then(bytes => this.context.decodeAudioData(bytes)),
      loadEditorSettingsCache(),
    ]);
    // Damaged settings never keep the title from starting: they take their defaults here, and the editor names
    // them in its notice when it reads the same cache (restoreSimulatorMenuSettings).
    let stored: unknown;
    try { stored = json ? JSON.parse(json)?.appOptionSettings?.simulatorSettings : undefined; } catch { stored = undefined; }
    const { settings } = restoreSimulatorMenuSettings(stored);
    const percent = (key: "masterVolumePercent" | "systemSeVolumePercent") => settings[key] / 100;
    this.buffer = buffer;
    this.gain = percent("masterVolumePercent") * percent("systemSeVolumePercent");
  }
  async play() {
    if (this.disposed || !this.buffer || this.playing) return;
    await this.context.resume();
    if (this.disposed) return;
    const source = this.context.createBufferSource(), gain = this.context.createGain();
    source.buffer = this.buffer; gain.gain.value = this.gain;
    source.connect(gain); gain.connect(this.context.destination);
    source.onended = () => {
      source.disconnect(); gain.disconnect(); this.playing = false;
      if (this.disposed) void this.context.close();
    };
    source.start(); this.playing = true;
  }
  dispose() {
    this.disposed = true;
    // The cue outlasts the transition; allow a started voice to finish.
    if (!this.playing) void this.context.close();
  }
}
