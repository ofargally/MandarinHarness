import assert from "node:assert/strict";
import test from "node:test";
import { Type } from "typebox";
import { preparePluginProblemType, readPluginProblemSnapshot, readPluginProblemSubmission, type PluginProblemSnapshot, type PluginProblemTypeDefinition } from "../src/core/plugin-problems.ts";
import { preparePluginProblemSubmission } from "../src/server/plugin-problems.ts";
import { pluginProblemTools } from "../src/agent/plugin-problem-tools.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

const image = { type: "image" as const, mimeType: "image/png", data: "YQ==" };
const input = { statement: "Say it", mode: "recall", modelSolution: "solution", payload: {} };
const occurrence = { messageId: "pose", contentIndex: 0, toolCallId: "call", toolName: "say_problem" };
const definition = (overrides: Partial<PluginProblemTypeDefinition> = {}) => preparePluginProblemType({ id: "say", label: "Say", contractVersion: 1,
  tool: { toolName: "say_problem", description: "Pose a spoken problem" }, problemSchema: Type.Object({}), submissionSchema: Type.String(), ...overrides });

async function pose(overrides: Partial<PluginProblemTypeDefinition> = {}): Promise<PluginProblemSnapshot> {
  const tool = pluginProblemTools([{ pluginId: "example", definition: definition(overrides), signal: new AbortController().signal, requireActive() {} }], "chat", { problemActive: false })[0]!;
  const result = await tool.execute("call", input) as { details: { pluginProblem: PluginProblemSnapshot } };
  return result.details.pluginProblem;
}
function submit(snapshot: PluginProblemSnapshot, overrides: Record<string, unknown> = {}, definitionOverrides: Partial<PluginProblemTypeDefinition> = {}) {
  const prepared = definition(definitionOverrides);
  const record = { id: "chat", kind: "practice", messages: [
    { id: "pose", role: "assistant", content: [{ type: "toolCall", id: "call", name: "say_problem", arguments: input }] },
    { id: "ack", role: "toolResult", toolCallId: "call", toolName: "say_problem", content: [], isError: false, details: { pluginProblem: snapshot } },
  ] as unknown as LhMessage[] };
  const resolve = () => ({ status: "available" as const, definition: prepared, signal: new AbortController().signal, requireActive() {} });
  const result = preparePluginProblemSubmission(record, { type: "plugin-problem-submission", problemId: snapshot.problemId, occurrence, submission: "said", ...overrides }, resolve);
  return { prepared: result, record };
}
const saved = (submission: ReturnType<typeof submit>) => readPluginProblemSubmission((submission.prepared.finish(submission.record)[0] as { details: unknown }).details)!;

test("a problem type shows the thinking box unless it sets showThinking to false", async () => {
  assert.equal(Object.hasOwn(definition(), "showThinking"), false, "absent stays absent");
  assert.equal(Object.hasOwn(definition({ showThinking: true }), "showThinking"), false, "true is the default");
  assert.equal(definition({ showThinking: false }).showThinking, false);
  assert.throws(() => definition({ showThinking: "no" as never }));
  assert.equal(Object.hasOwn(await pose(), "showThinking"), false, "a default pose saves the same snapshot as before");
  assert.equal(Object.hasOwn(await pose({ showThinking: true }), "showThinking"), false);
  assert.equal((await pose({ showThinking: false })).showThinking, false);
});

test("a saved problem keeps showThinking false, reads anything else as shown, and refuses a value that is not a boolean", async () => {
  const hidden = await pose({ showThinking: false });
  assert.equal(readPluginProblemSnapshot(hidden)?.showThinking, false);
  const shown = await pose();
  assert.equal(Object.hasOwn(readPluginProblemSnapshot(shown)!, "showThinking"), false);
  assert.equal(Object.hasOwn(readPluginProblemSnapshot({ ...shown, showThinking: true })!, "showThinking"), false);
  assert.equal(readPluginProblemSnapshot({ ...shown, showThinking: "no" }), null);
});

test("a hidden thinking box refuses thinking text and images, and saves an empty thinking", async () => {
  const hidden = await pose({ showThinking: false });
  assert.throws(() => submit(hidden, { thinking: "Why" }, { showThinking: false }), { message: "Thinking is not applicable to this problem" });
  assert.throws(() => submit(hidden, { images: { thinking: [image] } }, { showThinking: false }), { message: "Thinking images are not applicable to this problem" });
  assert.equal(saved(submit(hidden, {}, { showThinking: false })).thinking, "");
  assert.equal(saved(submit(hidden, { thinking: "" }, { showThinking: false })).thinking, "");
});

test("the default thinking box still saves the learner's thinking", async () => {
  const shown = await pose();
  assert.equal(saved(submit(shown, { thinking: "Why it works" })).thinking, "Why it works");
  assert.equal(saved(submit(shown)).thinking, "");
});
