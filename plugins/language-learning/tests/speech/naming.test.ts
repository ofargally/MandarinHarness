import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";

const read = (file: string) => fs.readFileSync(new URL(`../../src/${file}`, import.meta.url), "utf8");

test("on-screen texts send the learner to Text-to-speech settings, not to Listening", () => {
  for (const file of ["speech/engine/elevenlabs.ts", "speech/engine/service.ts", "speech/settings-store.ts", "speech/settings-view.ts", "speech/README.md", "main.ts"]) {
    const source = read(file);
    assert.doesNotMatch(source, /Listening settings|Listening plugin|saved Listening|Listening (starts|stores|speaks|stops)/, file);
  }
  for (const file of ["speech/engine/elevenlabs.ts", "speech/engine/service.ts"]) assert.match(read(file), /Text-to-speech settings/, file);
});

test("speaking texts name Text-to-speech, never Speech settings or Listening settings", () => {
  for (const file of ["speech/speaking-contract.ts", "speech/speaking-card.ts", "speech/speaking-editor.ts", "speech/speaking-answered.ts", "speech/speaking-practice-card.ts", "speech/speaking-marks.ts", "speech/speaking-text.ts", "speech/speaking-model.ts", "speech/speaking-player.ts", "speech/speaking-compare.ts", "speech/speaking-takes.ts", "speech/speaking-backend.ts", "speech/speaking-checks.ts", "speech/recorder.ts", "speech/engine/transcriber.ts", "repository/page/words-text.ts"]) {
    const source = read(file);
    assert.doesNotMatch(source, /Speech settings|(?<![-\w])speech isn't set up|Listening settings/, file);
  }
  assert.match(read("speech/speaking-contract.ts"), /Text-to-speech isn't set up/);
  assert.match(read("repository/page/words-text.ts"), /Speaking questions on in Text-to-speech settings/);
});

test("the settings page has a Text-to-speech and a Language repository section; the intro names Language Learning", () => {
  const main = read("main.ts");
  assert.match(main, /"Text-to-speech"/);
  assert.match(main, /"Language repository"/);
  const repository = read("repository/main.ts");
  assert.match(repository, /Language Learning uses the extractor model to read chats/);
  assert.doesNotMatch(repository, /Language Repository uses/);
});

test("texts about the extractor and auditor point to the host's Agent settings and its Cheap model", () => {
  // The pronunciation handler's message is checked in tests/repository/backend-pronunciations.test.ts.
  for (const file of ["repository/main.ts", "repository/page/words-text.ts", "repository/README.md"]) {
    const source = read(file);
    assert.doesNotMatch(source, /Settings → Agents/, file);
    assert.match(source, /Cheap\**\)? ?.*Settings → Agent\b|Settings → Agent\b.*Cheap/, file);
  }
});
