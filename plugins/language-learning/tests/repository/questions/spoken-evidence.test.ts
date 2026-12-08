import assert from "node:assert/strict";
import { it } from "node:test";
import { SPEAKING_NOTHING_HEARD, spokenAnswerText, spokenDontKnowClaims, spokenRow, spokenTargets, spokenWritten, type SpokenTarget } from "../../../src/repository/questions/spoken-evidence.ts";
import { DONT_KNOW_MARKER } from "../../../src/repository/db/schema.ts";

const target = [{ id: 1 }, { form: "茶", meaning: "tea" }, { form: "喝" }, { form: "水", meaning: "water", new: true }];
const answered = (targets: unknown[]) => ({ modality: "speaking", task: "translate", outcome: "answered", takeCount: 1, take1: { heard: "我喝茶", seconds: 1.2, targets, closest: "main", differences: [] }, laterTakes: [] });

it("reads each target of take 1 onto its declared entry by order, with its result and the form looked for", () => {
  const grading = answered([
    { word: "我", result: "heard", lookedFor: "我" },
    { word: "茶", result: "not heard", lookedFor: "茶" },
    { word: "喝", result: "not used in this accepted sentence" },
    { word: "水", result: "not checked: the learner used other words" },
  ]);
  assert.deepEqual(spokenTargets(target, grading), [
    { entry: { id: 1 }, result: "heard", lookedFor: "我" },
    { entry: { form: "茶", meaning: "tea" }, result: "not heard", lookedFor: "茶" },
    { entry: { form: "喝" }, result: "not used" },
    { entry: { form: "水", meaning: "water", new: true }, result: "not checked" },
  ]);
});

it("reads a skipped or \"I don't know\" grading as no targets, and anything else as no speaking result", () => {
  assert.deepEqual(spokenTargets(target, { modality: "speaking", task: "translate", outcome: "skipped", assessment: "unassessed" }), []);
  assert.deepEqual(spokenTargets(target, { modality: "speaking", task: "translate", outcome: "dont_know" }), []);
  assert.equal(spokenTargets(target, null), null);
  assert.equal(spokenTargets(target, { correct: true }), null);
  assert.equal(spokenTargets(target, { modality: "speaking", outcome: "answered" }), null, "an answered grading without take 1");
  assert.equal(spokenTargets(target, "heard"), null);
});

it("marks every declared entry not checked when take 1's targets do not line up with them", () => {
  assert.deepEqual(spokenTargets([{ id: 1 }, { form: "茶" }], answered([{ word: "我", result: "heard", lookedFor: "我" }])), [
    { entry: { id: 1 }, result: "not checked" },
    { entry: { form: "茶" }, result: "not checked" },
  ]);
});

it("reads a result it does not know as not checked, keeps lookedFor only as a string on a heard or not heard word, and skips an entry it cannot read", () => {
  assert.deepEqual(spokenTargets([{ form: "茶" }, { form: "喝" }, { form: "水" }], answered([
    { word: "茶", result: "maybe", lookedFor: "茶" },
    { word: "喝", result: "heard", lookedFor: 7 },
    { word: "水", result: "not used in this accepted sentence", lookedFor: "水" },
  ])), [{ entry: { form: "茶" }, result: "not checked" }, { entry: { form: "喝" }, result: "heard" }, { entry: { form: "水" }, result: "not used" }]);
  assert.deepEqual(spokenTargets([{ form: 3 }, { form: "茶" }], answered([{ word: "?", result: "heard", lookedFor: "?" }, { word: "茶", result: "not heard", lookedFor: "茶" }])),
    [{ entry: { form: "茶" }, result: "not heard", lookedFor: "茶" }], "the unreadable entry still holds its place in the order");
  assert.deepEqual(spokenTargets([{ form: "茶" }], answered([{ word: "茶", result: "heard" }, { word: "喝", result: "heard" }])), [{ entry: { form: "茶" }, result: "not checked" }],
    "more grading targets than declared entries");
});

type Row = { outcome: string | null; help: string | null; claim: string | null; used_form: string | null; quote: string; spelling: boolean };
const row = (fields: Partial<Row> = {}): Row => ({ outcome: "right", help: "none", claim: null, used_form: "茶", quote: "我喝茶", spelling: false, ...fields });
const spoken = (result: SpokenTarget["result"], lookedFor?: string): SpokenTarget => ({ entry: { form: "茶", meaning: "tea" }, result, ...(lookedFor ? { lookedFor } : {}) });

it("saves a word the card read not heard as wrong and unaided, whatever the extractor judged, a dont_know claim included", () => {
  assert.deepEqual(spokenRow(row({ help: "hinted" }), spoken("not heard", "茶"), "我喝水"), row({ outcome: "wrong", help: "none" }));
  assert.deepEqual(spokenRow(row({ claim: "dont_know", outcome: null, help: null, used_form: null }), spoken("not heard", "茶"), "我喝水"),
    row({ outcome: "wrong", help: "none", used_form: "我喝水" }));
});

it("keeps the extractor's form used on a not heard word, and takes the transcript when it gave none", () => {
  assert.deepEqual(spokenRow(row({ used_form: null }), spoken("not heard", "茶"), "我喝水"), row({ outcome: "wrong", used_form: "我喝水" }));
  assert.deepEqual(spokenRow(row({ used_form: null }), spoken("not heard", "茶"), "  "), row({ outcome: "wrong", used_form: SPEAKING_NOTHING_HEARD }));
});

it("drops every row of a word the accepted sentence did not hold, claims too", () => {
  assert.equal(spokenRow(row(), spoken("not used"), "我喝水"), null);
  assert.equal(spokenRow(row({ claim: "dont_know", outcome: null, help: null, used_form: null }), spoken("not used"), "我喝水"), null);
});

it("keeps the extractor's outcome on a heard word with the form looked for as the form used", () => {
  assert.deepEqual(spokenRow(row({ outcome: "partial", used_form: "茶叶" }), spoken("heard", "茶"), "我喝茶"), row({ outcome: "partial", used_form: "茶" }));
});

it("keeps the extractor's row as it is on a word the card did not check", () => {
  assert.deepEqual(spokenRow(row({ outcome: "wrong", used_form: "茶叶" }), spoken("not checked"), "我喝茶叶"), row({ outcome: "wrong", used_form: "茶叶" }));
});

it("reads primed as no help on a target word, whatever its result, and keeps it on any other word", () => {
  assert.deepEqual(spokenRow(row({ help: "primed" }), spoken("not checked"), "我喝茶"), row());
  assert.deepEqual(spokenRow(row({ help: "primed" }), spoken("heard", "茶"), "我喝茶"), row());
  assert.deepEqual(spokenRow(row({ help: "primed" }), null, "我喝茶"), row({ help: "primed" }));
});

it("never keeps a spelling on a spoken row, on a target word or any other", () => {
  assert.equal(spokenRow(row({ spelling: true }), spoken("heard", "茶"), "我喝茶")!.spelling, false);
  assert.deepEqual(spokenRow(row({ spelling: true }), null, "我喝茶"), row(), "a row on another word is kept as it is");
});

it("writes a wrong, unaided row from take 1 on each not heard word only", () => {
  const all = [spoken("heard", "茶"), spoken("not heard", "茶"), spoken("not used"), spoken("not checked")];
  assert.deepEqual(spokenWritten(all, "我喝水"), [{ entry: { form: "茶", meaning: "tea" }, quote: "我喝水", usedForm: "我喝水", outcome: "wrong", help: "none" }]);
  assert.deepEqual(spokenWritten([spoken("not heard", "茶")], "  "),
    [{ entry: { form: "茶", meaning: "tea" }, quote: SPEAKING_NOTHING_HEARD, usedForm: SPEAKING_NOTHING_HEARD, outcome: "wrong", help: "none" }]);
  assert.equal(SPEAKING_NOTHING_HEARD, "(nothing heard)");
  assert.deepEqual(spokenWritten([spoken("heard", "茶"), spoken("not checked")], "我喝茶"), []);
});

it("gives a speaking answer's text: the press marker for \"I don't know\", else take 1 trimmed, or the stand-in when take 1 is empty or missing", () => {
  assert.equal(spokenAnswerText(answered([]), true), DONT_KNOW_MARKER);
  assert.equal(spokenAnswerText({ take1: { heard: "  我喝茶 " } }, false), "我喝茶");
  assert.equal(spokenAnswerText({ take1: { heard: " " } }, false), SPEAKING_NOTHING_HEARD);
  assert.equal(spokenAnswerText({ take1: { heard: 3 } }, false), SPEAKING_NOTHING_HEARD);
  assert.equal(spokenAnswerText(null, false), SPEAKING_NOTHING_HEARD);
});

it("writes a dont_know claim on each declared entry it can read, and nothing for a target that is no list", () => {
  assert.deepEqual(spokenDontKnowClaims([{ id: 1 }, { form: 3 }, { form: "茶", meaning: "tea" }]), [
    { entry: { id: 1 }, quote: DONT_KNOW_MARKER, claim: "dont_know" },
    { entry: { form: "茶", meaning: "tea" }, quote: DONT_KNOW_MARKER, claim: "dont_know" },
  ]);
  assert.deepEqual(spokenDontKnowClaims(undefined), []);
});
