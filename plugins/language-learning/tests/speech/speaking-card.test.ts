import assert from "node:assert/strict";
import { test } from "node:test";
import { createPlaybackStore } from "../../src/speech/playback-state.ts";
import type { LoadedAudio, PlayerMedia } from "../../src/speech/player.ts";
import { RecorderError, type RecordedTake, type Recorder } from "../../src/speech/recorder.ts";
import { compareTake, laterTakeLine } from "../../src/speech/speaking-compare.ts";
import { mountSpeakingAnswered, naturalOf } from "../../src/speech/speaking-answered.ts";
import { mountSpeakingQuestion, type SpeakingDeps } from "../../src/speech/speaking-card.ts";
import { gradeSpeaking, TAKES_LOST, TARGET_RESULTS, type SpeakingPayload } from "../../src/speech/speaking-contract.ts";
import { mountSpeakingEditor } from "../../src/speech/speaking-editor.ts";
import { speakingSubmitCheck } from "../../src/speech/speaking-submit.ts";
import { answeredMarks, litUnit, naturalUnitTimes, takeUnitTimes } from "../../src/speech/speaking-marks.ts";
import type { TakeView } from "../../src/speech/speaking-takes.ts";
import { flush, newDocument, press, trackFocus } from "../repository/words-dom.ts";

const tea = { word: "茶", keys: ["茶"] };
const zh: SpeakingPayload = {
  target: [{ form: "茶" }], task: "read_aloud", language: "zh", sentence: "我想要一杯茶", pronunciation: "Wǒ xiǎng yào yì bēi chá",
  alsoAccepted: [{ sentence: "请给我一杯茶", pronunciation: "Qǐng gěi wǒ yì bēi chá" }], meaning: "I'd like a cup of tea.",
};
const take = (index: number, heard: string, payload: SpeakingPayload = zh, seconds = 2.4): TakeView => ({
  index, seconds, heard, words: [],
  comparison: compareTake({ heard, sentence: payload.sentence, ...(payload.pronunciation ? { pronunciation: payload.pronunciation } : {}), alsoAccepted: payload.alsoAccepted ?? [], targets: [tea], language: payload.language }),
});

/** Timers the test runs by hand. */
function fakeTimers() {
  const repeats = new Set<{ ms: number; run: () => void }>();
  const delays: { ms: number; run: () => void; done: boolean }[] = [];
  return {
    timers: {
      every: (ms: number, run: () => void) => { const entry = { ms, run }; repeats.add(entry); return () => { repeats.delete(entry); }; },
      after: (ms: number, run: () => void) => { const entry = { ms, run, done: false }; delays.push(entry); return () => { entry.done = true; }; },
    },
    tick(ms?: number) { for (const entry of [...repeats]) if (ms === undefined || entry.ms === ms) entry.run(); },
    delays: () => delays.filter(entry => !entry.done),
    runDelays() { for (const entry of delays.splice(0)) if (!entry.done) { entry.done = true; entry.run(); } },
  };
}

type FakeMedia = PlayerMedia & { duration: number; plays: number };
/** A card's world: a page, the host's Markdown, the speech loader, the backend, the media, the recorder and timers. */
function world(options: { payload?: SpeakingPayload; takes?: TakeView[]; takesLeft?: number; restore?: () => unknown; onResync?: SpeakingDeps["onResync"]; transcribe?: (input: unknown) => unknown; start?: () => Promise<void>; stop?: () => Promise<RecordedTake>;
  load?: () => Promise<LoadedAudio>; blockPlay?: boolean; autoplay?: () => boolean } = {}) {
  const document = newDocument();
  const container = document.createElement("div");
  document.body.append(container);
  const payload = options.payload ?? zh;
  const calls: { operation: string; input: any }[] = [];
  const loads: unknown[][] = [];
  const medias: FakeMedia[] = [];
  const recorders: { cancelled: boolean }[] = [];
  let elapsed = 0;
  const clock = fakeTimers();
  const recorded: RecordedTake = { blob: new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2])], { type: "audio/webm;codecs=opus" }), mimeType: "audio/webm;codecs=opus", seconds: 3.2, levels: [0.1, 0.5, 0.9, 0.4] };
  let blockPlay = options.blockPlay ?? false;
  const deps: SpeakingDeps = {
    ui: { mountMarkdown: (root: HTMLElement, props: { text: string }) => { root.textContent = props.text; return { update() {}, dispose() {} }; }, mountBadge: () => ({ update() {}, dispose() {} }) } as never,
    store: createPlaybackStore(),
    load: async (...args) => { loads.push(args); return options.load ? options.load() : { blob: new Blob([new Uint8Array([1])], { type: "audio/mpeg" }) }; },
    call: async (operation, input) => {
      calls.push({ operation, input });
      if (operation === "speaking-takes" && options.restore) return options.restore();
      if (operation === "speaking-takes") return { takes: options.takes ?? [], takesLeft: options.takesLeft ?? 5 - (options.takes?.length ?? 0) };
      if (operation === "speaking-transcribe") return options.transcribe ? options.transcribe(input) : { take: take(((input as { expected: number }).expected) + 1, "我想要一杯叉"), takesLeft: 4 - (input as { expected: number }).expected };
      if (operation === "speaking-take-audio") return { mimeType: "audio/webm", audioBase64: "GkXfow==" };
      throw new Error(`unexpected ${operation}`);
    },
    media: {
      audio: () => {
        const media: FakeMedia = { src: "", currentTime: 0, duration: 2, playbackRate: 1, preservesPitch: true, onended: null, onerror: null, plays: 0,
          play: async () => { media.plays++; if (blockPlay) throw new Error("NotAllowedError"); }, pause() {}, load: () => {} };
        medias.push(media);
        return media;
      },
      createURL: () => "blob:test", revokeURL: () => {},
    },
    recorder: () => {
      const state = { cancelled: false };
      recorders.push(state);
      return {
        start: options.start ?? (async () => {}),
        stop: options.stop ?? (async () => recorded),
        cancel: () => { state.cancelled = true; },
        level: () => 0.5,
        elapsed: () => elapsed,
      } satisfies Recorder;
    },
    loudness: async () => [],
    timers: clock.timers,
    cards: new Map(),
    ...(options.onResync ? { onResync: options.onResync } : {}),
    ...(options.autoplay ? { autoplay: options.autoplay } : {}),
  };
  const states: any[] = [];
  const controller = new AbortController();
  const question = mountSpeakingQuestion(container, { chatId: "c1", questionId: "q1", contractVersion: 1, variant: "teach", signal: controller.signal, input: { question: "Read this out loud.", payload } } as never, deps);
  const editorContainer = document.createElement("div");
  document.body.append(editorContainer);
  const handle = mountSpeakingEditor(editorContainer, { chatId: "c1", questionId: "q1", contractVersion: 1, variant: "teach", signal: controller.signal, active: true, answer: { status: "empty" },
    input: { question: "Read this out loud.", payload }, onChange: (state: unknown) => states.push(state), mountConfidence: () => { throw new Error("no confidence"); } } as never, deps);
  const all = () => `${container.textContent}${editorContainer.textContent}`;
  /** A button the learner can see: one inside a hidden part is not on screen. */
  const shown = (node: Element | null): boolean => !node || (!(node as HTMLElement).hidden && shown(node.parentElement));
  const button = (text: string) => [...editorContainer.querySelectorAll("button")].find(b => (b.textContent === text || b.getAttribute("aria-label") === text) && shown(b)) as HTMLButtonElement | undefined;
  const $ = (selector: string) => editorContainer.querySelector(selector) as HTMLElement | null;
  return { document, container, editorContainer, handle, question, states, calls, loads, medias, recorders, clock, deps, controller, payload, all, button, $, setElapsed: (s: number) => { elapsed = s; }, unblock: () => { blockPlay = false; } };
}

/** Record, stop and compare one take. */
async function oneTake(w: ReturnType<typeof world>) {
  w.button("Record")!.click();
  await flush();
  w.button("Stop recording")!.click();
  await flush();
  w.button("Compare")!.click();
  await flush();
}

test("the pending card shows the tags, the tutor's task and the cue of each task; read_aloud shows the characters only, repeat no text", async () => {
  const read = world();
  await flush();
  const tags = [...read.container.querySelectorAll(".lh-speaking__tag")].map(node => node.textContent);
  assert.deepEqual(tags, ["Speak", "Read it aloud"]);
  assert.equal(read.container.querySelector(".lh-speaking__prompt")!.textContent, "Read this out loud.");
  assert.equal(read.container.querySelector(".lh-speaking__sentence")!.textContent, "我想要一杯茶");
  assert.equal(read.container.querySelector(".lh-speaking__sentence")!.getAttribute("lang"), "zh");
  assert.equal(read.container.querySelector(".lh-speaking__meaning")!.textContent, "I'd like a cup of tea.");
  assert.ok(!read.all().includes("Wǒ xiǎng"), "no pronunciation before take 1");
  assert.equal(read.container.querySelector(".lh-speaking-player") === null, true, "read_aloud has no cue player");

  const repeat = world({ payload: { ...zh, task: "repeat", meaning: undefined } as SpeakingPayload });
  await flush();
  assert.deepEqual([...repeat.container.querySelectorAll(".lh-speaking__tag")].map(node => node.textContent), ["Speak", "Repeat"]);
  assert.equal(repeat.container.querySelector(".lh-speaking__label")!.textContent, "Listen");
  assert.ok(repeat.container.querySelector(".lh-speaking-player"), "a player");
  assert.ok(!repeat.all().includes("我想要一杯茶"), "no sentence text before take 1");
  repeat.container.querySelector<HTMLButtonElement>(".lh-speaking-player__play")!.click();
  await flush();
  assert.deepEqual(repeat.loads[0]!.slice(0, 2), ["我想要一杯茶", "zh"], "the player speaks the sentence");

  const translate = world({ payload: { ...zh, task: "translate" } });
  await flush();
  assert.equal(translate.container.querySelector(".lh-speaking__big")!.textContent, "I'd like a cup of tea.");
  assert.ok(!translate.container.textContent!.includes("我想要一杯茶"));

  const reply = world({ payload: { ...zh, task: "reply", meaning: undefined, line: { text: "你们几位？", meaning: "How many of you?", speaker: "Waiter" } } as SpeakingPayload });
  await flush();
  assert.equal(reply.container.querySelector(".lh-speaking__label")!.textContent, "Waiter");
  assert.equal(reply.container.querySelector(".lh-speaking__line")!.textContent, "你们几位？");
  assert.equal(reply.container.querySelector(".lh-speaking__meaning")!.textContent, "How many of you?");
  reply.container.querySelector<HTMLButtonElement>(".lh-speaking-player__play")!.click();
  await flush();
  assert.deepEqual(reply.loads[0]!.slice(0, 2), ["你们几位？", "zh"], "the player speaks the line");

  const use = world({ payload: { ...zh, task: "use_word", meaning: undefined, word: { text: "好吃", pronunciation: "hǎochī", meaning: "tasty" } } as SpeakingPayload });
  await flush();
  assert.equal(use.container.querySelector(".lh-speaking__word-text")!.textContent, "好吃");
  assert.equal(use.container.querySelector(".lh-speaking__word-pronunciation")!.textContent, "hǎochī");
  assert.equal(use.container.querySelector(".lh-speaking__word-meaning")!.textContent, "tasty");
});

test("the player: Play and Stop, the time, and the 1× and Slower switch in a Speed group", async () => {
  const w = world({ payload: { ...zh, task: "repeat" } });
  await flush();
  const player = w.container.querySelector(".lh-speaking-player")!;
  const play = player.querySelector<HTMLButtonElement>(".lh-speaking-player__play")!;
  assert.equal(play.getAttribute("aria-label"), "Play");
  assert.equal(player.querySelector(".lh-speaking-player__speed")!.getAttribute("role"), "group");
  assert.equal(player.querySelector(".lh-speaking-player__speed")!.getAttribute("aria-label"), "Speed");
  const rates = [...player.querySelectorAll<HTMLButtonElement>(".lh-speaking-player__rate")];
  assert.deepEqual(rates.map(node => node.textContent), ["1×", "Slower"]);
  assert.equal(rates[1]!.title, "0.75 times normal speed");
  assert.equal(rates[0]!.getAttribute("aria-pressed"), "true");
  play.click();
  await flush();
  assert.equal(play.getAttribute("aria-label"), "Stop");
  w.medias[0]!.currentTime = 1.2;
  w.clock.tick(50);
  assert.equal(player.querySelector(".lh-speaking-player__time")!.textContent, "0:01 / 0:02");
  rates[1]!.click();
  assert.equal(w.medias[0]!.playbackRate, 0.75);
  assert.equal(rates[1]!.getAttribute("aria-pressed"), "true");
  play.click();
  assert.equal(play.getAttribute("aria-label"), "Play");
  assert.equal(player.querySelector(".lh-speaking-player__time")!.textContent, "0:02");
});

test("before take 1 the editor shows Record, the 20 s line, \"I don't know\" and Skip, the full-sentence hint (not in read_aloud), and offers no dictation", async () => {
  const w = world({ payload: { ...zh, task: "translate" } });
  await flush();
  assert.ok(w.all().includes("Press Record, then speak."));
  assert.ok(w.all().includes("Up to 20 s"));
  assert.equal(w.button("Record")!.getAttribute("aria-label"), "Record");
  assert.ok(w.button("I don't know"));
  assert.ok(w.button("Skip"));
  assert.equal(w.$(".lh-speaking-foot__hint")!.hidden, false);
  assert.equal(w.$(".lh-speaking-foot__hint")!.textContent, "Say a full sentence.");
  assert.equal("appendTranscript" in w.handle, false, "the host's dictation mic stays off");
  assert.deepEqual(w.states.at(-1), { status: "empty" });
  const read = world();
  await flush();
  assert.equal(read.$(".lh-speaking-foot__hint")!.hidden, true, "read_aloud has no full-sentence hint");
  assert.deepEqual(read.calls[0], { operation: "speaking-takes", input: { chatId: "c1", questionId: "q1" } }, "the card asks the backend for its takes on mount");
});

test("a take: asking for the microphone, recording with timer, meter and cap, review, transcribing, then the compared view with the take selected", async () => {
  let grant!: () => void;
  const w = world({ start: () => new Promise<void>(resolve => { grant = resolve; }) });
  await flush();
  w.button("Record")!.click();
  await flush();
  assert.equal(w.$(".lh-speaking-editor")!.dataset.phase, "requesting");
  assert.ok(w.all().includes("Allow the microphone to record…"));
  assert.ok(w.all().includes("The browser asks the first time."));
  assert.equal(w.button("Record")!.disabled, true);
  grant();
  await flush();
  assert.equal(w.$(".lh-speaking-editor")!.dataset.phase, "recording");
  assert.equal(w.button("Stop recording")!.getAttribute("aria-label"), "Stop recording");
  assert.ok(w.all().includes("Recording · Enter or Space stops"));
  assert.equal(w.$(".lh-speaking-cap")!.title, "20 s cap");
  assert.equal(w.$(".lh-speaking-meter")!.children.length, 24);
  assert.equal(w.$(".lh-speaking-meter")!.getAttribute("aria-hidden"), "true");
  w.setElapsed(7.4);
  w.clock.tick(80);
  assert.equal(w.$(".lh-speaking-rec__timer")!.textContent, "0:07");
  assert.ok(w.states.every(state => state.status === "empty"));
  w.button("Stop recording")!.click();
  await flush();
  assert.equal(w.$(".lh-speaking-editor")!.dataset.phase, "review");
  assert.ok(w.all().includes("Your take · 3.2 s"));
  assert.ok(w.button("Re-record"));
  assert.equal(w.button("Cancel") === undefined, true, "no Cancel before take 1");
  assert.ok(w.button("Compare"));
  w.button("Compare")!.click();
  assert.equal(w.$(".lh-speaking-editor")!.dataset.phase, "transcribing");
  assert.ok(w.all().includes("Transcribing…"));
  assert.ok(w.all().includes("Writing down what was heard."));
  await flush();
  const sent = w.calls.find(call => call.operation === "speaking-transcribe")!.input;
  assert.deepEqual(sent, { chatId: "c1", questionId: "q1", expected: 0, take: { mimeType: "audio/webm;codecs=opus", audioBase64: Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2]).toString("base64"), seconds: 3.2 } });
  assert.equal(w.$(".lh-speaking-editor")!.dataset.phase, "compared");
  const natural = w.$('.lh-speaking-row[data-row="natural"]')!;
  assert.equal(natural.querySelector(".lh-speaking-row__label")!.textContent, "Natural");
  assert.equal(natural.querySelector(".lh-speaking-row__hint") === null, true, "read_aloud has no row hint");
  assert.equal(natural.querySelector(".lh-speaking-sent")!.textContent, "我想要一杯茶");
  assert.equal(natural.querySelector(".lh-speaking-row__pronunciation")!.textContent, "Wǒ xiǎng yào yì bēi chá", "the pronunciation after take 1");
  const marked = natural.querySelector<HTMLElement>('.lh-speaking-unit[data-differs="true"]')!;
  assert.equal(marked.textContent, "茶");
  assert.equal(marked.title, "Differs from the other line");
  const heard = w.$('.lh-speaking-row[data-row="heard"]')!;
  assert.equal(heard.querySelector(".lh-speaking-row__label")!.textContent, "We heard");
  assert.equal(heard.querySelector<HTMLElement>('.lh-speaking-unit[data-differs="true"]')!.textContent, "叉");
  assert.ok(heard.querySelector(".lh-speaking-player"), "the take has its player");
  const notes = [...w.editorContainer.querySelectorAll(".lh-speaking-note")].map(node => node.textContent);
  assert.deepEqual(notes, ["A transcript shows the words, not how they sounded. Listen to both.", "Compared by spelling. A word that sounds the same but is written differently may be marked."]);
  const chip = w.$(".lh-speaking-chip")!;
  assert.equal(chip.getAttribute("aria-label"), "Play take 1");
  assert.equal(chip.getAttribute("aria-pressed"), "true");
  assert.equal(chip.querySelector(".lh-speaking-chip__title")!.textContent, "Take 1");
  assert.deepEqual([...chip.querySelectorAll(".lh-speaking-chip__sub, .lh-speaking-chip__mark")].map(node => node.textContent), ["answer · 2.4 s ·", "茶", "not heard"]);
  assert.ok(w.all().includes("Only Take 1 counts as your answer. Later takes are practice."));
  assert.ok(w.button("Say it again"));
  assert.ok(w.all().includes("Submit answer sends Take 1."));
  assert.equal(w.button("I don't know") === undefined, true, "no toggles after take 1");
  assert.equal(w.$(".lh-speaking-foot")!.hidden, true);
  assert.deepEqual(w.states.at(-1), { status: "ready", value: { status: "answered" } });
});

test("a later take is unready until compared; Cancel in its review goes back; Say it again is off with no takes left", async () => {
  const w = world({ takes: [take(1, "我想要一杯茶")], takesLeft: 1, transcribe: () => ({ take: take(2, "我想要一杯茶"), takesLeft: 0 }) });
  await flush();
  w.button("Say it again")!.click();
  await flush();
  assert.deepEqual(w.states.at(-1), { status: "unready", value: { status: "answered" } });
  w.button("Stop recording")!.click();
  await flush();
  assert.ok(w.button("Cancel"), "Cancel once a take exists");
  w.button("Cancel")!.click();
  assert.deepEqual(w.states.at(-1), { status: "ready", value: { status: "answered" } });
  await oneTakeAgain(w);
  assert.equal(w.calls.filter(call => call.operation === "speaking-transcribe").at(-1)!.input.expected, 1);
  assert.equal(w.editorContainer.querySelectorAll(".lh-speaking-chip").length, 2);
  assert.equal(w.$(".lh-speaking-chip:nth-child(2) .lh-speaking-chip__sub")!.textContent, "practice · 2.4 s ·");
  assert.equal(w.button("Say it again")!.disabled, true, "no takes left");
  assert.ok(w.all().includes("That was the last take. Submit answer sends Take 1."));
});
async function oneTakeAgain(w: ReturnType<typeof world>) {
  w.button("Say it again")!.click();
  await flush();
  w.button("Stop recording")!.click();
  await flush();
  w.button("Compare")!.click();
  await flush();
}

test("the chip's summary: a target not heard, other words (with its note), all words heard, some words differ; the hint per task", async () => {
  const takes = [take(1, "我想要一杯叉"), take(2, "我们去公园吧"), take(3, "我想要一杯茶"), take(4, "我想要两杯茶")];
  const w = world({ takes, takesLeft: 1, payload: { ...zh, task: "translate" } });
  await flush();
  const chips = [...w.editorContainer.querySelectorAll(".lh-speaking-chip")];
  const summary = (chip: Element) => [...chip.querySelectorAll(".lh-speaking-chip__sub, .lh-speaking-chip__mark")].slice(1).map(node => node.textContent);
  assert.deepEqual(chips.map(summary), [["茶", "not heard"], ["other words"], ["all words heard"], ["some words differ"]]);
  assert.equal(chips[3]!.getAttribute("aria-pressed"), "true", "the last take is selected after a restore");
  assert.equal(w.$(".lh-speaking-row__hint")!.textContent, "· One natural way");
  (chips[1] as HTMLButtonElement).click();
  await flush();
  assert.equal(w.$('.lh-speaking-chip[aria-label="Play take 2"]')!.getAttribute("aria-pressed"), "true");
  const notes = [...w.editorContainer.querySelectorAll(".lh-speaking-note")].map(node => node.textContent);
  assert.equal(notes[0], "You used other words than the model sentence. Nothing is marked.");
  assert.equal(w.editorContainer.querySelectorAll('.lh-speaking-unit[data-differs="true"]').length, 0, "nothing is marked");
  assert.ok(w.calls.some(call => call.operation === "speaking-take-audio" && call.input.index === 2 && call.input.chatId === "c1"), "a restored take plays from the backend");
  const reply = world({ takes: [take(1, "我想要一杯茶")], payload: { ...zh, task: "reply", line: { text: "你们几位？" } } as SpeakingPayload });
  await flush();
  assert.equal(reply.$(".lh-speaking-row__hint")!.textContent, "· One natural way. Yours can differ.");
});

const toilet: SpeakingPayload = { target: [{ form: "洗手间" }], task: "translate", language: "zh", sentence: "洗手间在哪儿？", pronunciation: "Xǐshǒujiān zài nǎr?",
  alsoAccepted: [{ sentence: "厕所在哪儿？", pronunciation: "Cèsuǒ zài nǎr?" }], meaning: "Where is the toilet?" };
const toiletTake = (index: number, heard: string): TakeView => ({
  index, seconds: 1.8, heard, words: [],
  comparison: compareTake({ heard, sentence: toilet.sentence, alsoAccepted: [{ sentence: "厕所在哪儿？", appearsAs: [null] }],
    targets: [{ word: "洗手间", keys: ["洗手间"] }], language: "zh" }),
});
const de: SpeakingPayload = { target: [{ form: "haben" }], task: "read_aloud", language: "de", sentence: "Ich hätte gern einen Kaffee." };
const deTake = (index: number, heard: string): TakeView => ({
  index, seconds: 2, heard, words: [],
  comparison: compareTake({ heard, sentence: de.sentence, appearsAs: ["hätte"], alsoAccepted: [], targets: [{ word: "haben", keys: ["haben"] }], language: "de" }),
});
const chipSummaries = (root: Element) => [...root.querySelectorAll(".lh-speaking-chip")].map(chip => [...chip.querySelectorAll(".lh-speaking-chip__sub, .lh-speaking-chip__mark")].slice(1).map(node => node.textContent));

test("the chip for the target in the form named for its sentence: the inflected form said is all heard, another form is not heard", async () => {
  const w = world({ payload: de, takes: [deTake(1, "Ich hätte gern einen Kaffee."), deTake(2, "Ich hatte gern einen Kaffee.")], takesLeft: 3 });
  await flush();
  assert.deepEqual(chipSummaries(w.editorContainer), [["all words heard"], ["haben", "not heard"]]);
});

test("the chip for an accepted sentence that does not hold the target says it was an accepted sentence", async () => {
  const w = world({ payload: toilet, takes: [toiletTake(1, "厕所在哪儿？"), toiletTake(2, "我们去公园吧")], takesLeft: 3 });
  await flush();
  assert.deepEqual(chipSummaries(w.editorContainer), [["accepted sentence"], ["other words"]]);
});

test("Enter is claimed only while recording, where it stops the take; Space stops it too; on a card button Enter presses it", async () => {
  const w = world();
  await flush();
  const focused = trackFocus(w.document);
  assert.equal(w.handle.handleKeyDown!("Enter"), "pass");
  w.button("Record")!.click();
  await flush();
  assert.equal(w.handle.handleKeyDown!("Tab"), "pass");
  assert.equal(w.handle.handleKeyDown!("Enter"), "handled");
  await flush();
  assert.equal(w.$(".lh-speaking-editor")!.dataset.phase, "review");
  w.button("Re-record")!.click();
  await flush();
  const event = press(w.button("Stop recording")!, " ");
  assert.equal(event.defaultPrevented, true);
  await flush();
  assert.equal(w.$(".lh-speaking-editor")!.dataset.phase, "review");
  w.button("Compare")!.focus();
  assert.equal(focused(), w.button("Compare"));
  assert.equal(w.handle.handleKeyDown!("Enter"), "handled");
  await flush();
  assert.equal(w.$(".lh-speaking-editor")!.dataset.phase, "compared");
});

test("Skip and \"I don't know\" toggle and publish; Skip shows its hint; Record clears the press", async () => {
  const w = world();
  await flush();
  w.button("Skip")!.click();
  assert.deepEqual(w.states.at(-1), { status: "ready", value: { status: "skipped" } });
  assert.equal(w.button("Skip")!.getAttribute("aria-pressed"), "true");
  assert.equal(w.$(".lh-speaking-skip-hint")!.hidden, false);
  assert.equal(w.$(".lh-speaking-skip-hint")!.textContent, "Submit answer skips this question. It does not count as a miss.");
  w.button("I don't know")!.click();
  assert.deepEqual(w.states.at(-1), { status: "ready", value: { status: "dont_know" } });
  assert.equal(w.button("Skip")!.getAttribute("aria-pressed"), "false");
  assert.equal(w.button("I don't know")!.getAttribute("aria-pressed"), "true");
  assert.equal(w.$(".lh-speaking-skip-hint")!.hidden, true);
  w.button("I don't know")!.click();
  assert.deepEqual(w.states.at(-1), { status: "empty" });
  w.button("Skip")!.click();
  w.button("Record")!.click();
  await flush();
  assert.deepEqual(w.states.at(-1), { status: "empty" }, "Record clears the press");
});

test("takes come back from the backend after a remount, with no automatic playback", async () => {
  const w = world({ takes: [take(1, "我想要一杯叉"), take(2, "我想要一杯茶")], takesLeft: 3 });
  await flush();
  assert.equal(w.editorContainer.querySelectorAll(".lh-speaking-chip").length, 2);
  assert.deepEqual(w.states.at(-1), { status: "ready", value: { status: "answered" } });
  assert.equal(w.medias.length, 0, "nothing plays by itself");
  assert.equal(w.clock.delays().length, 0, "and nothing waits to play");
});

test("failures: the microphone refused, no recorder, too short, nothing heard, could not write down (Try again sends the same take), takes lost", async () => {
  const refused = world({ start: async () => { throw new RecorderError("refused"); } });
  await flush();
  refused.button("Record")!.click();
  await flush();
  assert.ok(refused.all().includes("The card can't use the microphone."));
  assert.ok(refused.all().includes("Allow the microphone for this page, then try again."));
  assert.ok(refused.button("Try again"));
  assert.ok(refused.button("Skip"));
  refused.button("Skip")!.click();
  assert.deepEqual(refused.states.at(-1), { status: "ready", value: { status: "skipped" } }, "Skip is a toggle here too");

  const unsupported = world({ start: async () => { throw new RecorderError("unsupported"); } });
  await flush();
  unsupported.button("Record")!.click();
  await flush();
  assert.ok(unsupported.all().includes("This browser can't record audio."));
  assert.ok(unsupported.all().includes("Skip this question, or open LearnHarness in another browser."));
  assert.equal(unsupported.button("Try again") === undefined, true);

  const short = world({ stop: async () => { throw new RecorderError("too_short"); } });
  await flush();
  short.button("Record")!.click();
  await flush();
  short.button("Stop recording")!.click();
  await flush();
  assert.ok(short.all().includes("That take was too short. Press Record and speak."));
  assert.ok(short.button("Record"));

  const broken = world({ stop: async () => { throw new RecorderError("failed"); } });
  await flush();
  broken.button("Record")!.click();
  await flush();
  broken.button("Stop recording")!.click();
  await flush();
  assert.ok(broken.all().includes("Recording failed. Try again."));
  assert.equal(broken.all().includes("That take was too short. Press Record and speak."), false);
  assert.ok(broken.button("Record"));

  const empty = world({ transcribe: () => ({ empty: true, takesLeft: 4 }) });
  await flush();
  await oneTake(empty);
  assert.ok(empty.all().includes("We didn't catch any sound. Check your mic and try again."));
  assert.ok(empty.all().includes("Nothing was written down."));
  assert.ok(empty.button("Record"));

  let attempts = 0;
  const failing = world({ transcribe: input => { attempts++; if (attempts === 1) throw new Error("ElevenLabs could not write down this take. Try again."); return { take: take(1, "我想要一杯茶"), takesLeft: 4, input }; } });
  await flush();
  await oneTake(failing);
  assert.ok(failing.all().includes("We could not write down your take."));
  assert.ok(failing.all().includes("Try again sends the same take. No need to record it again."));
  assert.equal(failing.$(".lh-speaking-msg__detail")!.textContent, "ElevenLabs could not write down this take. Try again.");
  assert.ok(failing.button("Skip"));
  failing.button("Try again")!.click();
  await flush();
  const sent = failing.calls.filter(call => call.operation === "speaking-transcribe").map(call => call.input.take.audioBase64);
  assert.equal(sent.length, 2);
  assert.equal(sent[0], sent[1], "the same take again");
  assert.equal(failing.$(".lh-speaking-editor")!.dataset.phase, "compared");

  let restarted = false;
  const lost = world({ restore: () => (restarted ? { takes: [], takesLeft: 5 } : { takes: [take(1, "我想要一杯茶")], takesLeft: 4 }), transcribe: () => { restarted = true; throw new Error(TAKES_LOST); } });
  await flush();
  await oneTakeAgain(lost);
  assert.ok(lost.all().includes("Your takes were lost when the app restarted. Record again."));
  assert.equal(lost.editorContainer.querySelectorAll(".lh-speaking-chip").length, 0);
  assert.ok(lost.button("Record"));
  assert.deepEqual(lost.states.at(-1), { status: "empty" });

  const later = world({ takes: [take(1, "我想要一杯茶")], start: async () => { throw new RecorderError("refused"); } });
  await flush();
  later.button("Say it again")!.click();
  await flush();
  assert.ok(later.button("Cancel"), "after take 1 Cancel replaces Skip");
  assert.equal(later.button("Skip") === undefined, true);
  later.button("Cancel")!.click();
  assert.equal(later.$(".lh-speaking-editor")!.dataset.phase, "compared");
});

test("a take that can never be written down offers no Try again: the card goes back to recording, with the backend's count", async () => {
  for (const refusal of ["That take is longer than 20 seconds. Record a shorter one.", "This take can't be used. Record it again."]) {
    const first = world({ transcribe: () => { throw new Error(refusal); } });
    await flush();
    await oneTake(first);
    assert.equal(first.button("Try again") === undefined, true, refusal);
    assert.ok(first.button("Record"), "records a new take");
    assert.ok(first.all().includes(refusal));
    assert.equal(first.all().includes("Try again sends the same take."), false);
    assert.deepEqual(first.states.at(-1), { status: "empty" });

    let left = 4;
    const later = world({ takes: [take(1, "我想要一杯茶")], restore: () => ({ takes: [take(1, "我想要一杯茶")], takesLeft: left }), transcribe: () => { left = 0; throw new Error(refusal); } });
    await flush();
    await oneTakeAgain(later);
    assert.equal(later.button("Try again") === undefined, true);
    assert.equal(later.$(".lh-speaking-editor")!.dataset.phase, "compared");
    assert.ok(later.all().includes(refusal));
    assert.equal(later.button("Say it again")!.disabled, true, "the backend counted the call");
    assert.ok(later.all().includes("That was the last take. Submit answer sends Take 1."));
  }
});

test("a card whose takes could not be read on mount takes the backend's takes after its next take, and loses none", async () => {
  let restores = 0;
  const held = [take(1, "我想要一杯茶"), take(2, "我想要一杯叉")];
  const w = world({ restore: () => { restores++; if (restores === 1) throw new Error("offline"); return { takes: held, takesLeft: 3 }; },
    transcribe: input => ({ take: held[1], takesLeft: 3, input }) });
  await flush();
  assert.equal(w.$(".lh-speaking-editor")!.dataset.phase, "idle", "the restore failed");
  await oneTake(w);
  await flush();
  assert.equal(w.calls.find(call => call.operation === "speaking-transcribe")!.input.expected, 0);
  assert.deepEqual([...w.editorContainer.querySelectorAll(".lh-speaking-chip__title")].map(node => node.textContent), ["Take 1", "Take 2"]);
  assert.equal(w.all().includes("Your takes were lost"), false);
  assert.deepEqual(w.states.at(-1), { status: "ready", value: { status: "answered" } });
  assert.equal(w.medias.reduce((sum, media) => sum + media.plays, 0), 0, "take 2 does not play by itself");
});

test("a card whose takes were lost in a restart goes back to Record with a fresh allowance when it re-reads the backend", async () => {
  const five = [1, 2, 3, 4, 5].map(n => take(n, "我想要一杯茶"));
  const event = (w: ReturnType<typeof world>, node: EventTarget, type: string) => node.dispatchEvent(new w.document.defaultView!.Event(type, { bubbles: true }));
  const lostAfter = (w: ReturnType<typeof world>) => {
    assert.equal(w.$(".lh-speaking-editor")!.dataset.phase, "idle");
    assert.ok(w.button("Record"));
    assert.ok(w.button("Skip"), "Skip is back: no take exists");
    assert.ok(w.button("I don't know"));
    assert.ok(w.all().includes("Your takes were lost when the app restarted. Record again."));
    assert.deepEqual(w.states.at(-1), { status: "empty" });
  };
  for (const trigger of ["resync", "focusin", "pointerdown", "visibilitychange"] as const) {
    let held = { takes: five, takesLeft: 0 };
    const listeners: (() => void)[] = [];
    const w = world({ restore: () => held, onResync: listener => { listeners.push(listener); return () => {}; } });
    await flush();
    assert.equal(w.button("Say it again")!.disabled, true, "stuck at the limit");
    held = { takes: [], takesLeft: 5 };
    if (trigger === "resync") for (const listener of listeners) listener();
    else if (trigger === "visibilitychange") event(w, w.document, trigger);
    else event(w, w.button("Take 1") ?? w.editorContainer.querySelector(".lh-speaking-chip")!, trigger);
    await flush();
    lostAfter(w);
    w.handle.dispose();
  }
  let restarted = false;
  const lost = world({ restore: () => (restarted ? { takes: [], takesLeft: 5 } : { takes: [take(1, "我想要一杯茶")], takesLeft: 4 }), transcribe: () => { restarted = true; throw new Error(TAKES_LOST); } });
  await flush();
  await oneTakeAgain(lost);
  assert.equal(lost.button("Say it again") === undefined, true);
  const reads = lost.calls.filter(call => call.operation === "speaking-takes").length;
  assert.equal(reads, 2, "takes lost on Compare re-reads the backend's allowance");
});

test("a card that mounted while its take 1 was still being written down picks it up when the learner comes back, so Skip does not send", async () => {
  const event = (w: ReturnType<typeof world>, node: EventTarget, type: string) => node.dispatchEvent(new w.document.defaultView!.Event(type, { bubbles: true }));
  for (const trigger of ["pointerdown", "focusin", "visibilitychange", "resync"] as const) {
    // The page reloaded during Compare: the backend holds no take yet, then take 1 lands.
    let held: { takes: TakeView[]; takesLeft: number } = { takes: [], takesLeft: 5 };
    const listeners: (() => void)[] = [];
    const w = world({ restore: () => held, onResync: listener => { listeners.push(listener); return () => {}; } });
    await flush();
    assert.equal(w.$(".lh-speaking-editor")!.dataset.phase, "idle");
    held = { takes: [take(1, "我想要一杯茶")], takesLeft: 4 };
    if (trigger === "resync") for (const listener of listeners) listener();
    else if (trigger === "visibilitychange") event(w, w.document, trigger);
    else event(w, w.button("Skip")!, trigger);
    w.button("Skip")?.click();
    await flush();
    console.log(trigger, "phase:", w.$(".lh-speaking-editor")!.dataset.phase, "published:", JSON.stringify(w.states.at(-1)));
    assert.equal(w.$(".lh-speaking-editor")!.dataset.phase, "compared", `${trigger}: the card shows take 1`);
    assert.deepEqual(w.states.at(-1), { status: "ready", value: { status: "answered" } }, `${trigger}: take 1 is the answer`);
    w.handle.dispose();
  }
});

test("keyboard focus stays in the card on each state's main control, and is never taken from elsewhere on the page", async () => {
  const w = world({ transcribe: input => ({ take: take(((input as { expected: number }).expected) + 1, "我想要一杯叉"), takesLeft: 4 - (input as { expected: number }).expected }) });
  await flush();
  const focused = trackFocus(w.document);
  const on = (text: string) => focused() === w.button(text);
  w.button("Record")!.focus();
  w.button("Record")!.click();
  await flush();
  assert.equal(on("Stop recording"), true, "recording: Stop");
  assert.equal(press(focused() as HTMLElement, " ").defaultPrevented, true, "Space stops right away");
  await flush();
  assert.equal(on("Compare"), true, "review: Compare");
  w.button("Compare")!.click();
  await flush();
  assert.equal(on("Say it again"), true, "compared: Say it again");
  w.button("Say it again")!.click();
  await flush();
  assert.equal(on("Stop recording"), true);
  w.button("Stop recording")!.click();
  await flush();
  w.button("Compare")!.click();
  await flush();
  const chips = () => [...w.editorContainer.querySelectorAll<HTMLButtonElement>(".lh-speaking-chip")];
  chips()[0]!.focus();
  chips()[0]!.click();
  await flush();
  assert.equal(focused() === chips()[0], true, "a chip pressed keeps the focus on that chip");

  const limit = world({ takes: [take(1, "我想要一杯茶")], takesLeft: 1, transcribe: () => ({ take: take(2, "我想要一杯叉"), takesLeft: 0 }) });
  await flush();
  const atLimit = trackFocus(limit.document);
  limit.button("Say it again")!.focus();
  await oneTakeAgain(limit);
  assert.equal(atLimit() === limit.editorContainer.querySelector(".lh-speaking-chip[aria-pressed='true']"), true, "at the limit: the selected chip");

  const failing = world({ transcribe: () => { throw new Error("ElevenLabs could not write down this take. Try again."); } });
  await flush();
  const failFocus = trackFocus(failing.document);
  failing.button("Record")!.focus();
  await oneTake(failing);
  assert.equal(failFocus() === failing.button("Try again"), true, "failed: the message's first button");

  const refused = world({ start: async () => { throw new RecorderError("refused"); } });
  await flush();
  const refusedFocus = trackFocus(refused.document);
  refused.button("Record")!.focus();
  refused.button("Record")!.click();
  await flush();
  assert.equal(refusedFocus() === refused.button("Try again"), true, "refused: the message's first button");

  let restarted = false;
  const lost = world({ restore: () => (restarted ? { takes: [], takesLeft: 5 } : { takes: [take(1, "我想要一杯茶")], takesLeft: 4 }), transcribe: () => { restarted = true; throw new Error(TAKES_LOST); } });
  await flush();
  const lostFocus = trackFocus(lost.document);
  lost.button("Say it again")!.focus();
  await oneTakeAgain(lost);
  assert.equal(lostFocus() === lost.button("Record"), true, "idle after a reset: Record");

  let finish: (() => void) | undefined;
  const away = world({ transcribe: () => new Promise(resolve => { finish = () => resolve({ take: take(1, "我想要一杯茶"), takesLeft: 4 }); }) });
  await flush();
  const awayFocus = trackFocus(away.document);
  away.button("Record")!.focus();
  away.button("Record")!.click();
  await flush();
  away.button("Stop recording")!.click();
  await flush();
  away.button("Compare")!.click();
  await flush();
  const elsewhere = away.document.createElement("button");
  away.document.body.append(elsewhere);
  elsewhere.focus();
  finish!();
  await flush();
  assert.equal(away.$(".lh-speaking-editor")!.dataset.phase, "compared");
  assert.equal(awayFocus() === elsewhere, true, "focus elsewhere stays there");
  const untouched = world();
  await flush();
  const untouchedFocus = trackFocus(untouched.document);
  untouched.button("Record")!.click();
  await flush();
  assert.equal(untouchedFocus() === untouched.document.body, true, "a click with focus outside the card moves nothing");
});

test("disposing the card while recording, or while the microphone is asked for, releases the recorder", async () => {
  const w = world();
  await flush();
  w.button("Record")!.click();
  await flush();
  assert.equal(w.$(".lh-speaking-editor")!.dataset.phase, "recording");
  w.handle.dispose();
  assert.equal(w.recorders[0]!.cancelled, true, "tracks released");
  w.clock.tick();
  assert.equal(w.recorders.length, 1);

  let grant: (() => void) | undefined;
  const asking = world({ start: () => new Promise<void>(resolve => { grant = resolve; }) });
  await flush();
  asking.button("Record")!.click();
  await flush();
  asking.controller.abort();
  grant!();
  await flush();
  assert.equal(asking.recorders[0]!.cancelled, true, "a microphone granted after the card went away is released at once");
  assert.equal(asking.editorContainer.childElementCount, 0);
});

test("the model voice failing shows its line with Try again", async () => {
  const w = world({ payload: { ...zh, task: "repeat" }, load: async () => { throw new Error("Speech is unavailable."); } });
  await flush();
  w.container.querySelector<HTMLButtonElement>(".lh-speaking-player__play")!.click();
  await flush();
  const down = w.container.querySelector<HTMLElement>(".lh-speaking-voice-down")!;
  assert.equal(down.hidden, false);
  assert.equal(down.querySelector(".lh-speaking-voice-down__text")!.textContent, "The model voice is not available.");
  assert.equal(down.querySelector("button")!.textContent, "Try again");
});

test("the answered card marks the same units the live card marked, a missing run as one gap per unit, a repeated word at its place", () => {
  for (const [sentence, heard, language] of [["我们两个人", "我们人", "zh"], ["我想要一杯茶", "我想要一杯叉", "zh"], ["Ich hätte gern einen Kaffee.", "Ich hatte gern einen großen Kaffee", "de"], ["我想要一杯茶", "我想要一杯茶", "zh"], ["das ist das Buch", "das ist Buch", "de"], ["das ist das Buch", "das ist das das Buch", "de"]] as const) {
    const comparison = compareTake({ heard, sentence, alsoAccepted: [], targets: [], language });
    const marks = answeredMarks(sentence, heard, language);
    assert.deepEqual(marks.naturalUnits, comparison.naturalUnits, sentence);
    assert.deepEqual(marks.heardUnits, comparison.heardUnits, heard);
  }
  assert.deepEqual(naturalOf(zh, "alsoAccepted[0]"), { text: "请给我一杯茶", pronunciation: "Qǐng gěi wǒ yì bēi chá" });
  assert.deepEqual(naturalOf(zh, "none"), { text: "我想要一杯茶", pronunciation: "Wǒ xiǎng yào yì bēi chá" });
});

function answered(payload: SpeakingPayload, answer: { status: string }, grading: unknown) {
  const document = newDocument();
  const container = document.createElement("div");
  document.body.append(container);
  const loads: unknown[][] = [];
  const deps: SpeakingDeps = {
    ui: { mountMarkdown: (root: HTMLElement, props: { text: string }) => { root.textContent = props.text; return { update() {}, dispose() {} }; }, mountBadge: () => ({ update() {}, dispose() {} }) } as never,
    store: createPlaybackStore(), load: async (...args) => { loads.push(args); return { blob: new Blob([new Uint8Array([1])]) }; },
    call: async () => { throw new Error("no call"); }, loudness: async () => [], timers: fakeTimers().timers,
    media: { audio: () => ({ src: "", currentTime: 0, playbackRate: 1, preservesPitch: true, onended: null, onerror: null, play: async () => {}, pause() {}, load: () => {} }), createURL: () => "blob:x", revokeURL: () => {} },
  };
  const dispose = mountSpeakingAnswered(container, { chatId: "c1", questionId: "q1", contractVersion: 1, variant: "teach", signal: new AbortController().signal, input: { question: "Read this out loud.", payload }, answer, grading,
    mountConfidence: () => () => {} } as never, deps);
  return { container, dispose, loads, text: () => container.textContent! };
}

test("the answered card: take 1 against the Natural row with its player and pronunciation, the notes, a chip per take with the later lines, the practice line", async () => {
  const takes = [take(1, "我想要一杯叉", zh, 2.4), take(2, "我想要一杯茶"), take(3, "我们去公园吧")];
  const result = gradeSpeaking(zh, { status: "answered" }, takes);
  const a = answered(zh, { status: "answered" }, { result });
  assert.deepEqual([...a.container.querySelectorAll(".lh-speaking__tag")].map(node => node.textContent), ["Speak", "Read it aloud"]);
  assert.equal(a.container.querySelector(".lh-speaking__sentence") === null, true, "the Natural row shows the sentence");
  const natural = a.container.querySelector('.lh-speaking-row[data-row="natural"]')!;
  assert.equal(natural.querySelector(".lh-speaking-sent")!.textContent, "我想要一杯茶");
  assert.equal(natural.querySelector(".lh-speaking-row__pronunciation")!.textContent, "Wǒ xiǎng yào yì bēi chá");
  assert.ok(natural.querySelector(".lh-speaking-player"));
  assert.equal(natural.querySelector('[data-differs="true"]')!.textContent, "茶");
  const heard = a.container.querySelector('.lh-speaking-row[data-row="heard"]')!;
  assert.equal(heard.querySelector(".lh-speaking-row__label")!.textContent, "We heard");
  assert.equal(heard.querySelector('[data-differs="true"]')!.textContent, "叉");
  assert.equal(heard.querySelector(".lh-speaking-player") === null, true, "no take player: the takes are deleted");
  const chips = [...a.container.querySelectorAll(".lh-speaking-chip")].map(chip => [...chip.children].map(node => node.textContent));
  assert.deepEqual(chips, [["Take 1", "answer · 2.4 s ·", "茶", "not heard"], ["Take 2", "practice ·", laterTakeLine(2, takes[1]!.comparison).slice("Take 2: ".length)],
    ["Take 3", "practice ·", laterTakeLine(3, takes[2]!.comparison).slice("Take 3: ".length)]]);
  assert.equal(chips[1]![2], "all target words heard; same as the closest sentence.");
  assert.ok(a.text().includes("A transcript shows the words, not how they sounded. Listen to both."));
  assert.ok(a.text().includes("Compared by spelling. A word that sounds the same but is written differently may be marked."));
  assert.ok(a.text().includes("Only Take 1 counts as your answer. Later takes are practice."));
  natural.querySelector<HTMLButtonElement>(".lh-speaking-player__play")!.click();
  await flush();
  assert.deepEqual(a.loads[0]!.slice(0, 2), ["我想要一杯茶", "zh"]);
  a.dispose();
  assert.equal(a.container.children.length, 0);

  const other = answered(zh, { status: "answered" }, { result: gradeSpeaking(zh, { status: "answered" }, [take(1, "我们去公园吧")]) });
  assert.ok(other.text().includes("You used other words than the model sentence. Nothing is marked."));
  assert.equal(other.container.querySelectorAll('[data-differs="true"]').length, 0);
});

test("the answered card's chip for take 1: the named form heard, not heard, an accepted sentence without the target, other words", () => {
  const chipOf = (payload: SpeakingPayload, view: TakeView) => {
    const a = answered(payload, { status: "answered" }, { result: gradeSpeaking(payload, { status: "answered" }, [view]) });
    const summary = chipSummaries(a.container)[0];
    a.dispose();
    return summary;
  };
  assert.deepEqual(chipOf(de, deTake(1, "Ich hätte gern einen Kaffee.")), ["all words heard"]);
  assert.deepEqual(chipOf(de, deTake(1, "Ich hatte gern einen Kaffee.")), ["haben", "not heard"]);
  assert.deepEqual(chipOf(toilet, toiletTake(1, "厕所在哪儿？")), ["accepted sentence"]);
  assert.deepEqual(chipOf(toilet, toiletTake(1, "我们去公园吧")), ["other words"]);
});

test("the answered card marks a repeated word where the live card marked it", async () => {
  const de: SpeakingPayload = { target: [{ form: "Buch" }], task: "read_aloud", language: "de", sentence: "das ist das Buch" };
  const live = compareTake({ heard: "das ist Buch", sentence: de.sentence, alsoAccepted: [], targets: [], language: "de" });
  const a = answered(de, { status: "answered" }, { result: gradeSpeaking(de, { status: "answered" }, [{ index: 1, seconds: 1.5, heard: "das ist Buch", words: [], comparison: live }]) });
  const marked = (row: string) => [...a.container.querySelectorAll(`[data-row="${row}"] .lh-speaking-unit`)].map(node => (node as HTMLElement).dataset.differs === "true");
  assert.deepEqual(marked("natural"), [false, false, true, false], "the second das");
  assert.deepEqual(marked("heard"), [false, false, true, false], "the gap before Buch");
  a.dispose();
});

test("the answered card for Skip, \"I don't know\" and a grading error", () => {
  const skipped = answered(zh, { status: "skipped" }, { result: gradeSpeaking(zh, { status: "skipped" }, []) });
  assert.equal(skipped.container.querySelector(".lh-speaking-you__label")!.textContent, "Skipped");
  assert.equal(skipped.container.querySelector(".lh-speaking-you__text")!.textContent, "Skipped. This does not count as a miss.");
  assert.equal(skipped.container.querySelector(".lh-speaking-row") === null, true);

  const dontKnow = answered({ ...zh, task: "repeat" }, { status: "dont_know" }, { result: gradeSpeaking({ ...zh, task: "repeat" }, { status: "dont_know" }, []) });
  assert.equal(dontKnow.container.querySelector(".lh-speaking-you__label")!.textContent, "You");
  assert.equal(dontKnow.container.querySelector(".lh-speaking-you__text")!.textContent, "I don't know");
  const natural = dontKnow.container.querySelector('.lh-speaking-row[data-row="natural"]')!;
  assert.equal(natural.querySelector(".lh-speaking-sent")!.textContent, "我想要一杯茶", "the main sentence");
  assert.equal(dontKnow.container.querySelector(".lh-speaking__listen") === null, true, "no cue player on the answered card");

  const failed = answered(zh, { status: "answered" }, { error: "Your takes were lost when the app restarted. Record again." });
  assert.equal(failed.container.querySelector(".lh-speaking-error")!.textContent, "The comparison for this answer could not be shown.");
  assert.equal(failed.container.querySelector(".lh-speaking-row") === null, true);
});

const end = (media: { onended: unknown }) => (media.onended as (() => void))();

test("after take 1 the card plays the natural sentence, then the take, 600 ms apart, once; after take 2 nothing plays by itself", async () => {
  const w = world();
  await flush();
  await oneTake(w);
  assert.equal(w.medias.length, 1, "the natural sentence plays first");
  assert.deepEqual(w.loads.at(-1)!.slice(0, 2), ["我想要一杯茶", "zh"]);
  assert.equal(w.medias[0]!.plays, 1);
  assert.equal(w.$('.lh-speaking-row[data-row="natural"] .lh-speaking-player__play')!.getAttribute("aria-label"), "Stop");
  assert.equal(w.clock.delays().length, 0, "the take waits for the natural sentence to end");
  end(w.medias[0]!);
  assert.deepEqual(w.clock.delays().map(entry => entry.ms), [600]);
  assert.equal(w.medias.length, 1, "nothing during the gap");
  w.clock.runDelays();
  await flush();
  assert.equal(w.medias.length, 2, "then the take");
  assert.equal(w.medias[1]!.plays, 1);
  assert.equal(w.$('.lh-speaking-row[data-row="heard"] .lh-speaking-player__play')!.getAttribute("aria-label"), "Stop");
  assert.equal(w.calls.filter(call => call.operation === "speaking-take-audio").length, 0, "take 1 plays from this page's recording");
  end(w.medias[1]!);
  await oneTakeAgain(w);
  assert.equal(w.medias.length, 2, "take 2 plays only on a press");
  assert.equal(w.clock.delays().length, 0);
});

test("another Play during the gap stops the sequence", async () => {
  const w = world();
  await flush();
  await oneTake(w);
  end(w.medias[0]!);
  w.deps.store.claimPlayback(() => false);
  w.clock.runDelays();
  await flush();
  assert.equal(w.medias.length, 1, "the take does not play");
});

test("a refused play() (autoplay blocked) shows the hint and plays nothing more; pressing Play hides it", async () => {
  const w = world({ blockPlay: true });
  await flush();
  await oneTake(w);
  const hint = w.$(".lh-speaking-autoplay-hint")!;
  assert.equal(hint.hidden, false);
  assert.equal(hint.textContent, "Press Play to hear the natural sentence and your take.");
  assert.equal(w.clock.delays().length, 0);
  assert.equal(w.medias.length, 1, "the take is not tried");
  w.unblock();
  (w.$('.lh-speaking-row[data-row="heard"] .lh-speaking-player__play') as HTMLButtonElement).click();
  await flush();
  assert.equal(hint.hidden, true);
});

test("a natural sentence that fails to load shows the Play hint and plays nothing more", async () => {
  const w = world({ load: () => Promise.reject(new Error("network")) });
  await flush();
  await oneTake(w);
  const hint = w.$(".lh-speaking-autoplay-hint")!;
  assert.equal(hint.hidden, false);
  assert.equal(hint.textContent, "Press Play to hear the natural sentence and your take.");
  assert.equal(w.clock.delays().length, 0);
  assert.equal(w.medias.length, 0, "the take is not tried");
});

test("with \"Play both sentences after take 1\" off, nothing plays after take 1 and the Play hint shows; a change while the card is open applies to the next take 1", async () => {
  let on = true;
  const w = world({ autoplay: () => on });
  await flush();
  on = false;
  await oneTake(w);
  assert.equal(w.medias.length, 0, "nothing plays");
  assert.equal(w.clock.delays().length, 0);
  const hint = w.$(".lh-speaking-autoplay-hint")!;
  assert.equal(hint.hidden, false);
  assert.equal(hint.textContent, "Press Play to hear the natural sentence and your take.");
  (w.$('.lh-speaking-row[data-row="natural"] .lh-speaking-player__play') as HTMLButtonElement).click();
  await flush();
  assert.equal(hint.hidden, true, "pressing Play hides it");
  assert.equal(w.medias.length, 1, "the press plays");
  let off = true;
  const back = world({ autoplay: () => !off });
  await flush();
  off = false;
  await oneTake(back);
  assert.equal(back.medias.length, 1, "turned on again before take 1: the natural sentence plays");
  assert.equal(back.$(".lh-speaking-autoplay-hint")!.hidden, true);
});

test("each unit is lit while it is spoken: the natural sentence by unit length over its duration, the take by its word times", async () => {
  assert.deepEqual(naturalUnitTimes([{ text: "我", start: 0, end: 1, differs: false }, { text: "想要", start: 1, end: 3, differs: false }, { text: "", start: 3, end: 3, differs: true, gap: true }], 3),
    [{ start: 0, end: 1 }, { start: 1, end: 3 }, null]);
  const words = [{ text: "我想要", start: 0, end: 0.6 }, { text: "一杯", start: 0.6, end: 1 }, { text: "叉", start: 1, end: 1.4 }];
  const heardTake = take(1, "我想要一杯叉");
  const times = takeUnitTimes(heardTake.comparison.heardUnits, words, "我想要一杯叉");
  assert.deepEqual(times.map(time => time && [Math.round(time.start * 10) / 10, Math.round(time.end * 10) / 10]), [[0, 0.2], [0.2, 0.4], [0.4, 0.6], [0.6, 0.8], [0.8, 1], [1, 1.4]]);
  assert.equal(litUnit(times, 0.5), 2);
  assert.equal(litUnit(times, 2), -1);

  const w = world({ transcribe: () => ({ take: { ...heardTake, words }, takesLeft: 4 }) });
  await flush();
  await oneTake(w);
  const lit = (row: string) => [...w.editorContainer.querySelectorAll(`.lh-speaking-row[data-row="${row}"] .lh-speaking-unit`)].map(node => (node as HTMLElement).dataset.lit === "true");
  w.medias[0]!.duration = 3;
  for (const [time, place] of [[0.1, 0], [1.1, 2], [2.9, 5]] as const) {
    w.medias[0]!.currentTime = time;
    w.clock.tick(50);
    assert.deepEqual(lit("natural"), [0, 1, 2, 3, 4, 5].map(i => i === place), `natural at ${time}`);
  }
  end(w.medias[0]!);
  assert.deepEqual(lit("natural"), [false, false, false, false, false, false], "nothing lit once it ends");
  w.clock.runDelays();
  await flush();
  for (const [time, place] of [[0.5, 2], [1.2, 5]] as const) {
    w.medias[1]!.currentTime = time;
    w.clock.tick(50);
    assert.deepEqual(lit("heard"), [0, 1, 2, 3, 4, 5].map(i => i === place), `take at ${time}`);
  }
});

test("unit times: a clip of no length puts every unit at 0; a transcript word not in the heard text lights none of it", () => {
  assert.deepEqual(naturalUnitTimes([{ text: "我", start: 0, end: 1, differs: false }, { text: "", start: 1, end: 1, differs: true, gap: true }, { text: "想要", start: 1, end: 3, differs: false }], 0),
    [{ start: 0, end: 0 }, null, { start: 0, end: 0 }]);
  const units = take(1, "我想要一杯叉").comparison.heardUnits;
  const times = takeUnitTimes(units, [{ text: "你好", start: 0, end: 0.5 }, { text: "一杯", start: 0.6, end: 1 }], "我想要一杯叉");
  assert.deepEqual(times.map(time => time && [Math.round(time.start * 10) / 10, Math.round(time.end * 10) / 10]), [null, null, null, [0.6, 0.8], [0.8, 1], null]);
});

test("the answered card reads a damaged grading result as far as it can", () => {
  const graded = (take1: unknown, laterTakes: unknown = []) => answered(zh, { status: "answered" }, { result: { modality: "speaking", task: "read_aloud", outcome: "answered", checked: "", notChecked: "", takeCount: 1, take1, laterTakes } });
  for (const take1 of [undefined, { seconds: 2, targets: [], closest: "sentence", differences: [] }, { heard: 3, seconds: 2, targets: [], closest: "sentence", differences: [] }]) {
    const a = graded(take1);
    assert.equal(a.container.querySelector(".lh-speaking-error")!.textContent, "The comparison for this answer could not be shown.", JSON.stringify(take1));
    a.dispose();
  }
  const targets = graded({ heard: "我想要一杯叉", seconds: 2, closest: "sentence", differences: [{ expected: 1 }, null],
    targets: [null, { word: 1, result: TARGET_RESULTS.not_heard }, { word: "茶", result: "bogus" }, { word: "茶", result: TARGET_RESULTS.not_heard }] });
  assert.deepEqual(chipSummaries(targets.container)[0], ["茶", "not heard"], "only the readable target counts");
  targets.dispose();
  const differences = graded({ heard: "我想要一杯茶", seconds: 2, closest: "sentence", targets: [], differences: [{ expected: 1, heard: "x" }, "x"] });
  assert.deepEqual(chipSummaries(differences.container)[0], ["all words heard"], "unreadable differences are left out");
  differences.dispose();
  const later = graded({ heard: "我想要一杯茶", seconds: 2, closest: "sentence", targets: [], differences: [] }, ["no take number here", 7]);
  const chips = [...later.container.querySelectorAll(".lh-speaking-chip")].map(chip => [...chip.children].map(node => node.textContent));
  assert.deepEqual(chips[1], ["Take 2", "practice ·", "no take number here"], "a line without its take is numbered by its place");
  assert.equal(chips.length, 2, "a line that is not text is left out");
  later.dispose();
});

/** A lesson answer as the host hands it to the interceptor, and its context. */
const sent = (answer: unknown) => ({ type: "plugin-question-answer", answer, answerImages: [], thinking: { text: "", images: [] }, readingThinking: { text: "", images: [] } });
const lessonContext = (question: Record<string, unknown> = {}) => ({ type: "plugin-question-answer", sessionId: "c1", sessionKind: "teaching", channels: ["answer"],
  question: { questionId: "q1", pluginId: "language-learning", typeId: "speaking", ...question }, messages: [], signal: new AbortController().signal, onAccepted() {} });

test("before Submit answer sends take 1, the card re-reads its takes: held, the send goes on unchanged; gone, the card shows its takes lost and the send is cancelled", async () => {
  let held = [take(1, "我想要一杯茶")];
  const w = world({ restore: () => ({ takes: held, takesLeft: 4 }) });
  await flush();
  assert.deepEqual(w.states.at(-1), { status: "ready", value: { status: "answered" } });
  const check = speakingSubmitCheck(() => "language-learning", w.deps.cards!);
  const reads = () => w.calls.filter(call => call.operation === "speaking-takes").length;
  const before = reads();
  assert.equal(await check.intercept(sent({ status: "answered" }) as never, lessonContext() as never), undefined, "held: the same payload goes on");
  assert.equal(reads(), before + 1, "one read of the takes");
  assert.deepEqual(w.calls.at(-1), { operation: "speaking-takes", input: { chatId: "c1", questionId: "q1" } });
  held = [];
  assert.equal(await check.intercept(sent({ status: "answered" }) as never, lessonContext() as never), null, "gone: the send is cancelled");
  assert.ok(w.all().includes("Your takes were lost when the app restarted. Record again."));
  assert.ok(w.button("Record"), "back to Record");
  assert.deepEqual(w.states.at(-1), { status: "empty" }, "no answer, so Submit answer goes inactive");
});

test("the check before a send asks the backend about a speaking answer with take 1 only", async () => {
  const w = world({ takes: [take(1, "我想要一杯茶")] });
  await flush();
  const check = speakingSubmitCheck(() => "language-learning", w.deps.cards!);
  const reads = () => w.calls.filter(call => call.operation === "speaking-takes").length;
  const before = reads();
  for (const [input, context] of [
    [sent({ text: "x" }), lessonContext({ typeId: "typed" })],
    [sent({ status: "answered" }), lessonContext({ pluginId: "other-plugin" })],
    [sent({ status: "skipped" }), lessonContext()],
    [{ type: "text", content: { text: "hi", images: [] } }, { type: "text", sessionId: "c1", channels: ["content"], messages: [], signal: new AbortController().signal, onAccepted() {} }],
    [{ type: "plugin-problem-submission", submission: { status: "answered" }, submissionImages: [], thinking: { text: "", images: [] } },
      { type: "plugin-problem-submission", sessionId: "c1", channels: ["submission", "thinking"], problem: { problemId: "p9", pluginId: "language-learning", typeId: "drill" }, messages: [], signal: new AbortController().signal, onAccepted() {} }],
  ] as const) assert.equal(await check.intercept(input as never, context as never), undefined);
  assert.equal(reads(), before, "no backend call");
});
