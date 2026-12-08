/** The speaking card as a practice problem: the editor, the submitted card and the renderer. */
import type { PluginProblemEditorHandle, PluginProblemEditorProps, PluginProblemRenderer, PluginQuestionEditorHandle } from "learnharness-plugin-api";
import { element } from "./dom.ts";
import { SPEAKING_PRACTICE_TYPE_ID, type SpeakingAnswer, type SpeakingPayload } from "./speaking-contract.ts";
import { mountAnsweredView } from "./speaking-answered.ts";
import { mountCue, payloadOf, tags, type SpeakingDeps } from "./speaking-card.ts";
import { mountSpeakingEditor } from "./speaking-editor.ts";
import { combine } from "./views.ts";

/** The practice card's editor: the tags and the cue (the dock shows the statement above), then the lesson's editor for
 * the problem. Once the backend holds an answer to the problem, the answered card takes its place, with no recorder,
 * and the editor reports empty so no second submission starts. The backend is asked on mount and each time the card
 * becomes active again, as it does when the submission's turn ends. */
function mountSpeakingPracticeEditor(container: HTMLElement, props: PluginProblemEditorProps<SpeakingPayload>, deps: SpeakingDeps): PluginProblemEditorHandle {
  const document = container.ownerDocument;
  const payload = payloadOf(props.input);
  const root = element(document, "div", "lh-speaking-practice-card");
  const top = element(document, "div", "lh-speaking");
  const editorHost = element(document, "div", "");
  root.append(top, editorHost);
  container.append(root);
  /** Ends the open editor: aborted by `dispose` and when the answered card replaces it. */
  const editing = new AbortController();
  let disposed = false, answered = false, active = props.active;
  let answeredCleanup: (() => void) | undefined;
  const cleanups: (() => void)[] = [];
  let inner: PluginQuestionEditorHandle;
  try {
    top.append(tags(document, payload.task));
    cleanups.push(mountCue(top, payload, deps, editing.signal, false));
    inner = mountSpeakingEditor(editorHost, {
      chatId: props.chatId, problemId: props.problemId, input: props.input, signal: editing.signal, active: props.active, answer: props.submission,
      onChange: state => { if (!answered && !disposed) props.onChange(state); },
    }, deps);
  } catch (error) { editing.abort(); combine(cleanups)(); root.remove(); throw error; }
  const showAnswered = (outcome: Record<string, unknown>) => {
    if (answered || disposed) return;
    answered = true;
    editing.abort();
    combine(cleanups)();
    root.replaceChildren();
    answeredCleanup = mountAnsweredView(root, { input: props.input, graded: { grading: outcome }, signal: props.signal }, deps);
    props.onChange({ status: "empty" });
  };
  const check = () => {
    if (answered || disposed) return;
    void deps.call("speaking-takes", { chatId: props.chatId, problemId: props.problemId }).then(read => {
      const outcome = (read as { answered?: unknown } | null)?.answered;
      if (outcome && typeof outcome === "object" && !Array.isArray(outcome)) showAnswered(outcome as Record<string, unknown>);
    }, () => {});
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    props.signal.removeEventListener("abort", dispose);
    editing.abort();
    combine(cleanups)();
    answeredCleanup?.();
    root.remove();
  };
  if (props.signal.aborted) dispose();
  else { props.signal.addEventListener("abort", dispose, { once: true }); check(); }
  return {
    update(next) {
      if (disposed) return;
      const wasActive = active;
      active = next.active;
      if (answered) return;
      inner.update({ answer: next.submission, active: next.active });
      if (!wasActive && active) check();
    },
    focus() { if (!answered) inner.focus(); },
    handleKeyDown: key => (answered || disposed ? "pass" : inner.handleKeyDown?.(key) ?? "pass"),
    dispose,
  };
}

/** The submitted practice card: the answered card read from the processing result, or the failed-grade line. */
function mountSpeakingPracticeSubmitted(container: HTMLElement, props: Parameters<NonNullable<PluginProblemRenderer<SpeakingPayload, SpeakingAnswer>["mountSubmitted"]>>[1], deps: SpeakingDeps): () => void {
  return mountAnsweredView(container, { input: props.input, graded: { grading: props.processing, answer: props.submission }, signal: props.signal }, deps);
}

export function speakingPracticeRenderer(deps: SpeakingDeps): PluginProblemRenderer<SpeakingPayload, SpeakingAnswer> {
  return {
    id: SPEAKING_PRACTICE_TYPE_ID,
    supportedContractVersions: [1],
    mountSubmissionEditor: (container, props) => mountSpeakingPracticeEditor(container, props, deps),
    mountSubmitted: (container, props) => mountSpeakingPracticeSubmitted(container, props, deps),
  };
}
