import assert from "node:assert/strict";
import { test } from "node:test";
import { createElevenLabsTranscriber } from "../../src/speech/engine/elevenlabs.ts";
import { baseMimeType, MAX_TAKE_BYTES, MAX_TAKE_SECONDS, takeAudioProblem } from "../../src/speech/engine/transcriber.ts";

const WEBM = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);
const ascii = (text: string) => [...text].map(char => char.charCodeAt(0));
const OGG = new Uint8Array([...ascii("OggS"), 0, 2, 0, 0]);
const MP4 = new Uint8Array([0, 0, 0, 0x20, ...ascii("ftypisom")]);
const WAV = new Uint8Array([...ascii("RIFF"), 36, 0, 0, 0, ...ascii("WAVE"), ...ascii("fmt ")]);
const request = { audio: WEBM, mimeType: "audio/webm;codecs=opus", language: "zh-TW", apiKey: "secret" };
const reply = { language_code: "zho", language_probability: 0.98, text: "我想要一杯茶", audio_duration_secs: 2.4, words: [
  { text: "我想要", type: "word", start: 0.1, end: 0.8, logprob: -0.1 },
  { text: " ", type: "spacing", start: 0.8, end: 0.9 },
  { text: "(cough)", type: "audio_event", start: 0.9, end: 1.1 },
  { text: "一杯", type: "word", start: null, end: 1.4 },
  { text: "茶", type: "word", start: 1.5, end: 1.9 },
  { text: "back", type: "word", start: 2, end: 1.9 },
] };
const failing = (status: number, body?: unknown) => createElevenLabsTranscriber({
  fetch: async () => body === undefined ? new Response("PRIVATE", { status }) : Response.json(body, { status }),
});
const FALLBACK = { code: "provider_failed", message: "ElevenLabs could not write down this take. Try again." };
const UNREADABLE = { code: "provider_failed", message: "ElevenLabs returned an unreadable transcript. Try again." };

test("the transcriber posts the take to ElevenLabs speech-to-text with the base language and word timestamps", async () => {
  let seenUrl = "", seen: RequestInit | undefined;
  const transcriber = createElevenLabsTranscriber({ fetch: async (url, init) => { seenUrl = String(url); seen = init; return Response.json(reply); } });
  assert.equal(transcriber.id, "elevenlabs");
  await transcriber.transcribe(request);
  assert.equal(seenUrl, "https://api.elevenlabs.io/v1/speech-to-text");
  assert.equal(seen!.method, "POST");
  assert.equal(seen!.redirect, "error");
  assert.equal((seen!.headers as Record<string, string>)["xi-api-key"], "secret");
  assert.equal((seen!.headers as Record<string, string>).Accept, "application/json");
  const form = seen!.body as FormData;
  assert.equal(form.get("model_id"), "scribe_v3");
  assert.equal(form.get("language_code"), "zh");
  assert.equal(form.get("timestamps_granularity"), "word");
  assert.equal(form.get("tag_audio_events"), "false");
  assert.equal(form.get("enable_logging"), null, "zero retention is for enterprise accounts only");
  const file = form.get("file") as File;
  assert.equal(file.type, "audio/webm");
  assert.equal(file.name, "take.webm");
  assert.deepEqual([...new Uint8Array(await file.arrayBuffer())], [...WEBM]);
});

test("the transcript keeps the text and the timed words only", async () => {
  const transcript = await createElevenLabsTranscriber({ fetch: async () => Response.json(reply) }).transcribe(request);
  assert.deepEqual(transcript, { text: "我想要一杯茶", words: [{ text: "我想要", start: 0.1, end: 0.8 }, { text: "茶", start: 1.5, end: 1.9 }], durationSeconds: 2.4 });
  const bare = await createElevenLabsTranscriber({ fetch: async () => Response.json({ text: "hola" }) }).transcribe(request);
  assert.deepEqual(bare, { text: "hola", words: [] });
});

test("transcriber errors are readable and name the Speech to Text permission", async () => {
  await assert.rejects(failing(401, { detail: { status: "missing_permissions", message: "PRIVATE speech_to_text" } }).transcribe(request),
    (error: Error & { code?: string; missingPermission?: string }) => error.code === "auth_failed" && error.missingPermission === "Speech to Text"
      && error.message === "This API key can't write down speech. Edit the key in ElevenLabs and turn on \"Speech to Text\", or create a new key with it.");
  await assert.rejects(failing(401, { detail: { status: "quota_exceeded" } }).transcribe(request), { code: "quota_exceeded", message: "Your ElevenLabs credits are used up. Add credits or wait for your quota to reset, then try again." });
  const rejected = { code: "auth_failed", message: "ElevenLabs rejected the API key. Check the key in Text-to-speech settings." };
  await assert.rejects(failing(400, { detail: { status: "invalid_api_key" } }).transcribe(request), rejected);
  await assert.rejects(failing(401).transcribe(request), rejected);
  await assert.rejects(failing(403).transcribe(request), rejected);
  await assert.rejects(failing(429).transcribe(request), { code: "rate_limited", message: "ElevenLabs is rate-limiting requests. Wait a moment and try again." });
  for (const status of [500, 404, 422, 402]) await assert.rejects(failing(status, { detail: [{ msg: "PRIVATE" }] }).transcribe(request), FALLBACK, String(status));
  await assert.rejects(failing(400, { detail: { status: "model_not_found" } }).transcribe(request), FALLBACK);
});

test("a transcript reply that is too large or not JSON is unreadable", async () => {
  const stream = (text: string) => new ReadableStream<Uint8Array>({ pull(controller) { controller.enqueue(new TextEncoder().encode(text)); controller.close(); } });
  const huge = JSON.stringify({ text: "x".repeat(1024 * 1024 + 1) });
  await assert.rejects(createElevenLabsTranscriber({ fetch: async () => new Response(stream(huge), { headers: { "content-type": "application/json" } }) }).transcribe(request), UNREADABLE);
  await assert.rejects(createElevenLabsTranscriber({ fetch: async () => new Response("not json", { headers: { "content-type": "application/json" } }) }).transcribe(request), UNREADABLE);
  await assert.rejects(createElevenLabsTranscriber({ fetch: async () => Response.json({ words: [] }) }).transcribe(request), UNREADABLE);
});

test("the transcriber times out, reports no connection, and rethrows the plugin's end as it is", async () => {
  await assert.rejects(createElevenLabsTranscriber({ timeoutMs: 5, fetch: () => new Promise(() => {}) }).transcribe(request),
    { code: "timeout", message: "Writing down the take took too long. Try again." });
  await assert.rejects(createElevenLabsTranscriber({ fetch: async () => { throw new TypeError("fetch failed"); } }).transcribe(request),
    { code: "provider_failed", message: "Could not reach ElevenLabs. Check your connection and try again." });
  let seen: AbortSignal | undefined;
  const hanging = createElevenLabsTranscriber({ fetch: (_url, init) => { seen = init!.signal!; return new Promise(() => {}); } });
  const lifetime = new AbortController();
  const pending = hanging.transcribe({ ...request, lifetime: lifetime.signal });
  for (let turn = 0; turn < 1000 && !seen; turn++) await new Promise(resolve => setImmediate(resolve));
  assert.ok(seen, "the request was sent");
  const reason = new Error("Listening is disabled.");
  lifetime.abort(reason);
  await assert.rejects(pending, error => error === reason);
  assert.equal(seen!.aborted, true);
});

test("a take's audio must be an allowed type with matching bytes and at most 1 MiB", () => {
  assert.equal(MAX_TAKE_BYTES, 1024 * 1024);
  assert.equal(MAX_TAKE_SECONDS, 20);
  assert.equal(baseMimeType(" Audio/WebM ; codecs=opus"), "audio/webm");
  for (const [type, bytes] of [["audio/webm;codecs=opus", WEBM], ["audio/ogg; codecs=opus", OGG], ["audio/mp4", MP4], ["audio/wav", WAV]] as const) {
    assert.equal(takeAudioProblem(bytes, type), undefined, type);
  }
  const bad = "This take can't be used. Record it again.";
  assert.equal(takeAudioProblem(OGG, "audio/webm"), bad, "wrong magic bytes");
  assert.equal(takeAudioProblem(WEBM, "audio/mpeg"), bad, "unknown type");
  assert.equal(takeAudioProblem(WEBM, "constructor"), bad, "an inherited name is not a type");
  assert.equal(takeAudioProblem(new Uint8Array(), "audio/webm"), bad, "empty");
  const big = new Uint8Array(MAX_TAKE_BYTES + 1); big.set(WEBM);
  assert.equal(takeAudioProblem(big, "audio/webm"), bad, "over 1 MiB");
  const edge = new Uint8Array(MAX_TAKE_BYTES); edge.set(WEBM);
  assert.equal(takeAudioProblem(edge, "audio/webm"), undefined);
  assert.equal(takeAudioProblem(new Uint8Array([...ascii("RIFF"), 0, 0, 0, 0, ...ascii("AVI ")]), "audio/wav"), bad);
});
