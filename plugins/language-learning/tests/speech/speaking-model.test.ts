import assert from "node:assert/strict";
import { test } from "node:test";
import { initialCard, publishedAnswer, step, type SpeakingCardState, type SpeakingEvent } from "../../src/speech/speaking-model.ts";
import type { TakeView } from "../../src/speech/speaking-takes.ts";

const take = (index: number): TakeView => ({
  index, seconds: 2.5, heard: "我想要一杯茶", words: [],
  comparison: { closest: "sentence", natural: { text: "我想要一杯茶" }, naturalUnits: [], heardUnits: [], targets: [], differences: [], summary: "all_heard" },
});
const run = (state: SpeakingCardState, ...events: SpeakingEvent[]) => events.reduce(step, state);
const recorded = (state: SpeakingCardState) => run(state, { type: "record" }, { type: "granted" }, { type: "recorded" });
const withTakes = (count: number) => {
  let state = initialCard();
  for (let i = 1; i <= count; i++) state = run(recorded(state), { type: "compare" }, { type: "transcribed", take: take(i), takesLeft: 5 - i });
  return state;
};

test("a fresh card is idle with no takes, five left, nothing pressed, and publishes nothing", () => {
  const state = initialCard();
  assert.deepEqual(state, { phase: "idle", takes: [], selected: 0, takesLeft: 5, autoplayed: false });
  assert.deepEqual(publishedAnswer(state), { status: "empty" });
});

test("the take loop: Record asks for the microphone, then records, then reviews; Compare writes it down; the take is compared and selected", () => {
  let state = run(initialCard(), { type: "record" });
  assert.equal(state.phase, "requesting");
  state = step(state, { type: "granted" });
  assert.equal(state.phase, "recording");
  state = step(state, { type: "recorded" });
  assert.equal(state.phase, "review");
  assert.deepEqual(publishedAnswer(state), { status: "empty" });
  state = step(state, { type: "rerecord" });
  assert.equal(state.phase, "requesting", "Re-record records again");
  state = run(state, { type: "granted" }, { type: "recorded" }, { type: "compare" });
  assert.equal(state.phase, "transcribing");
  state = step(state, { type: "transcribed", take: take(1), takesLeft: 4 });
  assert.equal(state.phase, "compared");
  assert.equal(state.takes.length, 1);
  assert.equal(state.selected, 0);
  assert.equal(state.takesLeft, 4);
  assert.deepEqual(publishedAnswer(state), { status: "ready", value: { status: "answered" } });
  state = run(recorded(state), { type: "compare" }, { type: "transcribed", take: take(2), takesLeft: 3 });
  assert.equal(state.selected, 1, "the newest take is selected");
  assert.equal(step(state, { type: "select", index: 0 }).selected, 0);
  assert.equal(step(state, { type: "select", index: 5 }).selected, 1, "no take there");
});

test("with a take, the answer is unready while a later take is asked for, recorded, reviewed, written down, refused or failed", () => {
  const one = withTakes(1);
  const requesting = step(one, { type: "record" });
  const recording = step(requesting, { type: "granted" });
  const review = step(recording, { type: "recorded" });
  const transcribing = step(review, { type: "compare" });
  const failed = step(transcribing, { type: "failed" });
  const refused = step(requesting, { type: "refused" });
  const unsupported = step(requesting, { type: "unsupported" });
  for (const state of [requesting, recording, review, transcribing, failed, refused, unsupported]) {
    assert.deepEqual(publishedAnswer(state), { status: "unready", value: { status: "answered" } }, state.phase);
  }
  assert.deepEqual(publishedAnswer(one), { status: "ready", value: { status: "answered" } });
});

test("Skip and \"I don't know\" toggle, turn each other off and publish; they exist only before take 1; Record clears them", () => {
  let state = step(initialCard(), { type: "toggle", press: "skip" });
  assert.equal(state.pressed, "skip");
  assert.deepEqual(publishedAnswer(state), { status: "ready", value: { status: "skipped" } });
  state = step(state, { type: "toggle", press: "dont_know" });
  assert.equal(state.pressed, "dont_know", "one turns the other off");
  assert.deepEqual(publishedAnswer(state), { status: "ready", value: { status: "dont_know" } });
  state = step(state, { type: "toggle", press: "dont_know" });
  assert.equal(state.pressed, undefined, "pressed again, it is off");
  assert.deepEqual(publishedAnswer(state), { status: "empty" });
  state = run(state, { type: "toggle", press: "skip" }, { type: "record" });
  assert.equal(state.pressed, undefined, "Record clears the press");
  assert.equal(step(state, { type: "toggle", press: "skip" }).pressed, undefined, "not while the microphone is asked for");
  assert.equal(step(step(state, { type: "granted" }), { type: "toggle", press: "skip" }).pressed, undefined, "nor while recording");
  const review = recorded(initialCard());
  assert.equal(step(review, { type: "toggle", press: "skip" }).pressed, "skip", "in review before take 1");
  for (const phase of ["refused", "unsupported"] as const) {
    assert.equal(run(initialCard(), { type: "record" }, { type: phase }, { type: "toggle", press: "skip" }).pressed, "skip", phase);
  }
  const failed = run(review, { type: "compare" }, { type: "failed" });
  assert.equal(step(failed, { type: "toggle", press: "skip" }).pressed, "skip", "failed before take 1");
  assert.equal(step(withTakes(1), { type: "toggle", press: "skip" }).pressed, undefined, "never after take 1");
  assert.equal(step(withTakes(1), { type: "toggle", press: "dont_know" }).pressed, undefined);
});

test("Compare and Try again clear a pressed Skip or \"I don't know\"; a press is never published while a take is on its way", () => {
  for (const press of ["skip", "dont_know"] as const) {
    const sending = run(recorded(initialCard()), { type: "toggle", press }, { type: "compare" });
    assert.equal(sending.pressed, undefined, `Compare clears ${press}`);
    assert.deepEqual(publishedAnswer(sending), { status: "empty" });
    const failed = run(recorded(initialCard()), { type: "compare" }, { type: "failed" }, { type: "toggle", press });
    assert.equal(failed.pressed, press);
    const retrying = step(failed, { type: "retry" });
    assert.equal(retrying.pressed, undefined, `Try again clears ${press}`);
    assert.deepEqual(publishedAnswer(retrying), { status: "empty" });
    assert.equal(step(retrying, { type: "adopt", press }).pressed, undefined, "the host's saved press is not adopted while transcribing");
    const recording = run(initialCard(), { type: "record" }, { type: "granted" }, { type: "adopt", press });
    assert.equal(recording.pressed, undefined, "nor while recording");
  }
});

test("refused and failed: Try again records again or sends the same take again; after take 1 Cancel goes back to the compared view", () => {
  const refused = run(initialCard(), { type: "record" }, { type: "refused" });
  assert.equal(refused.phase, "refused");
  assert.equal(step(refused, { type: "record" }).phase, "requesting", "Try again asks again");
  assert.equal(step(refused, { type: "cancel" }).phase, "refused", "no Cancel before take 1");
  const failed = run(recorded(initialCard()), { type: "compare" }, { type: "failed" });
  assert.equal(failed.phase, "failed");
  assert.equal(step(failed, { type: "retry" }).phase, "transcribing");
  const later = withTakes(1);
  for (const state of [run(later, { type: "record" }, { type: "refused" }), run(later, { type: "record" }, { type: "unsupported" }), run(recorded(later), { type: "compare" }, { type: "failed" }), recorded(later)]) {
    const back = step(state, { type: "cancel" });
    assert.equal(back.phase, "compared", state.phase);
    assert.equal(back.takes.length, 1);
  }
  assert.equal(step(recorded(initialCard()), { type: "cancel" }).phase, "review", "Cancel only when a take exists");
});

test("a failed recording goes back to Record with its message, as a short take does", () => {
  const failed = run(initialCard(), { type: "record" }, { type: "granted" }, { type: "recording_failed" });
  assert.equal(failed.phase, "idle");
  assert.equal(failed.message, "recording_failed");
  assert.equal(step(failed, { type: "record" }).message, undefined);
  const later = run(withTakes(1), { type: "record" }, { type: "granted" }, { type: "recording_failed" });
  assert.equal(later.phase, "compared");
  assert.equal(later.message, "recording_failed");
});

test("nothing heard and too short go back to Record with their message; the next Record clears it", () => {
  const empty = run(recorded(initialCard()), { type: "compare" }, { type: "empty", takesLeft: 4 });
  assert.equal(empty.phase, "idle");
  assert.equal(empty.message, "nothing_heard");
  assert.equal(empty.takesLeft, 4, "an empty result spends a take");
  assert.deepEqual(publishedAnswer(empty), { status: "empty" });
  assert.equal(step(empty, { type: "record" }).message, undefined);
  const short = run(initialCard(), { type: "record" }, { type: "granted" }, { type: "too_short" });
  assert.equal(short.phase, "idle");
  assert.equal(short.message, "too_short");
  const laterEmpty = run(recorded(withTakes(1)), { type: "compare" }, { type: "empty", takesLeft: 3 });
  assert.equal(laterEmpty.phase, "compared", "after take 1 the compared view stays");
  assert.equal(laterEmpty.message, "nothing_heard");
  assert.deepEqual(publishedAnswer(laterEmpty), { status: "ready", value: { status: "answered" } });
  const laterShort = run(withTakes(1), { type: "record" }, { type: "granted" }, { type: "too_short" });
  assert.equal(laterShort.phase, "compared");
  assert.equal(laterShort.message, "too_short");
  assert.equal(step(laterShort, { type: "transcribed", take: take(2), takesLeft: 3 }).takes.length, 1, "nothing is written down outside transcribing");
});

test("a take that can never be written down goes back to Record, or to the compared view after take 1, with its message", () => {
  const first = run(recorded(initialCard()), { type: "compare" }, { type: "unusable" });
  assert.equal(first.phase, "idle");
  assert.equal(first.message, "unusable");
  assert.deepEqual(publishedAnswer(first), { status: "empty" });
  assert.equal(step(first, { type: "retry" }).phase, "idle", "nothing to send again");
  const later = run(recorded(withTakes(1)), { type: "compare" }, { type: "unusable" });
  assert.equal(later.phase, "compared");
  assert.equal(step(later, { type: "sync", takesLeft: 0 }).takesLeft, 0, "the backend's count");
});

test("a sync with more takes than the card shows takes them; at rest it shows the newest, already past the playback", () => {
  const synced = step(withTakes(1), { type: "sync", takes: [take(1), take(2)], takesLeft: 3 });
  assert.equal(synced.takes.length, 2);
  assert.equal(synced.phase, "compared");
  assert.equal(synced.selected, 1);
  assert.equal(synced.autoplayed, true);
  const pressed = step(step(initialCard(), { type: "toggle", press: "skip" }), { type: "sync", takes: [take(1)], takesLeft: 4 });
  assert.equal(pressed.pressed, undefined, "no press once a take exists");
  assert.deepEqual(publishedAnswer(pressed), { status: "ready", value: { status: "answered" } });
});

test("a sync with fewer takes than the card shows means they were lost: back to Record with the backend's allowance, Skip again possible", () => {
  const stuck = { ...withTakes(5), takesLeft: 0 };
  const lost = step(stuck, { type: "sync", takes: [], takesLeft: 5 });
  assert.equal(lost.phase, "idle");
  assert.deepEqual(lost.takes, []);
  assert.equal(lost.message, "takes_lost");
  assert.equal(lost.takesLeft, 5, "the backend lost its count too");
  assert.deepEqual(publishedAnswer(lost), { status: "empty" });
  assert.equal(step(lost, { type: "record" }).phase, "requesting");
  assert.equal(step(lost, { type: "toggle", press: "skip" }).pressed, "skip");
  const sending = run(recorded(withTakes(1)), { type: "compare" });
  assert.equal(step(sending, { type: "sync", takes: [], takesLeft: 5 }).takes.length, 1, "a take on its way finds out by itself");
});

test("takes lost clears the takes and returns to Record with its message", () => {
  const lost = step(run(recorded(withTakes(2)), { type: "compare" }), { type: "takes_lost" });
  assert.equal(lost.phase, "idle");
  assert.deepEqual(lost.takes, []);
  assert.equal(lost.selected, 0);
  assert.equal(lost.message, "takes_lost");
  assert.deepEqual(publishedAnswer(lost), { status: "empty" });
});

test("Say it again is refused when no takes are left", () => {
  const last = { ...withTakes(5), takesLeft: 0 };
  assert.equal(step(last, { type: "record" }).phase, "compared");
  assert.equal(step(withTakes(4), { type: "record" }).phase, "requesting");
});

test("restoring after a remount brings the takes back, compared, the last one selected and its playback already done", () => {
  const restored = step(initialCard(), { type: "restore", takes: [take(1), take(2)], takesLeft: 2 });
  assert.equal(restored.phase, "compared");
  assert.equal(restored.selected, 1);
  assert.equal(restored.takesLeft, 2);
  assert.equal(restored.autoplayed, true, "a remount never plays by itself again");
  assert.deepEqual(publishedAnswer(restored), { status: "ready", value: { status: "answered" } });
  const none = step(initialCard(), { type: "restore", takes: [], takesLeft: 4 });
  assert.equal(none.phase, "idle");
  assert.equal(none.takesLeft, 4);
  assert.equal(none.autoplayed, false);
  const busy = step(step(initialCard(), { type: "record" }), { type: "restore", takes: [take(1)], takesLeft: 4 });
  assert.equal(busy.phase, "requesting", "a card already in use keeps its own state");
  assert.equal(step(initialCard(), { type: "autoplayed" }).autoplayed, true);
});

test("a press is adopted from the host's saved answer before take 1", () => {
  assert.equal(step(initialCard(), { type: "adopt", press: "skip" }).pressed, "skip");
  const cleared = step({ ...initialCard(), pressed: "skip", message: "too_short" }, { type: "adopt", press: undefined });
  assert.equal(cleared.pressed, undefined, "an empty saved answer clears the press");
  assert.equal(cleared.message, "too_short", "and keeps the message");
  assert.equal(step(withTakes(1), { type: "adopt", press: "skip" }).pressed, undefined);
});
