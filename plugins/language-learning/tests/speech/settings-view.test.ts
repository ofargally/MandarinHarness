import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginSettingsSchema } from "learnharness-plugin-api";
import { mountSettings } from "../../src/speech/settings-view.ts";
import { flush, newDocument } from "../repository/words-dom.ts";

// The Text-to-speech settings' "Voice per language" section.
type Row = PluginSettingsSchema["rows"][number] & { options?: { value: string; label: string }[]; onChange(value: unknown): unknown };
const diego = { voiceId: "voice-diego", name: "Diego", labels: { gender: "male" } };
const lucia = { voiceId: "voice-lucia", name: "Lucía" };

function page(options: { languages: string[]; languageVoices?: Record<string, { voiceId: string; name?: string }>; speakingQuestions?: boolean; ready?: boolean }) {
  const document = newDocument();
  const container = document.createElement("div");
  document.body.append(container);
  const calls: [string, unknown][] = [];
  const listeners = new Set<(event: { topic: string; data: unknown }) => void>();
  let languages = options.languages;
  let languageVoices = options.languageVoices;
  let speakingQuestions = options.speakingQuestions ?? false;
  let speakingAutoplay = true;
  const ready = options.ready ?? true;
  const status = () => ({
    providers: [{ id: "elevenlabs", label: "ElevenLabs" }], provider: "elevenlabs", hasKey: true, voiceId: "voice-1", modelId: "m", ready,
    speakingQuestions, speakingReady: speakingQuestions && ready, speakingAutoplay,
    dialogue: { modelId: "eleven_v4", voices: [], showQuestions: "start", pauseSeconds: 0.4, showSpeaker: true, ready: false },
    ...(languageVoices ? { languageVoices } : {}), voicesReadable: true,
  });
  const handlers: Record<string, (input: unknown) => unknown> = {
    "get-status": () => status(),
    "list-models": () => ({ models: [], dialogueModels: [], status: status() }),
    "list-voices": () => ({ voices: [diego, lucia], status: status() }),
    "get-settings": () => ({ settings: { languages } }),
    "save-speech-settings": input => {
      const patch = input as { speakingQuestions?: boolean; speakingAutoplay?: boolean };
      if (patch.speakingQuestions !== undefined) speakingQuestions = patch.speakingQuestions;
      if (patch.speakingAutoplay !== undefined) speakingAutoplay = patch.speakingAutoplay;
      return status();
    },
    "set-language-voice": input => { const { language, voiceId } = input as { language: string; voiceId: string }; languageVoices = { ...languageVoices, [language]: [diego, lucia].find(voice => voice.voiceId === voiceId)! }; return status(); },
    "remove-language-voice": input => { const { [(input as { language: string }).language]: _, ...rest } = languageVoices ?? {}; languageVoices = Object.keys(rest).length ? rest : undefined; return status(); },
  };
  const schemas = new Map<HTMLElement, PluginSettingsSchema>();
  const ctx = {
    call: async (method: string, input?: unknown) => { calls.push([method, input]); const handler = handlers[method]; if (!handler) throw new Error(`no ${method}`); return handler(input); },
    ui: { mountSettingsRows: (slot: HTMLElement, schema: PluginSettingsSchema) => { schemas.set(slot, schema); return { update: (next: PluginSettingsSchema) => { schemas.set(slot, next); } }; } },
    onNotification: (listener: (event: { topic: string; data: unknown }) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    signal: new AbortController().signal,
  };
  mountSettings(container, new AbortController().signal, ctx as never);
  const section = () => container.querySelector<HTMLElement>("[data-testid=listening-settings-languages]");
  const rows = () => {
    const node = section();
    if (!node) return [];
    for (const [slot, schema] of schemas) if (node.contains(slot)) return schema.rows as Row[];
    return [];
  };
  const allRows = () => [...schemas.values()].flatMap(schema => schema.rows as Row[]);
  const speaking = () => container.querySelector<HTMLElement>("[data-testid=listening-settings-speaking]");
  const speakingRows = () => {
    const node = speaking();
    if (!node) return [];
    for (const [slot, schema] of schemas) if (node.contains(slot)) return schema.rows as Row[];
    return [];
  };
  return { container, calls, section, rows, allRows, speaking, speakingRows, setLanguages: (next: string[]) => { languages = next; }, notify: (topic: string) => { for (const listener of listeners) listener({ topic, data: {} }); } };
}

test("Voice per language sits right after Listening questions, with the hint and one row per listed language, the listening voice by default", async () => {
  const p = page({ languages: ["de", "fr"] });
  await flush();
  const section = p.section()!;
  assert.ok(section, "the section is shown");
  assert.equal(section.previousElementSibling?.getAttribute("data-testid"), "listening-settings-listening");
  assert.equal(section.querySelector("h3")?.textContent, "Voice per language");
  assert.equal(section.querySelector("p")?.textContent, "Add a voice for each language you study. A voice made for a language sounds natural in it. A language with no voice of its own uses the listening voice.");
  assert.deepEqual(p.rows().map(row => [row.label, row.value]), [["German voice", ""], ["French voice", ""]]);
  assert.deepEqual(p.rows()[0]!.options!.map(option => [option.value, option.label]), [["", "Same as the listening voice"], ["voice-diego", "Diego · male"], ["voice-lucia", "Lucía"]]);
  assert.equal(p.rows()[0]!.description, "No German voice yet: the listening voice speaks German.");
  const listening = p.allRows().find(row => row.key === "voice")!;
  assert.equal(listening.description, "Your ElevenLabs voices, including the default ones. This voice speaks every language that has no voice of its own below.");
});

test("choosing a language's voice saves it, Same as the listening voice removes it, and a saved voice of a language no longer listed keeps its row", async () => {
  const p = page({ languages: ["de"], languageVoices: { es: lucia } });
  await flush();
  assert.deepEqual(p.rows().map(row => [row.label, row.value]), [["German voice", ""], ["Spanish voice", "voice-lucia"]]);
  assert.equal(p.rows()[1]!.description, undefined, "no status line once a voice is set");
  await p.rows()[0]!.onChange("voice-diego");
  await flush();
  assert.deepEqual(p.calls.filter(([method]) => method.endsWith("language-voice")), [["set-language-voice", { language: "de", voiceId: "voice-diego" }]]);
  assert.equal(p.rows()[0]!.value, "voice-diego");
  await p.rows()[1]!.onChange("");
  await flush();
  assert.deepEqual(p.calls.filter(([method]) => method.endsWith("language-voice")).at(-1), ["remove-language-voice", { language: "es" }]);
  assert.deepEqual(p.rows().map(row => row.label), ["German voice"], "Spanish is not in the list and has no voice any more");
});

test("the rows follow the repository's languages list, and the section is hidden while there is none", async () => {
  const p = page({ languages: [] });
  await flush();
  assert.equal(p.section()!.hidden, true);
  p.setLanguages(["ja"]);
  p.notify("changed");
  await flush();
  assert.equal(p.section()!.hidden, false);
  assert.deepEqual(p.rows().map(row => row.label), ["Japanese voice"]);
});

test("Speaking questions sits right after Dialogue questions, with its hint and one switch whose description is the privacy line", async () => {
  const p = page({ languages: [] });
  await flush();
  const section = p.speaking();
  assert.ok(section, "the section is shown");
  assert.equal(section.previousElementSibling?.getAttribute("data-testid"), "listening-settings-dialogue");
  assert.equal(section.querySelector("h3")?.textContent, "Speaking questions");
  assert.equal(section.querySelector(".lh-listening-settings__hint")?.textContent, "You say a sentence out loud, and the card compares it with a natural one.");
  const rows = p.speakingRows();
  assert.deepEqual(rows.map(row => [row.key, row.type, row.label, row.value]), [["speakingQuestions", "toggle", "Speaking questions", false], ["speakingAutoplay", "toggle", "Play both sentences after take 1", true]]);
  assert.equal(rows[0]!.description, "Recordings are sent to ElevenLabs to be written down. They are deleted from this computer when the card is answered. What was heard in take 1 is saved with the chat.");
});

test("the speaking switch saves speakingQuestions, and the readiness line follows off, on and ready, and on but not ready", async () => {
  const p = page({ languages: [] });
  await flush();
  const readiness = () => p.speaking()!.querySelector<HTMLElement>(".lh-listening-settings__readiness")!;
  assert.equal(readiness().textContent, "Off: the agent won't pose speaking questions.");
  await p.speakingRows()[0]!.onChange(true);
  await flush();
  assert.deepEqual(p.calls.filter(([method]) => method === "save-speech-settings"), [["save-speech-settings", { speakingQuestions: true }]]);
  assert.equal(p.speakingRows()[0]!.value, true);
  assert.equal(readiness().textContent, "Ready: the agent can pose speaking questions in lessons and practice.");
  assert.equal(readiness().dataset.ready, "true");
  const notReady = page({ languages: [], speakingQuestions: true, ready: false });
  await flush();
  const line = notReady.speaking()!.querySelector<HTMLElement>(".lh-listening-settings__readiness")!;
  assert.equal(line.textContent, "Not ready: Listening questions must be ready first. The agent won't pose speaking questions until then.");
  assert.equal(line.dataset.ready, "false");
});

test("\"Play both sentences after take 1\" sits under the speaking switch with its hint, and pressing it saves speakingAutoplay", async () => {
  const p = page({ languages: [] });
  await flush();
  const row = p.speakingRows()[1]!;
  assert.deepEqual([row.key, row.type, row.label, row.value], ["speakingAutoplay", "toggle", "Play both sentences after take 1", true]);
  assert.equal(row.description, "After your first take, the card plays the natural sentence and then your take. Off: nothing plays until you press Play.");
  await row.onChange(false);
  await flush();
  assert.deepEqual(p.calls.filter(([method]) => method === "save-speech-settings"), [["save-speech-settings", { speakingAutoplay: false }]]);
  assert.equal(p.speakingRows()[1]!.value, false);
});

test("the key permissions line names Speech to Text for speaking questions", async () => {
  const p = page({ languages: [] });
  await flush();
  const hints = [...p.container.querySelectorAll(".lh-listening-key .lh-listening-settings__hint")].map(node => node.textContent);
  assert.ok(hints.includes("When you create the key in ElevenLabs, allow \"Text to Speech\", \"Speech to Text\", \"Models: Read\" and \"Voices: Read\". The voice lists need \"Voices: Read\" and speaking questions need \"Speech to Text\"; everything else works without them."));
});
