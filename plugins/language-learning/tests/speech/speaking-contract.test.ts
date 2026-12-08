import assert from "node:assert/strict";
import { test } from "node:test";
import { Compile } from "typebox/compile";
import {
  CHECKED, NOT_CHECKED, PRONUNCIATION_LANGUAGES, SPEAKING_TYPE_ID, TAKE_ONE_IS_ANSWER, TAKES_LOST, TARGET_RESULTS, TASK_LABELS, TASKS, targetResultOf,
  appearsAsCountRefusal, formNotInSentenceRefusal, wordNotInSentenceRefusal,
  gradeSpeaking, speakingAnswerSchema, speakingDefinition, speakingInstructions, speakingQuestionSchema,
  type SpeakingPayload,
} from "../../src/speech/speaking-contract.ts";
import { speakingAnswerProblems, speakingProblems, speakingTargetFormProblems } from "../../src/speech/speaking-checks.ts";
import { compareTake } from "../../src/speech/speaking-compare.ts";
import type { TakeView } from "../../src/speech/speaking-takes.ts";

const question = Compile(speakingQuestionSchema);
const answer = Compile(speakingAnswerSchema);
const MODEL = { id: "m", label: "Voice model", maxTextLength: 1000, languages: ["de", "zh", "ja"] };

const base = { target: [{ form: "Kaffee" }], language: "de", sentence: "Ich hätte gern einen Kaffee." };
const VALID: Record<string, SpeakingPayload> = {
  read_aloud: { ...base, task: "read_aloud", meaning: "I'd like a coffee." },
  repeat: { ...base, task: "repeat", alsoAccepted: [{ sentence: "Einen Kaffee, bitte." }] },
  translate: { ...base, task: "translate", meaning: "I'd like a coffee." },
  reply: { ...base, task: "reply", line: { text: "Was möchten Sie trinken?", meaning: "What would you like to drink?", speaker: "Waiter" } },
  use_word: { ...base, task: "use_word", word: { text: "Kaffee", meaning: "coffee" } },
};
const zh: SpeakingPayload = { target: [{ form: "茶" }], task: "read_aloud", language: "zh", sentence: "我想要一杯茶。", pronunciation: "Wǒ xiǎng yào yì bēi chá." };

test("names the speaking question, its tasks and labels, teach only and without thinking", () => {
  assert.equal(SPEAKING_TYPE_ID, "speaking");
  assert.deepEqual([...TASKS], ["read_aloud", "repeat", "translate", "reply", "use_word"]);
  assert.deepEqual(TASK_LABELS, { read_aloud: "Read it aloud", repeat: "Repeat", translate: "Translate", reply: "Reply", use_word: "Use the word" });
  assert.deepEqual([...PRONUNCIATION_LANGUAGES], ["zh", "ja"]);
  assert.equal(speakingDefinition.id, "speaking");
  assert.equal(speakingDefinition.label, "Speaking question");
  assert.equal(speakingDefinition.contractVersion, 1);
  assert.equal(speakingDefinition.showThinking, false);
  assert.equal("probe" in speakingDefinition, false);
  assert.equal(speakingDefinition.teach.toolName, "speaking_question");
  assert.match(speakingDefinition.teach.description, /^Pose a speaking question while teaching: the learner says a sentence out loud\./);
  assert.match(speakingDefinition.teach.description, /The call ends your turn\.$/);
});

test("the schema accepts one valid payload per task and refuses bad shapes", () => {
  for (const [task, payload] of Object.entries(VALID)) assert.equal(question.Check(payload), true, task);
  assert.equal(question.Check(zh), true);
  for (const bad of [
    { ...base, task: "read_aloud", target: [] },
    { ...base, task: "read_aloud", target: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }] },
    { ...base, task: "sing" },
    { ...base, task: "read_aloud", language: "German" },
    { ...base, task: "read_aloud", sentence: " " },
    { ...base, task: "read_aloud", extra: 1 },
    { target: base.target, task: "read_aloud", language: "de" },
    { ...base, task: "read_aloud", alsoAccepted: Array.from({ length: 6 }, (_, i) => ({ sentence: `Satz ${i}` })) },
    { ...base, task: "read_aloud", alsoAccepted: [{ sentence: "x", extra: 1 }] },
    { ...base, task: "reply", line: { text: "x", extra: 1 } },
    { ...base, task: "use_word", word: { text: "Kaffee" } },
  ]) assert.equal(question.Check(bad), false, JSON.stringify(bad));
});

test("the schema takes appears_as on the sentence and on each accepted sentence: a form or null per target, up to 3", () => {
  const de = { ...base, task: "read_aloud", target: [{ form: "haben" }] };
  for (const good of [
    { ...de, appears_as: ["hätte"] },
    { ...de, appears_as: [null] },
    { ...de, target: [{ form: "haben" }, { form: "Kaffee" }], appears_as: ["hätte", "Kaffee"] },
    { ...de, appears_as: ["hätte"], alsoAccepted: [{ sentence: "Einen Kaffee, bitte.", appears_as: [null] }] },
    { ...de, appears_as: ["kaufe … ein"] },
  ]) assert.equal(question.Check(good), true, JSON.stringify(good));
  for (const bad of [
    { ...de, appears_as: [""] },
    { ...de, appears_as: [" "] },
    { ...de, appears_as: [] },
    { ...de, appears_as: "hätte" },
    { ...de, appears_as: [1] },
    { ...de, appears_as: ["a", "b", "c", "d"] },
    { ...de, alsoAccepted: [{ sentence: "Einen Kaffee, bitte.", appears_as: [""] }] },
    { ...de, alsoAccepted: [{ sentence: "Einen Kaffee, bitte.", appears_as: [false] }] },
  ]) assert.equal(question.Check(bad), false, JSON.stringify(bad));
});

test("appears_as needs one entry per target, in order, on the sentence and on each accepted sentence", () => {
  const two: SpeakingPayload = { ...VALID.read_aloud!, target: [{ form: "haben" }, { form: "Kaffee" }], appears_as: ["hätte"], alsoAccepted: [{ sentence: "Einen Kaffee, bitte.", appears_as: [null, "Kaffee", "x"] }] };
  assert.deepEqual(speakingProblems(two, MODEL), [appearsAsCountRefusal("payload.appears_as", 2), appearsAsCountRefusal("payload.alsoAccepted[0].appears_as", 2)]);
  assert.equal(appearsAsCountRefusal("payload.appears_as", 2), "payload.appears_as must have one entry per payload.target entry, in the same order (2).");
});

const haben = [{ word: "haben", keys: ["haben"] }];
const dePose = (overrides: Partial<SpeakingPayload>): SpeakingPayload => ({ target: [{ form: "haben" }], task: "read_aloud", language: "de", sentence: "Ich hätte gern einen Kaffee.", ...overrides });

test("with no form named, the saved or dictionary form must stand in the sentence; the refusal says what to add", () => {
  assert.deepEqual(speakingTargetFormProblems(dePose({}), haben), [wordNotInSentenceRefusal("haben", "payload.sentence", "payload.appears_as")]);
  assert.equal(wordNotInSentenceRefusal("haben", "payload.sentence", "payload.appears_as"),
    "haben is not in payload.sentence. If it stands there in another form, name that form in payload.appears_as. If that sentence does not hold the word, put null there.");
  assert.deepEqual(speakingTargetFormProblems(dePose({ sentence: "Wir haben Zeit." }), haben), []);
  assert.deepEqual(speakingTargetFormProblems(dePose({ appears_as: ["hätte"], alsoAccepted: [{ sentence: "Einen Kaffee, bitte." }] }), haben),
    [wordNotInSentenceRefusal("haben", "payload.alsoAccepted[0].sentence", "payload.alsoAccepted[0].appears_as")]);
});

test("a named form must stand in its sentence; null marks a sentence without the word", () => {
  assert.deepEqual(speakingTargetFormProblems(dePose({ appears_as: ["hätte"] }), haben), []);
  assert.deepEqual(speakingTargetFormProblems(dePose({ appears_as: ["hatte"] }), haben), [formNotInSentenceRefusal("haben", "hatte", "payload.sentence")]);
  assert.equal(formNotInSentenceRefusal("haben", "hatte", "payload.sentence"),
    'haben appears as "hatte", but "hatte" is not in payload.sentence. Name the form exactly as it stands there, or put null if that sentence does not hold the word.');
  assert.deepEqual(speakingTargetFormProblems(dePose({ appears_as: ["hätte"], alsoAccepted: [{ sentence: "Einen Kaffee, bitte.", appears_as: [null] }] }), haben), []);
  assert.deepEqual(speakingTargetFormProblems(dePose({ appears_as: [null] }), haben), [], "the main sentence may be marked too");
});

test("a split form stands when its parts are in one sentence, in either order", () => {
  const shop = [{ word: "einkaufen", keys: ["einkaufen"] }];
  const pose = (form: string) => dePose({ target: [{ form: "einkaufen" }], sentence: "Ich kaufe heute Brot ein.", appears_as: [form] });
  assert.deepEqual(speakingTargetFormProblems(pose("kaufe … ein"), shop), []);
  assert.deepEqual(speakingTargetFormProblems(pose("ein … kaufe"), shop), []);
  assert.deepEqual(speakingTargetFormProblems(pose("kaufe … aus"), shop), [formNotInSentenceRefusal("einkaufen", "kaufe … aus", "payload.sentence")]);
});

test("Mandarin with no form named passes when the word or one of its spellings stands in each sentence", () => {
  const tea = [{ word: "茶", keys: ["茶", "荼"] }];
  assert.deepEqual(speakingTargetFormProblems({ ...zh, alsoAccepted: [{ sentence: "请给我一杯荼。", pronunciation: "x" }] }, tea), []);
  assert.deepEqual(speakingTargetFormProblems({ ...zh, alsoAccepted: [{ sentence: "请给我一杯水。", pronunciation: "x" }] }, tea),
    [wordNotInSentenceRefusal("茶", "payload.alsoAccepted[0].sentence", "payload.alsoAccepted[0].appears_as")]);
  for (const payload of Object.values(VALID)) assert.deepEqual(speakingTargetFormProblems(payload, [{ word: "Kaffee", keys: ["kaffee"] }]), [], payload.task);
});

test("no check when the target words do not line up with the target entries", () => {
  assert.deepEqual(speakingTargetFormProblems(dePose({}), []), []);
});

test("the answer is answered, skipped or dont_know, and holds nothing else", () => {
  for (const status of ["answered", "skipped", "dont_know"]) assert.equal(answer.Check({ status }), true, status);
  for (const bad of [{}, { status: "done" }, { status: "answered", transcript: "x" }, { status: "answered", audio: "AAAA" }]) assert.equal(answer.Check(bad), false, JSON.stringify(bad));
});

test("each valid payload has no problems", () => {
  for (const [task, payload] of Object.entries(VALID)) assert.deepEqual(speakingProblems(payload, MODEL), [], task);
  assert.deepEqual(speakingProblems(zh, MODEL), []);
});

test("each task's own fields are required there and refused elsewhere", () => {
  assert.deepEqual(speakingProblems({ ...VALID.translate!, meaning: undefined }, MODEL), ["A translate task needs payload.meaning: what the learner says, in the language you explain in."]);
  assert.deepEqual(speakingProblems({ ...VALID.reply!, line: undefined }, MODEL), ["A reply task needs payload.line: the line the learner answers."]);
  assert.deepEqual(speakingProblems({ ...VALID.use_word!, word: undefined }, MODEL), ["A use_word task needs payload.word: the word the learner uses."]);
  for (const task of ["read_aloud", "repeat", "translate", "use_word"] as const)
    assert.ok(speakingProblems({ ...VALID[task]!, line: { text: "Hallo." } }, MODEL).includes("payload.line is only for a reply task."), task);
  for (const task of ["read_aloud", "repeat", "translate", "reply"] as const)
    assert.ok(speakingProblems({ ...VALID[task]!, word: { text: "Kaffee", meaning: "coffee" } }, MODEL).includes("payload.word is only for a use_word task."), task);
});

test("zh and ja need a pronunciation on the sentence and on each accepted sentence, in the profile's notation", () => {
  assert.deepEqual(speakingProblems({ ...zh, pronunciation: undefined }, MODEL), ["Give payload.pronunciation, in pinyin with tone marks. The card shows it after the first take."]);
  assert.deepEqual(speakingProblems({ ...zh, alsoAccepted: [{ sentence: "请给我一杯茶。", pronunciation: "Qǐng gěi wǒ yì bēi chá." }, { sentence: "一杯茶。" }] }, MODEL),
    ["Give payload.alsoAccepted[1].pronunciation, in pinyin with tone marks. The card shows it after the first take."]);
  const ja: SpeakingPayload = { target: [{ form: "お茶" }], task: "repeat", language: "ja", sentence: "お茶をください。" };
  assert.deepEqual(speakingProblems(ja, MODEL), ["Give payload.pronunciation, in kana in brackets. The card shows it after the first take."]);
  assert.deepEqual(speakingProblems({ ...ja, pronunciation: "おちゃをください。" }, MODEL), []);
  assert.deepEqual(speakingProblems({ ...VALID.read_aloud!, alsoAccepted: [{ sentence: "Einen Kaffee, bitte." }] }, MODEL), [], "optional in other languages");
  assert.deepEqual(speakingProblems({ ...zh, language: "zh-TW" }, MODEL), [], "a region keeps the base language's rule");
  assert.equal(speakingProblems({ ...zh, language: "zh-TW", pronunciation: undefined }, MODEL).length, 1);
});

test("texts over their limit are refused with their length", () => {
  const long = (n: number) => "a".repeat(n);
  assert.deepEqual(speakingProblems({ ...VALID.read_aloud!, sentence: long(300) }, MODEL), []);
  assert.deepEqual(speakingProblems({ ...VALID.read_aloud!, sentence: long(301) }, MODEL), ["payload.sentence has 301 characters; keep it to at most 300."]);
  assert.deepEqual(speakingProblems({ ...VALID.read_aloud!, sentence: "茶".repeat(301) }, MODEL), ["payload.sentence has 301 characters; keep it to at most 300."], "counted in code points");
  assert.deepEqual(speakingProblems({ ...zh, pronunciation: long(301) }, MODEL), ["payload.pronunciation has 301 characters; keep it to at most 300."]);
  assert.deepEqual(speakingProblems({ ...VALID.read_aloud!, meaning: long(301) }, MODEL), ["payload.meaning has 301 characters; keep it to at most 300."]);
  assert.deepEqual(speakingProblems({ ...VALID.read_aloud!, alsoAccepted: [{ sentence: long(301) }] }, MODEL), ["payload.alsoAccepted[0].sentence has 301 characters; keep it to at most 300."]);
  assert.deepEqual(speakingProblems({ ...VALID.read_aloud!, alsoAccepted: [{ sentence: "Einen Kaffee, bitte.", pronunciation: long(300) }] }, MODEL), []);
  assert.deepEqual(speakingProblems({ ...zh, alsoAccepted: [{ sentence: "请给我一杯茶。", pronunciation: long(301) }] }, MODEL), ["payload.alsoAccepted[0].pronunciation has 301 characters; keep it to at most 300."]);
  assert.deepEqual(speakingProblems({ ...VALID.reply!, line: { text: long(301), meaning: long(301), speaker: long(41) } }, MODEL), [
    "payload.line.text has 301 characters; keep it to at most 300.",
    "payload.line.meaning has 301 characters; keep it to at most 300.",
    "payload.line.speaker has 41 characters; keep it to at most 40.",
  ]);
  assert.deepEqual(speakingProblems({ ...VALID.use_word!, word: { text: long(51), meaning: long(201) } }, MODEL), [
    "payload.word.text has 51 characters; keep it to at most 50.",
    "payload.word.meaning has 201 characters; keep it to at most 200.",
  ]);
});

test("the sentence and the reply line must be speakable", () => {
  assert.deepEqual(speakingProblems({ ...VALID.read_aloud!, sentence: "…!" }, MODEL), ["payload.sentence: The spoken text has no letters or digits."]);
  assert.deepEqual(speakingProblems({ ...VALID.reply!, line: { text: "\u0007Hallo" } }, MODEL), ["payload.line.text: The spoken text contains control characters."]);
});

test("each accepted sentence must be speakable, as the sentence must", () => {
  assert.deepEqual(speakingProblems({ ...VALID.read_aloud!, alsoAccepted: [{ sentence: "Hallo\u0007 Welt" }] }, MODEL), ["payload.alsoAccepted[0].sentence: The spoken text contains control characters."]);
});

test("a language the voice model does not speak is refused with the supported codes", () => {
  assert.deepEqual(speakingProblems({ ...VALID.read_aloud!, language: "fr" }, MODEL), ['payload.language "fr" is not spoken by Voice model. Supported codes: de, zh, ja.']);
  assert.deepEqual(speakingProblems({ ...VALID.read_aloud!, language: "fr" }, { ...MODEL, languages: [] }), ['payload.language "fr" is not spoken by Voice model. Supported codes: none listed.']);
  assert.deepEqual(speakingProblems({ ...VALID.read_aloud!, language: "de-AT" }, MODEL), []);
});

test("an accepted sentence that repeats the main one or another is refused", () => {
  assert.deepEqual(speakingProblems({ ...VALID.read_aloud!, alsoAccepted: [{ sentence: " ich hätte gern einen kaffee. " }] }, MODEL),
    ['alsoAccepted[0] repeats "ich hätte gern einen kaffee."; list each other sentence once and leave out payload.sentence.']);
  assert.deepEqual(speakingProblems({ ...VALID.read_aloud!, alsoAccepted: [{ sentence: "Einen Kaffee, bitte." }, { sentence: "Einen  Kaffee, BITTE." }] }, MODEL),
    ['alsoAccepted[1] repeats "Einen  Kaffee, BITTE."; list each other sentence once and leave out payload.sentence.']);
});

test("an answer needs take 1 when answered, and no takes when skipped or not known", () => {
  assert.deepEqual(speakingAnswerProblems({ status: "answered" }, 1), []);
  assert.deepEqual(speakingAnswerProblems({ status: "answered" }, 3), []);
  assert.deepEqual(speakingAnswerProblems({ status: "answered" }, 0), [TAKES_LOST]);
  assert.deepEqual(speakingAnswerProblems({ status: "skipped" }, 0), []);
  assert.deepEqual(speakingAnswerProblems({ status: "dont_know" }, 0), []);
  assert.deepEqual(speakingAnswerProblems({ status: "skipped" }, 1), [TAKE_ONE_IS_ANSWER]);
  assert.deepEqual(speakingAnswerProblems({ status: "dont_know" }, 2), [TAKE_ONE_IS_ANSWER]);
  assert.equal(TAKES_LOST, "Your takes were lost when the app restarted. Record again.");
  assert.equal(TAKE_ONE_IS_ANSWER, "Take 1 is your answer. Press Submit answer to send it.");
  assert.deepEqual(speakingAnswerProblems({ status: "skipped" }, 1, true), ["Take 1 is your answer. Press Submit to send it."], "the button reads Submit in practice");
});

test("a target result text reads back as its result code; any other value as none", () => {
  for (const [code, text] of Object.entries(TARGET_RESULTS)) assert.equal(targetResultOf(text), code, text);
  for (const other of ["heard ", "not_heard", "", undefined, null, 1]) assert.equal(targetResultOf(other), undefined, String(other));
});

const takeOf = (index: number, heard: string, seconds = 2.3): TakeView => ({
  index, seconds, heard, words: [],
  comparison: compareTake({ heard, sentence: zh.sentence, pronunciation: zh.pronunciation, alsoAccepted: [{ sentence: "请给我一杯茶。" }], targets: [{ word: "茶", keys: ["茶"] }], language: "zh" }),
});

test("the grading of an answer with one take holds take 1 and what was and was not checked", () => {
  const graded = gradeSpeaking(zh, { status: "answered" }, [takeOf(1, "我想要一杯叉。", 2.3)]);
  assert.deepEqual(graded, {
    modality: "speaking", task: "read_aloud", outcome: "answered", checked: CHECKED, notChecked: NOT_CHECKED, takeCount: 1,
    take1: { heard: "我想要一杯叉。", seconds: 2.3, targets: [{ word: "茶", result: "not heard", lookedFor: "茶" }], closest: "sentence", differences: [{ expected: "茶", heard: "叉" }] },
    laterTakes: [],
  });
});

test("the tutor sees each target as heard, not heard, not used or not checked, with the form looked for", () => {
  const de: SpeakingPayload = { target: [{ form: "haben" }], task: "read_aloud", language: "de", sentence: "Ich hätte gern einen Kaffee.", alsoAccepted: [{ sentence: "Einen Kaffee, bitte." }] };
  const haben = [{ word: "haben", keys: ["haben"] }];
  const graded = (heard: string) => {
    const comparison = compareTake({ heard, sentence: de.sentence, appearsAs: ["hätte"], alsoAccepted: [{ sentence: "Einen Kaffee, bitte.", appearsAs: [null] }], targets: haben, language: "de" });
    return (gradeSpeaking(de, { status: "answered" }, [{ index: 1, seconds: 2, heard, words: [], comparison }]) as { take1: { targets: unknown[] } }).take1.targets;
  };
  assert.deepEqual(graded("Ich hätte gern einen Kaffee."), [{ word: "haben", result: "heard", lookedFor: "hätte" }]);
  assert.deepEqual(graded("Ich hatte gern einen Kaffee."), [{ word: "haben", result: "not heard", lookedFor: "hätte" }]);
  assert.deepEqual(graded("Einen Kaffee, bitte."), [{ word: "haben", result: "not used in this accepted sentence" }]);
  assert.deepEqual(graded("Das Wetter ist heute schön."), [{ word: "haben", result: "not checked: the learner used other words" }]);
});

test("later takes become one line each", () => {
  const graded = gradeSpeaking(zh, { status: "answered" }, [takeOf(1, "我想要一杯叉。"), takeOf(2, "我想要一杯茶。"), takeOf(3, "你好吗")]) as { takeCount: number; laterTakes: string[] };
  assert.equal(graded.takeCount, 3);
  assert.deepEqual(graded.laterTakes, ["Take 2: all target words heard; same as the closest sentence.", "Take 3: target words not checked; no accepted sentence is close."]);
});

test("a skipped question is unassessed and a dont_know answer carries the press only", () => {
  assert.deepEqual(gradeSpeaking(VALID.translate!, { status: "skipped" }, []), { modality: "speaking", task: "translate", outcome: "skipped", assessment: "unassessed" });
  assert.deepEqual(gradeSpeaking(VALID.reply!, { status: "dont_know" }, []), { modality: "speaking", task: "reply", outcome: "dont_know" });
});

test("an answered grading without take 1 fails with the takes-lost text", () => {
  assert.throws(() => gradeSpeaking(zh, { status: "answered" }, []), { message: TAKES_LOST });
});

test("the teacher's instructions name the voice model and its codes", () => {
  const text = speakingInstructions(MODEL);
  assert.match(text, /^Speaking questions \(speaking_question, while teaching\) let the learner say a sentence out loud\./);
  assert.ok(text.includes("- The voice model is Voice model; it speaks these language codes: de, zh, ja. Write payload.sentence"));
  assert.ok(speakingInstructions({ ...MODEL, languages: [] }).includes("it speaks these language codes: none listed."));
  assert.ok(text.endsWith("- Take 1 is saved on each target word's spoken ladder: as you judge it, a miss when the card reads not heard, and nothing for a word not used in the accepted sentence. Skip saves nothing."));
});
