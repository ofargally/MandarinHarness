/** The speaking card's compact player: one round Play/Stop button, waveform bars, the time and a "1×"/"Slower" switch.
 * It wraps the plugin's speech player, so it shares the activation's one playback slot: any other Play stops it. */
import { element } from "./dom.ts";
import { createSpeechPlayer, type LoadedAudio, type PlaybackSlot, type PlayerMedia, type PlayerState } from "./player.ts";
import type { PlaybackRate } from "./engine/limits.ts";
import { speechLevel } from "./recorder.ts";

const PLAYER_TEXT = {
  play: "Play",
  stop: "Stop",
  speed: "Speed",
  normal: "1×",
  slower: "Slower",
  slowerTitle: "0.75 times normal speed",
  tryAgain: "Try again",
} as const;

export const PLAY_ICON = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="7 4 20 12 7 20 7 4"/></svg>';
const STOP_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor"/></svg>';
/** Waveform bars per player. */
const BAR_COUNT = 40;

/** The time as minutes and seconds, such as 0:07. */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** Bar heights in percent from loudness samples (0 to 1), the loudest sample of each bar's share; flat without samples. */
function barHeights(levels: readonly number[]): number[] {
  if (levels.length < 2) return Array.from({ length: BAR_COUNT }, () => 30);
  return Array.from({ length: BAR_COUNT }, (_, i) => {
    const from = Math.floor((i * levels.length) / BAR_COUNT);
    const to = Math.max(from + 1, Math.floor(((i + 1) * levels.length) / BAR_COUNT));
    let loudest = 0;
    for (let k = from; k < to && k < levels.length; k++) loudest = Math.max(loudest, levels[k]!);
    return Math.round(10 + 88 * Math.min(1, loudest));
  });
}

export type PlayerMediaDeps = { audio(): PlayerMedia; createURL(blob: Blob): string; revokeURL(url: string): void };
/** How a play ended up: playing, refused by the browser (autoplay), not loaded, or stopped before it started. */
export type PlayOutcome = "started" | "blocked" | "failed" | "stopped";

export interface SpeakingPlayerOptions {
  load(): Promise<LoadedAudio>;
  slot: PlaybackSlot;
  media?: PlayerMediaDeps;
  /** Loudness samples (0 to 1) for the bars, when known. */
  levels?: readonly number[];
  /** Loudness read from a loaded clip, for a clip with no samples of its own. */
  loudness?(blob: Blob): Promise<number[]>;
  /** The clip's length before it is loaded, when known. */
  seconds?: number;
  /** A larger button, for the cue. */
  big?: boolean;
  /** Shown with Try again when the clip can't be loaded; else the load's own message. */
  failedText?: string;
  /** Checks the position while playing; returns a cancel function. */
  watch(tick: () => void): () => void;
  /** The position while playing, in seconds; -1 once it stops. */
  onTime?(time: number, duration: number | undefined): void;
  /** Playback reached its natural end. */
  onEnded?(): void;
  /** Play was pressed on this player. */
  onPress?(): void;
}

export interface SpeakingPlayer {
  root: HTMLElement;
  play(rate?: PlaybackRate): Promise<PlayOutcome>;
  stop(): void;
  dispose(): void;
}

export function mountSpeakingPlayer(container: HTMLElement, options: SpeakingPlayerOptions): SpeakingPlayer {
  const document = container.ownerDocument;
  const root = element(document, "div", `lh-speaking-player${options.big ? " lh-speaking-player--big" : ""}`);
  const button = element(document, "button", "lh-speaking-player__play");
  button.type = "button";
  const main = element(document, "div", "lh-speaking-player__main");
  const wave = element(document, "div", "lh-speaking-player__wave");
  wave.setAttribute("aria-hidden", "true");
  const bars: HTMLElement[] = [];
  const drawBars = (levels: readonly number[]) => {
    bars.length = 0;
    wave.replaceChildren(...barHeights(levels).map(height => { const bar = document.createElement("i"); bar.style.height = `${height}%`; bars.push(bar); return bar; }));
  };
  drawBars(options.levels ?? []);
  const row = element(document, "div", "lh-speaking-player__row");
  const time = element(document, "span", "lh-speaking-player__time");
  const speed = element(document, "div", "lh-speaking-player__speed");
  speed.setAttribute("role", "group");
  speed.setAttribute("aria-label", PLAYER_TEXT.speed);
  const rateButton = (text: string, rate: PlaybackRate) => {
    const node = element(document, "button", "lh-speaking-player__rate", text);
    node.type = "button";
    node.addEventListener("click", () => { selectedRate = rate; speech.setRate(rate); render(); });
    return node;
  };
  const normal = rateButton(PLAYER_TEXT.normal, 1);
  const slower = rateButton(PLAYER_TEXT.slower, 0.75);
  slower.title = PLAYER_TEXT.slowerTitle;
  speed.append(normal, slower);
  row.append(time, speed);
  main.append(wave, row);
  const failure = element(document, "div", "lh-speaking-voice-down");
  failure.setAttribute("role", "status");
  const failureText = element(document, "span", "lh-speaking-voice-down__text");
  const retry = element(document, "button", "lh-listening-button lh-speaking-voice-down__retry", PLAYER_TEXT.tryAgain);
  retry.type = "button";
  failure.append(failureText, retry);
  root.append(button, main, failure);
  container.append(root);

  let selectedRate: PlaybackRate = 1;
  let state: PlayerState = { phase: "idle" };
  let media: PlayerMedia | undefined;
  let duration = options.seconds;
  let position = 0;
  let blocked = false;
  let loadFailed = false;
  let unwatch: (() => void) | undefined;
  let disposed = false;
  let measured = !!options.levels?.length;
  const stopWatching = () => { unwatch?.(); unwatch = undefined; };
  const knownDuration = () => {
    const value = (media as { duration?: number } | undefined)?.duration;
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : duration;
  };
  const tick = () => {
    if (!media || state.phase !== "playing") return;
    position = media.currentTime;
    duration = knownDuration();
    paint();
    options.onTime?.(position, duration);
  };
  const paint = () => {
    const playing = state.phase === "playing" || state.phase === "paused";
    const total = knownDuration();
    const share = playing && total ? position / total : 0;
    bars.forEach((bar, i) => { if (playing && (i + 0.5) / bars.length <= share) bar.dataset.on = "true"; else delete bar.dataset.on; });
    time.textContent = playing && total !== undefined ? `${clock(position)} / ${clock(Math.round(total))}` : total !== undefined ? clock(Math.round(total)) : "";
  };
  const render = () => {
    if (disposed) return;
    const busy = state.phase === "loading" || state.phase === "playing";
    button.innerHTML = busy ? STOP_ICON : PLAY_ICON;
    button.setAttribute("aria-label", busy ? PLAYER_TEXT.stop : PLAYER_TEXT.play);
    normal.setAttribute("aria-pressed", String(selectedRate === 1));
    slower.setAttribute("aria-pressed", String(selectedRate === 0.75));
    const failed = state.phase === "error" && loadFailed;
    failure.hidden = !failed;
    failureText.textContent = failed ? options.failedText ?? state.message ?? "" : "";
    button.hidden = main.hidden = failed;
    root.dataset.phase = state.phase;
    paint();
  };

  const speech = createSpeechPlayer({
    load: async () => {
      try {
        const loaded = await options.load();
        if (!measured && options.loudness) {
          measured = true;
          options.loudness(loaded.blob).then(levels => { if (!disposed && levels.length) { drawBars(levels); paint(); } }, () => {});
        }
        return loaded;
      } catch (error) { loadFailed = true; throw error; }
    },
    audio: () => {
      const made = (options.media?.audio ?? (() => new Audio()))();
      // A refused play() is the browser's autoplay rule (or a decoder error); the card tells them apart from a load.
      const play = made.play.bind(made);
      made.play = () => play().catch((error: unknown) => { blocked = true; throw error; });
      return (media = made);
    },
    createURL: blob => (options.media?.createURL ?? (value => URL.createObjectURL(value)))(blob),
    revokeURL: url => (options.media?.revokeURL ?? (value => URL.revokeObjectURL(value)))(url),
    slot: options.slot,
    changed: next => {
      state = next;
      if (next.phase === "playing") { stopWatching(); unwatch = options.watch(tick); tick(); }
      else if (next.phase !== "paused") {
        stopWatching();
        position = 0;
        options.onTime?.(-1, knownDuration());
      }
      render();
    },
    ended: () => { position = 0; render(); options.onEnded?.(); },
  });

  const play = async (rate: PlaybackRate = selectedRate): Promise<PlayOutcome> => {
    if (disposed) return "stopped";
    blocked = false;
    loadFailed = false;
    selectedRate = rate;
    await speech.play(rate);
    const phase = speech.state().phase;
    if (phase === "playing") return "started";
    if (phase === "error") return blocked ? "blocked" : "failed";
    return "stopped";
  };
  button.addEventListener("click", () => {
    if (state.phase === "loading" || state.phase === "playing") { speech.stop(); return; }
    options.onPress?.();
    void play();
  });
  retry.addEventListener("click", () => { options.onPress?.(); void play(); });
  render();
  return {
    root,
    play,
    stop: () => { speech.stop(); },
    dispose() {
      if (disposed) return;
      stopWatching();
      speech.dispose();
      disposed = true;
      root.remove();
    },
  };
}

/** The loudness of a clip in the browser, read once from its decoded samples; none where it can't be decoded. */
export function browserLoudness(view: (Window & typeof globalThis) | null | undefined): ((blob: Blob) => Promise<number[]>) | undefined {
  const Context = (view as unknown as { AudioContext?: typeof AudioContext } | null | undefined)?.AudioContext;
  if (!Context) return undefined;
  return async blob => {
    const context = new Context();
    try {
      const decoded = await context.decodeAudioData(await blob.arrayBuffer());
      const samples = decoded.getChannelData(0);
      const size = Math.max(1, Math.floor(samples.length / (BAR_COUNT * 4)));
      const levels: number[] = [];
      for (let from = 0; from < samples.length; from += size) {
        let sum = 0;
        const to = Math.min(samples.length, from + size);
        for (let i = from; i < to; i++) sum += samples[i]! * samples[i]!;
        levels.push(speechLevel(sum, to - from));
      }
      return levels;
    } finally { void context.close().catch(() => {}); }
  };
}
