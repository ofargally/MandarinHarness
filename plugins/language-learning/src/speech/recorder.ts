/** The speaking card's recorder: the microphone through MediaRecorder, with a level meter from an analyser. The browser
 * parts are passed in, so the card can be tested with fakes. A take stops by itself at `MAX_TAKE_SECONDS`. */
import { MAX_TAKE_SECONDS } from "./engine/transcriber.ts";

/** In order of preference: Chromium and Firefox record WebM or Ogg with Opus, Safari records MP4. */
export const RECORDER_TYPES = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"] as const;
/** A shorter take is dropped in the browser and never sent. */
const MIN_TAKE_SECONDS = 0.5;
/** How often the level is sampled, for the meter and the take's waveform. */
export const LEVEL_INTERVAL_MS = 80;

export type RecorderErrorCode = "refused" | "unsupported" | "too_short" | "failed" | "cancelled";
export class RecorderError extends Error {
  constructor(readonly code: RecorderErrorCode) { super(code); this.name = "RecorderError"; }
}

/** A level from 0 to 1 out of the sum of squared samples (each -1 to 1). Speech sits well under full scale, so the
 * level is lifted to read. */
export function speechLevel(sumOfSquares: number, count: number): number {
  return Math.min(1, Math.sqrt(sumOfSquares / count) * 3);
}

export type RecordedTake = { blob: Blob; mimeType: string; seconds: number; levels: number[] };

type RecorderLike = {
  mimeType: string;
  state: string;
  ondataavailable: ((event: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  start(): void;
  stop(): void;
};
type AnalyserLike = { fftSize: number; getByteTimeDomainData(buffer: Uint8Array): void; disconnect?(): void };
type ContextLike = {
  createMediaStreamSource(stream: MediaStream): { connect(node: unknown): unknown; disconnect?(): void };
  createAnalyser(): AnalyserLike;
  close(): Promise<void>;
};

export interface RecorderDeps {
  mediaDevices?: Pick<MediaDevices, "getUserMedia">;
  MediaRecorder?: { new (stream: MediaStream, options?: { mimeType?: string }): RecorderLike; isTypeSupported?(type: string): boolean };
  AudioContext?: new () => ContextLike;
  now(): number;
  setInterval(run: () => void, ms: number): unknown;
  clearInterval(id: unknown): void;
}

export interface Recorder {
  start(): Promise<void>;
  stop(): Promise<RecordedTake>;
  cancel(): void;
  /** The latest level, 0 to 1. */
  level(): number;
  /** Seconds recorded so far; it stays at the take's length once stopped. */
  elapsed(): number;
}

/** The browser's own parts, for the card on a page. */
export function browserRecorderDeps(view: (Window & typeof globalThis) | null | undefined): RecorderDeps {
  const scope = (view ?? globalThis) as unknown as { navigator?: Navigator; MediaRecorder?: RecorderDeps["MediaRecorder"]; AudioContext?: RecorderDeps["AudioContext"]; webkitAudioContext?: RecorderDeps["AudioContext"] };
  return {
    mediaDevices: scope.navigator?.mediaDevices,
    MediaRecorder: scope.MediaRecorder,
    AudioContext: scope.AudioContext ?? scope.webkitAudioContext,
    now: () => Date.now(),
    setInterval: (run, ms) => setInterval(run, ms),
    clearInterval: id => clearInterval(id as ReturnType<typeof setInterval>),
  };
}

export function createRecorder(deps: RecorderDeps): Recorder {
  let stream: MediaStream | undefined;
  let recorder: RecorderLike | undefined;
  let context: ContextLike | undefined;
  let analyser: AnalyserLike | undefined;
  let timer: unknown;
  let startedAt = 0;
  let started = false;
  let stoppedAt: number | undefined;
  let current = 0;
  const levels: number[] = [];
  let cancelled = false;
  let stopping: Promise<RecordedTake> | undefined;
  /** Rejects `stopping` while it waits for the stop event; cancel() uses it. */
  let abandon: (() => void) | undefined;
  let mimeType: string | undefined;
  const chunks: Blob[] = [];

  const seconds = () => Math.min(MAX_TAKE_SECONDS, ((stoppedAt ?? deps.now()) - startedAt) / 1000);
  /** Every track stopped, the context closed and the sampling ended, on every way out. */
  const release = () => {
    if (timer !== undefined) deps.clearInterval(timer);
    timer = undefined;
    for (const track of stream?.getTracks() ?? []) track.stop();
    stream = undefined;
    analyser?.disconnect?.();
    analyser = undefined;
    const closing = context;
    context = undefined;
    closing?.close().catch(() => {});
  };
  const sample = () => {
    if (!analyser) { current = 0; levels.push(0); return; }
    const buffer = new Uint8Array(analyser.fftSize);
    analyser.getByteTimeDomainData(buffer);
    let sum = 0;
    for (const value of buffer) { const centred = (value - 128) / 128; sum += centred * centred; }
    current = speechLevel(sum, buffer.length);
    levels.push(current);
  };
  const finish = (): Promise<RecordedTake> => {
    if (stopping) return stopping;
    const active = recorder;
    stoppedAt = Math.min(deps.now(), startedAt + MAX_TAKE_SECONDS * 1000);
    if (timer !== undefined) deps.clearInterval(timer);
    timer = undefined;
    stopping = new Promise<RecordedTake>((resolve, reject) => {
      if (!active) { release(); reject(new RecorderError("failed")); return; }
      abandon = () => reject(new RecorderError("cancelled"));
      const settle = () => {
        release();
        const length = Math.round(seconds() * 10) / 10;
        if (length < MIN_TAKE_SECONDS) { reject(new RecorderError("too_short")); return; }
        const type = mimeType ?? (active.mimeType || chunks[0]?.type || "audio/webm");
        resolve({ blob: new Blob(chunks, { type }), mimeType: type, seconds: length, levels: [...levels] });
      };
      // The browser already stopped it, as when the microphone is lost: no stop event is coming.
      if (active.state === "inactive") { settle(); return; }
      active.onstop = settle;
      try { active.stop(); } catch { release(); reject(new RecorderError("failed")); }
    });
    // A take that stops by itself is read later by stop(); until then its rejection is not unhandled.
    stopping.catch(() => {});
    return stopping;
  };

  return {
    async start() {
      const Recorder = deps.MediaRecorder;
      if (!deps.mediaDevices?.getUserMedia || !Recorder) throw new RecorderError("unsupported");
      let got: MediaStream;
      try { got = await deps.mediaDevices.getUserMedia({ audio: true }); }
      catch {
        // A refusal and a missing or busy microphone read the same to the learner: allow it, then try again.
        throw new RecorderError("refused");
      }
      // Cancelled or stopped while the microphone was asked for: nothing is recorded.
      if (cancelled || stopping) { for (const track of got.getTracks()) track.stop(); return; }
      stream = got;
      mimeType = RECORDER_TYPES.find(type => Recorder.isTypeSupported?.(type));
      try { recorder = new Recorder(got, mimeType ? { mimeType } : undefined); }
      catch { release(); throw new RecorderError("unsupported"); }
      recorder.ondataavailable = event => { if (event.data && event.data.size > 0) chunks.push(event.data); };
      if (deps.AudioContext) {
        try {
          context = new deps.AudioContext();
          analyser = context.createAnalyser();
          analyser.fftSize = 256;
          context.createMediaStreamSource(got).connect(analyser);
        } catch { analyser = undefined; }
      }
      try { recorder.start(); }
      catch { release(); throw new RecorderError("unsupported"); }
      startedAt = deps.now();
      started = true;
      timer = deps.setInterval(() => {
        sample();
        if (seconds() >= MAX_TAKE_SECONDS) void finish();
      }, LEVEL_INTERVAL_MS);
    },
    stop: () => finish(),
    cancel() {
      cancelled = true;
      const active = recorder;
      recorder = undefined;
      if (active) {
        active.onstop = null;
        active.ondataavailable = null;
        try { if (active.state !== "inactive") active.stop(); } catch { /* already stopped */ }
      }
      if (stoppedAt === undefined && started) stoppedAt = deps.now();
      release();
      // A stop still waiting for its stop event never gets it now.
      abandon?.();
    },
    level: () => current,
    elapsed: () => (started ? seconds() : 0),
  };
}
