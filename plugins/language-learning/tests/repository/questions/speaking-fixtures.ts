/** Saved speaking questions as the host saves them, in practice and in a lesson, for the practice type, transcript,
 * pipeline and tools tests. Synthetic data only. */
const t0 = 1_763_200_000_000;

/** A practice speaking question on these target entries. */
export const speakingPayload = (target: object[], task = "translate") =>
  ({ task, target, language: "es", sentence: "Quiero un café.", ...(task === "translate" ? { meaning: "I want a coffee." } : {}) });

/** A speaking grading result with take 1 heard as `heard` and these results on the target words, in target order. */
export const speakingResult = (heard: string, targets: { word: string; result: string; lookedFor?: string }[], task = "translate") =>
  ({ modality: "speaking", task, outcome: "answered", takeCount: 1, take1: { heard, seconds: 1.5, targets, closest: "sentence", differences: [] }, laterTakes: [] });

/** The pose of speaking question `n` (problem `kp<n>`, call `kt<n>`) and its acknowledgment. */
export function speakingPose(n: number, payload: object, ts = t0) {
  const input = { statement: "Say it in Spanish.", mode: "recall", modelSolution: "Quiero un café.", payload };
  return [
    { id: `ka${n}`, role: "assistant", content: [{ type: "toolCall", id: `kt${n}`, name: "speaking", arguments: input }], stopReason: "toolUse", timestamp: ts },
    { id: `kr${n}`, role: "toolResult", toolCallId: `kt${n}`, toolName: "speaking", content: [], isError: false, timestamp: ts,
      details: { pluginProblem: { protocolVersion: 1, problemId: `kp${n}`, pluginId: "language-learning", typeId: "speaking_practice", label: "Speaking question", contractVersion: 1, input } } },
  ];
}

/** One submission on speaking question `n`, message `id`, with its processing result or error. */
export function speakingSubmit(id: string, n: number, submission: object, processing?: { result: object } | { error: string }, thinking = "", ts = t0) {
  const envelope = { kind: "plugin-problem-submission", problemId: `kp${n}`, pluginId: "language-learning", typeId: "speaking_practice", contractVersion: 1, submission, thinking,
    ...(processing ? { processing } : {}), submittedAt: "2026-11-18T00:00:00Z" };
  return { id, role: "custom", customType: "plugin-problem-submission", content: JSON.stringify(envelope), display: true, details: envelope, timestamp: ts };
}

/** The tutor's conclude of speaking question `n` and its result. */
export function speakingConclude(n: number, outcome = "solved", ts = t0) {
  return [
    { id: `kk${n}`, role: "assistant", content: [{ type: "toolCall", id: `kkc${n}`, name: "conclude", arguments: { outcome, verdict: "v", rung: null, missClass: null } }], stopReason: "toolUse", timestamp: ts },
    { id: `kkr${n}`, role: "toolResult", toolCallId: `kkc${n}`, toolName: "conclude", content: [], details: null, isError: false, timestamp: ts },
  ];
}

/** A lesson speaking question: call `id`, question `q-<id>`, saved on assistant message `a-<id>`. */
export const lessonSpeakingPose = (id: string, payload: object, question = "Say it.", ts = t0) => ({ id: `a-${id}`, role: "assistant", stopReason: "toolUse", timestamp: ts,
  content: [{ type: "toolCall", id, name: "speaking_question", arguments: {} }],
  lhQuestions: { "0": { questionId: `q-${id}`, pluginId: "language-learning", typeId: "speaking", label: "Speaking question", input: { question, type: "check", nodeId: "n1", payload } } } });

/** The learner's answer to lesson speaking question `id`, message `r-<id>`, with its grading (`{ result }` or `{ error }`) and
 * any other answer fields (`extra`, such as thinking). */
export const lessonSpeakingReply = (id: string, answer: object, grading: object, extra: object = {}, ts = t0) => ({ id: `r-${id}`, role: "toolResult", toolCallId: id,
  toolName: "speaking_question", content: [], isError: false, timestamp: ts,
  details: { kind: "plugin-question", questionId: `q-${id}`, pluginId: "language-learning", typeId: "speaking", contractVersion: 1, answer, grading, ...extra } });
