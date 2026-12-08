import assert from "node:assert/strict";
import { test } from "node:test";
import { compareTake, laterTakeLine, type Unit } from "../../src/speech/speaking-compare.ts";

const marked = (units: Unit[]) => units.filter(unit => unit.differs).map(unit => unit.gap ? "＿" : unit.text);
const texts = (units: Unit[]) => units.map(unit => unit.gap ? "＿" : unit.text);
const tea = { word: "茶", keys: ["茶"] };

test("a misheard character is marked on both rows and its target is not heard", () => {
  const result = compareTake({ heard: "我想要一杯叉", sentence: "我想要一杯茶", pronunciation: "Wǒ xiǎng yào yì bēi chá", alsoAccepted: [], targets: [tea], language: "zh" });
  assert.equal(result.closest, "sentence");
  assert.deepEqual(result.natural, { text: "我想要一杯茶", pronunciation: "Wǒ xiǎng yào yì bēi chá" });
  assert.deepEqual(texts(result.naturalUnits), ["我", "想", "要", "一", "杯", "茶"]);
  assert.deepEqual(marked(result.naturalUnits), ["茶"]);
  assert.deepEqual(marked(result.heardUnits), ["叉"]);
  assert.deepEqual(result.targets, [{ word: "茶", result: "not_heard", form: "茶" }]);
  assert.deepEqual(result.differences, [{ expected: "茶", heard: "叉" }]);
  assert.equal(result.summary, "not_heard");
  assert.deepEqual(result.naturalUnits[5], { text: "茶", start: 5, end: 6, differs: true });
});

test("a take closest to an accepted sentence is compared with it, with nothing marked", () => {
  const result = compareTake({ heard: "请给我一杯茶。", sentence: "我想要一杯茶", pronunciation: "Wǒ xiǎng yào yì bēi chá", alsoAccepted: [{ sentence: "请给我一杯茶", pronunciation: "Qǐng gěi wǒ yì bēi chá" }], targets: [tea], language: "zh" });
  assert.equal(result.closest, "alsoAccepted[0]");
  assert.deepEqual(result.natural, { text: "请给我一杯茶", pronunciation: "Qǐng gěi wǒ yì bēi chá" });
  assert.deepEqual(marked(result.naturalUnits), []);
  assert.deepEqual(marked(result.heardUnits), []);
  assert.deepEqual(result.differences, []);
  assert.deepEqual(result.targets, [{ word: "茶", result: "heard", form: "茶" }]);
  assert.equal(result.summary, "all_heard");
});

test("in a script written with spaces the units are words, and an umlaut counts", () => {
  const result = compareTake({ heard: "Ich hatte gern einen Kaffee", sentence: "Ich hätte gern einen Kaffee.", alsoAccepted: [], targets: [{ word: "hätte", keys: ["hätte"] }], language: "de" });
  assert.equal(result.closest, "sentence");
  assert.deepEqual(texts(result.naturalUnits), ["Ich", "hätte", "gern", "einen", "Kaffee"]);
  assert.deepEqual(marked(result.naturalUnits), ["hätte"]);
  assert.deepEqual(marked(result.heardUnits), ["hatte"]);
  assert.deepEqual(result.targets, [{ word: "hätte", result: "not_heard", form: "hätte" }]);
  assert.deepEqual(result.differences, [{ expected: "hätte", heard: "hatte" }]);
  assert.equal(result.summary, "not_heard");
  assert.equal(result.natural.pronunciation, undefined);
});

test("missing units are marked on the natural row and leave a gap in what was heard", () => {
  const result = compareTake({ heard: "我们人", sentence: "我们两个人", alsoAccepted: [], targets: [{ word: "两", keys: ["两"] }], language: "zh" });
  assert.deepEqual(marked(result.naturalUnits), ["两", "个"]);
  assert.deepEqual(texts(result.heardUnits), ["我", "们", "＿", "＿", "人"]);
  assert.deepEqual(result.heardUnits[2], { text: "", start: 2, end: 2, differs: true, gap: true });
  assert.deepEqual(result.differences, [{ expected: "两", heard: "" }, { expected: "个", heard: "" }]);
  assert.equal(result.summary, "not_heard");
});

test("an extra word is marked on what was heard only; every target heard gives some words differ", () => {
  const result = compareTake({ heard: "Ich hätte sehr gern einen Kaffee", sentence: "Ich hätte gern einen Kaffee", alsoAccepted: [], targets: [{ word: "hätte", keys: ["hätte"] }], language: "de" });
  assert.deepEqual(marked(result.naturalUnits), []);
  assert.deepEqual(marked(result.heardUnits), ["sehr"]);
  assert.deepEqual(result.differences, [{ expected: "", heard: "sehr" }]);
  assert.equal(result.summary, "differs");
});

test("other words entirely: no sentence is close, the main one is shown, nothing is marked", () => {
  const result = compareTake({ heard: "Das Wetter ist schön heute", sentence: "Ich hätte gern einen Kaffee", alsoAccepted: [{ sentence: "Einen Kaffee, bitte" }], targets: [{ word: "Kaffee", keys: ["kaffee"] }], language: "de" });
  assert.equal(result.closest, "none");
  assert.deepEqual(result.natural, { text: "Ich hätte gern einen Kaffee" });
  assert.deepEqual(marked(result.naturalUnits), []);
  assert.deepEqual(marked(result.heardUnits), []);
  assert.deepEqual(result.differences, []);
  assert.deepEqual(result.targets, [{ word: "Kaffee", result: "not_checked" }], "no claim about the target");
  assert.equal(result.summary, "other_words");
});

test("case and punctuation at the ends are ignored", () => {
  const result = compareTake({ heard: "ich hätte gern einen kaffee!", sentence: "¿Ich hätte gern einen Kaffee?", alsoAccepted: [], targets: [{ word: "Kaffee", keys: ["kaffee"] }], language: "de" });
  assert.deepEqual(result.differences, []);
  assert.equal(result.summary, "all_heard");
  assert.deepEqual(texts(result.naturalUnits), ["Ich", "hätte", "gern", "einen", "Kaffee"]);
  assert.deepEqual(result.naturalUnits[0], { text: "Ich", start: 1, end: 4, differs: false });
});

test("words that sound the same but are written differently are marked: the comparison is by spelling", () => {
  const result = compareTake({ heard: "她是老师", sentence: "他是老师", alsoAccepted: [], targets: [{ word: "老师", keys: ["老师"] }], language: "zh" });
  assert.deepEqual(marked(result.naturalUnits), ["他"]);
  assert.deepEqual(marked(result.heardUnits), ["她"]);
  assert.equal(result.summary, "differs");
});

test("a tie between accepted sentences keeps the earlier one", () => {
  const result = compareTake({ heard: "a b x", sentence: "a b c", alsoAccepted: [{ sentence: "a b d" }], targets: [], language: "en" });
  assert.equal(result.closest, "sentence");
  assert.deepEqual(result.natural, { text: "a b c" });
  assert.deepEqual(result.differences, [{ expected: "c", heard: "x" }]);
});

test("a sentence is close from half its units on", () => {
  const half = compareTake({ heard: "a x", sentence: "a b", alsoAccepted: [], targets: [], language: "en" });
  assert.equal(half.closest, "sentence");
  assert.deepEqual(half.differences, [{ expected: "b", heard: "x" }]);
  const less = compareTake({ heard: "a x y", sentence: "a b c", alsoAccepted: [], targets: [], language: "en" });
  assert.equal(less.closest, "none");
});

test("an empty take is close to no sentence, and its targets are not checked", () => {
  const result = compareTake({ heard: "", sentence: "我想要一杯茶", alsoAccepted: [], targets: [tea], language: "zh" });
  assert.equal(result.closest, "none");
  assert.deepEqual(result.heardUnits, []);
  assert.deepEqual(result.targets, [{ word: "茶", result: "not_checked" }]);
  assert.equal(result.summary, "other_words");
});

test("later take lines name the targets not heard and the differences from the closest sentence", () => {
  const base = compareTake({ heard: "我想要一杯茶", sentence: "我想要一杯茶", alsoAccepted: [], targets: [tea], language: "zh" });
  assert.equal(laterTakeLine(2, base), "Take 2: all target words heard; same as the closest sentence.");
  const one = compareTake({ heard: "我想要一杯叉", sentence: "我想要一杯茶", alsoAccepted: [], targets: [tea, { word: "一杯", keys: ["一杯"] }], language: "zh" });
  assert.equal(laterTakeLine(3, one), "Take 3: 茶 not heard; 1 difference from the closest sentence.");
  const two = compareTake({ heard: "我要一杯叉", sentence: "我想要一杯茶", alsoAccepted: [], targets: [tea, { word: "想要", keys: ["想要"] }], language: "zh" });
  assert.equal(laterTakeLine(4, two), "Take 4: 茶, 想要 not heard; 2 differences from the closest sentence.");
  const none = compareTake({ heard: "今天天气很好", sentence: "我想要一杯茶", alsoAccepted: [], targets: [tea], language: "zh" });
  assert.equal(laterTakeLine(5, none), "Take 5: target words not checked; no accepted sentence is close.");
});

const haben = { word: "haben", keys: ["haben"] };
const de = { sentence: "Ich hätte gern einen Kaffee.", appearsAs: ["hätte"], language: "de" };

test("a named form is looked for in the take: the inflected form said is heard", () => {
  const result = compareTake({ ...de, heard: "Ich hätte gern einen Kaffee.", alsoAccepted: [], targets: [haben] });
  assert.deepEqual(result.targets, [{ word: "haben", result: "heard", form: "hätte" }]);
  assert.equal(result.summary, "all_heard");
  assert.equal(laterTakeLine(2, result), "Take 2: all target words heard; same as the closest sentence.");
});

test("a named form not said is not heard, though the dictionary form would not be either", () => {
  const result = compareTake({ ...de, heard: "Ich hatte gern einen Kaffee.", alsoAccepted: [], targets: [haben] });
  assert.deepEqual(result.targets, [{ word: "haben", result: "not_heard", form: "hätte" }]);
  assert.equal(result.summary, "not_heard");
  assert.equal(laterTakeLine(2, result), "Take 2: haben not heard; 1 difference from the closest sentence.");
});

test("the form looked for is the one named for the closest sentence", () => {
  const accepted = [{ sentence: "Ich habe gern einen Kaffee.", appearsAs: ["habe"] }];
  const result = compareTake({ ...de, heard: "Ich habe gern einen Kaffee", alsoAccepted: accepted, targets: [haben] });
  assert.equal(result.closest, "alsoAccepted[0]");
  assert.deepEqual(result.targets, [{ word: "haben", result: "heard", form: "habe" }]);
});

test("a split form is heard when its parts stand in the take, in either order", () => {
  const result = compareTake({ heard: "Ich kaufe heute Brot ein", sentence: "Ich kaufe heute Brot ein.", appearsAs: ["kaufe … ein"], alsoAccepted: [], targets: [{ word: "einkaufen", keys: ["einkaufen"] }], language: "de" });
  assert.deepEqual(result.targets, [{ word: "einkaufen", result: "heard", form: "kaufe … ein" }]);
});

test("a take close to an accepted sentence that does not hold the target makes no claim: not used", () => {
  const toilet = { word: "洗手间", keys: ["洗手间"] };
  const result = compareTake({ heard: "厕所在哪儿？", sentence: "洗手间在哪儿？", alsoAccepted: [{ sentence: "厕所在哪儿？", appearsAs: [null] }], targets: [toilet], language: "zh" });
  assert.equal(result.closest, "alsoAccepted[0]");
  assert.deepEqual(result.targets, [{ word: "洗手间", result: "not_used" }]);
  assert.deepEqual(result.differences, []);
  assert.equal(result.summary, "not_used");
  assert.equal(laterTakeLine(3, result), "Take 3: 洗手间 not in this accepted sentence; same as the closest sentence.");
});

test("with two targets, one not used and one not heard, the chip says not heard and the line names both", () => {
  const targets = [{ word: "洗手间", keys: ["洗手间"] }, { word: "哪儿", keys: ["哪儿"] }];
  const result = compareTake({ heard: "厕所在哪里？", sentence: "洗手间在哪儿？", alsoAccepted: [{ sentence: "厕所在哪儿？", appearsAs: [null, "哪儿"] }], targets, language: "zh" });
  assert.deepEqual(result.targets, [{ word: "洗手间", result: "not_used" }, { word: "哪儿", result: "not_heard", form: "哪儿" }]);
  assert.equal(result.summary, "not_heard");
  assert.equal(laterTakeLine(2, result), "Take 2: 哪儿 not heard, 洗手间 not in this accepted sentence; 1 difference from the closest sentence.");
});

test("an accepted sentence without the target but with other differences says some words differ", () => {
  const result = compareTake({ heard: "厕所在哪？", sentence: "洗手间在哪儿？", alsoAccepted: [{ sentence: "厕所在哪儿？", appearsAs: [null] }], targets: [{ word: "洗手间", keys: ["洗手间"] }], language: "zh" });
  assert.deepEqual(result.targets, [{ word: "洗手间", result: "not_used" }]);
  assert.equal(result.summary, "differs");
});

test("Mandarin with no form named works by the saved form and its spellings", () => {
  const result = compareTake({ heard: "我想要一杯茶", sentence: "我想要一杯茶", alsoAccepted: [{ sentence: "请给我一杯茶" }], targets: [{ word: "茶", keys: ["茶", "荼"] }], language: "zh" });
  assert.deepEqual(result.targets, [{ word: "茶", result: "heard", form: "茶" }]);
  assert.equal(result.summary, "all_heard");
});
