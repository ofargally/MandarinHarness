/** The speaking question: the learner says a sentence out loud, a speech-to-text service writes down what it heard, and
 * the card compares that with the tutor's natural sentence by spelling. A question type for the teacher of the language
 * lessons, and a problem type for the practice tutor of the practice kinds. The answer holds no audio and no
 * transcript; the takes live in backend memory until the answer is graded. */
import type { JsonValue, PluginQuestionTypeDefinition } from "learnharness-plugin-api";
import { TARGET_DESCRIPTION, TARGET_SCHEMA } from "../repository/questions/declare.ts";
import { PRACTICE_TARGET_DESCRIPTION, PRACTICE_TARGET_SCHEMA } from "../repository/questions/practice-target.ts";
import type { DeclaredTarget } from "./contract.ts";
import { laterTakeLine, type Closest, type TargetResult } from "./speaking-compare.ts";
import { MAX_TAKE_CALLS, type TakeView } from "./speaking-takes.ts";
import { LANGUAGE_TAG_PATTERN } from "./engine/limits.ts";
import type { ModelInfo } from "./engine/provider.ts";

// The lesson question type and its tool, and the practice problem type and its tool.
export const SPEAKING_TYPE_ID = "speaking";
const SPEAKING_LABEL = "Speaking question";
const SPEAKING_TEACH_TOOL = "speaking_question";
export const SPEAKING_PRACTICE_TYPE_ID = "speaking_practice";
const SPEAKING_PRACTICE_TOOL = "speaking";

export const TASKS = ["read_aloud", "repeat", "translate", "reply", "use_word"] as const;
export type TaskId = typeof TASKS[number];
/** The card's task tag. */
export const TASK_LABELS: Record<TaskId, string> = { read_aloud: "Read it aloud", repeat: "Repeat", translate: "Translate", reply: "Reply", use_word: "Use the word" };
/** Base languages whose sentences need a written pronunciation. */
export const PRONUNCIATION_LANGUAGES = ["zh", "ja"] as const;

/** Target words per speaking question. */
const MAX_SPEAKING_TARGET = 3;
/** Accepted sentences besides the main one. */
const MAX_ACCEPTED = 5;
/** Text lengths in characters, counted in code points. */
export const MAX_SENTENCE = 300;
export const MAX_SPEAKER = 40;
export const MAX_WORD_TEXT = 50;
export const MAX_WORD_MEANING = 200;

export type SpeakingPayload = {
  target: DeclaredTarget;
  task: TaskId;
  language: string;
  sentence: string;
  pronunciation?: string;
  /** How each target stands in `sentence`, one entry per target in order: the form as it stands there, or null when the
   * sentence does not hold that word. Absent: every target stands there by its saved form or a spelling. */
  appears_as?: (string | null)[];
  alsoAccepted?: { sentence: string; pronunciation?: string; appears_as?: (string | null)[] }[];
  meaning?: string;
  line?: { text: string; meaning?: string; speaker?: string };
  word?: { text: string; pronunciation?: string; meaning: string };
};
/** answered: take 1 exists in backend memory. skipped: Skip pressed before take 1. dont_know: "I don't know" pressed
 * before take 1. */
export type SpeakingAnswer = { status: "answered" } | { status: "skipped" } | { status: "dont_know" };

export const SPEAKING_TARGET_DESCRIPTION = `REQUIRED. The one to ${MAX_SPEAKING_TARGET} words or fixed phrases of the language being learned that the learner should say. ${TARGET_DESCRIPTION} The card looks for each one in the take, in the form it takes in the accepted sentence closest to the take.`;
export const SPEAKING_PRACTICE_TARGET_DESCRIPTION = `REQUIRED. The one to ${MAX_SPEAKING_TARGET} words or fixed phrases the learner should say. ${PRACTICE_TARGET_DESCRIPTION} The card looks for each one in the take, in the form it takes in the accepted sentence closest to the take.`;
export const SPEAKING_TASK_DESCRIPTION = "read_aloud: the learner reads payload.sentence aloud. repeat: the learner hears payload.sentence with no text shown, then says it. translate: the learner says payload.meaning in the language being learned. reply: the learner answers payload.line out loud. use_word: the learner says a sentence of their own with payload.word.";
export const SPEAKING_LANGUAGE_DESCRIPTION = "ISO 639-1 code of the sentence, such as zh or de, with an optional region such as pt-BR. The voice model must speak it.";
export const SPEAKING_SENTENCE_DESCRIPTION = "Committed before posing: your natural sentence, in full, in the language being learned. The voice speaks it. Shown in read_aloud before the first take, and in every task after it.";
export const SPEAKING_PRONUNCIATION_DESCRIPTION = "The sentence's pronunciation. Required when payload.language is zh (pinyin with tone marks) or ja (kana). Shown under the sentence after the first take.";
export const SPEAKING_ALSO_ACCEPTED_DESCRIPTION = `Optional, up to ${MAX_ACCEPTED}. Other sentences you accept, each in full, with its pronunciation where payload.pronunciation is required, and its appears_as as for payload.appears_as. The card compares the take with the closest accepted sentence.`;
export const SPEAKING_APPEARS_AS_DESCRIPTION = 'Optional. One entry per payload.target entry, in the same order: the word exactly as it stands in payload.sentence ("hätte" for haben), or null when payload.sentence does not hold that word. For a word split inside the sentence, write its parts with … between them ("kaufe … ein"). Leave it out when every target word stands in payload.sentence in its saved or dictionary form.';
export const SPEAKING_ACCEPTED_APPEARS_AS_DESCRIPTION = "Optional. As payload.appears_as, for this sentence: one entry per payload.target entry, in the same order, with the word exactly as it stands here, or null when this sentence does not hold it.";
export const SPEAKING_ACCEPTED_SENTENCE_DESCRIPTION = "Another sentence you accept, in full.";
export const SPEAKING_ACCEPTED_PRONUNCIATION_DESCRIPTION = "Its pronunciation, as for payload.pronunciation.";
export const SPEAKING_MEANING_DESCRIPTION = "What the sentence means, in the language you explain in. Required for translate, where it is the cue. Shown under the sentence in read_aloud. Not shown in other tasks.";
export const SPEAKING_LINE_DESCRIPTION = "reply only, required. The line the learner answers.";
export const SPEAKING_LINE_TEXT_DESCRIPTION = "The line, in the language being learned. The voice speaks it and the card shows it.";
export const SPEAKING_LINE_MEANING_DESCRIPTION = "Optional. What the line means, in the language you explain in. Shown under the line.";
export const SPEAKING_LINE_SPEAKER_DESCRIPTION = "Optional. Who says the line, such as Waiter. Shown above it.";
export const SPEAKING_WORD_DESCRIPTION = "use_word only, required. The word the learner uses in a sentence of their own.";
export const SPEAKING_WORD_TEXT_DESCRIPTION = "The word as the learner should see it.";
export const SPEAKING_WORD_PRONUNCIATION_DESCRIPTION = "Optional. Its pronunciation.";
export const SPEAKING_WORD_MEANING_DESCRIPTION = "What it means, in the language you explain in.";

const text = (description: string) => ({ type: "string", pattern: "\\S", description });
/** A form for each target, or null for a target the sentence does not hold. */
const appearsAs = (description: string) => ({
  type: "array", minItems: 1, maxItems: MAX_SPEAKING_TARGET, description,
  items: { anyOf: [{ type: "string", pattern: "\\S" }, { type: "null" }] },
});

export const speakingQuestionSchema = {
  type: "object",
  properties: {
    target: { ...TARGET_SCHEMA, description: SPEAKING_TARGET_DESCRIPTION, minItems: 1, maxItems: MAX_SPEAKING_TARGET },
    task: { enum: [...TASKS], description: SPEAKING_TASK_DESCRIPTION },
    language: { type: "string", pattern: LANGUAGE_TAG_PATTERN, description: SPEAKING_LANGUAGE_DESCRIPTION },
    sentence: text(SPEAKING_SENTENCE_DESCRIPTION),
    pronunciation: text(SPEAKING_PRONUNCIATION_DESCRIPTION),
    appears_as: appearsAs(SPEAKING_APPEARS_AS_DESCRIPTION),
    alsoAccepted: {
      type: "array",
      maxItems: MAX_ACCEPTED,
      description: SPEAKING_ALSO_ACCEPTED_DESCRIPTION,
      items: {
        type: "object",
        properties: { sentence: text(SPEAKING_ACCEPTED_SENTENCE_DESCRIPTION), pronunciation: text(SPEAKING_ACCEPTED_PRONUNCIATION_DESCRIPTION), appears_as: appearsAs(SPEAKING_ACCEPTED_APPEARS_AS_DESCRIPTION) },
        required: ["sentence"],
        additionalProperties: false,
      },
    },
    meaning: text(SPEAKING_MEANING_DESCRIPTION),
    line: {
      type: "object",
      description: SPEAKING_LINE_DESCRIPTION,
      properties: { text: text(SPEAKING_LINE_TEXT_DESCRIPTION), meaning: text(SPEAKING_LINE_MEANING_DESCRIPTION), speaker: text(SPEAKING_LINE_SPEAKER_DESCRIPTION) },
      required: ["text"],
      additionalProperties: false,
    },
    word: {
      type: "object",
      description: SPEAKING_WORD_DESCRIPTION,
      properties: { text: text(SPEAKING_WORD_TEXT_DESCRIPTION), pronunciation: text(SPEAKING_WORD_PRONUNCIATION_DESCRIPTION), meaning: text(SPEAKING_WORD_MEANING_DESCRIPTION) },
      required: ["text", "meaning"],
      additionalProperties: false,
    },
  },
  required: ["target", "task", "language", "sentence"],
  additionalProperties: false,
} as const;

export const speakingAnswerSchema = {
  anyOf: (["answered", "skipped", "dont_know"] as const).map(status => ({
    type: "object",
    properties: { status: { const: status } },
    required: ["status"],
    additionalProperties: false,
  })),
} as const;

export const SPEAKING_UNAVAILABLE = "Speaking questions are off or Text-to-speech isn't set up, so they are unavailable. Assess this another way.";
export const SPEAKING_LESSON_ONLY = "Speaking questions are only available in language lessons.";
export const SPEAKING_PRACTICE_ONLY = "The speaking tool is only available in language practice sessions.";
export const SECOND_SPEAKING_PROBLEM = "The last question was a speaking question. Pose another kind of question first.";
export const SPEAKING_ANSWERED = "This speaking question is answered. Conclude it, then pose a new one.";
export const SECOND_SPEAKING = "The last question was a speaking question. Ask another kind of question first.";
export const NEEDS_MEANING = "A translate task needs payload.meaning: what the learner says, in the language you explain in.";
export const NEEDS_LINE = "A reply task needs payload.line: the line the learner answers.";
export const NEEDS_WORD = "A use_word task needs payload.word: the word the learner uses.";
export const LINE_ONLY_REPLY = "payload.line is only for a reply task.";
export const WORD_ONLY_USE_WORD = "payload.word is only for a use_word task.";
export const pronunciationNeeded = (field: string, notation: string) => `Give ${field}, in ${notation}. The card shows it after the first take.`;
export const speakingTooLong = (field: string, length: number, max: number) => `${field} has ${length} characters; keep it to at most ${max}.`;
export const acceptedRepeat = (index: number, text: string) => `alsoAccepted[${index}] repeats "${text}"; list each other sentence once and leave out payload.sentence.`;
export const speakingLanguageRefusal = (language: string, label: string, codes: string) => `payload.language "${language}" is not spoken by ${label}. Supported codes: ${codes}.`;
export const appearsAsCountRefusal = (field: string, count: number) => `${field} must have one entry per payload.target entry, in the same order (${count}).`;
export const wordNotInSentenceRefusal = (word: string, sentence: string, field: string) =>
  `${word} is not in ${sentence}. If it stands there in another form, name that form in ${field}. If that sentence does not hold the word, put null there.`;
export const formNotInSentenceRefusal = (word: string, form: string, sentence: string) =>
  `${word} appears as "${form}", but "${form}" is not in ${sentence}. Name the form exactly as it stands there, or put null if that sentence does not hold the word.`;

/** The dock's button that sends the answer: it reads "Submit answer" in a lesson and "Submit" in practice. */
export const submitButton = (inPractice: boolean) => (inPractice ? "Submit" : "Submit answer");

/** Answer refusals, shown to the learner. */
export const TAKES_LOST = "Your takes were lost when the app restarted. Record again.";
export const takeOneIsAnswer = (inPractice: boolean) => `Take 1 is your answer. Press ${submitButton(inPractice)} to send it.`;
export const TAKE_ONE_IS_ANSWER = takeOneIsAnswer(false);

/** What the grading says was and was not checked. */
export const CHECKED = "Which words the speech-to-text service wrote down, compared by spelling with your accepted sentences. Each target word was looked for in the form it takes in the closest accepted sentence.";
export const NOT_CHECKED = "Pronunciation, tones and how the words sounded. A target word when the take is close to no accepted sentence, or when the closest accepted sentence does not hold it.";
/** What the tutor reads for each target of take 1. */
export const TARGET_RESULTS: Record<TargetResult, string> = {
  heard: "heard",
  not_heard: "not heard",
  not_used: "not used in this accepted sentence",
  not_checked: "not checked: the learner used other words",
};

/** The result code of a target result text as the grading holds it; undefined for any other value. */
export function targetResultOf(text: unknown): TargetResult | undefined {
  return (Object.keys(TARGET_RESULTS) as TargetResult[]).find(result => TARGET_RESULTS[result] === text);
}

/** The language codes a voice model speaks, as the tutor and the refusals list them. */
export const codesOf = (model: ModelInfo) => model.languages.join(", ") || "none listed";

/** What the tutor sees: take 1 in full, later takes as one line each, and what was and was not checked. Throws when an
 * answered card's takes are gone, so the answer is saved with a grading error. */
export function gradeSpeaking(payload: SpeakingPayload, answer: SpeakingAnswer, takes: readonly TakeView[]): JsonValue {
  const { task } = payload;
  if (answer.status === "skipped") return { modality: "speaking", task, outcome: "skipped", assessment: "unassessed" };
  if (answer.status === "dont_know") return { modality: "speaking", task, outcome: "dont_know" };
  const first = takes[0];
  if (!first) throw new Error(TAKES_LOST);
  const { comparison } = first;
  return {
    modality: "speaking", task, outcome: "answered", checked: CHECKED, notChecked: NOT_CHECKED, takeCount: takes.length,
    take1: {
      heard: first.heard,
      seconds: Math.round(first.seconds * 10) / 10,
      targets: comparison.targets.map(({ word, result, form }) => ({ word, result: TARGET_RESULTS[result], ...(form !== undefined ? { lookedFor: form } : {}) })),
      closest: comparison.closest satisfies Closest,
      differences: comparison.differences.map(({ expected, heard }) => ({ expected, heard })),
    },
    laterTakes: takes.slice(1).map(take => laterTakeLine(take.index, take.comparison)),
  };
}

const toolDescription = `Pose a speaking question while teaching: the learner says a sentence out loud. The card records the learner, a speech-to-text service writes down what it heard, and the card shows and plays your natural sentence next to it. Set payload.task: "read_aloud" (read payload.sentence aloud), "repeat" (hear payload.sentence with no text shown, then say it), "translate" (say payload.meaning in the language being learned), "reply" (answer payload.line out loud) or "use_word" (say a sentence of their own with payload.word). Write the task in question. Commit payload.sentence, your natural sentence, before posing, and put other sentences you accept in payload.alsoAccepted. The tested words go in payload.target. When a target word stands in an accepted sentence in another form, or not at all, say so in that sentence's appears_as. This tool has no top-level target field. The learner may make up to ${MAX_TAKE_CALLS} takes: take 1 is the answer, later takes are practice. Before the first take the learner can press Skip or "I don't know". You receive what was heard in take 1, for each target word whether it was heard, not used or not checked, the words that differ from the closest accepted sentence, one line per later take, and what was and was not checked; or outcome "skipped" or "dont_know". Nothing about pronunciation or tones is checked. The call ends your turn.`;

/** The lines the teacher's and the practice tutor's notes share. */
const voiceModelLine = (model: ModelInfo) => `- The voice model is ${model.label}; it speaks these language codes: ${codesOf(model)}. Write payload.sentence and the reply line in one of them, at most ${MAX_SENTENCE} characters each. Prefer short, natural sentences.`;
const COMMIT_LINE = "- Commit payload.sentence before posing and list other sentences you accept in payload.alsoAccepted. The card compares the take with the closest one. When payload.language is zh or ja, give payload.pronunciation for each sentence; the card shows it after the first take.";
const APPEARS_AS_LINE = "- For each accepted sentence, check that each target word stands in it in its saved or dictionary form. When it stands there in another form, name that form in that sentence's appears_as: one entry per target, in order, with … between split parts. When the sentence does not hold a target word, put null at its place. The app refuses a pose that does neither.";
const RESULT_LINE = "- Read the result as words only. take1.heard is what the service wrote down. Each entry of take1.targets has a result. heard or not heard: the card looked for lookedFor, the form the word takes in the closest accepted sentence, in that text; this says nothing about how it sounded. not used or not checked: the learner said an accepted sentence without the word, or used other words, so the card makes no claim. Judge that word from take1.heard yourself. The comparison is by spelling, so a word that sounds the same but is written differently (他 and 她) can be marked: do not call that alone a mistake. checked and notChecked say what was and was not checked. Never praise or fault pronunciation or tones from this result.";

/** The teacher's note in the lesson kinds, or the practice tutor's in the practice kinds, while the switch is on and
 * speech is ready. */
export function speakingInstructions(model: ModelInfo, kind: "lesson" | "practice" = "lesson"): string {
  if (kind === "practice") return [
    "Speaking questions (speaking, in practice) let the learner say a sentence out loud. The card records the learner, a speech-to-text service writes down what it heard, and the card shows and plays your natural sentence next to it.",
    "- `speaking`: the learner says one sentence out loud. Use it while speaking questions are set up; the speaking rules in your instructions say how. The call ends your turn.",
    "- Tasks: pick the task from the word's next_spoken: translate for say_translate, reply for say_reply, use_word for say_own. Right after a spoken miss you may test the same word at once with repeat (say_repeat) or read_aloud (say_read).",
    "- Mix speaking questions with written and heard ones. Never two in a row: the app refuses a speaking question right after another.",
    voiceModelLine(model), COMMIT_LINE, APPEARS_AS_LINE, RESULT_LINE,
    "- Judge take 1: it is the answer, and it is saved on the word's spoken ladder. A word the card reads not heard is saved as a miss. A word not used in the accepted sentence is not saved. Later takes are practice: say what changed. Then conclude.",
    "- outcome \"skipped\": the learner chose not to speak, or speaking failed. It is not a miss and nothing is saved. Conclude with movedOn and test the word another way later.",
    "- outcome \"dont_know\": a genuine gap. Give the natural sentence and conclude with movedOn.",
  ].join("\n");
  return [
    "Speaking questions (speaking_question, while teaching) let the learner say a sentence out loud. The card records the learner, a speech-to-text service writes down what it heard, and the card shows and plays your natural sentence next to it.",
    "- Tasks: read_aloud, repeat and translate right after you teach something, on what you just taught. reply and use_word later in the lesson, on things taught earlier.",
    "- How often: about one question in five is a speaking question, more when the lesson goal is conversation. Never two in a row: the app refuses a speaking question right after another.",
    voiceModelLine(model), COMMIT_LINE, APPEARS_AS_LINE, RESULT_LINE,
    "- Judge take 1: it is the answer. Later takes are practice: say what changed.",
    "- outcome \"skipped\": the learner chose not to speak, or speaking failed. It is not a miss. Do not grade it, and assess the goal another way later. Do not pose another speaking question right away.",
    "- outcome \"dont_know\": a genuine gap. Give the natural sentence and go on.",
    "- Take 1 is saved on each target word's spoken ladder: as you judge it, a miss when the card reads not heard, and nothing for a word not used in the accepted sentence. Skip saves nothing.",
  ].join("\n");
}

/** The registration without the hooks that need the takes and the settings (see speaking-backend.ts). */
export const speakingDefinition = {
  id: SPEAKING_TYPE_ID,
  label: SPEAKING_LABEL,
  contractVersion: 1,
  showThinking: false,
  questionSchema: speakingQuestionSchema,
  answerSchema: speakingAnswerSchema,
  teach: { toolName: SPEAKING_TEACH_TOOL, description: toolDescription },
} satisfies PluginQuestionTypeDefinition;

const practiceToolDescription = `Poses one speaking question in a practice session: the learner says one sentence out loud and the card compares take 1 with your natural sentence. Pick the task from the word's next_spoken: translate for say_translate, reply for say_reply, use_word for say_own. Right after a spoken miss you may use repeat (say_repeat) or read_aloud (say_read) on the same word. Commit payload.sentence before posing. Put the one to ${MAX_SPEAKING_TARGET} words it tests in payload.target. The call ends your turn.`;

/** The practice payload: the lesson payload with the practice target (an id, or a form with its meaning, and "new" for
 * a second word with the letters of a saved one). */
const speakingPracticeSchema = {
  ...speakingQuestionSchema,
  properties: { ...speakingQuestionSchema.properties, target: { ...PRACTICE_TARGET_SCHEMA, description: SPEAKING_PRACTICE_TARGET_DESCRIPTION, minItems: 1, maxItems: MAX_SPEAKING_TARGET } },
} as const;

/** The practice problem type, without the checks that need the takes and the settings (see speaking-backend.ts). The
 * submission is the lesson answer. */
export const speakingPracticeDefinition = {
  id: SPEAKING_PRACTICE_TYPE_ID,
  label: SPEAKING_LABEL,
  contractVersion: 1,
  tool: { toolName: SPEAKING_PRACTICE_TOOL, description: practiceToolDescription },
  problemSchema: speakingPracticeSchema,
  submissionSchema: speakingAnswerSchema,
  // The card is the whole answer: no thinking box under it.
  showThinking: false,
};
