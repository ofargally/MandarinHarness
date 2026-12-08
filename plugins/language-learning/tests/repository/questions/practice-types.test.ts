import assert from "node:assert/strict";
import { it } from "node:test";
import { practiceType, registerPracticeType, type PracticeType } from "../../../src/repository/questions/practice-types.ts";
import { DRILL_TYPE_ID } from "../../../src/repository/questions/drill.ts";

const pick = { form: "read_pick", target: [{ form: "碗" }, { id: 8 }], options: [{ label: "bowl" }, { label: "cup" }], correctAnswer: "bowl" };
const typed = { form: "write_cued", target: [{ id: 7 }] };
const heard = { form: "hear_type", target: [{ id: 7 }], audio: { text: "我要一碗米饭", language: "zh" } };
const dialogue = { form: "hear_pick", target: [{ id: 7 }], options: [{ label: "rice" }, { label: "tea" }], correctAnswer: "rice",
  dialogue: { language: "zh", speakers: [{ role: "Waiter", voiceId: "v1" }, { role: "Guest", voiceId: "v2" }], lines: [{ speaker: "Waiter", text: "您要什么？" }, { speaker: "Guest", text: "一碗米饭。" }] } };

it("describes the drill once: its saved question type, declared words, the one key each answer judges, the answer text, thinking as evidence and slow playback as the help code sets", () => {
  const drill = practiceType(DRILL_TYPE_ID)!;
  assert.ok(drill, "practiceType finds the drill");
  assert.equal(drill.typeId, "drill");
  assert.equal(drill.thinking, "evidence");
  const rows: { payload: object; submission: object; answer: string | null; slow: boolean }[] = [
    { payload: pick, submission: { status: "answered", choice: "cup" }, answer: "cup", slow: false },
    { payload: typed, submission: { status: "answered", text: "碗" }, answer: "碗", slow: false },
    { payload: heard, submission: { status: "answered", text: "我要一碗米饭", playbackRates: [1, 0.75] }, answer: "我要一碗米饭", slow: true },
    { payload: heard, submission: { status: "answered", text: "我要", playbackRates: [1] }, answer: "我要", slow: false },
    { payload: dialogue, submission: { status: "answered", choice: "rice", playbackRates: [1] }, answer: "rice", slow: false },
    { payload: heard, submission: { status: "audio_unavailable" }, answer: null, slow: false },
  ];
  for (const { payload, submission, answer, slow } of rows) {
    const name = JSON.stringify(submission);
    const read = drill.read(payload)!;
    assert.ok(read, name);
    // A drill that plays a dialogue saves the question type dialogue.
    assert.equal(drill.questionType(read), payload === dialogue ? "dialogue" : "drill", name);
    assert.deepEqual(drill.declared(payload), (payload as { target: unknown }).target, name);
    assert.deepEqual(drill.judged(read, submission), answer === null ? null : { key: "all", form: (payload as { form: string }).form, target: (payload as { target: unknown }).target }, name);
    if (answer !== null) assert.equal(drill.answerText(read, submission), answer, name);
    assert.equal(drill.dontKnow(submission), false, name);
    assert.equal(drill.codeHelp(read, submission), slow, name);
  }
});

it("reads a drill's \"I don't know\" as a first answer that owes a retest: on one word it is the press marker, on several it gives no answer text", () => {
  const drill = practiceType(DRILL_TYPE_ID)!;
  const press = { status: "answered", dontKnow: true };
  const one = drill.read(typed)!, several = drill.read(pick)!;
  assert.equal(drill.dontKnow(press), true);
  assert.equal(drill.dontKnow({ status: "answered", text: "碗" }), false);
  assert.deepEqual(drill.judged(one, press), { key: "all", form: "write_cued", target: [{ id: 7 }] }, "a press is the key's first answer");
  assert.equal(drill.answerText(one, press), '(pressed "I don\'t know")');
  assert.equal(drill.answerText(several, press), null, "a press on several words is no evidence");
  assert.equal(drill.codeHelp(drill.read(heard)!, { ...press, playbackRates: [0.75] }), true);
});

it("reads a saved drill pose only when its form is one of the six forms, and declares its target whatever the form", () => {
  const drill = practiceType(DRILL_TYPE_ID)!;
  assert.equal(drill.read({ form: "listen", target: [{ id: 1 }] }), null);
  assert.equal(drill.read(null), null);
  assert.equal(drill.read([]), null);
  assert.deepEqual(drill.declared({ form: "listen", target: [{ id: 1 }] }), [{ id: 1 }]);
  assert.equal(drill.declared({ form: "write_free" }), undefined);
  assert.equal(drill.declared("x"), undefined);
});

it("finds a type by its id and no other: an unknown id gives undefined; a type registered in a test is found until it is removed", () => {
  assert.equal(practiceType("dictation"), undefined);
  assert.equal(practiceType(undefined), undefined);
  const fake: PracticeType = { typeId: "fake_type", read: p => p as object, questionType: () => "lesson", declared: () => [], judged: () => null,
    answerText: () => "", thinking: "context", dontKnow: () => false, codeHelp: () => false };
  const remove = registerPracticeType(fake);
  assert.equal(practiceType("fake_type"), fake);
  assert.throws(() => registerPracticeType(fake), /already/);
  remove();
  assert.equal(practiceType("fake_type"), undefined);
});

it("a hinge tap on a token marked new and a dictogloss word marked new pass \"new\" to their code rows", () => {
  const hinge = practiceType("hinge_reading")!;
  const payload = { target: [{ id: 1 }], language: "ar", questions: [], text: [[{ w: "خاتم", meaning: "ring" }, { w: "ذهب", meaning: "gold", new: true }]] };
  assert.deepEqual(hinge.codeObservations!(payload, { status: "answered", question: 1, choice: "x", tapped: ["ذهب", "خاتم"] }, []).map(o => o.entry),
    [{ form: "ذهب", meaning: "gold", new: true }, { form: "خاتم", meaning: "ring" }]);
  const dictogloss = practiceType("dictogloss")!;
  const passage = { target: [{ form: "ذهب", meaning: "gold", new: true }, { form: "خاتم", meaning: "ring" }, { id: 4 }], passage: { text: "خاتم ذهب", language: "ar" } };
  assert.deepEqual(dictogloss.codeObservations!(passage, { status: "answered", rebuild: "x" }, []).map(o => o.entry),
    [{ form: "ذهب", meaning: "gold", new: true }, { form: "خاتم", meaning: "ring" }, { id: 4 }]);
});

it("passes the saved processing result to answerText; the four other types read nothing from it", () => {
  const drill = practiceType(DRILL_TYPE_ID)!;
  assert.equal(drill.answerText(drill.read(typed)!, { status: "answered", text: "碗" }, { anything: true }), "碗");
});

it("describes the speaking practice question: its question type, declared words, one key at the task's spoken form, take 1 as the answer text, thinking as context", () => {
  const speaking = practiceType("speaking_practice")!;
  assert.ok(speaking, "practiceType finds it");
  assert.equal(speaking.thinking, "context");
  const target = [{ id: 3 }, { form: "café", meaning: "coffee" }];
  const tasks: [string, string][] = [["read_aloud", "say_read"], ["repeat", "say_repeat"], ["translate", "say_translate"], ["reply", "say_reply"], ["use_word", "say_own"]];
  const processing = { modality: "speaking", task: "translate", outcome: "answered", take1: { heard: "Quiero un café", targets: [] } };
  for (const [task, form] of tasks) {
    const payload = { task, target, language: "es", sentence: "Quiero un café." };
    const read = speaking.read(payload)!;
    assert.ok(read, task);
    assert.equal(speaking.questionType(read), "speaking");
    assert.deepEqual(speaking.declared(payload), target);
    assert.deepEqual(speaking.judged(read, { status: "answered" }), { key: "all", form, target }, task);
    assert.deepEqual(speaking.judged(read, { status: "dont_know" }), { key: "all", form, target }, task);
    assert.equal(speaking.judged(read, { status: "skipped" }), null, task);
  }
  const read = speaking.read({ task: "translate", target, language: "es", sentence: "Quiero un café." })!;
  assert.equal(speaking.read({ task: "describe", target }), null, "an unknown task");
  assert.equal(speaking.read({ task: "translate" }), null, "no target");
  assert.equal(speaking.answerText(read, { status: "answered" }, processing), "Quiero un café");
  assert.equal(speaking.answerText(read, { status: "answered" }, { ...processing, take1: { heard: " ", targets: [] } }), "(nothing heard)");
  assert.equal(speaking.answerText(read, { status: "answered" }, undefined), null, "a processing error: no evidence");
  assert.equal(speaking.answerText(read, { status: "dont_know" }, { modality: "speaking", task: "translate", outcome: "dont_know" }), '(pressed "I don\'t know")');
  assert.equal(speaking.dontKnow({ status: "dont_know" }), true);
  assert.equal(speaking.dontKnow({ status: "answered" }), false);
  assert.equal(speaking.codeHelp(read, { status: "answered" }, processing), false);
  assert.deepEqual(speaking.codeObservations!(read, { status: "dont_know" }, []), [
    { entry: { id: 3 }, quote: '(pressed "I don\'t know")', claim: "dont_know" },
    { entry: { form: "café", meaning: "coffee" }, quote: '(pressed "I don\'t know")', claim: "dont_know" },
  ]);
  assert.deepEqual(speaking.codeObservations!(read, { status: "answered" }, []), []);
  assert.deepEqual(speaking.spoken!(read, { ...processing, take1: { heard: "Quiero un café", targets: [{ word: "x", result: "heard", lookedFor: "x" }, { word: "café", result: "not heard", lookedFor: "café" }] } }),
    [{ entry: { id: 3 }, result: "heard", lookedFor: "x" }, { entry: { form: "café", meaning: "coffee" }, result: "not heard", lookedFor: "café" }]);
});
