import assert from "node:assert/strict";
import { test } from "node:test";
import { createRecorder, RECORDER_TYPES, RecorderError, type RecorderDeps } from "../../src/speech/recorder.ts";

/** Fake browser parts: a microphone stream with tracks, a MediaRecorder that hands back one chunk on stop, an audio
 * context with an analyser, a clock and timers the test moves by hand. */
function fakes(options: { supported?: readonly string[]; refuse?: string; holdMicrophone?: boolean; stopEventLater?: boolean; noMediaDevices?: boolean; noRecorder?: boolean; noContext?: boolean; level?: number; recorderThrows?: "construct" | "start" | "stop"; contextThrows?: boolean } = {}) {
  const options_ = options;
  let time = 0;
  const intervals = new Map<number, { run: () => void; every: number; next: number }>();
  let nextId = 1;
  const tracks = [{ stopped: false, stop() { this.stopped = true; } }, { stopped: false, stop() { this.stopped = true; } }];
  const stream = { getTracks: () => tracks } as unknown as MediaStream;
  const recorders: FakeRecorder[] = [];
  const contexts: { closed: boolean }[] = [];
  let asked = 0;
  let grant: () => void = () => {};
  class FakeRecorder {
    static isTypeSupported(type: string) { return (options.supported ?? []).includes(type); }
    state = "inactive";
    mimeType: string;
    ondataavailable: ((event: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    constructor(public stream: MediaStream, public options?: { mimeType?: string }) { if (options_.recorderThrows === "construct") throw new Error("no recorder"); this.mimeType = options?.mimeType ?? "audio/webm"; recorders.push(this); }
    start() { if (options_.recorderThrows === "start") throw new Error("no start"); this.state = "recording"; }
    stop() {
      if (options_.recorderThrows === "stop") throw new Error("no stop");
      if (this.state === "inactive") return;
      this.state = "inactive";
      // Later: a browser fires the stop event after stop() returns; here it has not come yet.
      if (options_.stopEventLater) return;
      this.ondataavailable?.({ data: new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3])], { type: this.mimeType }) });
      this.onstop?.();
    }
    /** The microphone is lost mid-take: the browser stops the recorder by itself, handing back what it has. */
    lose() { this.stop(); }
  }
  class FakeContext {
    closed = false;
    constructor() { if (options_.contextThrows) throw new Error("no context"); contexts.push(this); }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createAnalyser() {
      return { fftSize: 256, getByteTimeDomainData(buffer: Uint8Array) { buffer.fill(Math.round(128 + 127 * (options.level ?? 0.5))); }, disconnect() {} };
    }
    close() { this.closed = true; return Promise.resolve(); }
  }
  const deps: RecorderDeps = {
    mediaDevices: options.noMediaDevices ? undefined : {
      getUserMedia: async () => {
        asked++;
        if (options.refuse) throw Object.assign(new Error("no"), { name: options.refuse });
        // Held: the permission prompt stays open until the test grants it.
        if (options.holdMicrophone) await new Promise<void>(resolve => { grant = resolve; });
        return stream;
      },
    },
    MediaRecorder: options.noRecorder ? undefined : FakeRecorder as unknown as RecorderDeps["MediaRecorder"],
    AudioContext: options.noContext ? undefined : FakeContext as unknown as RecorderDeps["AudioContext"],
    now: () => time,
    setInterval: (run, every) => { const id = nextId++; intervals.set(id, { run, every, next: time + every }); return id; },
    clearInterval: id => { intervals.delete(id as number); },
  };
  /** Moves the clock, running each interval that falls due. */
  const advance = (ms: number) => {
    const end = time + ms;
    for (;;) {
      const due = [...intervals.values()].filter(entry => entry.next <= end).sort((a, b) => a.next - b.next)[0];
      if (!due) break;
      time = due.next;
      due.next += due.every;
      due.run();
    }
    time = end;
  };
  return { deps, advance, tracks, recorders, contexts, intervals, asked: () => asked, grant: () => grant() };
}

/** Whether a promise has settled once pending work has run. */
async function settled(promise: Promise<unknown>): Promise<"resolved" | "rejected" | "pending"> {
  const pending = new Promise<"pending">(resolve => setImmediate(() => resolve("pending")));
  return Promise.race([promise.then(() => "resolved" as const, () => "rejected" as const), pending]);
}

test("the recorder picks the first type the browser records: WebM Opus, then Ogg Opus, then MP4, else the browser's own", async () => {
  assert.deepEqual(RECORDER_TYPES, ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"]);
  for (const [supported, expected] of [
    [["audio/webm;codecs=opus", "audio/mp4"], "audio/webm;codecs=opus"],
    [["audio/mp4", "audio/ogg;codecs=opus"], "audio/ogg;codecs=opus"],
    [["audio/mp4"], "audio/mp4"],
    [[], undefined],
  ] as const) {
    const f = fakes({ supported });
    const recorder = createRecorder(f.deps);
    await recorder.start();
    assert.equal(f.recorders[0]!.options?.mimeType, expected);
    f.advance(1000);
    const take = await recorder.stop();
    assert.equal(take.mimeType, expected ?? "audio/webm");
    assert.equal(take.blob.type, expected ?? "audio/webm");
  }
});

test("a take keeps its length in seconds and the levels sampled every 80 ms; every track is stopped and the audio context closed", async () => {
  const f = fakes({ supported: ["audio/webm;codecs=opus"], level: 0.5 });
  const recorder = createRecorder(f.deps);
  await recorder.start();
  f.advance(800);
  assert.equal(recorder.elapsed(), 0.8);
  assert.ok(recorder.level() > 0.4 && recorder.level() <= 1, `level ${recorder.level()}`);
  f.advance(2400);
  const take = await recorder.stop();
  assert.equal(take.seconds, 3.2);
  assert.equal(take.levels.length, 40, "one level per 80 ms");
  assert.ok(f.tracks.every(track => track.stopped));
  assert.ok(f.contexts.every(context => context.closed));
  assert.equal(f.intervals.size, 0);
  assert.equal(recorder.elapsed(), 3.2, "the length stays after stopping");
});

test("the recorder stops by itself at 20 seconds; a later stop gives that take", async () => {
  const f = fakes({ supported: ["audio/webm;codecs=opus"] });
  const recorder = createRecorder(f.deps);
  await recorder.start();
  f.advance(25_000);
  assert.equal(f.recorders[0]!.state, "inactive", "stopped at the cap");
  assert.ok(f.tracks.every(track => track.stopped));
  assert.equal(recorder.elapsed(), 20);
  const take = await recorder.stop();
  assert.equal(take.seconds, 20);
});

test("a refused or missing microphone is refused; no microphone access or no recorder is unsupported, asked for nothing", async () => {
  for (const name of ["NotAllowedError", "SecurityError", "NotFoundError"]) {
    const f = fakes({ refuse: name });
    await assert.rejects(createRecorder(f.deps).start(), (error: unknown) => error instanceof RecorderError && error.code === "refused");
  }
  const noDevices = fakes({ noMediaDevices: true });
  await assert.rejects(createRecorder(noDevices.deps).start(), (error: unknown) => error instanceof RecorderError && error.code === "unsupported");
  const noRecorder = fakes({ noRecorder: true });
  await assert.rejects(createRecorder(noRecorder.deps).start(), (error: unknown) => error instanceof RecorderError && error.code === "unsupported");
  assert.equal(noRecorder.asked(), 0, "the microphone is not asked for when nothing can record");
});

test("a take under half a second is too short, and its tracks are stopped", async () => {
  const f = fakes({ supported: ["audio/webm;codecs=opus"] });
  const recorder = createRecorder(f.deps);
  await recorder.start();
  f.advance(400);
  await assert.rejects(recorder.stop(), (error: unknown) => error instanceof RecorderError && error.code === "too_short");
  assert.ok(f.tracks.every(track => track.stopped));
  assert.ok(f.contexts.every(context => context.closed));
});

test("cancel stops every track and closes the audio context without a take; it also ends a start still waiting for the microphone", async () => {
  const f = fakes({ supported: ["audio/webm;codecs=opus"] });
  const recorder = createRecorder(f.deps);
  await recorder.start();
  f.advance(1000);
  recorder.cancel();
  assert.ok(f.tracks.every(track => track.stopped));
  assert.ok(f.contexts.every(context => context.closed));
  assert.equal(f.intervals.size, 0);

  const g = fakes({ supported: ["audio/webm;codecs=opus"] });
  const waiting = createRecorder(g.deps);
  const starting = waiting.start();
  waiting.cancel();
  await starting;
  assert.ok(g.tracks.every(track => track.stopped), "a stream that arrives after cancel is stopped at once");
  assert.equal(g.recorders.length, 0, "nothing records");
});

test("without an audio context the recorder still records, with level 0", async () => {
  const f = fakes({ supported: ["audio/webm;codecs=opus"], noContext: true });
  const recorder = createRecorder(f.deps);
  await recorder.start();
  f.advance(1000);
  assert.equal(recorder.level(), 0);
  const take = await recorder.stop();
  assert.equal(take.seconds, 1);
  assert.ok(f.tracks.every(track => track.stopped));
});

test("a MediaRecorder that cannot be made or started is unsupported, and the microphone is released", async () => {
  for (const recorderThrows of ["construct", "start"] as const) {
    const f = fakes({ supported: ["audio/webm;codecs=opus"], recorderThrows });
    await assert.rejects(createRecorder(f.deps).start(), (error: unknown) => error instanceof RecorderError && error.code === "unsupported", recorderThrows);
    assert.ok(f.tracks.every(track => track.stopped), recorderThrows);
    assert.ok(f.contexts.every(context => context.closed), recorderThrows);
    assert.equal(f.intervals.size, 0, recorderThrows);
  }
});

test("an audio context that cannot be made leaves the recorder recording, with level 0", async () => {
  const f = fakes({ supported: ["audio/webm;codecs=opus"], contextThrows: true });
  const recorder = createRecorder(f.deps);
  await recorder.start();
  f.advance(1000);
  assert.equal(recorder.level(), 0);
  const take = await recorder.stop();
  assert.equal(take.seconds, 1);
});

test("cancel after stop keeps the take and throws nothing", async () => {
  const f = fakes({ supported: ["audio/webm;codecs=opus"] });
  const recorder = createRecorder(f.deps);
  await recorder.start();
  f.advance(1000);
  const take = await recorder.stop();
  recorder.cancel();
  assert.equal(take.seconds, 1);
  assert.equal(recorder.elapsed(), 1);
  assert.ok(f.tracks.every(track => track.stopped));
});

test("a recorder the browser already stopped, as when the microphone is lost mid-take, still gives the take on stop", async () => {
  const f = fakes({ supported: ["audio/webm;codecs=opus"] });
  const recorder = createRecorder(f.deps);
  await recorder.start();
  f.advance(1000);
  f.recorders[0]!.lose();
  const stopping = recorder.stop();
  assert.equal(await settled(stopping), "resolved");
  const take = await stopping;
  assert.equal(take.seconds, 1);
  assert.equal(take.blob.size, 4);
  assert.ok(f.tracks.every(track => track.stopped));
  assert.equal(f.intervals.size, 0);
});

test("stop while the microphone is asked for leaves nothing running once access arrives", async () => {
  const f = fakes({ supported: ["audio/webm;codecs=opus"], holdMicrophone: true });
  const recorder = createRecorder(f.deps);
  const starting = recorder.start();
  await assert.rejects(recorder.stop(), (error: unknown) => error instanceof RecorderError && error.code === "failed");
  f.grant();
  await starting;
  assert.ok(f.tracks.every(track => track.stopped), "every track is stopped");
  assert.equal(f.recorders.length, 0, "nothing records");
  assert.equal(f.intervals.size, 0, "no sampling is left");
});

test("cancel after stop, before the browser's stop event, settles the stop", async () => {
  const f = fakes({ supported: ["audio/webm;codecs=opus"], stopEventLater: true });
  const recorder = createRecorder(f.deps);
  await recorder.start();
  f.advance(1000);
  const stopping = recorder.stop();
  recorder.cancel();
  assert.equal(await settled(stopping), "rejected");
  await assert.rejects(stopping, (error: unknown) => error instanceof RecorderError && error.code === "cancelled");
  assert.ok(f.tracks.every(track => track.stopped));
});

test("a recorder that fails on stop, or a stop with no recorder, is a failed recording, not a short take", async () => {
  const f = fakes({ supported: ["audio/webm;codecs=opus"], recorderThrows: "stop" });
  const recorder = createRecorder(f.deps);
  await recorder.start();
  f.advance(1000);
  await assert.rejects(recorder.stop(), (error: unknown) => error instanceof RecorderError && error.code === "failed");
  assert.ok(f.tracks.every(track => track.stopped));
  assert.equal(f.intervals.size, 0);
  await assert.rejects(createRecorder(fakes().deps).stop(), (error: unknown) => error instanceof RecorderError && error.code === "failed");
});
