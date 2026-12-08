import React, { act } from "react";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Chat } from "../components/chat.tsx";
import { appendToPrimaryInput } from "../components/dictation.tsx";
import { notifySettingsSaved } from "../components/settings-signal.ts";
import type { LhMessage, PluginProblemSnapshot, PluginSubmissionTarget } from "../src/core/index.ts";
import { mountPluginChrome } from "./helpers/plugin-chrome.tsx";

// Production Chat -> PracticeDock -> PluginProblemDockContent for a plugin problem whose type hides the thinking box.
const occurrence = { messageId: "pose", contentIndex: 0, toolCallId: "call", toolName: "say_problem" };
const image = { type: "image" as const, mimeType: "image/png", data: "YQ==" };
const problem = (showThinking: boolean): PluginProblemSnapshot => ({
	protocolVersion: 1, problemId: "problem-one", pluginId: "fixture", typeId: "say", label: "Say it", contractVersion: 1,
	input: { statement: "Say the sentence", mode: "recall", modelSolution: "Committed solution", payload: {} },
	problemSchema: { type: "object" }, submissionSchema: { type: "string" }, requiresSubmissionRefinement: false, requiresProcessing: false,
	...(showThinking ? {} : { showThinking: false as const }),
});
const record = (snapshot: PluginProblemSnapshot) => [
	{ id: "pose", role: "assistant", api: "openai-completions", provider: "fixture", model: "fixture", timestamp: 1, stopReason: "toolUse",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		content: [{ type: "toolCall", id: "call", name: occurrence.toolName, arguments: snapshot.input }] },
	{ id: "ack", role: "toolResult", toolCallId: "call", toolName: occurrence.toolName, content: [{ type: "text", text: "Posed" }], isError: false, timestamp: 2, details: { pluginProblem: snapshot } },
] as unknown as LhMessage[];

async function fixture({ showThinking, takesSpeech }: { showThinking: boolean; takesSpeech: boolean }) {
	const snapshot = problem(showThinking), messages = record(snapshot);
	const heard: string[] = [], targets: PluginSubmissionTarget[] = [], posts: Record<string, unknown>[] = [];
	const f = await mountPluginChrome({ activate(ctx) {
		ctx.registerProblemRenderer({ id: "say", supportedContractVersions: [1], mountSubmissionEditor(container, props) {
			container.append(container.ownerDocument.createElement("output"));
			props.onChange({ status: "ready", value: "said" });
			return { update() {}, focus() {}, dispose() {}, ...(takesSpeech ? { appendTranscript(text: string) { heard.push(text); } } : {}) };
		} });
		// A hook that writes into the thinking channel, as an image or handwriting plugin might.
		ctx.registerSubmissionInterceptor({ id: "thinking-writer", intercept(submission, target) {
			targets.push(target);
			if (submission.type !== "plugin-problem-submission") return null;
			return { ...submission, thinking: { text: "hook thinking", images: [image] } };
		} });
	} }, <Chat chatId="one" title="Synthetic practice" kind="practice" initialMessages={messages} />, {
		pathname: "/chat/one",
		prepareDom(dom) {
			const values = new Map<string, string>();
			const previous = new Map<string, PropertyDescriptor | undefined>();
			for (const [key, value] of Object.entries({
				ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
				navigator: { userAgent: "", platform: "", mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) } },
				location: new URL("http://fixture/chat/one"),
				localStorage: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) },
			})) {
				previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
				Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
			}
			Object.defineProperty(dom.window.HTMLElement.prototype, "getAnimations", { configurable: true, value: () => [] });
			Object.defineProperty(dom.window.HTMLElement.prototype, "animate", { configurable: true, value: () => ({ cancel() {}, finished: Promise.resolve() }) });
			return () => { for (const [key, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); } };
		},
		fetch: async (input, init) => {
			const url = String(input);
			if (init?.method === "POST") { posts.push(JSON.parse(String(init.body)) as Record<string, unknown>); return Response.json({ message: "Fixture stops here" }, { status: 500 }); }
			if (url === "/api/settings") return Response.json({ settings: { version: 1, dictation: { engine: "parakeet" } }, dictationEngine: "parakeet" });
			if (url === "/api/stt/local") return Response.json({ model: { state: "ready" } });
			if (url === "/api/models") return Response.json({ providers: [], models: [], slots: {} });
			if (url === "/api/chats/one") return Response.json({ id: "one", kind: "practice", messages, pluginProblemAvailability: { problemId: "problem-one", status: "available" } });
			if (url === "/api/chats/one/side-chats") return Response.json({ threads: [] });
			if (url === "/api/jobs?chatId=one") return Response.json({ jobs: [], turnInFlight: false });
			throw new Error(`Unexpected fixture request: ${url}`);
		},
	});
	await act(async () => { notifySettingsSaved("dictation"); });
	const query = <T extends Element>(selector: string) => f.document.querySelector<T>(selector);
	return { ...f, heard, targets, posts, query,
		async submit() {
			const send = query<HTMLButtonElement>('[data-testid="practice-send"]');
			assert.ok(send, "the practice dock shows its Submit button");
			assert.equal(send.disabled, false, "the ready editor can be submitted");
			await f.click(send);
			for (let i = 0; i < 5 && !posts.length; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
		},
	};
}

test("Chat sends no thinking text or thinking images for a problem with a hidden thinking box, even when a hook writes some", async () => {
	const f = await fixture({ showThinking: false, takesSpeech: true });
	try {
		assert.ok(f.query('[data-testid="plugin-problem-dock"] output'), "the plugin editor is mounted");
		assert.equal(f.query('[data-testid="practice-thinking-field"]'), null, "no thinking box");
		await f.submit();
		console.log("sent:", JSON.stringify(f.posts.map(post => post.input)));
		assert.equal(f.posts.length, 1);
		const sent = f.posts[0]!.input as Record<string, unknown>;
		assert.equal(sent.type, "plugin-problem-submission");
		assert.equal(sent.submission, "said");
		assert.equal(Object.hasOwn(sent, "thinking"), false, "no thinking field");
		assert.equal((sent.images as { thinking?: unknown } | undefined)?.thinking, undefined, "no thinking images");
	} finally { await f.close(); }
});

test("Chat still sends the hook's thinking for a problem with the thinking box shown", async () => {
	const f = await fixture({ showThinking: true, takesSpeech: false });
	try {
		assert.ok(f.query('[data-testid="practice-thinking-field"]'), "the thinking box shows");
		await f.submit();
		const sent = f.posts[0]!.input as { thinking?: string; images?: { thinking?: unknown[] } };
		assert.equal(sent.thinking, "hook thinking");
		assert.equal(sent.images?.thinking?.length, 1);
	} finally { await f.close(); }
});

test("Chat sends dictation to the plugin editor when the thinking box is hidden", async () => {
	const f = await fixture({ showThinking: false, takesSpeech: true });
	try {
		await act(async () => { appendToPrimaryInput("spoken words"); });
		console.log("editor heard:", JSON.stringify(f.heard));
		assert.deepEqual(f.heard, ["spoken words"]);
	} finally { await f.close(); }
});

for (const [showThinking, takesSpeech, enabled] of [[false, false, false], [false, true, true], [true, false, true]] as const) {
	test(`Chat's microphone is ${enabled ? "on" : "off"} for a ${showThinking ? "shown" : "hidden"} thinking box and an editor that ${takesSpeech ? "takes" : "takes no"} speech`, async () => {
		const f = await fixture({ showThinking, takesSpeech });
		try {
			const toggle = f.query<HTMLButtonElement>('[data-testid="dictation-toggle"]');
			assert.ok(toggle, "the page shows its microphone");
			console.log("dictation toggle disabled:", toggle.disabled);
			assert.equal(toggle.disabled, !enabled);
		} finally { await f.close(); }
	});
}
