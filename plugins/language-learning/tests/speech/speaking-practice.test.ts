import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { SpeechToTextProvider, Transcript, TranscriptionRequest } from "../../src/speech/engine/transcriber.ts";
import type { TakeView } from "../../src/speech/speaking-takes.ts";
import {
  SECOND_SPEAKING_PROBLEM, SPEAKING_ANSWERED, SPEAKING_PRACTICE_ONLY, SPEAKING_PRACTICE_TARGET_DESCRIPTION, SPEAKING_UNAVAILABLE, TAKE_ONE_IS_ANSWER, TAKES_LOST,
  speakingAnswerSchema, speakingInstructions, speakingPracticeDefinition, speakingQuestionSchema,
} from "../../src/speech/speaking-contract.ts";
import { PRACTICE_TARGET_SCHEMA, needsMeaningRefusal } from "../../src/repository/questions/practice-target.ts";
import { harness, ID, KEY } from "../harness.ts";
import { pieceFiles } from "../../src/prompts/pieces.ts";

const WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);
const payload = { task: "read_aloud", target: [{ form: "café", meaning: "coffee" }], language: "es", sentence: "Quiero un café, por favor." };
const input = { statement: "Read it aloud.", mode: "recall", modelSolution: "Quiero un café, por favor.", payload };
/** The pose of problem p1 in a practice chat, as the host saves it, and the same problem concluded. */
const posed = [
  { id: "a1", role: "assistant", stopReason: "toolUse", timestamp: 1, content: [{ type: "toolCall", id: "c1", name: "speaking", arguments: input }] },
  { id: "r1", role: "toolResult", toolCallId: "c1", toolName: "speaking", isError: false, timestamp: 1, content: [],
    details: { pluginProblem: { protocolVersion: 1, problemId: "p1", pluginId: ID, typeId: "speaking_practice", label: "Speaking question", contractVersion: 1, input } } },
];
const submitted = { id: "s1", role: "custom", customType: "plugin-problem-submission", display: true, content: "", timestamp: 2,
  details: { kind: "plugin-problem-submission", problemId: "p1", pluginId: ID, typeId: "speaking_practice", contractVersion: 1, submission: { status: "skipped" }, thinking: "" } };
const concluded = [
  { id: "a2", role: "assistant", stopReason: "toolUse", timestamp: 3, content: [{ type: "toolCall", id: "c2", name: "conclude", arguments: { outcome: "movedOn", verdict: "v" } }] },
  { id: "r2", role: "toolResult", toolCallId: "c2", toolName: "conclude", isError: false, timestamp: 3, content: [], details: null },
];

type TakeResult = { take?: TakeView; empty?: true; takesLeft: number };
type ProblemHooks = {
  sessionKinds?: string[];
  showThinking?: boolean;
  tool: { toolName: string };
  validateProblem(context: unknown): string[] | undefined;
  validateSubmission(context: unknown): string[] | undefined;
  processSubmission(context: unknown): unknown;
};

function setup(t: TestContext, options: { transcribe?: (request: TranscriptionRequest) => Promise<Transcript> } = {}) {
  const requests: TranscriptionRequest[] = [];
  const transcriber: SpeechToTextProvider = {
    id: "elevenlabs", label: "ElevenLabs",
    transcribe: async request => { requests.push(request); return options.transcribe ? options.transcribe(request) : { text: "Quiero un café, por favor.", words: [], durationSeconds: 2 }; },
  };
  const sessions: Record<string, { kind: string; messages: unknown[] }> = {
    p1: { kind: `${ID}:es-practice`, messages: posed },
    p2: { kind: `${ID}:es-practice`, messages: [] },
    l1: { kind: `${ID}:es-lesson`, messages: [] },
  };
  const h = harness(t, undefined, { languages: ["es"], sessions, transcribers: [transcriber] });
  const take = (overrides: Record<string, unknown> = {}) =>
    h.call<TakeResult>("speaking-transcribe", { chatId: "p1", problemId: "p1", expected: 0, take: { mimeType: "audio/webm;codecs=opus", audioBase64: WEBM.toString("base64"), seconds: 2 }, ...overrides });
  const ready = async (switchOn = true) => {
    await h.call("save-key", { apiKey: KEY });
    await h.call("list-models");
    await h.call("save-speech-settings", { voiceId: "voice-1", speakingQuestions: switchOn });
  };
  const hooks = () => h.problemTypes.get("speaking_practice") as unknown as ProblemHooks | undefined;
  return { h, take, ready, requests, sessions, hooks };
}

const pose = (chatId: string, overrides: Record<string, unknown> = {}) => ({ chatId, contractVersion: 1, input: { ...input, payload: { ...payload, ...overrides } } });
const submission = (answer: unknown, chatId = "p1", problemId = "p1") => ({ chatId, problemId, contractVersion: 1, input, submission: answer });
const processing = (answer: unknown, problemId = "p1") => ({ ...submission(answer, "p1", problemId), thinking: "", signal: new AbortController().signal });
const isPracticeNote = (note: string) => note.startsWith("Speaking questions (speaking, in practice)");

test("the practice speaking problem is the lesson payload with the practice target, and the lesson answer", () => {
  assert.equal(speakingPracticeDefinition.id, "speaking_practice");
  assert.equal(speakingPracticeDefinition.label, "Speaking question");
  assert.equal(speakingPracticeDefinition.contractVersion, 1);
  assert.equal(speakingPracticeDefinition.tool.toolName, "speaking");
  assert.equal(speakingPracticeDefinition.showThinking, false, "the card has no thinking box");
  const { target, ...rest } = speakingPracticeDefinition.problemSchema.properties;
  const { target: _lessonTarget, ...lesson } = speakingQuestionSchema.properties;
  assert.deepEqual(rest, lesson);
  assert.deepEqual(target, { ...PRACTICE_TARGET_SCHEMA, description: SPEAKING_PRACTICE_TARGET_DESCRIPTION, minItems: 1, maxItems: 3 });
  assert.deepEqual(speakingPracticeDefinition.problemSchema.required, speakingQuestionSchema.required);
  assert.equal(speakingPracticeDefinition.problemSchema.additionalProperties, false);
  assert.deepEqual(speakingPracticeDefinition.submissionSchema, speakingAnswerSchema);
});

test("the practice tool is offered while the switch is on, to the practice agent of the practice kinds, and removed when it goes off", async t => {
  const s = setup(t);
  await s.ready(false);
  assert.equal(s.hooks(), undefined);
  assert.equal(s.h.turn(`${ID}:es-practice`, "practice").problemTools.includes("speaking"), false);
  await s.h.call("save-speech-settings", { speakingQuestions: true });
  assert.deepEqual(s.hooks()!.sessionKinds, [`${ID}:es-practice`]);
  assert.equal(s.hooks()!.showThinking, false, "registered without the thinking box");
  assert.ok(s.h.turn(`${ID}:es-practice`, "practice").problemTools.includes("speaking"));
  await s.h.call("save-speech-settings", { speakingQuestions: false });
  assert.equal(s.hooks(), undefined, "removed when the switch goes off");
  await s.h.call("save-speech-settings", { speakingQuestions: true });
  assert.ok(s.hooks(), "back when it goes on");
  s.h.cleanup();
  assert.equal(s.h.size("problem"), 0, "released on dispose");
});

test("the practice agents get the practice speaking note only while speaking is ready", async t => {
  const s = setup(t);
  await s.h.call("save-speech-settings", { speakingQuestions: true });
  assert.equal(s.h.turn(`${ID}:es-practice`, "practice").notes.some(isPracticeNote), false, "on but not ready");
  await s.ready();
  const status = await s.h.call<{ model: { id: string; label: string; maxTextLength: number; languages: string[] } }>("get-status");
  assert.deepEqual(s.h.turn(`${ID}:es-practice`, "practice").notes.filter(isPracticeNote), [speakingInstructions(status.model, "practice")]);
  assert.equal(s.h.turn(`${ID}:es-lesson`, "teacher").notes.some(isPracticeNote), false, "never the teacher");
  await s.ready(false);
  assert.equal(s.h.turn(`${ID}:es-practice`, "practice").notes.some(isPracticeNote), false, "switched off");
});

test("the practice tutor's base prompt and notes name the `speaking` tool only while speaking questions are on and ready", async t => {
  const s = setup(t);
  const base = pieceFiles()["practice-base.md"]!;
  const practiceText = () => [base, ...s.h.turn(`${ID}:es-practice`, "practice").notes].join("\n");
  assert.ok(s.h.turn(`${ID}:es-practice`, "practice").notes.length > 0, "the practice notes are there");
  assert.equal(practiceText().includes("`speaking`"), false, "off");
  await s.ready();
  assert.ok(practiceText().includes("`speaking`"), "on");
  await s.ready(false);
  assert.equal(practiceText().includes("`speaking`"), false, "switched off again");
});

test("a practice pose is refused outside practice, while speaking is not ready, and for its payload or target problems", async t => {
  const s = setup(t);
  await s.h.call("save-speech-settings", { speakingQuestions: true });
  assert.deepEqual(s.hooks()!.validateProblem(pose("p1")), [SPEAKING_UNAVAILABLE]);
  await s.ready();
  const validate = (context: unknown) => s.hooks()!.validateProblem(context) ?? [];
  assert.deepEqual(validate(pose("p2")), []);
  assert.deepEqual(validate(pose("l1")), [SPEAKING_PRACTICE_ONLY]);
  assert.deepEqual(validate(pose("nowhere")), [SPEAKING_PRACTICE_ONLY]);
  assert.deepEqual(validate(pose("p2", { task: "translate" })), ["A translate task needs payload.meaning: what the learner says, in the language you explain in."]);
  assert.deepEqual(validate(pose("p2", { language: "de" })), ['payload.language "de" is not spoken by Flash v2.5. Supported codes: es.']);
  assert.deepEqual(validate(pose("p2", { target: [{ form: "café" }] })), [needsMeaningRefusal(1, "café")], "a word that isn't saved needs its meaning");
  assert.deepEqual(validate(pose("p2", { target: [{ form: "té", meaning: "tea" }] })),
    ["té is not in payload.sentence. If it stands there in another form, name that form in payload.appears_as. If that sentence does not hold the word, put null there."]);
});

test("a practice submission needs take 1 for an answer, none for Skip or \"I don't know\", and is refused once the problem has an answer", async t => {
  const s = setup(t);
  await s.ready();
  const validate = (context: unknown) => s.hooks()!.validateSubmission(context) ?? [];
  assert.deepEqual(validate(submission({ status: "answered" })), [TAKES_LOST]);
  assert.deepEqual(validate(submission({ status: "skipped" })), []);
  await s.take();
  assert.deepEqual(validate(submission({ status: "answered" })), []);
  assert.deepEqual(validate(submission({ status: "dont_know" })), ["Take 1 is your answer. Press Submit to send it."], "the button reads Submit in practice");
  s.sessions.p1 = { ...s.sessions.p1!, messages: [...posed, submitted] };
  assert.deepEqual(validate(submission({ status: "answered" })), [SPEAKING_ANSWERED]);
});

test("a practice card with no takes left names the dock's button as it reads in practice", async t => {
  const s = setup(t);
  await s.ready();
  for (let expected = 0; expected < 5; expected++) await s.take({ expected });
  await assert.rejects(s.take({ expected: 5 }), { message: "This card has no takes left. Submit sends Take 1." });
});

test("processing grades take 1 as the lesson does and deletes the problem's takes, whatever the outcome", async t => {
  const s = setup(t);
  await s.ready();
  await s.take();
  await s.take({ expected: 1 });
  const graded = s.hooks()!.processSubmission(processing({ status: "answered" })) as { outcome: string; takeCount: number; take1: { heard: string; targets: unknown[] } };
  assert.equal(graded.outcome, "answered");
  assert.equal(graded.takeCount, 2);
  assert.equal(graded.take1.heard, "Quiero un café, por favor.");
  assert.deepEqual(graded.take1.targets, [{ word: "café", result: "heard", lookedFor: "café" }]);
  assert.deepEqual(await s.h.call("speaking-takes", { chatId: "p1", problemId: "p1" }), { takes: [], takesLeft: 5 });
  assert.throws(() => s.hooks()!.processSubmission(processing({ status: "answered" })), { message: TAKES_LOST }, "no takes left: a processing error");
  assert.deepEqual(s.hooks()!.processSubmission(processing({ status: "skipped" })), { modality: "speaking", task: "read_aloud", outcome: "skipped", assessment: "unassessed" });
  assert.deepEqual(s.hooks()!.processSubmission(processing({ status: "dont_know" })), { modality: "speaking", task: "read_aloud", outcome: "dont_know" });
});

test("takes of a question and a problem with the same id are kept apart, and a request names exactly one of them", async t => {
  const s = setup(t);
  await s.ready();
  s.sessions.p1 = { ...s.sessions.p1!, messages: [...posed,
    { id: "a9", role: "assistant", stopReason: "toolUse", timestamp: 1, content: [{ type: "toolCall", id: "c9", name: "speaking_question", arguments: {} }],
      lhQuestions: { "0": { questionId: "p1", pluginId: ID, typeId: "speaking", label: "Speaking question", variant: "teach", input: { question: "?", type: "check", nodeId: "n1", payload } } } }] };
  await s.take();
  assert.equal((await s.h.call<{ takes: unknown[] }>("speaking-takes", { chatId: "p1", problemId: "p1" })).takes.length, 1);
  assert.equal((await s.h.call<{ takes: unknown[] }>("speaking-takes", { chatId: "p1", questionId: "p1" })).takes.length, 0, "the question with the same id has none");
  await s.take({ problemId: undefined, questionId: "p1" });
  assert.equal((await s.h.call<{ takes: unknown[] }>("speaking-takes", { chatId: "p1", questionId: "p1" })).takes.length, 1);
  const audio = await s.h.call<{ mimeType: string }>("speaking-take-audio", { chatId: "p1", problemId: "p1", index: 1 });
  assert.equal(audio.mimeType, "audio/webm;codecs=opus");
  const NOT_FOUND = { message: "This question can't be found. Reload the page and try again." };
  await assert.rejects(s.take({ questionId: "p1" }), NOT_FOUND, "both named");
  await assert.rejects(s.take({ problemId: undefined }), NOT_FOUND, "neither named");
  assert.deepEqual(await s.h.call("speaking-takes", { chatId: "p1", questionId: "p1", problemId: "p1" }), { takes: [], takesLeft: 5 });
  await assert.rejects(s.h.call("speaking-take-audio", { chatId: "p1", questionId: "p1", problemId: "p1", index: 1 }), { message: "This take is no longer available." });
});

test("a take for a problem that is not posed, already answered or concluded is refused before the transcriber runs", async t => {
  const s = setup(t);
  await s.ready();
  const NOT_FOUND = { message: "This question can't be found. Reload the page and try again." };
  await assert.rejects(s.take({ problemId: "p9" }), NOT_FOUND);
  s.sessions.p1 = { ...s.sessions.p1!, messages: [...posed, submitted] };
  await assert.rejects(s.take(), NOT_FOUND, "answered");
  s.sessions.p1 = { ...s.sessions.p1!, messages: [...posed, ...concluded] };
  await assert.rejects(s.take(), NOT_FOUND, "concluded");
  assert.equal(s.requests.length, 0);
});

test("a problem's takes are deleted once it is concluded or dismissed, or its chat is deleted, and kept while it is open", async t => {
  const s = setup(t);
  await s.ready();
  await s.take();
  s.h.fire({ type: "turn-settled", chatId: "p1" });
  s.h.fire({ type: "chats-changed" });
  assert.equal((await s.h.call<{ takes: unknown[] }>("speaking-takes", { chatId: "p1", problemId: "p1" })).takes.length, 1, "an open problem keeps its takes");
  s.sessions.p1 = { ...s.sessions.p1!, messages: [...posed, ...concluded] };
  s.h.fire({ type: "record-changed", chatId: "p1" });
  assert.deepEqual(await s.h.call("speaking-takes", { chatId: "p1", problemId: "p1" }), { takes: [], takesLeft: 5 });
  s.sessions.p1 = { ...s.sessions.p1!, messages: posed };
  await s.take();
  delete s.sessions.p1;
  s.h.fire({ type: "chats-changed" });
  assert.deepEqual(await s.h.call("speaking-takes", { chatId: "p1", problemId: "p1" }), { takes: [], takesLeft: 5 });
});

test("a discarded problem's takes are deleted at the discard, before the learner's next message", async t => {
  const s = setup(t);
  await s.ready();
  await s.take();
  const discarded = { id: "d1", role: "custom", customType: "problem-dismissed", display: true, content: "", timestamp: 2, details: { problemCallId: "c1" } };
  const otherDiscard = { ...discarded, id: "d0", details: { problemCallId: "c0" } };
  s.sessions.p1 = { ...s.sessions.p1!, messages: [...posed, otherDiscard] };
  s.h.fire({ type: "record-changed", chatId: "p1" });
  assert.equal((await s.h.call<{ takes: unknown[] }>("speaking-takes", { chatId: "p1", problemId: "p1" })).takes.length, 1, "another problem's discard leaves the takes");
  s.sessions.p1 = { ...s.sessions.p1!, messages: [...posed, discarded] };
  s.h.fire({ type: "record-changed", chatId: "p1" });
  assert.deepEqual(await s.h.call("speaking-takes", { chatId: "p1", problemId: "p1" }), { takes: [], takesLeft: 5 });
  const NOT_FOUND = { message: "This question can't be found. Reload the page and try again." };
  await assert.rejects(s.take(), NOT_FOUND, "a discarded problem takes no more takes");
});

test("turning the switch off clears a problem's takes", async t => {
  const s = setup(t);
  await s.ready();
  await s.take();
  await s.h.call("save-speech-settings", { speakingQuestions: false });
  assert.deepEqual(await s.h.call("speaking-takes", { chatId: "p1", problemId: "p1" }), { takes: [], takesLeft: 5 });
});

test("a practice pose is refused right after another speaking question, and accepted after another kind", async t => {
  const s = setup(t);
  await s.ready();
  const validate = () => s.hooks()!.validateProblem(pose("p1")) ?? [];
  assert.deepEqual(validate(), [SECOND_SPEAKING_PROBLEM], "the open speaking question");
  s.sessions.p1 = { ...s.sessions.p1!, messages: [...posed, submitted, ...concluded] };
  assert.deepEqual(validate(), [SECOND_SPEAKING_PROBLEM], "answered and concluded");
  const drillInput = { statement: "?", mode: "recall", modelSolution: "x", payload: { form: "write_cued", target: [{ form: "té", meaning: "tea" }] } };
  s.sessions.p1 = { ...s.sessions.p1!, messages: [...posed, submitted, ...concluded,
    { id: "a3", role: "assistant", stopReason: "toolUse", timestamp: 4, content: [{ type: "toolCall", id: "c3", name: "drill", arguments: drillInput }] },
    { id: "r3", role: "toolResult", toolCallId: "c3", toolName: "drill", isError: false, timestamp: 4, content: [],
      details: { pluginProblem: { protocolVersion: 1, problemId: "p3", pluginId: ID, typeId: "drill", label: "Drill", contractVersion: 1, input: drillInput } } }] };
  assert.deepEqual(validate(), []);
});

test("the takes of an answered problem come with its saved result, so the card can show its answer", async t => {
  const s = setup(t);
  await s.ready();
  assert.deepEqual(await s.h.call("speaking-takes", { chatId: "p1", problemId: "p1" }), { takes: [], takesLeft: 5 }, "open: no answer yet");
  const result = { modality: "speaking", task: "read_aloud", outcome: "skipped", assessment: "unassessed" };
  s.sessions.p1 = { ...s.sessions.p1!, messages: [...posed, { ...submitted, details: { ...submitted.details, processing: { result } } }] };
  assert.deepEqual(await s.h.call("speaking-takes", { chatId: "p1", problemId: "p1" }), { takes: [], takesLeft: 5, answered: { result } });
  s.sessions.p1 = { ...s.sessions.p1!, messages: [...posed, { ...submitted, details: { ...submitted.details, processing: { error: "The takes are gone." } } }] };
  assert.deepEqual(await s.h.call("speaking-takes", { chatId: "p1", problemId: "p1" }), { takes: [], takesLeft: 5, answered: { error: "The takes are gone." } });
  assert.deepEqual(await s.h.call("speaking-takes", { problemId: "p1" }), { takes: [], takesLeft: 5 }, "without its chat");
  assert.deepEqual(await s.h.call("speaking-takes", { chatId: "p1", questionId: "p1" }), { takes: [], takesLeft: 5 }, "a question never");
});
