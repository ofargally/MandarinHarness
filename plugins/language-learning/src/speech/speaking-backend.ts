/** The speaking question's backend: the takes held in memory, the transcribe handler, and the lesson and practice
 * registrations that follow the "Speaking questions" switch. */
import type { PluginBackendContext } from "learnharness-plugin-api";
import type { RepositoryConnection } from "../repository/backend.ts";
import { lastProblemWasSpeaking, lastQuestionWasSpeaking, posedPluginQuestion, posedPracticeProblem, type LhMessage } from "../repository/extraction/transcript.ts";
import { languageKind } from "../repository/sessions/kinds.ts";
import { hasContent } from "../repository/words/normalize.ts";
import type { SessionKindId } from "./backend.ts";
import { SpeechError } from "./engine/limits.ts";
import { baseLanguage, type ModelInfo } from "./engine/provider.ts";
import { BAD_AUDIO, MAX_CLAIMED_SECONDS, MAX_CONCURRENT_TRANSCRIPTIONS, MAX_TAKE_BYTES, takeAudioProblem, TOO_LONG, type SpeechToTextProvider, type Transcript } from "./engine/transcriber.ts";
import { isRecord, type createSettingsStore, type ListeningSettings } from "./settings-store.ts";
import { speakingAnswerProblems, speakingProblems, speakingTargetFormProblems } from "./speaking-checks.ts";
import { compareTake, type Comparison } from "./speaking-compare.ts";
import {
  gradeSpeaking, SECOND_SPEAKING, SECOND_SPEAKING_PROBLEM, SPEAKING_ANSWERED, SPEAKING_LESSON_ONLY, SPEAKING_PRACTICE_ONLY, SPEAKING_PRACTICE_TYPE_ID, SPEAKING_TYPE_ID,
  SPEAKING_UNAVAILABLE, speakingDefinition, speakingPracticeDefinition, submitButton, TAKES_LOST, type SpeakingAnswer, type SpeakingPayload,
} from "./speaking-contract.ts";
import { createTakeStore, type TakeRefusal, type TakeStore, type TakeView } from "./speaking-takes.ts";

type KindFilter = { sessionKinds?: SessionKindId[] };

export interface SpeakingBackendDeps {
  store: ReturnType<typeof createSettingsStore>;
  /** Speech-to-text per speech provider id. */
  transcribers: Map<string, SpeechToTextProvider>;
  isSpeakingReady(settings: ListeningSettings): boolean;
  /** The problems with a pose's declared `target`, read from its payload. */
  targetProblems(chatId: string, payload: unknown): string[];
  targetWords?(chatId: string, target: unknown): { word: string; keys: string[] }[];
  registerPracticeProblem?: RepositoryConnection["registerPracticeProblem"];
  /** The lesson kinds the speaking question applies in; null registers nothing. */
  lessonFilter(): KindFilter | null;
  filterKey(filter: KindFilter): string;
  lifetime: AbortSignal;
  assertActive(): void;
  disposed(): boolean;
}

const SPEAKING_OFF = "Speaking questions are off or Text-to-speech isn't set up. Open Text-to-speech settings.";
const NOT_FOUND = "This question can't be found. Reload the page and try again.";
const TRANSCRIPTION_FAILED = "Speaking is unavailable. Try again.";

/** Why a card takes no take now, as the learner reads it. `inPractice`: the dock's button as it reads in practice. */
function takeRefusal(refusal: TakeRefusal, inPractice: boolean): string {
  if (refusal === "busy") return "Your last take is still being written down. Wait a moment.";
  if (refusal === "takes_lost") return TAKES_LOST;
  if (refusal === "other_chat") return NOT_FOUND;
  return `This card has no takes left. ${submitButton(inPractice)} sends Take 1.`;
}

function requireObject(input: unknown): Record<string, unknown> {
  if (!isRecord(input)) throw new Error("Expected an object.");
  return input;
}

/** A lesson card is named by its question id, a practice card by its problem id. */
type Owner = { questionId: string } | { problemId: string };

/** The card a request names: exactly one of a question id and a problem id. Null otherwise. */
function ownerOf(input: unknown): Owner | null {
  const { questionId, problemId } = isRecord(input) ? input : {};
  if (typeof questionId === "string" && problemId === undefined) return { questionId };
  if (typeof problemId === "string" && questionId === undefined) return { problemId };
  return null;
}

// A card's takes are kept under a key with its kind, so a question and a problem with the same id never share takes.
const questionKey = (questionId: string) => `q:${questionId}`;
const problemKey = (problemId: string) => `p:${problemId}`;
const cardKeyOf = (owner: Owner) => ("questionId" in owner ? questionKey(owner.questionId) : problemKey(owner.problemId));
const ownerOfKey = (cardKey: string): Owner => (cardKey.startsWith("p:") ? { problemId: cardKey.slice(2) } : { questionId: cardKey.slice(2) });

/** The posed payload of the speaking card a request names, or undefined when there is none or it is over: a question
 * already answered or dismissed, or a problem already answered or concluded, takes no more takes. */
function openPayload(messages: readonly LhMessage[], owner: Owner): unknown {
  if ("questionId" in owner) {
    const posed = posedPluginQuestion(messages, owner.questionId);
    return posed?.typeId === SPEAKING_TYPE_ID && !posed.closed ? posed.input.payload : undefined;
  }
  const posed = posedPracticeProblem(messages, owner.problemId);
  return posed?.typeId === SPEAKING_PRACTICE_TYPE_ID && !posed.closed && !posed.submitted ? posed.payload : undefined;
}

/** The posed question's payload fields a take is compared with; null when the saved pose can't be read. */
function speakingPose(payload: unknown) {
  if (!isRecord(payload) || typeof payload.sentence !== "string" || typeof payload.language !== "string") return null;
  // How each target stands in a sentence, as the pose named it: a form or null per target.
  const formsOf = (value: unknown): { appearsAs?: (string | null)[] } => (Array.isArray(value) && value.every(form => form === null || typeof form === "string") ? { appearsAs: value as (string | null)[] } : {});
  const accepted = Array.isArray(payload.alsoAccepted) ? payload.alsoAccepted.flatMap(entry =>
    isRecord(entry) && typeof entry.sentence === "string" ? [{ sentence: entry.sentence, ...(typeof entry.pronunciation === "string" ? { pronunciation: entry.pronunciation } : {}), ...formsOf(entry.appears_as) }] : []) : [];
  return { sentence: payload.sentence, language: payload.language, alsoAccepted: accepted, target: payload.target,
    ...(typeof payload.pronunciation === "string" ? { pronunciation: payload.pronunciation } : {}), ...formsOf(payload.appears_as) };
}
type SpeakingPose = NonNullable<ReturnType<typeof speakingPose>>;

/** A take's audio from the request. Checked before the card is made or touched, so a malformed request changes nothing. */
function readTakeAudio(take: unknown): { audio: Uint8Array; mimeType: string; seconds: number } {
  const { mimeType, audioBase64, seconds } = isRecord(take) ? take : {};
  // Bounded before decoding: base64 holds 3 bytes in every 4 characters.
  if (typeof mimeType !== "string" || typeof audioBase64 !== "string" || audioBase64.length > Math.ceil(MAX_TAKE_BYTES / 3) * 4) throw new Error(BAD_AUDIO);
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) throw new Error(BAD_AUDIO);
  const audio = new Uint8Array(Buffer.from(audioBase64, "base64"));
  const problem = takeAudioProblem(audio, mimeType);
  if (problem) throw new Error(problem);
  if (seconds > MAX_CLAIMED_SECONDS) throw new Error(TOO_LONG);
  return { audio, mimeType, seconds };
}

/** What a failed transcription call throws: a readable speech error as its text, the plugin's end as it is, anything
 * else as a generic text. */
function transcriptionFailure(error: unknown, lifetime: AbortSignal): unknown {
  if (error instanceof SpeechError) return new Error(error.message);
  if (lifetime.aborted && error === lifetime.reason) return error;
  return new Error(TRANSCRIPTION_FAILED);
}

/** A transcript with no letter or digit has nothing to compare. */
const nothingToRead = (text: string) => !hasContent(text) || !/[\p{L}\p{N}]/u.test(text);

/** Runs one transcription once fewer than the limit are running; the others wait their turn. */
function transcriptionQueue() {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async <T>(work: () => Promise<T>): Promise<T> => {
    while (running >= MAX_CONCURRENT_TRANSCRIPTIONS) await new Promise<void>(resolve => waiting.push(resolve));
    running++;
    try { return await work(); }
    finally { running--; waiting.shift()?.(); }
  };
}

/** Speaking takes live in memory only. They are deleted when the card is answered, the switch is turned off, or the
 * plugin stops; and on app events, once the card is over: its chat is gone or holds the question's result or the
 * problem's conclude. An answer passes through grading, which deletes the takes already; the events catch a dismissed
 * or cancelled card and a deleted chat. */
function heldTakes(ctx: PluginBackendContext, lifetime: AbortSignal) {
  const takes = createTakeStore({ now: Date.now });
  lifetime.addEventListener("abort", () => takes.clear(), { once: true });
  const sweep = (chatId?: string) => takes.sweep((cardKey, card) => {
    if (chatId !== undefined && card.chatId !== chatId) return false;
    const session = ctx.learning.getSession(card.chatId);
    if (!session) return true;
    const owner = ownerOfKey(cardKey);
    const posed = "problemId" in owner ? posedPracticeProblem(session.messages, owner.problemId) : posedPluginQuestion(session.messages, owner.questionId);
    return posed?.closed !== false;
  });
  const stopEvents = ctx.events.on(event => {
    if (event.type === "turn-settled" || event.type === "record-changed") sweep(event.chatId);
    else if (event.type === "chats-changed") sweep();
  });
  return { takes, stopEvents };
}

type TakeResult = { take: TakeView; takesLeft: number } | { empty: true; takesLeft: number };

/** The "speaking-transcribe" call: checks the request, writes the take down, compares it with the pose and keeps it on
 * its card. */
function takeTranscriber(ctx: PluginBackendContext, deps: SpeakingBackendDeps, takes: TakeStore) {
  const { store, transcribers, isSpeakingReady, lifetime, assertActive } = deps;
  const queue = transcriptionQueue();

  /** The take compared with the pose, by the words it is checked for. Only while the words line up with the target
   * entries are they checked, with the form named for each: each form and result belongs to the entry at its place. */
  const compareWithPose = (chatId: string, pose: SpeakingPose, heard: string): Comparison => {
    const targets = deps.targetWords?.(chatId, pose.target) ?? [];
    const lined = Array.isArray(pose.target) && targets.length === pose.target.length;
    const { appearsAs, alsoAccepted } = lined ? pose : { appearsAs: undefined, alsoAccepted: pose.alsoAccepted.map(({ appearsAs: _forms, ...entry }) => entry) };
    return compareTake({ heard, sentence: pose.sentence, ...(pose.pronunciation !== undefined ? { pronunciation: pose.pronunciation } : {}),
      ...(appearsAs !== undefined ? { appearsAs } : {}), alsoAccepted, targets, ...(lined ? {} : { targetsUnchecked: true }), language: pose.language });
  };

  return async (input: unknown): Promise<TakeResult> => {
    const settings = store.settings();
    const transcriber = transcribers.get(settings.provider);
    const apiKey = store.key(settings.provider);
    if (!isSpeakingReady(settings) || !transcriber || !apiKey) throw new Error(SPEAKING_OFF);
    const { chatId, expected, take } = requireObject(input);
    const owner = ownerOf(input);
    if (typeof chatId !== "string" || !owner) throw new Error(NOT_FOUND);
    const posedPayload = openPayload(ctx.learning.getSession(chatId)?.messages ?? [], owner);
    const pose = posedPayload === undefined ? null : speakingPose(posedPayload);
    if (!pose) throw new Error(NOT_FOUND);
    const cardKey = cardKeyOf(owner);
    if (typeof expected !== "number" || !Number.isInteger(expected) || expected < 0) throw new Error(TAKES_LOST);
    const { audio, mimeType, seconds } = readTakeAudio(take);
    const release = takes.begin(cardKey, chatId, expected);
    if (typeof release === "string") throw new Error(takeRefusal(release, "problemId" in owner));
    // The card may be deleted while its take is written down (answered, dismissed, switched off); the result then
    // belongs to no card and is not kept.
    const claimed = takes.card(cardKey);
    const assertCard = () => { if (takes.card(cardKey) !== claimed) throw new Error(NOT_FOUND); };
    try {
      const language = baseLanguage(pose.language);
      let transcript: Transcript;
      try { transcript = await queue(() => transcriber.transcribe({ audio, mimeType, language, apiKey, lifetime })); }
      catch (error) { throw transcriptionFailure(error, lifetime); }
      assertActive();
      assertCard();
      // Billed, so it spends one of the card's calls, though no take is kept.
      if (transcript.durationSeconds !== undefined && transcript.durationSeconds > MAX_CLAIMED_SECONDS) { takes.addEmpty(cardKey); throw new Error(TOO_LONG); }
      // The call is spent, but no take is kept.
      if (nothingToRead(transcript.text)) {
        takes.addEmpty(cardKey);
        return { empty: true, takesLeft: takes.takesLeft(cardKey) };
      }
      // After the takes memory holds, even when the card showed fewer.
      const index = claimed!.takes.length + 1;
      takes.add(cardKey, { index, seconds: Math.round(seconds * 10) / 10, heard: transcript.text, words: transcript.words, comparison: compareWithPose(chatId, pose, transcript.text), mimeType, audio });
      return { take: takes.takes(cardKey).at(-1)!, takesLeft: takes.takesLeft(cardKey) };
    } finally { release(); }
  };
}

/** The lesson question type and the practice problem type, registered while the switch is on. Unlike the Listening
 * types, a card still open when the switch goes off can no longer be answered; the host shows it as unavailable. While
 * on but not ready, poses are refused. */
function speakingRegistrations(ctx: PluginBackendContext, deps: SpeakingBackendDeps, takes: TakeStore) {
  const { store, isSpeakingReady } = deps;
  const messagesOf = (chatId: string) => ctx.learning.getSession(chatId)?.messages ?? [];
  /** The voice model while speaking is ready; undefined otherwise. */
  const readyModel = (): ModelInfo | undefined => {
    const settings = store.settings();
    return isSpeakingReady(settings) ? settings.model : undefined;
  };
  /** The payload's and the target's problems; once both are sound, each target in each accepted sentence. */
  const payloadProblems = (chatId: string, payload: SpeakingPayload, model: ModelInfo, targetProblems: () => string[]) => {
    const problems = [...speakingProblems(payload, model), ...targetProblems()];
    if (problems.length) return problems;
    return speakingTargetFormProblems(payload, deps.targetWords?.(chatId, payload.target) ?? []);
  };
  const takeCount = (cardKey: string) => takes.card(cardKey)?.takes.length ?? 0;
  /** The takes are deleted once graded, whatever the outcome, so no recording outlives the answer. */
  const gradeAndDelete = (cardKey: string, payload: SpeakingPayload, answer: SpeakingAnswer) => {
    try { return gradeSpeaking(payload, answer, takes.card(cardKey)?.takes ?? []); }
    finally { takes.delete(cardKey); }
  };

  /** For the teacher of the lesson kinds. */
  const registerLesson = (filter: KindFilter) => ctx.registerQuestionType({
    ...speakingDefinition,
    ...filter,
    validateQuestion: context => {
      const model = readyModel();
      if (!model) return [SPEAKING_UNAVAILABLE];
      const session = ctx.learning.getSession(context.chatId);
      if (languageKind(ctx.manifest.id, session?.kind)?.shape !== "lesson") return [SPEAKING_LESSON_ONLY];
      if (lastQuestionWasSpeaking(session?.messages ?? [])) return [SECOND_SPEAKING];
      const payload = context.input.payload as SpeakingPayload;
      return payloadProblems(context.chatId, payload, model, () => deps.targetProblems(context.chatId, payload));
    },
    validateAnswer: context => speakingAnswerProblems(context.answer as SpeakingAnswer, takeCount(questionKey(context.questionId))),
    gradeAnswer: context => gradeAndDelete(questionKey(context.questionId), context.input.payload as SpeakingPayload, context.answer as SpeakingAnswer),
  });
  /** Through the repository's practice registration (the practice kinds of the listed languages); one answer per
   * problem. */
  const registerPractice = () => deps.registerPracticeProblem?.<SpeakingPayload, SpeakingAnswer>(speakingPracticeDefinition, {
    practiceOnly: SPEAKING_PRACTICE_ONLY,
    problems: ({ payload }, { chatId, target }) => {
      const model = readyModel();
      if (!model) return [SPEAKING_UNAVAILABLE];
      if (lastProblemWasSpeaking(messagesOf(chatId))) return [SECOND_SPEAKING_PROBLEM];
      return payloadProblems(chatId, payload, model, () => target(payload.target));
    },
    submissionProblems: (_payload, submission, { chatId, problemId }) => {
      if (posedPracticeProblem(messagesOf(chatId), problemId)?.submitted) return [SPEAKING_ANSWERED];
      return speakingAnswerProblems(submission, takeCount(problemKey(problemId)), true);
    },
    process: (payload, submission, { problemId }) => gradeAndDelete(problemKey(problemId), payload, submission),
  });

  let lesson: { key: string; off: () => void } | undefined;
  let practice: (() => void) | undefined;
  const unregisterLesson = () => { const last = lesson; lesson = undefined; last?.off(); };
  const unregisterPractice = () => { const off = practice; practice = undefined; off?.(); };
  return {
    /** Registers or removes the lesson and practice types to match the switch and the lesson kinds. */
    sync() {
      if (deps.disposed()) return;
      if (store.settings().speakingQuestions) practice ??= registerPractice();
      else unregisterPractice();
      const filter = store.settings().speakingQuestions ? deps.lessonFilter() : null;
      const key = filter ? deps.filterKey(filter) : undefined;
      if (lesson?.key === key) return;
      unregisterLesson();
      if (filter) lesson = { key: key!, off: registerLesson(filter) };
    },
    unregisterLesson,
    unregisterPractice,
  };
}

/** The card's calls: write a take down, list a card's takes, and play one back. */
function speakingHandlers(ctx: PluginBackendContext, assertActive: () => void, takes: TakeStore, transcribe: (input: unknown) => Promise<TakeResult>) {
  /** An answered practice problem's saved outcome, so its card shows the answer and no recorder. */
  const answeredProcessing = (input: unknown, owner: Owner | null) => {
    const { chatId } = isRecord(input) ? input : {};
    const posed = owner && "problemId" in owner && typeof chatId === "string" ? posedPracticeProblem(ctx.learning.getSession(chatId)?.messages ?? [], owner.problemId) : null;
    return posed?.typeId === SPEAKING_PRACTICE_TYPE_ID && posed.submitted && isRecord(posed.processing) ? posed.processing : undefined;
  };
  /** The key of the card a request names, or "" (no card) when the request names none or the card belongs to another
   * chat. */
  const requestedKey = (input: unknown, owner: Owner | null) => {
    const { chatId } = isRecord(input) ? input : {};
    const cardKey = owner ? cardKeyOf(owner) : "";
    const card = takes.card(cardKey);
    return card && card.chatId !== chatId ? "" : cardKey;
  };
  return [
    ctx.handle("speaking-transcribe", input => { assertActive(); return transcribe(input); }),
    ctx.handle("speaking-takes", input => {
      assertActive();
      const owner = ownerOf(input);
      const cardKey = requestedKey(input, owner);
      const answered = answeredProcessing(input, owner);
      return { takes: takes.takes(cardKey), takesLeft: takes.takesLeft(cardKey), ...(answered ? { answered } : {}) };
    }),
    ctx.handle("speaking-take-audio", input => {
      assertActive();
      const owner = ownerOf(input);
      const { index } = isRecord(input) ? input : {};
      const take = takes.card(requestedKey(input, owner))?.takes.find(entry => entry.index === index);
      if (!take) throw new Error("This take is no longer available.");
      return { mimeType: take.mimeType, audioBase64: Buffer.from(take.audio).toString("base64") };
    }),
  ];
}

export function speakingBackend(ctx: PluginBackendContext, deps: SpeakingBackendDeps) {
  const { takes, stopEvents } = heldTakes(ctx, deps.lifetime);
  const registrations = speakingRegistrations(ctx, deps, takes);
  const handlers = speakingHandlers(ctx, deps.assertActive, takes, takeTranscriber(ctx, deps, takes));
  return {
    handlers,
    sync: registrations.sync,
    /** Deletes every take still held. */
    clearTakes: () => takes.clear(),
    stopEvents,
    unregisterLesson: registrations.unregisterLesson,
    unregisterPractice: registrations.unregisterPractice,
  };
}
