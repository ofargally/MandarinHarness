import assert from "node:assert/strict";
import { test } from "node:test";
import type { Comparison } from "../../src/speech/speaking-compare.ts";
import { createTakeStore, type StoredTake } from "../../src/speech/speaking-takes.ts";

const comparison: Comparison = { closest: "sentence", natural: { text: "茶" }, naturalUnits: [], heardUnits: [], targets: [], differences: [], summary: "all_heard" };
const take = (index: number, heard = "茶"): StoredTake => ({ index, seconds: 1.5, heard, words: [], comparison: structuredClone(comparison), mimeType: "audio/webm", audio: new Uint8Array([1, 2, 3]) });
function clock() {
  let time = 0;
  return { now: () => ++time };
}
/** Runs one transcription call through the store: begin, then the result, then release. */
function call(store: ReturnType<typeof createTakeStore>, cardKey: string, result: "take" | "empty" | "fail" = "take") {
  const expected = store.takes(cardKey).length;
  const release = store.begin(cardKey, "chat", expected);
  if (typeof release === "string") return release;
  try {
    if (result === "take") store.add(cardKey, take(expected + 1));
    else if (result === "empty") store.addEmpty(cardKey);
    else throw new Error("provider failed");
  } catch { /* a failed call */ } finally { release(); }
  return "ok";
}

test("a card makes at most 5 transcription calls, and an empty result spends one", () => {
  const store = createTakeStore(clock());
  assert.equal(store.takesLeft("q"), 5, "an unknown card has every take left");
  assert.deepEqual(store.takes("q"), []);
  for (let i = 0; i < 3; i++) assert.equal(call(store, "q"), "ok");
  assert.equal(call(store, "q", "empty"), "ok");
  assert.equal(store.takesLeft("q"), 1);
  assert.equal(store.takes("q").length, 3, "an empty result is not kept as a take");
  assert.equal(call(store, "q"), "ok");
  assert.equal(store.takesLeft("q"), 0);
  assert.equal(call(store, "q"), "no_takes_left");
  assert.equal(store.takes("q").length, 4);
});

test("a failed call spends nothing and releases the card", () => {
  const store = createTakeStore(clock());
  assert.equal(call(store, "q", "fail"), "ok");
  assert.equal(store.takesLeft("q"), 5);
  assert.equal(store.card("q")?.running, false);
  assert.equal(call(store, "q"), "ok", "released after a failure");
  assert.equal(store.card("q")?.running, false, "released after a success");
});

test("a second call on the same card while one runs is busy; other cards are not", () => {
  const store = createTakeStore(clock());
  const release = store.begin("q", "chat", 0);
  assert.equal(typeof release, "function");
  assert.equal(store.begin("q", "chat", 0), "busy");
  assert.equal(typeof store.begin("other", "chat", 0), "function");
  (release as () => void)();
  assert.equal(typeof store.begin("q", "chat", 0), "function");
});

test("a card that claims more takes than memory holds is refused as lost; memory's takes are kept, and a card showing fewer goes on after them", () => {
  const store = createTakeStore(clock());
  assert.equal(store.begin("fresh", "chat", 1), "takes_lost", "after a restart memory holds nothing");
  call(store, "q"); call(store, "q");
  assert.equal(store.begin("q", "chat", 3), "takes_lost");
  assert.equal(store.takes("q").length, 2, "memory's takes are the truth");
  assert.equal(store.takesLeft("q"), 3);
  const release = store.begin("q", "chat", 0);
  assert.equal(typeof release, "function", "a card that missed its takes is not wiped");
  (release as () => void)();
  assert.equal(store.takes("q").length, 2);
});

test("a ninth card drops the least recently touched one, never a running one", () => {
  const store = createTakeStore(clock());
  const running = store.begin("q0", "chat", 0) as () => void;
  for (let i = 1; i < 8; i++) call(store, `q${i}`);
  call(store, "q1");
  call(store, "q8");
  assert.ok(store.card("q0"), "the running card stays");
  assert.equal(store.card("q2"), undefined, "the least recently touched idle card is dropped");
  for (const id of ["q1", "q3", "q4", "q5", "q6", "q7", "q8"]) assert.ok(store.card(id), id);
  running();
});

test("past eight cards, none is dropped while every card has a call running", () => {
  const store = createTakeStore(clock());
  const releases = Array.from({ length: 9 }, (_, i) => store.begin(`q${i}`, "chat", 0) as () => void);
  for (let i = 0; i < 9; i++) assert.ok(store.card(`q${i}`), `q${i}`);
  for (const release of releases) release();
});

test("delete and clear drop the takes and their audio", () => {
  const store = createTakeStore(clock());
  call(store, "a"); call(store, "b");
  const audio = store.card("a")!.takes[0]!.audio;
  store.delete("a");
  assert.equal(store.card("a"), undefined);
  assert.deepEqual(store.takes("a"), []);
  assert.equal(store.takesLeft("a"), 5);
  assert.equal(audio.every(byte => byte === 0), true, "the bytes are wiped");
  assert.ok(store.card("b"));
  store.clear();
  assert.equal(store.card("b"), undefined);
});

test("takes() returns copies without audio", () => {
  const store = createTakeStore(clock());
  call(store, "q");
  const [view] = store.takes("q");
  assert.equal("audio" in view!, false);
  assert.equal("mimeType" in view!, false);
  assert.deepEqual(view, { index: 1, seconds: 1.5, heard: "茶", words: [], comparison });
  view!.heard = "changed";
  assert.equal(store.takes("q")[0]!.heard, "茶");
  assert.equal(store.card("q")!.chatId, "chat");
});

test("a card is never handed to another chat", () => {
  const store = createTakeStore(clock());
  assert.equal(call(store, "q"), "ok");
  assert.equal(store.begin("q", "other chat", 1), "other_chat");
  assert.equal(store.card("q")?.chatId, "chat");
  assert.equal(store.card("q")?.running, false);
});
