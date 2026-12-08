import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { SpeechError } from "../../src/speech/engine/limits.ts";
import type { SpeechToTextProvider, Transcript, TranscriptionRequest } from "../../src/speech/engine/transcriber.ts";
import type { TakeView } from "../../src/speech/speaking-takes.ts";
import { SECOND_SPEAKING, SPEAKING_LESSON_ONLY, SPEAKING_UNAVAILABLE, TAKE_ONE_IS_ANSWER, TAKES_LOST, speakingInstructions } from "../../src/speech/speaking-contract.ts";
import { harness, ID, KEY } from "../harness.ts";
import { speakingQuestionSchema } from "../../src/speech/speaking-contract.ts";
import { TARGET_SCHEMA } from "../../src/repository/questions/declare.ts";
import { notSavedNewRefusal } from "../../src/repository/words/word-identity.ts";
import { spokenTargets, spokenWritten } from "../../src/repository/questions/spoken-evidence.ts";

const WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);
const payload = { task: "read_aloud", target: [{ form: "café" }], language: "es-MX", sentence: "Quiero un café, por favor.", alsoAccepted: [{ sentence: "Un café, por favor." }] };
const messages = [
  { id: "a1", role: "assistant", stopReason: "toolUse", timestamp: 1, content: [{ type: "text", text: "Di esto." }, { type: "toolCall", id: "c1", name: "speaking_question", arguments: {} }, { type: "toolCall", id: "c2", name: "typed_question", arguments: {} }],
    lhQuestions: {
      "1": { questionId: "q1", pluginId: ID, typeId: "speaking", label: "Speaking question", variant: "teach", input: { question: "Read it aloud.", type: "check", nodeId: "n1", payload } },
      "2": { questionId: "q-typed", pluginId: ID, typeId: "typed", label: "Typed task", variant: "teach", input: { question: "?", type: "check", nodeId: "n1", payload: { kind: "recall", target: [{ form: "café" }], correctAnswer: "x", explanation: "." } } },
    } },
];

/** A lesson whose last posed question is a speaking question, and a practice chat. */
const SESSIONS = {
  l2: { kind: `${ID}:es-lesson`, messages: [{ ...messages[0], content: messages[0]!.content.slice(0, 2), lhQuestions: { "1": messages[0]!.lhQuestions["1"] } }] },
  p1: { kind: `${ID}:es-practice`, messages: [] },
};

type TakeResult = { take?: TakeView; empty?: true; takesLeft: number };

/** Lets pending calls run until `done` holds. */
async function until(done: () => boolean) {
  for (let turn = 0; turn < 1000 && !done(); turn++) await new Promise(resolve => setImmediate(resolve));
  assert.ok(done(), "the condition never held");
}

function setup(t: TestContext, options: { transcribe?: (request: TranscriptionRequest) => Promise<Transcript> } = {}) {
  const requests: TranscriptionRequest[] = [];
  const replies: (Transcript | Error)[] = [];
  const transcriber: SpeechToTextProvider = {
    id: "elevenlabs", label: "ElevenLabs",
    transcribe: async request => {
      requests.push(request);
      if (options.transcribe) return options.transcribe(request);
      const reply = replies.shift() ?? { text: "Quiero un café, por favor.", words: [{ text: "Quiero", start: 0.1, end: 0.5 }], durationSeconds: 2 };
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
  const sessions: Record<string, { kind: string; messages: unknown[] }> = { l1: { kind: `${ID}:es-lesson`, messages }, ...SESSIONS };
  const h = harness(t, undefined, { languages: ["es"], sessions, transcribers: [transcriber] });
  const take = (overrides: Record<string, unknown> = {}, audio: Record<string, unknown> = {}) =>
    h.call<TakeResult>("speaking-transcribe", { chatId: "l1", questionId: "q1", expected: 0, take: { mimeType: "audio/webm;codecs=opus", audioBase64: WEBM.toString("base64"), seconds: 2.04, ...audio }, ...overrides });
  const ready = async (switchOn = true) => {
    await h.call("save-key", { apiKey: KEY });
    await h.call("list-models");
    await h.call("save-speech-settings", { voiceId: "voice-1", speakingQuestions: switchOn });
  };
  return { h, take, ready, requests, replies, sessions };
}

const OFF = { message: "Speaking questions are off or Text-to-speech isn't set up. Open Text-to-speech settings." };
const NOT_FOUND = { message: "This question can't be found. Reload the page and try again." };
const BAD_AUDIO = { message: "This take can't be used. Record it again." };

test("transcribing a take is refused while speaking is off or speech isn't set up", async t => {
  const s = setup(t);
  await assert.rejects(s.take(), OFF);
  await s.h.call("save-speech-settings", { speakingQuestions: true });
  await assert.rejects(s.take(), OFF, "Listening is not ready");
  await s.ready(false);
  await assert.rejects(s.take(), OFF, "switched off");
  assert.equal(s.requests.length, 0);
});

test("a take needs a posed speaking question in the chat", async t => {
  const s = setup(t);
  await s.ready();
  await assert.rejects(s.take({ questionId: "unknown" }), NOT_FOUND);
  await assert.rejects(s.take({ questionId: "q-typed" }), NOT_FOUND, "another type of question");
  await assert.rejects(s.take({ chatId: "nowhere" }), NOT_FOUND);
  assert.equal(s.requests.length, 0);
});

/** The saved result of the posed speaking question q1: the learner's answer, or the host's cancellation. */
const OCCURRENCE = { messageId: "a1", contentIndex: 1, toolCallId: "c1", toolName: "speaking_question" };
const answeredResult = { id: "r1", role: "toolResult", toolCallId: "c1", toolName: "speaking_question", isError: false, timestamp: 2, content: [{ type: "text", text: "{}" }],
  details: { questionId: "q1", answer: { status: "answered" } }, lhQuestionOccurrence: OCCURRENCE };
const dismissedResult = { id: "r1", role: "toolResult", toolCallId: "c1", toolName: "speaking_question", isError: false, timestamp: 2, content: [{ type: "text", text: "Dismissed." }],
  details: { kind: "plugin-question-cancelled", questionId: "q1", occurrence: OCCURRENCE, reason: "dismissed" } };

test("a take for a question that already has its result is refused before the transcriber runs", async t => {
  for (const result of [answeredResult, dismissedResult]) {
    const sessions = { l1: { kind: `${ID}:es-lesson`, messages: [...messages, result] } };
    const requests: TranscriptionRequest[] = [];
    const transcriber: SpeechToTextProvider = { id: "elevenlabs", label: "ElevenLabs", transcribe: async request => { requests.push(request); return { text: "Quiero un café.", words: [] }; } };
    const h = harness(t, undefined, { languages: ["es"], sessions, transcribers: [transcriber] });
    await h.call("save-key", { apiKey: KEY });
    await h.call("list-models");
    await h.call("save-speech-settings", { voiceId: "voice-1", speakingQuestions: true });
    await assert.rejects(h.call("speaking-transcribe", { chatId: "l1", questionId: "q1", expected: 0, take: { mimeType: "audio/webm", audioBase64: WEBM.toString("base64"), seconds: 2 } }), NOT_FOUND);
    assert.equal(requests.length, 0);
  }
});

test("a card's takes are deleted once its question is dismissed, and kept while it is still open", async t => {
  const s = setup(t);
  await s.ready();
  await s.take();
  s.h.fire({ type: "turn-settled", chatId: "l1" });
  s.h.fire({ type: "record-changed", chatId: "l1" });
  s.h.fire({ type: "chats-changed" });
  assert.equal((await s.h.call<{ takes: unknown[] }>("speaking-takes", { chatId: "l1", questionId: "q1" })).takes.length, 1, "an open question keeps its takes");
  s.sessions.l1 = { ...s.sessions.l1!, messages: [...messages, dismissedResult] };
  s.h.fire({ type: "record-changed", chatId: "l1" });
  assert.deepEqual(await s.h.call("speaking-takes", { chatId: "l1", questionId: "q1" }), { takes: [], takesLeft: 5 });
});

test("a card's takes are deleted when a turn settles with its question cancelled", async t => {
  const s = setup(t);
  await s.ready();
  await s.take();
  s.sessions.l1 = { ...s.sessions.l1!, messages: [...messages, { ...dismissedResult, details: { ...dismissedResult.details, reason: "incompatible" } }] };
  s.h.fire({ type: "turn-settled", chatId: "l1" });
  assert.deepEqual(await s.h.call("speaking-takes", { chatId: "l1", questionId: "q1" }), { takes: [], takesLeft: 5 });
});

test("a card's takes are deleted when its chat is deleted, and other chats' cards are kept", async t => {
  const s = setup(t);
  await s.ready();
  await s.take();
  s.sessions.l4 = { kind: `${ID}:es-lesson`, messages: [{ ...messages[0], id: "a4", lhQuestions: { "1": { ...messages[0]!.lhQuestions["1"], questionId: "q4" } } }] };
  await s.take({ chatId: "l4", questionId: "q4" });
  delete s.sessions.l1;
  s.h.fire({ type: "chats-changed" });
  assert.deepEqual(await s.h.call("speaking-takes", { chatId: "l1", questionId: "q1" }), { takes: [], takesLeft: 5 });
  assert.equal((await s.h.call<{ takes: unknown[] }>("speaking-takes", { chatId: "l4", questionId: "q4" })).takes.length, 1);
});

test("a take is written down with the saved key and the base language, compared, and kept", async t => {
  const s = setup(t);
  await s.ready();
  const first = await s.take();
  assert.equal(s.requests.length, 1);
  assert.equal(s.requests[0]!.apiKey, KEY);
  assert.equal(s.requests[0]!.language, "es");
  assert.equal(s.requests[0]!.mimeType, "audio/webm;codecs=opus");
  assert.deepEqual([...s.requests[0]!.audio], [...WEBM]);
  assert.equal(first.takesLeft, 4);
  assert.equal(first.take!.index, 1);
  assert.equal(first.take!.seconds, 2);
  assert.equal(first.take!.heard, "Quiero un café, por favor.");
  assert.deepEqual(first.take!.words, [{ text: "Quiero", start: 0.1, end: 0.5 }]);
  assert.equal(first.take!.comparison.closest, "sentence");
  assert.deepEqual(first.take!.comparison.targets, [{ word: "café", result: "heard", form: "café" }]);
  assert.equal(first.take!.comparison.summary, "all_heard");
  s.replies.push({ text: "Un té, por favor.", words: [] });
  const second = await s.take({ expected: 1 });
  assert.equal(second.take!.index, 2);
  assert.equal(second.take!.comparison.closest, "alsoAccepted[0]");
  assert.deepEqual(second.take!.comparison.targets, [{ word: "café", result: "not_heard", form: "café" }]);
  const listed = await s.h.call<{ takes: TakeView[]; takesLeft: number }>("speaking-takes", { chatId: "l1", questionId: "q1" });
  assert.deepEqual(listed, { takes: [first.take, second.take], takesLeft: 3 });
  assert.equal(JSON.stringify(listed).includes("audio"), false, "no audio in the list");
  assert.deepEqual(await s.h.call("speaking-take-audio", { chatId: "l1", questionId: "q1", index: 2 }), { mimeType: "audio/webm;codecs=opus", audioBase64: WEBM.toString("base64") });
  await assert.rejects(s.h.call("speaking-take-audio", { chatId: "l1", questionId: "q1", index: 3 }), { message: "This take is no longer available." });
  assert.deepEqual(await s.h.call("speaking-takes", { chatId: "l1", questionId: "other" }), { takes: [], takesLeft: 5 });
});

test("a take count the backend does not hold means the takes were lost", async t => {
  const s = setup(t);
  await s.ready();
  await assert.rejects(s.take({ expected: 1 }), { message: "Your takes were lost when the app restarted. Record again." });
  assert.equal(s.requests.length, 0);
});

test("a card showing fewer takes than the backend holds adds the next take after them; the backend's takes are kept", async t => {
  const s = setup(t);
  await s.ready();
  const first = await s.take();
  const next = await s.take({ expected: 0 });
  assert.equal(next.take!.index, 2);
  assert.equal(next.takesLeft, 3);
  assert.deepEqual((await s.h.call<{ takes: TakeView[] }>("speaking-takes", { chatId: "l1", questionId: "q1" })).takes.map(take => take.index), [1, 2]);
  assert.deepEqual((await s.h.call<{ takes: TakeView[] }>("speaking-takes", { chatId: "l1", questionId: "q1" })).takes[0], first.take);
});

test("a malformed take is refused before the card is touched", async t => {
  const s = setup(t);
  await s.ready();
  await s.take();
  await assert.rejects(s.take({ expected: 5 }, { mimeType: "audio/mpeg" }), BAD_AUDIO, "the audio is checked before the count");
  await assert.rejects(s.take({ expected: 5 }, { seconds: 30 }), { message: "That take is longer than 20 seconds. Record a shorter one." });
  await assert.rejects(s.take({ expected: 5, take: null }), BAD_AUDIO);
  assert.equal((await s.h.call<{ takes: unknown[] }>("speaking-takes", { chatId: "l1", questionId: "q1" })).takes.length, 1);
  // Eight other cards with a take each, then a malformed take for a ninth: no card is made, so none is dropped.
  const ids = Array.from({ length: 9 }, (_, i) => `m${i}`);
  s.sessions.many = { kind: `${ID}:es-lesson`, messages: [{ id: "am", role: "assistant", stopReason: "toolUse", timestamp: 1,
    content: ids.map((_, i) => ({ type: "toolCall", id: `cm${i}`, name: "speaking_question", arguments: {} })),
    lhQuestions: Object.fromEntries(ids.map((questionId, i) => [String(i), { ...messages[0]!.lhQuestions["1"], questionId }])) }] };
  for (const questionId of ids.slice(0, 7)) await s.take({ chatId: "many", questionId });
  await assert.rejects(s.take({ chatId: "many", questionId: "m8" }, { audioBase64: "" }), BAD_AUDIO);
  assert.equal((await s.h.call<{ takes: unknown[] }>("speaking-takes", { chatId: "l1", questionId: "q1" })).takes.length, 1, "the oldest card is still held");
});

test("a transcript with nothing to read spends a call and keeps no take; the sixth call is refused", async t => {
  const s = setup(t);
  await s.ready();
  s.replies.push({ text: " … ", words: [] });
  assert.deepEqual(await s.take(), { empty: true, takesLeft: 4 });
  assert.deepEqual((await s.h.call<{ takes: unknown[] }>("speaking-takes", { chatId: "l1", questionId: "q1" })).takes, []);
  for (let expected = 0; expected < 4; expected++) await s.take({ expected });
  await assert.rejects(s.take({ expected: 4 }), { message: "This card has no takes left. Submit answer sends Take 1." });
  assert.equal(s.requests.length, 5);
});

test("a take count that is not a whole number of at least 0 means the takes were lost", async t => {
  const s = setup(t);
  await s.ready();
  for (const expected of [1.5, -1, "0", undefined]) await assert.rejects(s.take({ expected }), { message: TAKES_LOST }, String(expected));
  assert.equal(s.requests.length, 0);
});

test("a take's length must be a finite number of seconds, at least 0", async t => {
  const s = setup(t);
  await s.ready();
  for (const seconds of [-1, Number.NaN, Number.POSITIVE_INFINITY, "2", undefined]) await assert.rejects(s.take({}, { seconds }), BAD_AUDIO, String(seconds));
  assert.equal(s.requests.length, 0);
});

test("a base64 text longer than the largest take could need is refused before it is decoded", async t => {
  const s = setup(t);
  await s.ready();
  const longest = Math.ceil((1024 * 1024) / 3) * 4;
  await assert.rejects(s.take({}, { audioBase64: WEBM.toString("base64") + "A".repeat(longest) }), BAD_AUDIO);
  assert.equal(s.requests.length, 0);
});

test("bad audio is refused before the transcriber runs", async t => {
  const s = setup(t);
  await s.ready();
  await assert.rejects(s.take({}, { mimeType: "audio/mpeg" }), BAD_AUDIO);
  await assert.rejects(s.take({}, { audioBase64: Buffer.from("OggS1234").toString("base64") }), BAD_AUDIO, "bytes of another type");
  const big = Buffer.alloc(1024 * 1024 + 1); WEBM.copy(big);
  await assert.rejects(s.take({}, { audioBase64: big.toString("base64") }), BAD_AUDIO);
  await assert.rejects(s.take({}, { seconds: 21 }), { message: "That take is longer than 20 seconds. Record a shorter one." });
  assert.equal(s.requests.length, 0);
  assert.equal((await s.take({}, { seconds: 20.5 })).takesLeft, 4, "the stop at 20 s may run a little over");
});

test("a reply longer than 20.5 seconds is refused and, billed, counts as one of the five calls", async t => {
  const s = setup(t);
  await s.ready();
  s.replies.push({ text: "Quiero un café.", words: [], durationSeconds: 25 });
  await assert.rejects(s.take(), { message: "That take is longer than 20 seconds. Record a shorter one." });
  assert.deepEqual(await s.h.call("speaking-takes", { chatId: "l1", questionId: "q1" }), { takes: [], takesLeft: 4 });
  assert.equal((await s.take()).takesLeft, 3);
});

test("transcriber errors reach the card as their readable message, others as a generic one, and spend nothing", async t => {
  const s = setup(t);
  await s.ready();
  s.replies.push(new SpeechError("quota_exceeded", "Your ElevenLabs credits are used up. Add credits or wait for your quota to reset, then try again."));
  await assert.rejects(s.take(), { message: "Your ElevenLabs credits are used up. Add credits or wait for your quota to reset, then try again." });
  s.replies.push(new Error("PRIVATE detail"));
  await assert.rejects(s.take(), { message: "Speaking is unavailable. Try again." });
  assert.equal((await s.take()).takesLeft, 4, "failed calls spent nothing and released the card");
});

test("one take per card is written down at a time", async t => {
  let finish: (() => void) | undefined;
  const s = setup(t, { transcribe: () => new Promise(resolve => { finish = () => resolve({ text: "Quiero un café.", words: [] }); }) });
  await s.ready();
  const pending = s.take();
  await until(() => finish !== undefined);
  await assert.rejects(s.take(), { message: "Your last take is still being written down. Wait a moment." });
  finish!();
  assert.equal((await pending).takesLeft, 4);
});

test("a take written down after its card was deleted is not kept, and the card is told", async t => {
  const finishers: (() => void)[] = [];
  const s = setup(t, { transcribe: () => new Promise(resolve => { finishers.push(() => resolve({ text: "Quiero un café.", words: [] })); }) });
  await s.ready();
  const graded = s.take();
  await until(() => finishers.length === 1);
  await hooks(s)!.gradeAnswer(reply({ status: "skipped" }));
  finishers.shift()!();
  await assert.rejects(graded, NOT_FOUND);
  assert.deepEqual(await s.h.call("speaking-takes", { chatId: "l1", questionId: "q1" }), { takes: [], takesLeft: 5 });
  const switched = s.take();
  await until(() => finishers.length === 1);
  await s.h.call("save-speech-settings", { speakingQuestions: false });
  await s.h.call("save-speech-settings", { speakingQuestions: true });
  const fresh = s.take();
  await until(() => finishers.length === 2);
  finishers.shift()!();
  await assert.rejects(switched, NOT_FOUND, "the old call does not land on the new card");
  finishers.shift()!();
  assert.equal((await fresh).takesLeft, 4, "the new card's own take");
  assert.equal((await s.h.call<{ takes: unknown[] }>("speaking-takes", { chatId: "l1", questionId: "q1" })).takes.length, 1);
});

/** A lesson chat with `count` posed speaking questions, m0 to m(count - 1). */
const manyQuestions = (count: number) => {
  const ids = Array.from({ length: count }, (_, i) => `m${i}`);
  return { kind: `${ID}:es-lesson`, messages: [{ id: "am", role: "assistant", stopReason: "toolUse", timestamp: 1,
    content: ids.map((_, i) => ({ type: "toolCall", id: `cm${i}`, name: "speaking_question", arguments: {} })),
    lhQuestions: Object.fromEntries(ids.map((questionId, i) => [String(i), { ...messages[0]!.lhQuestions["1"], questionId }])) }] };
};

test("at most two takes are written down at once across cards; the next waits its turn", async t => {
  const finishers: (() => void)[] = [];
  const s = setup(t, { transcribe: () => new Promise(resolve => { finishers.push(() => resolve({ text: "Quiero un café.", words: [] })); }) });
  await s.ready();
  s.sessions.many = manyQuestions(3);
  const calls = ["m0", "m1", "m2"].map(questionId => s.take({ chatId: "many", questionId }));
  await until(() => s.requests.length === 2);
  assert.equal(s.requests.length, 2, "the third waits");
  finishers.shift()!();
  await until(() => s.requests.length === 3);
  assert.equal(s.requests.length, 3, "and starts once one ends");
  finishers.splice(0).forEach(finish => finish());
  assert.deepEqual((await Promise.all(calls)).map(result => result.takesLeft), [4, 4, 4]);
});

test("disabling the plugin clears the takes and cancels a take being written down", async t => {
  let seen: AbortSignal | undefined;
  const s = setup(t, { transcribe: request => { seen = request.lifetime; return new Promise((_, reject) => request.lifetime!.addEventListener("abort", () => reject(request.lifetime!.reason), { once: true })); } });
  await s.ready();
  const held = setup(t);
  await held.ready();
  await held.take();
  assert.deepEqual(hooks(held)!.validateAnswer(reply({ status: "answered" })), []);
  held.h.disable();
  await assert.rejects(held.h.call("speaking-takes", { chatId: "l1", questionId: "q1" }), { message: "Text-to-speech is disabled." }, "the handlers stop answering");
  assert.deepEqual(hooks(held)!.validateAnswer(reply({ status: "answered" })), [TAKES_LOST], "the takes are gone");
  const running = s.take();
  await until(() => seen !== undefined);
  s.h.disable();
  await assert.rejects(running, { message: "Text-to-speech is disabled." });
  assert.equal(seen?.aborted, true, "the transcriber's call was cancelled");
});

test("disabling the plugin ends the takes waiting their turn as well as the running ones", async t => {
  // Like the real transcriber, the fake ends at once when the plugin has already ended.
  const s = setup(t, { transcribe: request => new Promise((_, reject) => {
    const lifetime = request.lifetime!;
    if (lifetime.aborted) reject(lifetime.reason);
    else lifetime.addEventListener("abort", () => reject(lifetime.reason), { once: true });
  }) });
  await s.ready();
  s.sessions.many = manyQuestions(3);
  const calls = ["m0", "m1", "m2"].map(questionId => s.take({ chatId: "many", questionId }));
  await until(() => s.requests.length === 2);
  s.h.disable();
  for (const call of calls) await assert.rejects(call, { message: "Text-to-speech is disabled." });
});

test("a card's takes and their audio answer only the chat the card belongs to", async t => {
  const s = setup(t);
  await s.ready();
  await s.take();
  assert.equal((await s.h.call<{ takes: unknown[] }>("speaking-takes", { chatId: "l1", questionId: "q1" })).takes.length, 1, "its own chat");
  assert.equal((await s.h.call<{ mimeType: string }>("speaking-take-audio", { chatId: "l1", questionId: "q1", index: 1 })).mimeType, "audio/webm;codecs=opus");
  const unknown = await s.h.call("speaking-takes", { chatId: "l1", questionId: "unknown" });
  for (const chatId of ["l2", undefined]) {
    assert.deepEqual(await s.h.call("speaking-takes", { chatId, questionId: "q1" }), unknown, "another chat gets the answer for an unknown card");
    await assert.rejects(s.h.call("speaking-take-audio", { chatId, questionId: "q1", index: 1 }), { message: "This take is no longer available." });
  }
  // l2 holds a posed speaking question with the same id: the card is not handed to it.
  await assert.rejects(s.take({ chatId: "l2", expected: 1 }), NOT_FOUND);
  assert.equal(s.requests.length, 1);
  assert.equal((await s.h.call<{ takes: unknown[] }>("speaking-takes", { chatId: "l1", questionId: "q1" })).takes.length, 1);
});

type Hooks = {
  validateQuestion(context: unknown): string[] | undefined;
  validateAnswer(context: unknown): string[] | undefined;
  gradeAnswer(context: unknown): unknown;
};
const hooks = (s: ReturnType<typeof setup>) => s.h.questionTypes.get("speaking") as unknown as Hooks | undefined;
const pose = (chatId: string, payloadOverrides: Record<string, unknown> = {}) =>
  ({ chatId, variant: "teach", contractVersion: 1, input: { question: "Read it aloud.", type: "check", nodeId: "n1", payload: { ...payload, ...payloadOverrides } } });
const reply = (answer: unknown, questionId = "q1") => ({ ...pose("l1"), questionId, answer, signal: new AbortController().signal });
const isSpeakingNote = (note: string) => note.startsWith("Speaking questions (speaking_question");

test("while the switch is off there is no speaking question, tool or note", async t => {
  const s = setup(t);
  await s.ready(false);
  assert.equal(hooks(s), undefined);
  const lesson = s.h.turn(`${ID}:es-lesson`, "teacher");
  assert.equal(lesson.questionTools.includes("speaking_question"), false);
  assert.equal(lesson.notes.some(isSpeakingNote), false);
});

test("on and ready, only the lesson teacher of a listed language gets the tool and its note", async t => {
  const s = setup(t);
  await s.ready();
  const lesson = s.h.turn(`${ID}:es-lesson`, "teacher");
  assert.ok(lesson.questionTools.includes("speaking_question"));
  const status = await s.h.call<{ model: { id: string; label: string; maxTextLength: number; languages: string[] } }>("get-status");
  assert.deepEqual(lesson.notes.filter(isSpeakingNote), [speakingInstructions(status.model)]);
  assert.equal(s.h.turn(`${ID}:es-lesson`, "prober").questionTools.includes("speaking_question"), false, "never the prober");
  assert.equal(s.h.turn(`${ID}:es-lesson`, "prober").notes.some(isSpeakingNote), false);
  assert.equal(s.h.turn(`${ID}:es-practice`, "teacher").questionTools.includes("speaking_question"), false, "never practice");
  assert.equal(s.h.turn(`${ID}:es-practice`, "practice").notes.some(isSpeakingNote), false);
  assert.equal(s.h.turn("teach", "teacher").questionTools.includes("speaking_question"), false, "never native teach");
  assert.equal(s.h.turn("teach", "teacher").notes.some(isSpeakingNote), false);
  assert.equal(s.h.turn(`${ID}:de-lesson`, "teacher").questionTools.includes("speaking_question"), false, "never an unlisted language");
});

test("on but not ready, the tool is offered, poses are refused and there is no note", async t => {
  const s = setup(t);
  await s.h.call("save-speech-settings", { speakingQuestions: true });
  const lesson = s.h.turn(`${ID}:es-lesson`, "teacher");
  assert.ok(lesson.questionTools.includes("speaking_question"));
  assert.equal(lesson.notes.some(isSpeakingNote), false);
  assert.deepEqual(hooks(s)!.validateQuestion(pose("l1")), [SPEAKING_UNAVAILABLE]);
});

test("a pose is refused outside a lesson, right after another speaking question, and for its payload or target problems", async t => {
  const s = setup(t);
  await s.ready();
  const validate = (context: unknown) => hooks(s)!.validateQuestion(context);
  assert.deepEqual(validate(pose("l1")), []);
  assert.deepEqual(validate(pose("p1")), [SPEAKING_LESSON_ONLY]);
  assert.deepEqual(validate(pose("nowhere")), [SPEAKING_LESSON_ONLY]);
  assert.deepEqual(validate(pose("l2")), [SECOND_SPEAKING]);
  assert.deepEqual(validate(pose("l1", { task: "translate" })), ["A translate task needs payload.meaning: what the learner says, in the language you explain in."]);
  assert.deepEqual(validate(pose("l1", { language: "de" })), ['payload.language "de" is not spoken by Flash v2.5. Supported codes: es.']);
  const target = validate(pose("l1", { target: [{ id: 999 }] }))!;
  assert.equal(target.length, 1);
  assert.match(target[0]!, /^id 999 is not a saved item in this language\./);
});

test("a lesson pose's target takes the lesson declare schema and checks: a form with its meaning, and \"new\" only on saved letters", async t => {
  const s = setup(t);
  await s.ready();
  assert.deepEqual(Object.keys(speakingQuestionSchema.properties.target.items.properties), Object.keys(TARGET_SCHEMA.items.properties));
  const validate = (target: unknown) => hooks(s)!.validateQuestion(pose("l1", { target }));
  assert.deepEqual(validate([{ form: "café", meaning: "coffee" }]), []);
  assert.deepEqual(validate([{ form: "café", meaning: "coffee", new: true }]), [notSavedNewRefusal(1, "café")]);
});

test("a pose whose accepted sentence lacks the target is refused until it names the form or marks the sentence", async t => {
  const s = setup(t);
  await s.ready();
  const validate = (overrides: Record<string, unknown>) => hooks(s)!.validateQuestion(pose("l1", overrides));
  assert.deepEqual(validate({ alsoAccepted: [{ sentence: "Un té, por favor." }] }),
    ["café is not in payload.alsoAccepted[0].sentence. If it stands there in another form, name that form in payload.alsoAccepted[0].appears_as. If that sentence does not hold the word, put null there."]);
  assert.deepEqual(validate({ alsoAccepted: [{ sentence: "Un té, por favor.", appears_as: [null] }] }), []);
  assert.deepEqual(validate({ appears_as: ["cafés"] }), ['café appears as "cafés", but "cafés" is not in payload.sentence. Name the form exactly as it stands there, or put null if that sentence does not hold the word.']);
  assert.deepEqual(validate({ appears_as: ["café", "x"] }), ["payload.appears_as must have one entry per payload.target entry, in the same order (1)."]);
});

test("a take close to an accepted sentence marked as not holding the target says it was not used, and the tutor sees that", async t => {
  const s = setup(t);
  const marked = { ...payload, alsoAccepted: [{ sentence: "Un té, por favor.", appears_as: [null] }] };
  const first = messages[0]!;
  s.sessions.l1 = { ...s.sessions.l1!, messages: [{ ...first, lhQuestions: { ...first.lhQuestions, "1": { ...first.lhQuestions["1"], input: { ...first.lhQuestions["1"].input, payload: marked } } } }] };
  await s.ready();
  s.replies.push({ text: "Un té, por favor.", words: [] }, { text: "Hace buen tiempo hoy en la playa.", words: [] });
  const one = await s.take();
  assert.equal(one.take!.comparison.closest, "alsoAccepted[0]");
  assert.deepEqual(one.take!.comparison.targets, [{ word: "café", result: "not_used" }]);
  assert.equal(one.take!.comparison.summary, "not_used");
  const two = await s.take({ expected: 1 });
  assert.deepEqual(two.take!.comparison.targets, [{ word: "café", result: "not_checked" }]);
  const graded = await hooks(s)!.gradeAnswer(reply({ status: "answered" })) as { take1: { targets: unknown[] }; laterTakes: string[] };
  assert.deepEqual(graded.take1.targets, [{ word: "café", result: "not used in this accepted sentence" }]);
  assert.deepEqual(graded.laterTakes, ["Take 2: target words not checked; no accepted sentence is close."]);
});

test("a take of the named form is heard: the form named for the closest sentence is looked for", async t => {
  const s = setup(t);
  const named = { ...payload, target: [{ form: "querer" }], appears_as: ["Quiero"], alsoAccepted: [{ sentence: "Quisiera un café.", appears_as: ["Quisiera"] }] };
  const first = messages[0]!;
  s.sessions.l1 = { ...s.sessions.l1!, messages: [{ ...first, lhQuestions: { ...first.lhQuestions, "1": { ...first.lhQuestions["1"], input: { ...first.lhQuestions["1"].input, payload: named } } } }] };
  await s.ready();
  s.replies.push({ text: "Quiero un café, por favor.", words: [] }, { text: "Quisiera un café.", words: [] }, { text: "Quería un café.", words: [] });
  assert.deepEqual((await s.take()).take!.comparison.targets, [{ word: "querer", result: "heard", form: "Quiero" }]);
  assert.deepEqual((await s.take({ expected: 1 })).take!.comparison.targets, [{ word: "querer", result: "heard", form: "Quisiera" }]);
  assert.deepEqual((await s.take({ expected: 2 })).take!.comparison.targets, [{ word: "querer", result: "not_heard", form: "Quisiera" }]);
  const graded = await hooks(s)!.gradeAnswer(reply({ status: "answered" })) as { take1: { targets: unknown[] } };
  assert.deepEqual(graded.take1.targets, [{ word: "querer", result: "heard", lookedFor: "Quiero" }]);
});

test("a target that no longer resolves leaves every target not checked, on the card, for the tutor and in what is saved", async t => {
  const s = setup(t);
  // The second entry names a word that is gone (deleted since the pose).
  const dropped = { ...payload, target: [{ form: "café" }, { id: 999 }] };
  const first = messages[0]!;
  s.sessions.l1 = { ...s.sessions.l1!, messages: [{ ...first, lhQuestions: { ...first.lhQuestions, "1": { ...first.lhQuestions["1"], input: { ...first.lhQuestions["1"].input, payload: dropped } } } }] };
  await s.ready();
  s.replies.push({ text: "Quiero un té, por favor.", words: [] });
  const { take } = await s.take();
  assert.deepEqual(take!.comparison.targets, [{ word: "café", result: "not_checked" }]);
  assert.equal(take!.comparison.summary, "differs");
  const graded = await hooks(s)!.gradeAnswer(reply({ status: "answered" })) as { take1: { targets: unknown[] } };
  assert.deepEqual(graded.take1.targets, [{ word: "café", result: "not checked: the learner used other words" }]);
  const spoken = spokenTargets(dropped.target, graded)!;
  assert.deepEqual(spoken.map(target => target.result), ["not checked", "not checked"]);
  assert.deepEqual(spokenWritten(spoken, "Quiero un té, por favor."), [], "nothing is saved");
});

test("an answer needs take 1 when answered and no takes when skipped or not known", async t => {
  const s = setup(t);
  await s.ready();
  const validate = (answer: unknown) => hooks(s)!.validateAnswer(reply(answer));
  assert.deepEqual(validate({ status: "answered" }), [TAKES_LOST]);
  assert.deepEqual(validate({ status: "skipped" }), []);
  assert.deepEqual(validate({ status: "dont_know" }), []);
  await s.take();
  assert.deepEqual(validate({ status: "answered" }), []);
  assert.deepEqual(validate({ status: "skipped" }), [TAKE_ONE_IS_ANSWER]);
  assert.deepEqual(validate({ status: "dont_know" }), [TAKE_ONE_IS_ANSWER]);
});

test("grading returns the result from the takes and deletes them", async t => {
  const s = setup(t);
  await s.ready();
  await s.take();
  s.replies.push({ text: "Un té, por favor.", words: [] });
  await s.take({ expected: 1 });
  const graded = await hooks(s)!.gradeAnswer(reply({ status: "answered" })) as Record<string, unknown>;
  assert.equal(graded.outcome, "answered");
  assert.equal(graded.takeCount, 2);
  assert.deepEqual(graded.take1, { heard: "Quiero un café, por favor.", seconds: 2, targets: [{ word: "café", result: "heard", lookedFor: "café" }], closest: "sentence", differences: [] });
  assert.deepEqual(graded.laterTakes, ["Take 2: café not heard; 1 difference from the closest sentence."]);
  assert.deepEqual(await s.h.call("speaking-takes", { chatId: "l1", questionId: "q1" }), { takes: [], takesLeft: 5 });
});

test("grading a skipped card or one whose takes are gone still deletes the card", async t => {
  const s = setup(t);
  await s.ready();
  assert.deepEqual(await hooks(s)!.gradeAnswer(reply({ status: "skipped" })), { modality: "speaking", task: "read_aloud", outcome: "skipped", assessment: "unassessed" });
  await s.take();
  assert.throws(() => hooks(s)!.gradeAnswer(reply({ status: "answered" }, "q-other")), { message: TAKES_LOST });
  assert.equal((await s.h.call<{ takes: unknown[] }>("speaking-takes", { chatId: "l1", questionId: "q1" })).takes.length, 1, "another card keeps its takes");
});

test("turning the switch off keeps the takes when the settings can't be saved", async t => {
  const s = setup(t);
  await s.ready();
  await s.take();
  // A folder where the settings file goes makes the save fail.
  const settingsFile = path.join(s.h.directory, "settings.json");
  fs.rmSync(settingsFile, { force: true });
  fs.mkdirSync(path.join(settingsFile, "blocked"), { recursive: true });
  await assert.rejects(s.h.call("save-speech-settings", { speakingQuestions: false }));
  assert.equal((await s.h.call<{ takes: unknown[] }>("speaking-takes", { chatId: "l1", questionId: "q1" })).takes.length, 1);
});

test("turning the switch off drops the question type and clears the takes", async t => {
  const s = setup(t);
  await s.ready();
  await s.take();
  assert.ok(hooks(s));
  await s.h.call("save-speech-settings", { speakingQuestions: false });
  assert.equal(hooks(s), undefined);
  assert.equal(s.h.turn(`${ID}:es-lesson`, "teacher").questionTools.includes("speaking_question"), false);
  assert.deepEqual(await s.h.call("speaking-takes", { chatId: "l1", questionId: "q1" }), { takes: [], takesLeft: 5 });
  await s.h.call("save-speech-settings", { speakingQuestions: true });
  assert.ok(hooks(s), "registered again when turned back on");
});
