import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginProblemEditorHandle, PluginProblemSubmissionState } from "learnharness-plugin-api";
import { createPlaybackStore } from "../../src/speech/playback-state.ts";
import type { RecordedTake } from "../../src/speech/recorder.ts";
import { compareTake } from "../../src/speech/speaking-compare.ts";
import type { SpeakingDeps } from "../../src/speech/speaking-card.ts";
import { speakingPracticeRenderer } from "../../src/speech/speaking-practice-card.ts";
import { speakingSubmitCheck } from "../../src/speech/speaking-submit.ts";
import { SPEAKING_CARD_TEXT } from "../../src/speech/speaking-text.ts";
import { gradeSpeaking, type SpeakingPayload } from "../../src/speech/speaking-contract.ts";
import type { TakeView } from "../../src/speech/speaking-takes.ts";
import { flush, newDocument } from "../repository/words-dom.ts";

const es: SpeakingPayload = { target: [{ form: "café" }], task: "read_aloud", language: "es", sentence: "Quiero un café.", meaning: "I'd like a coffee." };
const take = (index: number, heard: string, payload: SpeakingPayload = es): TakeView => ({
  index, seconds: 2.4, heard, words: [],
  comparison: compareTake({ heard, sentence: payload.sentence, alsoAccepted: payload.alsoAccepted ?? [], targets: [{ word: "café", keys: ["café"] }], language: payload.language }),
});
const input = (payload: SpeakingPayload) => ({ statement: "Say it.", mode: "recall" as const, modelSolution: payload.sentence, payload });

function world(options: { payload?: SpeakingPayload; answered?: () => unknown; autoplay?: () => boolean; takesLeft?: number } = {}) {
  const document = newDocument();
  const container = document.createElement("div");
  document.body.append(container);
  const payload = options.payload ?? es;
  const calls: { operation: string; input: any }[] = [];
  let plays = 0;
  const recorded: RecordedTake = { blob: new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3])], { type: "audio/webm;codecs=opus" }), mimeType: "audio/webm;codecs=opus", seconds: 2.4, levels: [0.5] };
  const deps: SpeakingDeps = {
    ui: { mountMarkdown: (root: HTMLElement, props: { text: string }) => { root.textContent = props.text; return { update() {}, dispose() {} }; }, mountBadge: () => ({ update() {}, dispose() {} }) } as never,
    store: createPlaybackStore(),
    load: async () => ({ blob: new Blob([new Uint8Array([1])], { type: "audio/mpeg" }) }),
    call: async (operation, value) => {
      calls.push({ operation, input: value });
      if (operation === "speaking-takes") { const answered = options.answered?.(); return { takes: [], takesLeft: 5, ...(answered ? { answered } : {}) }; }
      if (operation === "speaking-transcribe") return { take: take((value as { expected: number }).expected + 1, "Quiero un café."), takesLeft: options.takesLeft ?? 4 };
      if (operation === "speaking-take-audio") return { mimeType: "audio/webm", audioBase64: "GkXfow==" };
      throw new Error(`unexpected ${operation}`);
    },
    media: { audio: () => ({ src: "", currentTime: 0, duration: 2, playbackRate: 1, preservesPitch: true, onended: null, onerror: null, play: async () => { plays++; }, pause() {}, load: () => {} }), createURL: () => "blob:x", revokeURL: () => {} },
    recorder: () => ({ start: async () => {}, stop: async () => recorded, cancel: () => {}, level: () => 0.5, elapsed: () => 1 }),
    loudness: async () => [],
    timers: { every: () => () => {}, after: () => () => {} },
    ...(options.autoplay ? { autoplay: options.autoplay } : {}),
  };
  const renderer = speakingPracticeRenderer(deps);
  const states: PluginProblemSubmissionState[] = [];
  const controller = new AbortController();
  let handle: PluginProblemEditorHandle | undefined;
  const mount = () => {
    handle = renderer.mountSubmissionEditor(container, { chatId: "c1", problemId: "p1", contractVersion: 1, signal: controller.signal, active: true, submission: { status: "empty" },
      input: input(payload), onChange: state => states.push(state) }) as PluginProblemEditorHandle;
    return handle;
  };
  const shown = (node: Element | null): boolean => !node || (!(node as HTMLElement).hidden && shown(node.parentElement));
  const button = (text: string) => [...container.querySelectorAll("button")].find(b => (b.textContent === text || b.getAttribute("aria-label") === text) && shown(b)) as HTMLButtonElement | undefined;
  return { document, container, renderer, deps, calls, states, controller, mount, button, get handle() { return handle; }, text: () => container.textContent ?? "", plays: () => plays };
}

test("the practice renderer is the speaking card for the speaking practice problem", () => {
  const { renderer } = world();
  assert.equal(renderer.id, "speaking_practice");
  assert.deepEqual(renderer.supportedContractVersions, [1]);
});

test("the practice editor shows the task's cue, the recorder and the toggles, and names its problem to the backend", async () => {
  const w = world();
  w.mount();
  await flush();
  assert.deepEqual([...w.container.querySelectorAll(".lh-speaking__tag")].map(node => node.textContent), ["Speak", "Read it aloud"]);
  assert.equal(w.container.querySelector(".lh-speaking__sentence")!.textContent, "Quiero un café.");
  assert.ok(w.button(SPEAKING_CARD_TEXT.record));
  assert.ok(w.button(SPEAKING_CARD_TEXT.skip));
  assert.ok(w.button(SPEAKING_CARD_TEXT.dontKnow));
  assert.deepEqual(w.calls[0], { operation: "speaking-takes", input: { chatId: "c1", problemId: "p1" } });
  w.button(SPEAKING_CARD_TEXT.record)!.click(); await flush();
  w.button(SPEAKING_CARD_TEXT.stopRecording)!.click(); await flush();
  w.button(SPEAKING_CARD_TEXT.compare)!.click(); await flush();
  const sent = w.calls.find(call => call.operation === "speaking-transcribe")!.input;
  assert.equal(sent.problemId, "p1");
  assert.equal(sent.chatId, "c1");
  assert.equal("questionId" in sent, false);
  assert.deepEqual(w.states.at(-1), { status: "ready", value: { status: "answered" } });
});

test("the practice card keeps the lesson card's look: only the \"Only Take 1 counts\" line carries that line's class", async () => {
  const w = world();
  w.mount();
  await flush();
  const root = w.container.firstElementChild!;
  assert.equal(root.classList.contains("lh-speaking-practice"), false, "the card's root");
  w.button(SPEAKING_CARD_TEXT.record)!.click(); await flush();
  w.button(SPEAKING_CARD_TEXT.stopRecording)!.click(); await flush();
  w.button(SPEAKING_CARD_TEXT.compare)!.click(); await flush();
  const lines = [...w.container.querySelectorAll(".lh-speaking-practice")];
  assert.equal(lines.length, 1);
  assert.equal(lines[0]!.tagName, "P");
  assert.equal(lines[0]!.textContent, SPEAKING_CARD_TEXT.practiceLine);
});

test("the practice card follows \"Play both sentences after take 1\": on, take 1 starts the natural sentence; off, nothing plays and the Play hint shows", async () => {
  for (const on of [true, false]) {
    const w = world({ autoplay: () => on });
    w.mount();
    await flush();
    w.button(SPEAKING_CARD_TEXT.record)!.click(); await flush();
    w.button(SPEAKING_CARD_TEXT.stopRecording)!.click(); await flush();
    w.button(SPEAKING_CARD_TEXT.compare)!.click(); await flush();
    assert.equal(w.plays(), on ? 1 : 0, on ? "the natural sentence plays" : "nothing plays");
    assert.equal((w.container.querySelector(".lh-speaking-autoplay-hint") as HTMLElement).hidden, on);
  }
});

test("the practice card's hints name the dock's button as it reads in practice: Submit", async () => {
  for (const [takesLeft, hint] of [[4, "Submit sends Take 1."], [0, "That was the last take. Submit sends Take 1."]] as const) {
    const w = world({ autoplay: () => false, takesLeft });
    w.mount();
    await flush();
    w.button(SPEAKING_CARD_TEXT.record)!.click(); await flush();
    w.button(SPEAKING_CARD_TEXT.stopRecording)!.click(); await flush();
    w.button(SPEAKING_CARD_TEXT.compare)!.click(); await flush();
    assert.equal(w.container.querySelector(".lh-speaking-hint:not(.lh-speaking-skip-hint):not(.lh-speaking-autoplay-hint)")?.textContent, hint);
    assert.equal(w.text().includes("Submit answer"), false);
  }
  const w = world();
  w.mount();
  await flush();
  w.button(SPEAKING_CARD_TEXT.skip)!.click(); await flush();
  assert.equal(w.container.querySelector(".lh-speaking-skip-hint")?.textContent, "Submit skips this question. It does not count as a miss.");
});

test("each task shows its cue in the practice editor", async () => {
  const cues: [SpeakingPayload, string, string][] = [
    [{ ...es, task: "translate", meaning: "I'd like a coffee." }, ".lh-speaking__big", "I'd like a coffee."],
    [{ ...es, task: "reply", line: { text: "¿Qué quieres?" } } as SpeakingPayload, ".lh-speaking__line", "¿Qué quieres?"],
    [{ ...es, task: "use_word", word: { text: "café", meaning: "coffee" } } as SpeakingPayload, ".lh-speaking__word-text", "café"],
  ];
  for (const [payload, selector, text] of cues) {
    const w = world({ payload });
    w.mount();
    await flush();
    assert.equal(w.container.querySelector(selector)?.textContent, text, payload.task);
  }
  const repeat = world({ payload: { ...es, task: "repeat", meaning: undefined } as SpeakingPayload });
  repeat.mount();
  await flush();
  assert.ok(repeat.container.querySelector(".lh-speaking-player"), "repeat's player");
});

test("the practice editor reports empty before a take, and Skip or \"I don't know\" as ready", async () => {
  const w = world();
  w.mount();
  await flush();
  assert.deepEqual(w.states[0], { status: "empty" });
  w.button(SPEAKING_CARD_TEXT.skip)!.click(); await flush();
  assert.deepEqual(w.states.at(-1), { status: "ready", value: { status: "skipped" } });
  w.button(SPEAKING_CARD_TEXT.skip)!.click(); await flush();
  w.button(SPEAKING_CARD_TEXT.dontKnow)!.click(); await flush();
  assert.deepEqual(w.states.at(-1), { status: "ready", value: { status: "dont_know" } });
});

test("once the backend holds an answer, the practice editor shows the answered view with no recorder", async () => {
  const result = gradeSpeaking(es, { status: "answered" }, [take(1, "Quiero un té.")]);
  let answered: unknown;
  const w = world({ answered: () => answered });
  const handle = w.mount();
  await flush();
  assert.ok(w.button(SPEAKING_CARD_TEXT.record), "open: the recorder");
  answered = { result };
  handle.update({ submission: { status: "ready", value: { status: "answered" } }, active: false });
  handle.update({ submission: { status: "ready", value: { status: "answered" } }, active: true });
  await flush();
  assert.equal(w.button(SPEAKING_CARD_TEXT.record) === undefined, true, "no recorder");
  assert.equal(w.button(SPEAKING_CARD_TEXT.skip) === undefined, true, "no toggles");
  assert.equal(w.container.querySelector('.lh-speaking-row[data-row="heard"] .lh-speaking-sent')?.textContent, "Quiero un té.");
  const remounted = world({ answered: () => ({ result }) });
  remounted.mount();
  await flush();
  assert.equal(remounted.button(SPEAKING_CARD_TEXT.record) === undefined, true, "a remount after the answer shows it at once");
  assert.ok(remounted.text().includes(SPEAKING_CARD_TEXT.heard));
});

test("the submitted practice card shows the lesson's answered view, and the failed-grade line for a processing error", async () => {
  const w = world();
  const mounted = (submission: unknown, processing?: unknown) => {
    const container = w.document.createElement("div");
    w.document.body.append(container);
    void w.renderer.mountSubmitted!(container, { chatId: "c1", problemId: "p1", contractVersion: 1, signal: new AbortController().signal, input: input(es), submission: submission as never,
      ...(processing ? { processing: processing as never } : {}) });
    return container;
  };
  const result = gradeSpeaking(es, { status: "answered" }, [take(1, "Quiero un té.")]);
  const answered = mounted({ status: "answered" }, { result });
  assert.equal(answered.querySelector('.lh-speaking-row[data-row="natural"] .lh-speaking-sent')?.textContent, "Quiero un café.");
  assert.equal(answered.querySelector('.lh-speaking-row[data-row="heard"] .lh-speaking-sent')?.textContent, "Quiero un té.");
  assert.ok(mounted({ status: "answered" }, { error: "The takes are gone." }).textContent!.includes(SPEAKING_CARD_TEXT.noComparison));
  assert.ok(mounted({ status: "skipped" }, { result: gradeSpeaking(es, { status: "skipped" }, []) }).textContent!.includes(SPEAKING_CARD_TEXT.skippedText));
});

test("the practice editor shows a skipped answer or a grading error the backend holds, and reports nothing more once answered", async () => {
  const skipped = world({ answered: () => ({ result: gradeSpeaking(es, { status: "skipped" }, []) }) });
  skipped.mount();
  await flush();
  assert.ok(skipped.text().includes(SPEAKING_CARD_TEXT.skippedText));
  assert.equal(skipped.button(SPEAKING_CARD_TEXT.record) === undefined, true);

  const failed = world({ answered: () => ({ error: "The takes are gone." }) });
  const handle = failed.mount();
  await flush();
  assert.ok(failed.text().includes(SPEAKING_CARD_TEXT.noComparison));
  assert.deepEqual(failed.states.at(-1), { status: "empty" });
  const reported = failed.states.length;
  const asked = failed.calls.length;
  handle.update({ submission: { status: "ready", value: { status: "skipped" } }, active: false });
  handle.update({ submission: { status: "ready", value: { status: "skipped" } }, active: true });
  await flush();
  assert.equal(failed.states.length, reported, "no change is reported after the answered card");
  assert.equal(failed.calls.length, asked, "the backend is not asked again");
});

test("before Submit sends a practice take 1, the card re-reads its takes; gone after a restart, it shows that and the send is cancelled", async () => {
  const w = world();
  w.deps.cards = new Map();
  w.mount();
  await flush();
  w.button(SPEAKING_CARD_TEXT.record)!.click(); await flush();
  w.button(SPEAKING_CARD_TEXT.stopRecording)!.click(); await flush();
  w.button(SPEAKING_CARD_TEXT.compare)!.click(); await flush();
  assert.deepEqual(w.states.at(-1), { status: "ready", value: { status: "answered" } });
  const check = speakingSubmitCheck(() => "language-learning", w.deps.cards);
  const input = { type: "plugin-problem-submission", submission: { status: "answered" }, submissionImages: [], thinking: { text: "", images: [] } };
  const context = { type: "plugin-problem-submission", sessionId: "c1", sessionKind: "practice", channels: ["submission", "thinking"],
    problem: { problemId: "p1", pluginId: "language-learning", typeId: "speaking_practice" }, messages: [], signal: new AbortController().signal, onAccepted() {} };
  assert.equal(await check.intercept(input as never, context as never), null);
  assert.deepEqual(w.calls.at(-1), { operation: "speaking-takes", input: { chatId: "c1", problemId: "p1" } });
  assert.ok(w.text().includes(SPEAKING_CARD_TEXT.takesLost));
  assert.deepEqual(w.states.at(-1), { status: "empty" });
});
