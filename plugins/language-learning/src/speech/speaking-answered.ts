/** The speaking card once answered: the Natural row with its player, take 1 as heard (no player, the takes are
 * deleted), the notes, the chips and the practice line; skipped and dont_know say so; a grading error says the
 * comparison can't be shown. */
import type { PluginQuestionAnsweredContext } from "learnharness-plugin-api";
import { element } from "./dom.ts";
import type { Comparison } from "./speaking-compare.ts";
import { targetResultOf, type SpeakingAnswer, type SpeakingPayload } from "./speaking-contract.ts";
import { chipSummary, compareRow, mountCue, naturalRow, notes, payloadOf, practiceLine, tags, voicePlayer, type SpeakingDeps } from "./speaking-card.ts";
import { answeredMarks, plainUnits, sentenceNode } from "./speaking-marks.ts";
import { SPEAKING_CARD_TEXT } from "./speaking-text.ts";
import { combine, markdown } from "./views.ts";

type GradedTake1 = { heard: string; seconds: number; targets: Comparison["targets"]; closest: string; differences: Comparison["differences"] };
/** What the answered card reads from the grading result. */
type Graded =
  | { outcome: "answered"; take1: GradedTake1; laterTakes: string[] }
  | { outcome: "skipped" }
  | { outcome: "dont_know" }
  | { outcome: "error" };

function readGraded(props: { grading?: unknown; answer?: unknown }): Graded {
  const grading = props.grading as { result?: unknown } | { error: string } | undefined;
  const result = grading && typeof grading === "object" && "result" in grading ? grading.result : undefined;
  const fields = result && typeof result === "object" && !Array.isArray(result) ? result as Record<string, unknown> : undefined;
  const outcome = fields?.outcome ?? (grading ? undefined : (props.answer as { status?: unknown } | undefined)?.status);
  if (outcome === "skipped" || outcome === "dont_know") return { outcome };
  if (outcome !== "answered" || !fields) return { outcome: "error" };
  const take1 = fields.take1 as Record<string, unknown> | undefined;
  if (!take1 || typeof take1.heard !== "string") return { outcome: "error" };
  const targets = Array.isArray(take1.targets) ? (take1.targets as unknown[]).flatMap(gradedTarget) : [];
  const differences = Array.isArray(take1.differences) ? (take1.differences as unknown[]).filter((d): d is Comparison["differences"][number] => !!d && typeof (d as { expected?: unknown }).expected === "string" && typeof (d as { heard?: unknown }).heard === "string") : [];
  const laterTakes = Array.isArray(fields.laterTakes) ? (fields.laterTakes as unknown[]).filter((line): line is string => typeof line === "string") : [];
  return { outcome: "answered", take1: { heard: take1.heard, seconds: typeof take1.seconds === "number" ? take1.seconds : 0, targets, closest: typeof take1.closest === "string" ? take1.closest : "none", differences }, laterTakes };
}

/** One target of take 1 as the tutor read it, by its result text; none when the text is unknown. */
function gradedTarget(value: unknown): Comparison["targets"] {
  if (!value || typeof value !== "object") return [];
  const { word, result } = value as { word?: unknown; result?: unknown };
  if (typeof word !== "string") return [];
  const state = targetResultOf(result);
  return state ? [{ word, result: state }] : [];
}

/** The chip summary of take 1, from the grading result. */
function summaryOf(take1: GradedTake1): Comparison["summary"] {
  if (take1.closest === "none") return "other_words";
  if (take1.targets.some(target => target.result === "not_heard")) return "not_heard";
  if (take1.differences.length) return "differs";
  return take1.targets.some(target => target.result === "not_used") ? "not_used" : "all_heard";
}

/** The natural sentence of a closest choice: the main sentence, an accepted one by its place, or the main one when none
 * is close. */
export function naturalOf(payload: SpeakingPayload, closest: string): { text: string; pronunciation?: string } {
  const match = /^alsoAccepted\[(\d+)\]$/.exec(closest);
  const accepted = match ? payload.alsoAccepted?.[Number(match[1])] : undefined;
  const chosen = accepted ?? { sentence: payload.sentence, ...(payload.pronunciation !== undefined ? { pronunciation: payload.pronunciation } : {}) };
  return { text: chosen.sentence, ...(chosen.pronunciation !== undefined ? { pronunciation: chosen.pronunciation } : {}) };
}

function chip(document: Document, title: string, sub: string, summary: Node[]): HTMLElement {
  const node = element(document, "span", "lh-speaking-chip");
  node.append(element(document, "b", "lh-speaking-chip__title", title), element(document, "span", "lh-speaking-chip__sub", sub), ...summary);
  return node;
}

/** Take 1's chip, then one per later take with its line. */
function answeredChips(document: Document, take1: GradedTake1, laterTakes: readonly string[], language: string): HTMLElement {
  const chips = element(document, "div", "lh-speaking-takes");
  chips.append(chip(document, SPEAKING_CARD_TEXT.chipTitle(1), SPEAKING_CARD_TEXT.chipAnswer(take1.seconds), chipSummary(document, summaryOf(take1), take1.targets, language)));
  laterTakes.forEach((line, i) => {
    // Each line starts with its take: "Take 2: ". The chip shows that as its title and the rest beside it.
    const match = /^Take (\d+): /.exec(line);
    const n = match ? Number(match[1]) : i + 2;
    chips.append(chip(document, SPEAKING_CARD_TEXT.chipTitle(n), SPEAKING_CARD_TEXT.chipPracticeLine, [element(document, "span", "lh-speaking-chip__sub", match ? line.slice(match[0].length) : line)]));
  });
  return chips;
}

function youBlock(document: Document, label: string, text: string): HTMLElement {
  const block = element(document, "div", "lh-speaking-you");
  block.append(element(document, "span", "lh-speaking-you__label", label), element(document, "p", "lh-speaking-you__text lh-prose", text));
  return block;
}

export function mountSpeakingAnswered(container: HTMLElement, props: PluginQuestionAnsweredContext<SpeakingPayload, SpeakingAnswer>, deps: SpeakingDeps): () => void {
  return mountAnsweredView(container, { input: props.input, prompt: props.input.question, graded: { grading: props.grading, answer: props.answer }, signal: props.signal }, deps);
}

/** The answered card of a lesson question (with the tutor's task text) or a practice problem (the dock shows the
 * statement, so none): the tags, the cue and the outcome read from the grading or processing result. */
export function mountAnsweredView(container: HTMLElement, props: { input: { payload?: unknown }; prompt?: string; graded: { grading?: unknown; answer?: unknown }; signal: AbortSignal }, deps: SpeakingDeps): () => void {
  if (props.signal.aborted) return () => {};
  const document = container.ownerDocument;
  const payload = payloadOf(props.input);
  const root = element(document, "div", "lh-speaking lh-speaking-answered");
  container.append(root);
  const cleanups: (() => void)[] = [() => root.remove()];
  const dispose = combine(cleanups);
  /** The Natural row with its player. */
  const playableNatural = (natural: { text: string; pronunciation?: string | undefined }, units: Parameters<typeof naturalRow>[3]) => {
    const { row } = naturalRow(document, payload, natural, units);
    const player = voicePlayer(row, natural.text, payload.language, deps);
    cleanups.push(() => player.dispose());
    return row;
  };
  try {
    root.append(tags(document, payload.task));
    if (props.prompt !== undefined) cleanups.push(markdown(root, deps.ui, "lh-speaking__prompt", props.prompt, props.signal));
    cleanups.push(mountCue(root, payload, deps, props.signal, true));
    const body = element(document, "div", "lh-speaking-answered__body");
    root.append(body);
    const graded = readGraded(props.graded);
    if (graded.outcome === "skipped") body.append(youBlock(document, SPEAKING_CARD_TEXT.skipped, SPEAKING_CARD_TEXT.skippedText));
    else if (graded.outcome === "dont_know") {
      body.append(youBlock(document, SPEAKING_CARD_TEXT.you, SPEAKING_CARD_TEXT.dontKnow));
      const rows = element(document, "div", "lh-speaking-cmp");
      rows.append(playableNatural({ text: payload.sentence, pronunciation: payload.pronunciation }, plainUnits(payload.sentence, payload.language)));
      body.append(rows);
    } else if (graded.outcome === "error") body.append(element(document, "p", "lh-listening-note lh-speaking-error", SPEAKING_CARD_TEXT.noComparison));
    else {
      const { take1 } = graded;
      const natural = naturalOf(payload, take1.closest);
      const marks = take1.closest === "none"
        ? { naturalUnits: plainUnits(natural.text, payload.language), heardUnits: plainUnits(take1.heard, payload.language) }
        : answeredMarks(natural.text, take1.heard, payload.language);
      const rows = element(document, "div", "lh-speaking-cmp");
      const heardRow = compareRow(document, "heard", SPEAKING_CARD_TEXT.heard, "");
      heardRow.append(sentenceNode(document, take1.heard, marks.heardUnits, payload.language).node);
      rows.append(playableNatural(natural, marks.naturalUnits), heardRow);
      body.append(rows, ...notes(document, take1.closest === "none"), answeredChips(document, take1, graded.laterTakes, payload.language), practiceLine(document));
    }
  } catch (error) { dispose(); throw error; }
  return dispose;
}
