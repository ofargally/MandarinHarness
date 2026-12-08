/** The speaking card: the task and its cue; a recorder; after each take the natural sentence next to what was heard,
 * both playable, with the units that differ marked; one chip per take; and the answered card. The host's "Submit
 * answer" sends Take 1; Skip and "I don't know" are toggles it sends before take 1. Takes live in the backend's memory,
 * so a remounted card asks the backend for them.
 *
 * This module holds the card's dependencies, the parts every view shares and the pending card's top. The editor is in
 * `speaking-editor.ts`, the answered card in `speaking-answered.ts` and the practice problem in
 * `speaking-practice-card.ts`. */
import type { PluginQuestionMountContext } from "learnharness-plugin-api";
import { element } from "./dom.ts";
import type { PlaybackStore } from "./playback-state.ts";
import type { LoadedAudio, LoadOptions } from "./player.ts";
import type { Recorder } from "./recorder.ts";
import type { Comparison, Unit } from "./speaking-compare.ts";
import { TASK_LABELS, type SpeakingPayload, type TaskId } from "./speaking-contract.ts";
import { sentenceNode } from "./speaking-marks.ts";
import type { SpeakingCards } from "./speaking-submit.ts";
import { browserLoudness, mountSpeakingPlayer, type PlayerMediaDeps, type SpeakingPlayer, type SpeakingPlayerOptions } from "./speaking-player.ts";
import { INFO_ICON, SPEAKING_CARD_TEXT } from "./speaking-text.ts";
import { combine, markdown, type Ui } from "./views.ts";
import { inLanguage } from "../repository/page/words-nodes.ts";

/** How often a playing clip's position is read, for its bars, time and lit unit. */
const PLAYER_TICK_MS = 50;

/** Timers the card uses, so tests can drive them: a delay and a repeat, each returning a cancel function. */
export type SpeakingTimers = { after(ms: number, run: () => void): () => void; every(ms: number, run: () => void): () => void };
/** What the card needs: the host's Markdown, the speech loader (for the natural sentence and the reply line), the
 * activation's playback slot, the backend for the takes, and the browser's media, recorder, loudness and timers. */
export type SpeakingDeps = {
  ui: Ui;
  load: (text: string, language: string, options?: LoadOptions) => Promise<LoadedAudio>;
  store: PlaybackStore;
  call(operation: string, input?: unknown): Promise<unknown>;
  media?: PlayerMediaDeps;
  recorder?(): Recorder;
  loudness?(blob: Blob): Promise<number[]>;
  timers?: SpeakingTimers;
  /** The host's connection resync (after the app restarted, for one): the card re-reads its takes. */
  onResync?(listener: () => void): () => void;
  /** "Play both sentences after take 1" as last known, read at take 1; on when not given. */
  autoplay?(): boolean;
  /** Where each open card leaves its check of the takes, for the check before a send (speaking-submit.ts). */
  cards?: SpeakingCards;
};

const browserTimers: SpeakingTimers = {
  after: (ms, run) => { const id = setTimeout(run, ms); return () => clearTimeout(id); },
  every: (ms, run) => { const id = setInterval(run, ms); return () => clearInterval(id); },
};
export const timersOf = (deps: SpeakingDeps) => deps.timers ?? browserTimers;
export const loudnessOf = (deps: SpeakingDeps, document: Document) => deps.loudness ?? browserLoudness(document.defaultView as (Window & typeof globalThis) | null);
/** A player's position check, on the card's timers. */
export const watchOf = (deps: SpeakingDeps) => (tick: () => void) => timersOf(deps).every(PLAYER_TICK_MS, tick);

/** A player for a sentence in the model voice; `extra` adds or overrides options. */
export function voicePlayer(into: HTMLElement, text: string, language: string, deps: SpeakingDeps, extra: Partial<SpeakingPlayerOptions> = {}): SpeakingPlayer {
  return mountSpeakingPlayer(into, { load: () => deps.load(text, language), slot: deps.store, media: deps.media, loudness: loudnessOf(deps, into.ownerDocument),
    failedText: SPEAKING_CARD_TEXT.voiceDown, watch: watchOf(deps), ...extra });
}

export function button(document: Document, className: string, text: string): HTMLButtonElement {
  const node = element(document, "button", className, text);
  node.type = "button";
  return node;
}
export function iconButton(document: Document, className: string, icon: string, label: string): HTMLButtonElement {
  const node = button(document, className, "");
  node.innerHTML = icon;
  node.setAttribute("aria-label", label);
  return node;
}

export function tags(document: Document, task: TaskId): HTMLElement {
  const head = element(document, "div", "lh-speaking__head");
  head.append(element(document, "span", "lh-speaking__tag", SPEAKING_CARD_TEXT.speak), element(document, "span", "lh-speaking__tag", TASK_LABELS[task] ?? ""));
  return head;
}

/** The chip's summary words for a take. */
export function chipSummary(document: Document, summary: Comparison["summary"], targets: Comparison["targets"], language: string): Node[] {
  if (summary === "not_heard") {
    const word = targets.find(target => target.result === "not_heard")?.word ?? "";
    return [inLanguage(element(document, "span", "lh-speaking-chip__mark", word), language), element(document, "span", "lh-speaking-chip__sub", SPEAKING_CARD_TEXT.notHeard)];
  }
  const text = summary === "other_words" ? SPEAKING_CARD_TEXT.otherWords : summary === "differs" ? SPEAKING_CARD_TEXT.someDiffer
    : summary === "not_used" ? SPEAKING_CARD_TEXT.acceptedSentence : SPEAKING_CARD_TEXT.allHeard;
  return [element(document, "span", "lh-speaking-chip__sub", text)];
}

function note(document: Document, text: string, kind: string): HTMLElement {
  const node = element(document, "p", "lh-speaking-note");
  node.dataset.note = kind;
  node.innerHTML = INFO_ICON;
  node.append(element(document, "span", "", text));
  return node;
}
/** The notes under the rows: other words (only when no accepted sentence is close), the transcript, the spelling. */
export function notes(document: Document, otherWords: boolean): HTMLElement[] {
  return [...(otherWords ? [note(document, SPEAKING_CARD_TEXT.noteOtherWords, "other-words")] : []), note(document, SPEAKING_CARD_TEXT.noteTranscript, "transcript"),
    note(document, SPEAKING_CARD_TEXT.noteSpelling, "spelling")];
}

/** The one-line note that only Take 1 counts. */
export function practiceLine(document: Document): HTMLElement {
  return element(document, "p", "lh-speaking-practice", SPEAKING_CARD_TEXT.practiceLine);
}

/** One compare row: its head (dot, label, hint) and its sentence. */
export function compareRow(document: Document, kind: "natural" | "heard", label: string, hint: string): HTMLElement {
  const row = element(document, "div", "lh-speaking-row");
  row.dataset.row = kind;
  const head = element(document, "div", "lh-speaking-row__head");
  const dot = element(document, "span", "lh-speaking-row__dot");
  dot.setAttribute("aria-hidden", "true");
  head.append(dot, element(document, "span", "lh-speaking-row__label", label));
  if (hint) head.append(element(document, "span", "lh-speaking-row__hint", hint));
  row.append(head);
  return row;
}

/** The Natural row without its player: the sentence with its units and the pronunciation under it. */
export function naturalRow(document: Document, payload: SpeakingPayload, natural: { text: string; pronunciation?: string | undefined }, units: readonly Unit[]): { row: HTMLElement; unitNodes: HTMLElement[] } {
  const row = compareRow(document, "natural", SPEAKING_CARD_TEXT.natural, SPEAKING_CARD_TEXT.naturalHint[payload.task] ?? "");
  const sentence = sentenceNode(document, natural.text, units, payload.language);
  row.append(sentence.node);
  if (natural.pronunciation) row.append(element(document, "p", "lh-speaking-row__pronunciation", natural.pronunciation));
  return { row, unitNodes: sentence.unitNodes };
}

/** The posed payload, cast with no checks. */
export function payloadOf(input: { payload?: unknown }): SpeakingPayload {
  return (input.payload ?? {}) as SpeakingPayload;
}

/** The cue under the task text. Before take 1 read_aloud shows the sentence's characters only (no pronunciation) and
 * repeat shows a player and no text. The answered card leaves out read_aloud's sentence and repeat's player: its
 * Natural row shows the sentence. */
export function mountCue(container: HTMLElement, payload: SpeakingPayload, deps: SpeakingDeps, signal: AbortSignal, answered: boolean): () => void {
  const document = container.ownerDocument;
  const cue = element(document, "div", "lh-speaking__cue");
  cue.dataset.task = payload.task;
  const cleanups: (() => void)[] = [() => cue.remove()];
  const player = (into: HTMLElement, text: string) => {
    const handle = voicePlayer(into, text, payload.language, deps, { big: true });
    cleanups.push(() => handle.dispose());
  };
  if (payload.task === "read_aloud" && !answered) {
    cue.append(inLanguage(element(document, "p", "lh-speaking__sentence lh-prose", payload.sentence), payload.language));
    if (payload.meaning) cue.append(element(document, "p", "lh-speaking__meaning lh-prose", payload.meaning));
  } else if (payload.task === "repeat" && !answered) {
    const box = element(document, "div", "lh-speaking__listen");
    box.append(element(document, "span", "lh-speaking__label", SPEAKING_CARD_TEXT.listen));
    cue.append(box);
    player(box, payload.sentence);
  } else if (payload.task === "translate") {
    cue.append(element(document, "p", "lh-speaking__big lh-prose", payload.meaning ?? ""));
  } else if (payload.task === "reply" && payload.line) {
    const box = element(document, "div", "lh-speaking__speaker");
    if (payload.line.speaker) box.append(element(document, "span", "lh-speaking__label", payload.line.speaker));
    box.append(inLanguage(element(document, "p", "lh-speaking__line lh-prose", payload.line.text), payload.language));
    if (payload.line.meaning) box.append(element(document, "p", "lh-speaking__meaning lh-prose", payload.line.meaning));
    cue.append(box);
    player(box, payload.line.text);
  } else if (payload.task === "use_word" && payload.word) {
    const box = element(document, "div", "lh-speaking__word");
    box.append(inLanguage(element(document, "span", "lh-speaking__word-text lh-prose", payload.word.text), payload.language));
    if (payload.word.pronunciation) box.append(element(document, "span", "lh-speaking__word-pronunciation", payload.word.pronunciation));
    box.append(element(document, "span", "lh-speaking__word-meaning", payload.word.meaning));
    cue.append(box);
  }
  if (!signal.aborted) container.append(cue);
  return combine(cleanups);
}

/** The pending card's top: the tags, the tutor's task text and the cue. */
export function mountSpeakingQuestion(container: HTMLElement, props: PluginQuestionMountContext<SpeakingPayload>, deps: SpeakingDeps): () => void {
  if (props.signal.aborted) return () => {};
  const document = container.ownerDocument;
  const payload = payloadOf(props.input);
  const root = element(document, "div", "lh-speaking");
  container.append(root);
  const cleanups: (() => void)[] = [() => root.remove()];
  const dispose = combine(cleanups);
  try {
    root.append(tags(document, payload.task));
    cleanups.push(markdown(root, deps.ui, "lh-speaking__prompt", props.input.question, props.signal));
    cleanups.push(mountCue(root, payload, deps, props.signal, false));
  } catch (error) { dispose(); throw error; }
  return dispose;
}
