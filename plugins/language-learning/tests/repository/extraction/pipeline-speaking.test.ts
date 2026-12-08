// Speaking answers.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { ChatRecord } from "learnharness-plugin-api";
import type { Store } from "../../../src/repository/db/store.ts";
import { ladderView } from "../../../src/repository/tools.ts";
import { formKey } from "../../../src/repository/words/normalize.ts";
import { speakingConclude as practiceSpeakingConclude, speakingPayload, speakingPose as practiceSpeakingPose, speakingResult, speakingSubmit, lessonSpeakingPose, lessonSpeakingReply } from "../questions/speaking-fixtures.ts";
import { PRACTICE, harness, resolveSame, teacher } from "./pipeline-harness.ts";

/** A lesson speaking question and its answer with this grading result. */
const speakingPose = (id: string, payload: object) => lessonSpeakingPose(id, payload, "Dilo.", 1);
const speakingReply = (id: string, answer: object, result: object) => lessonSpeakingReply(id, answer, { result });
const extractedSpoken = (message_id: string, used_form: string, quote: string, outcome = "right", help = "none") => ({ message_id, modality: "spoke", task: "free_recall", help, outcome, used_form, quote });

it("saves a lesson speaking answer on the spoken ladder: a heard word as the tutor judged it, a not heard word as a miss, a word not used as nothing", async t => {
  const heard = "Quiero un cafe y un te";
  let extracted: unknown[] = [];
  const h = harness([], (def, given) => {
    if (def === "extract-v1") return { items: extracted };
    if (def === "resolve-v1") return resolveSame(given);
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  h.store.saveBatch("old", "x0", ["café", "té", "agua", "pan"].map(form => ({ ref: form, language: "es", kind: "word", form, form_key: formKey(form, "es"), meaning: form })), []);
  const [cafe, te, agua, pan] = ["café", "té", "agua", "pan"].map(form => h.store.itemByKey("es", formKey(form, "es"))!.id) as [number, number, number, number];
  const target = [{ id: cafe }, { id: te }, { id: agua }, { id: pan }];
  const payload = { task: "translate", target, language: "es", sentence: "Quiero un café y un té.", meaning: "I want a coffee and a tea." };
  const result = { modality: "speaking", task: "translate", outcome: "answered", takeCount: 2,
    take1: { heard, seconds: 2, targets: [{ word: "café", result: "heard", lookedFor: "café" }, { word: "té", result: "not heard", lookedFor: "té" },
      { word: "agua", result: "not used in this accepted sentence" }, { word: "pan", result: "not checked: the learner used other words" }], closest: "sentence", differences: [] },
    laterTakes: ["Take 2: all target words heard; same as the closest sentence."] };
  extracted = [
    { id: cafe, basis: "tested", observations: [{ ...extractedSpoken("r-s1", "cafe", "cafe", "right", "primed"), spelling: true }] },
    { id: te, basis: "tested", observations: [extractedSpoken("r-s1", "te", "te")] },
    { id: agua, basis: "tested", observations: [extractedSpoken("r-s1", "cafe", "cafe")] },
  ];
  h.record.messages = [speakingPose("s1", payload), speakingReply("s1", { status: "answered" }, result), teacher("t1", "¡Muy bien!")] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  const row = (item: number) => h.store.allObservations(item).map(o => [o.message_id, o.modality, o.task, o.question_form, o.question_type, o.help, o.outcome, o.used_form]);
  assert.deepEqual(row(cafe), [["r-s1", "spoke", "cued_recall", "say_translate", "speaking", "none", "right", "café"]], "heard: the tutor's judgement, primed set to none, the form looked for");
  assert.deepEqual(row(te), [["r-s1", "spoke", "cued_recall", "say_translate", "speaking", "none", "wrong", "te"]], "not heard: a miss");
  assert.deepEqual(row(agua), [], "not used: nothing");
  assert.deepEqual(row(pan), [], "not checked, nothing from the extractor: nothing");
  assert.equal(h.store.aliases(cafe).length, 0, "a spoken row is never a spelling");
  assert.equal(h.store.schedule(cafe)!.reps, 1, "a spoken row moves the word's schedule");
  assert.equal(h.store.schedule(te)!.reps, 1);
  assert.equal(h.store.schedule(agua), undefined);
  assert.deepEqual(h.calls[0]!.input.evidence, { "r-s1": heard }, "only take 1 is evidence");
  // The extractor leaves the not heard word out: the code writes the miss from take 1. Skip saves nothing.
  extracted = [];
  h.record.messages = [
    ...h.record.messages,
    speakingPose("s2", payload), speakingReply("s2", { status: "answered" }, { ...result, take1: { ...result.take1, heard: "" } }), teacher("t2", "Otra vez."),
    speakingPose("s3", payload), speakingReply("s3", { status: "skipped" }, { modality: "speaking", task: "translate", outcome: "skipped", assessment: "unassessed" }), teacher("t3", "Vale."),
  ] as unknown as ChatRecord["messages"];
  await h.deliver(["a-s2", "r-s2", "t2", "a-s3", "r-s3", "t3"]);
  assert.equal(h.pipeline.status.lastError, null);
  assert.deepEqual(row(te).filter(r => r[0] === "r-s2"), [["r-s2", "spoke", "cued_recall", "say_translate", "speaking", "none", "wrong", "(nothing heard)"]]);
  assert.equal(h.store.allObservations(te).find(o => o.message_id === "r-s2")!.quote, "(nothing heard)");
  assert.deepEqual([cafe, agua, pan].map(item => h.store.allObservations(item).filter(o => o.message_id !== "r-s1").length), [0, 0, 0]);
  assert.equal(h.store.allObservations(te).some(o => o.message_id === "r-s3"), false, "skip saves nothing");
});

it("saves \"I don't know\" on a lesson speaking question as a dont_know claim on each target word, and keeps an after_correction help", async t => {
  const h = harness([], (def, given) => {
    if (def === "extract-v1") return { items: [{ id: given.candidateIds[0], basis: "tested", observations: [extractedSpoken("r-s2", "café", "café", "right", "after_correction")] }] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  h.store.saveBatch("old", "x0", ["café", "té"].map(form => ({ ref: form, language: "es", kind: "word", form, form_key: formKey(form, "es"), meaning: form })), []);
  const [cafe, te] = ["café", "té"].map(form => h.store.itemByKey("es", formKey(form, "es"))!.id) as [number, number];
  const payload = (target: object[]) => ({ task: "read_aloud", target, language: "es", sentence: "Un café." });
  h.record.messages = [
    speakingPose("s1", payload([{ id: cafe }, { id: te }])), speakingReply("s1", { status: "dont_know" }, { modality: "speaking", task: "read_aloud", outcome: "dont_know" }), teacher("t1", "Un café."),
    speakingPose("s2", payload([{ id: cafe }])), speakingReply("s2", { status: "answered" }, { modality: "speaking", task: "read_aloud", outcome: "answered", take1: { heard: "café", targets: [{ word: "café", result: "heard", lookedFor: "café" }] } }), teacher("t2", "Bien."),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  for (const item of [cafe, te]) assert.deepEqual(h.store.allObservations(item).filter(o => o.message_id === "r-s1").map(o => [o.claim, o.question_form, o.quote]), [["dont_know", "say_read", '(pressed "I don\'t know")']]);
  assert.deepEqual(h.store.allObservations(cafe).filter(o => o.message_id === "r-s2").map(o => [o.help, o.question_form]), [["after_correction", "say_read"]]);
});

/** A saved word with unaided spoken passes at say_translate and say_reply, so its next spoken step is say_own. */
function spokenPasses(store: Store): number {
  const pass = (n: number, form: string, day: string) => ({ message_id: `o${n}`, modality: "spoke", task: form === "say_reply" ? "free_recall" : "cued_recall", help: "none", outcome: "right",
    used_form: "café", quote: "café", question_form: form, question_type: "speaking", claim: null, fix: null, usage: null, spelling: false, chat_id: "old", occurred_at: day, item_ref: "café" });
  const { itemIds: [cafe] } = store.saveBatch("old", "x0", [{ ref: "café", language: "es", kind: "word", form: "café", form_key: formKey("café", "es"), meaning: "coffee" }],
    [pass(1, "say_translate", "2025-11-01T10:00:00.000Z"), pass(2, "say_reply", "2025-11-02T10:00:00.000Z")] as never);
  return cafe!;
}

/** Where a word stands on the Spoken ladder, as the tutor's tools and the Words page read it. */
const spokenStand = (store: Store, itemId: number) => {
  const tools = ladderView(store.datedAttempts(itemId), store.reliableSince(), store.twoTypesSince());
  const page = ladderView(store.attemptsByItem("es").get(itemId) ?? [], store.reliableSince(), store.twoTypesSince());
  return { next: tools.next_spoken?.form, openMiss: tools.spoken.openMiss, pageOpenMiss: page.spoken.openMiss };
};

it("\"I don't know\" on a lesson speaking question is a miss at its spoken step: an open miss, the next spoken step held there, the review date rated once", async t => {
  const h = harness([], (def, given) => {
    if (def === "extract-v1") return { items: [{ id: given.candidateIds[0], basis: "tested", observations: [{ message_id: "r-s1", claim: "dont_know", quote: '(pressed "I don\'t know")' }] }] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  const cafe = spokenPasses(h.store);
  assert.deepEqual(spokenStand(h.store, cafe), { next: "say_own", openMiss: false, pageOpenMiss: false });
  const reps = h.store.schedule(cafe)!.reps;
  h.record.messages = [speakingPose("s1", { task: "reply", target: [{ id: cafe }], language: "es", sentence: "Un café, por favor.", line: "¿Qué quieres?" }),
    speakingReply("s1", { status: "dont_know" }, { modality: "speaking", task: "reply", outcome: "dont_know" }), teacher("t1", "Un café, por favor.")] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.deepEqual(spokenStand(h.store, cafe), { next: "say_reply", openMiss: true, pageOpenMiss: true });
  assert.equal(h.store.schedule(cafe)!.reps, reps + 1, "the review date is rated once");
  assert.deepEqual(h.store.allObservations(cafe).filter(o => o.message_id === "r-s1").map(o => o.claim), ["dont_know"]);
});

it("\"I don't know\" on a practice speaking question is a miss at its spoken step; a written \"I don't know\" stays off the ladders", async t => {
  const h = harness([], (def, given) => {
    if (def === "extract-v1") return { items: [] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  const cafe = spokenPasses(h.store);
  const reps = h.store.schedule(cafe)!.reps;
  h.record.kind = PRACTICE as never;
  h.record.messages = [...practiceSpeakingPose(1, speakingPayload([{ id: cafe }], "reply")), speakingSubmit("ks1", 1, { status: "dont_know" }, { result: { modality: "speaking", task: "reply", outcome: "dont_know" } }),
    ...practiceSpeakingConclude(1, "gaveUp"), teacher("t1", "Un café, por favor.")] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.deepEqual(spokenStand(h.store, cafe), { next: "say_reply", openMiss: true, pageOpenMiss: true });
  assert.equal(h.store.schedule(cafe)!.reps, reps + 1, "the review date is rated once");
  // A dont_know claim at a written form is no answer on any ladder.
  h.store.saveBatch("old", "x9", [], [{ message_id: "o9", modality: null, task: null, help: null, outcome: null, used_form: null, quote: "?", question_form: "write_cued", question_type: null,
    claim: "dont_know", fix: null, usage: null, spelling: false, chat_id: "old", occurred_at: "2025-11-03T10:00:00.000Z", item_id: cafe }] as never);
  const view = ladderView(h.store.datedAttempts(cafe), h.store.reliableSince(), h.store.twoTypesSince());
  assert.deepEqual([view.written.tested, view.written.openMiss, view.next_test.form], [false, false, "write_cued"]);
});

it("a word the card read \"not heard\" is saved as a miss even when the extractor wrote a claim on it from that answer", async t => {
  const h = harness([], (def, given) => {
    if (def === "extract-v1") return { items: [{ id: given.candidateIds.find((id: number) => h.store.item(id)?.form === "té"), basis: "tested", observations: [{ message_id: "r-s1", claim: "knows", quote: "Quiero un te" }] }] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  h.store.saveBatch("old", "x0", [{ ref: "té", language: "es", kind: "word", form: "té", form_key: formKey("té", "es"), meaning: "tea" }], []);
  const te = h.store.itemByKey("es", formKey("té", "es"))!.id;
  const payload = { task: "translate", target: [{ id: te }], language: "es", sentence: "Quiero un té.", meaning: "I want a tea." };
  const result = { modality: "speaking", task: "translate", outcome: "answered", takeCount: 1,
    take1: { heard: "Quiero un te", seconds: 2, targets: [{ word: "té", result: "not heard", lookedFor: "té" }], closest: "sentence", differences: [] }, laterTakes: [] };
  h.record.messages = [speakingPose("s1", payload), speakingReply("s1", { status: "answered" }, result), teacher("t1", "Casi.")] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.deepEqual(h.store.allObservations(te).map(o => [o.message_id, o.claim, o.modality, o.question_form, o.help, o.outcome]), [["r-s1", null, "spoke", "say_translate", "none", "wrong"]]);
});

it("a practice speaking answer takes the lesson's help rule: the extractor's primed on a target word is no help, after_correction stays", async t => {
  const h = harness([], (def, given) => {
    if (def === "extract-v1") return { items: [
      { id: given.candidateIds.find((id: number) => h.store.item(id)?.form === "café"), basis: "tested", observations: [extractedSpoken("ks1", "café", "Quiero un café", "right", "primed")] },
      { id: given.candidateIds.find((id: number) => h.store.item(id)?.form === "té"), basis: "tested", observations: [extractedSpoken("ks2", "té", "Quiero un té", "right", "after_correction")] },
    ] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  h.store.saveBatch("old", "x0", ["café", "té"].map(form => ({ ref: form, language: "es", kind: "word", form, form_key: formKey(form, "es"), meaning: form })), []);
  const [cafe, te] = ["café", "té"].map(form => h.store.itemByKey("es", formKey(form, "es"))!.id) as [number, number];
  h.record.kind = PRACTICE as never;
  h.record.messages = [
    ...practiceSpeakingPose(1, speakingPayload([{ id: cafe }], "read_aloud")), speakingSubmit("ks1", 1, { status: "answered" }, { result: speakingResult("Quiero un café", [{ word: "café", result: "heard", lookedFor: "café" }], "read_aloud") }),
    ...practiceSpeakingConclude(1), teacher("t1", "Bien."),
    ...practiceSpeakingPose(2, speakingPayload([{ id: te }], "read_aloud")), speakingSubmit("ks2", 2, { status: "answered" }, { result: speakingResult("Quiero un té", [{ word: "té", result: "heard", lookedFor: "té" }], "read_aloud") }),
    ...practiceSpeakingConclude(2), teacher("t2", "Bien."),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.deepEqual(h.store.allObservations(cafe).map(o => [o.message_id, o.question_form, o.help, o.outcome]), [["ks1", "say_read", "none", "right"]]);
  assert.deepEqual(h.store.allObservations(te).map(o => [o.message_id, o.question_form, o.help, o.outcome]), [["ks2", "say_read", "after_correction", "right"]]);
});

it("a practice speaking submission: a word not used saves nothing, a processing error saves nothing, and only the first answer to a problem counts", async t => {
  const h = harness([], (def, given) => {
    if (def === "extract-v1") return { items: [
      { id: given.candidateIds.find((id: number) => h.store.item(id)?.form === "café"), basis: "tested", observations: [extractedSpoken("ks1", "café", "Quiero un café"), extractedSpoken("ks3", "café", "Quiero un café")] },
      { id: given.candidateIds.find((id: number) => h.store.item(id)?.form === "té"), basis: "tested", observations: [extractedSpoken("ks1", "café", "Quiero un café")] },
    ] };
    return { level: "understands", reason: "ok", cited_observation_ids: given.shownIds };
  });
  t.after(h.dispose);
  h.store.saveBatch("old", "x0", ["café", "té", "pan"].map(form => ({ ref: form, language: "es", kind: "word", form, form_key: formKey(form, "es"), meaning: form })), []);
  const [cafe, te, pan] = ["café", "té", "pan"].map(form => h.store.itemByKey("es", formKey(form, "es"))!.id) as [number, number, number];
  const heardCafe = speakingResult("Quiero un café", [{ word: "café", result: "heard", lookedFor: "café" }, { word: "té", result: "not used in this accepted sentence" }]);
  h.record.kind = PRACTICE as never;
  h.record.messages = [
    // Problem 1: café heard, té not used in the accepted sentence; a second submission to the same problem is helped.
    ...practiceSpeakingPose(1, speakingPayload([{ id: cafe }, { id: te }])), speakingSubmit("ks1", 1, { status: "answered" }, { result: heardCafe }),
    speakingSubmit("ks3", 1, { status: "answered" }, { result: heardCafe }),
    ...practiceSpeakingConclude(1), teacher("t1", "Bien."),
    // Problem 2: the processing failed, so the answer is no evidence.
    ...practiceSpeakingPose(2, speakingPayload([{ id: pan }])), speakingSubmit("ks2", 2, { status: "answered" }, { error: "The takes were lost." }),
    ...practiceSpeakingConclude(2), teacher("t2", "Otra vez."),
  ] as unknown as ChatRecord["messages"];
  await h.deliver();
  assert.equal(h.pipeline.status.lastError, null);
  assert.deepEqual(h.store.allObservations(cafe).map(o => [o.message_id, o.modality, o.question_form, o.question_type, o.help, o.outcome]).sort(),
    [["ks1", "spoke", "say_translate", "speaking", "none", "right"], ["ks3", "spoke", "say_translate", "speaking", "hinted", "right"]], "the first answer counts; a later one is helped");
  assert.deepEqual(h.store.allObservations(te), [], "not used: nothing");
  assert.deepEqual(h.store.allObservations(pan), [], "a processing error: nothing");
  assert.equal(h.calls[0]!.input.evidence.ks2, undefined, "the failed answer is not evidence");
});
