/** The speaking card's editor: the compared view after a take, the recorder and the footer. The mount builds one
 * `Editor` holding the card's state; the steps below each read and change it: `render` draws it, `record`,
 * `stopRecording` and `send` run a take, `resync` re-reads the takes from the backend, and `placeFocus` keeps the
 * keyboard focus in the card across redraws. */
import type { JsonValue, PluginQuestionAnswerState, PluginQuestionEditorHandle, PluginQuestionEditorKey, PluginQuestionEditorProps } from "learnharness-plugin-api";
import { decodeAudio } from "./bridge-audio.ts";
import { element } from "./dom.ts";
import { dontKnowButton } from "./dont-know.ts";
import { BAD_AUDIO, MAX_TAKE_SECONDS, TOO_LONG } from "./engine/transcriber.ts";
import { readableError, type LoadedAudio } from "./player.ts";
import { browserRecorderDeps, createRecorder, LEVEL_INTERVAL_MS, RecorderError, type RecordedTake, type Recorder } from "./recorder.ts";
import { TAKES_LOST, type SpeakingPayload } from "./speaking-contract.ts";
import { button, chipSummary, compareRow, iconButton, loudnessOf, naturalRow, notes, payloadOf, practiceLine, timersOf, voicePlayer, watchOf, type SpeakingDeps, type SpeakingTimers } from "./speaking-card.ts";
import { light, naturalUnitTimes, sentenceNode, takeUnitTimes } from "./speaking-marks.ts";
import { initialCard, publishedAnswer, step, type SpeakingCardState, type SpeakingEvent, type SpeakingPhase, type SpeakingPress } from "./speaking-model.ts";
import { clock, mountSpeakingPlayer, PLAY_ICON, type SpeakingPlayer } from "./speaking-player.ts";
import type { TakeView } from "./speaking-takes.ts";
import { speakingCardKey } from "./speaking-submit.ts";
import { MIC_ICON, SPEAKING_CARD_TEXT, STOP_RECORDING_ICON } from "./speaking-text.ts";
import type { PlaybackStore } from "./playback-state.ts";
import { combine } from "./views.ts";

/** Bars in the recording meter. */
const METER_BARS = 24;
/** The pause between the natural sentence and the take when they play by themselves. */
const AUTOPLAY_GAP_MS = 600;

/** The card the takes belong to: a lesson question, or a practice problem. */
type SpeakingOwner = { questionId: string } | { problemId: string };
type SpeakingEditorProps = Pick<PluginQuestionEditorProps<SpeakingPayload>, "chatId" | "signal" | "active" | "answer" | "onChange"> & { input: { payload?: unknown } } & SpeakingOwner;

/** The natural sentence, then take 1, played once by themselves after take 1. */
type Autoplay = {
  /** Plays the natural sentence; the take follows when it ends by itself. */
  start(): Promise<void>;
  /** The natural sentence ended by itself. */
  naturalEnded(): void;
  /** The learner pressed Play: the sequence ends and the Play hint goes. */
  pressed(): void;
  /** The browser refused to play: the sequence ends and the Play hint shows. */
  blocked(): void;
  end(): void;
};

function createAutoplay(options: { store: PlaybackStore; timers: SpeakingTimers; players(): { natural?: SpeakingPlayer; take?: SpeakingPlayer }; showHint(shown: boolean): void }): Autoplay {
  type Sequence = { waitingForNatural: boolean; stopGap?: () => boolean; cancelTimer?: () => void };
  let sequence: Sequence | undefined;
  const end = () => {
    const current = sequence;
    sequence = undefined;
    if (!current) return;
    current.cancelTimer?.();
    if (current.stopGap) options.store.releasePlayback(current.stopGap);
  };
  const pressed = () => { end(); options.showHint(false); };
  const blocked = () => { end(); options.showHint(true); };
  /** A short pause, then the take. The pause holds the playback slot, so any other Play during it ends the sequence. */
  const gap = (current: Sequence) => {
    current.waitingForNatural = false;
    current.stopGap = () => { if (sequence === current) end(); return false; };
    options.store.claimPlayback(current.stopGap);
    current.cancelTimer = options.timers.after(AUTOPLAY_GAP_MS, () => {
      const take = options.players().take;
      if (sequence !== current || !take) return;
      options.store.releasePlayback(current.stopGap!);
      current.stopGap = undefined;
      current.cancelTimer = undefined;
      void take.play().then(outcome => {
        if (sequence !== current) return;
        if (outcome === "blocked") blocked(); else sequence = undefined;
      });
    });
  };
  return {
    async start() {
      const { natural, take } = options.players();
      if (!natural || !take) return;
      end();
      const current: Sequence = { waitingForNatural: true };
      sequence = current;
      const outcome = await natural.play();
      if (sequence !== current) return;
      // A natural sentence that can't play leaves the learner the Play hint, as a blocked one does.
      if (outcome === "blocked" || outcome === "failed") blocked();
      else if (outcome !== "started") end();
    },
    naturalEnded() { if (sequence?.waitingForNatural) gap(sequence); },
    pressed,
    blocked,
    end,
  };
}

/** The footer before take 1: "I don't know" and Skip as toggles and the full-sentence hint; and the Skip hint. */
type Footer = { foot: HTMLElement; toggles: HTMLElement; dontKnow: ReturnType<typeof dontKnowButton>; skip: HTMLButtonElement; sentenceHint: HTMLElement; skipHint: HTMLElement };

interface Editor {
  document: Document;
  props: SpeakingEditorProps;
  deps: SpeakingDeps;
  owner: SpeakingOwner;
  /** In a practice session the host's button reads Submit, in a lesson Submit answer. */
  submit: string;
  payload: SpeakingPayload;
  timers: SpeakingTimers;
  loudness: ((blob: Blob) => Promise<number[]>) | undefined;
  root: HTMLElement;
  compared: HTMLElement;
  recorderArea: HTMLElement;
  footer: Footer;
  autoplay: Autoplay;
  disposed: boolean;
  active: boolean;
  state: SpeakingCardState;
  /** The recorded take waiting in review, or being written down; kept for Try again. */
  pending?: RecordedTake | undefined;
  /** The takes recorded on this page, by index: their audio plays from here, and their levels draw the bars. */
  local: Map<number, RecordedTake>;
  /** The message of a take that failed or could not be used. */
  failure?: string | undefined;
  recorder?: Recorder | undefined;
  stopTicking?: (() => void) | undefined;
  /** The compared view as drawn: its key (redrawn when it changes), its cleanup, its players and its Play hint. */
  comparedView: { key: string; cleanup?: (() => void) | undefined; natural?: SpeakingPlayer | undefined; take?: SpeakingPlayer | undefined; autoplayHint?: HTMLElement | undefined };
  /** The recorder as drawn: its key, its cleanup, its main control and the parts the recording tick repaints. */
  recorderView: { key: string; cleanup?: (() => void) | undefined; primary?: HTMLButtonElement | undefined; timer?: HTMLElement | undefined; capFill?: HTMLElement | undefined; meterBars: HTMLElement[] };
  meterLevels: number[];
  syncing: boolean;
  /** Focus lost from the card by a redraw into a state with nothing to focus (asking for the microphone, transcribing),
   * to be put back on the next state's main control. */
  focusCarried: boolean;
}

/** The press saved by the host, adopted before take 1. */
function pressOf(answer: PluginQuestionAnswerState): SpeakingPress | undefined {
  if (answer.status === "empty" || !answer.value || typeof answer.value !== "object" || Array.isArray(answer.value)) return undefined;
  const status = (answer.value as Record<string, JsonValue>).status;
  return status === "skipped" ? "skip" : status === "dont_know" ? "dont_know" : undefined;
}

async function base64Of(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

function isTakeView(value: unknown): value is TakeView {
  const take = value as TakeView | null;
  return !!take && typeof take === "object" && typeof take.index === "number" && typeof take.heard === "string" && typeof take.seconds === "number" && !!take.comparison && typeof take.comparison === "object";
}

function publish(editor: Editor) {
  if (editor.disposed || editor.props.signal.aborted) return;
  editor.props.onChange(publishedAnswer(editor.state));
}

function dispatch(editor: Editor, event: SpeakingEvent) {
  if (editor.disposed) return;
  editor.state = step(editor.state, event);
  render(editor);
  publish(editor);
}

// ---- Drawing ----

function render(editor: Editor) {
  if (editor.disposed) return;
  const { document, root, state, active, footer } = editor;
  const focusedBefore = document.activeElement;
  const focusInside = !!focusedBefore && focusedBefore !== document.body && root.contains(focusedBefore);
  const phaseBefore = root.dataset.phase;
  root.dataset.phase = state.phase;
  const comparedKey = `${state.takes.length}:${state.selected}:${active}`;
  if (comparedKey !== editor.comparedView.key) { editor.comparedView.key = comparedKey; drawCompared(editor); }
  const recorderKey = `${active}:${state.phase}:${state.message ?? ""}:${state.pressed ?? ""}:${state.takes.length}:${state.takesLeft}:${editor.failure ?? ""}`;
  if (recorderKey !== editor.recorderView.key) { editor.recorderView.key = recorderKey; drawRecorder(editor); }
  const beforeTake = !state.takes.length;
  footer.toggles.hidden = !(beforeTake && (state.phase === "idle" || state.phase === "review"));
  footer.dontKnow.set(state.pressed === "dont_know", !active);
  footer.skip.setAttribute("aria-pressed", String(state.pressed === "skip"));
  footer.skip.disabled = !active;
  footer.sentenceHint.hidden = !(beforeTake && state.phase === "idle" && editor.payload.task !== "read_aloud");
  footer.foot.hidden = footer.toggles.hidden && footer.sentenceHint.hidden;
  footer.skipHint.hidden = state.pressed !== "skip";
  for (const node of root.querySelectorAll<HTMLButtonElement>(".lh-speaking-recorder button, .lh-speaking-chip")) if (!active) node.disabled = true;
  placeFocus(editor, focusedBefore, focusInside, phaseBefore);
}

function takeLoad(editor: Editor, take: TakeView) {
  return async (): Promise<LoadedAudio> => {
    const recorded = editor.local.get(take.index);
    if (recorded) return { blob: recorded.blob };
    return decodeAudio(await editor.deps.call("speaking-take-audio", { chatId: editor.props.chatId, ...editor.owner, index: take.index }));
  };
}

/** The compared view of the selected take: the Natural row with its player and pronunciation, We heard with the take's
 * player, the notes, a chip per take and the practice line. */
function drawCompared(editor: Editor) {
  const { document, deps, payload, state, compared, autoplay } = editor;
  const view = editor.comparedView;
  view.cleanup?.();
  view.cleanup = undefined;
  view.natural = view.take = undefined;
  compared.replaceChildren();
  const take = state.takes[state.selected];
  if (!take) return;
  const cleanups: (() => void)[] = [];
  const { comparison } = take;
  const rows = element(document, "div", "lh-speaking-cmp");
  const natural = naturalRow(document, payload, comparison.natural, comparison.naturalUnits);
  view.natural = voicePlayer(natural.row, comparison.natural.text, payload.language, deps, {
    onPress: autoplay.pressed,
    onTime: (time, duration) => light(natural.unitNodes, duration ? naturalUnitTimes(comparison.naturalUnits, duration) : [], time),
    onEnded: autoplay.naturalEnded,
  });
  const heardRow = compareRow(document, "heard", SPEAKING_CARD_TEXT.heard, "");
  const heard = sentenceNode(document, take.heard, comparison.heardUnits, payload.language);
  heardRow.append(heard.node);
  const recorded = editor.local.get(take.index);
  const heardTimes = takeUnitTimes(comparison.heardUnits, take.words ?? [], take.heard);
  view.take = mountSpeakingPlayer(heardRow, { load: takeLoad(editor, take), slot: deps.store, media: deps.media, seconds: take.seconds, ...(recorded ? { levels: recorded.levels } : { loudness: editor.loudness }),
    watch: watchOf(deps), onPress: autoplay.pressed, onTime: time => light(heard.unitNodes, heardTimes, time) });
  const players = [view.natural, view.take];
  cleanups.push(() => { for (const player of players) player.dispose(); });
  rows.append(natural.row, heardRow);
  const autoplayHint = view.autoplayHint = element(document, "p", "lh-speaking-hint lh-speaking-autoplay-hint", SPEAKING_CARD_TEXT.autoplayHint);
  autoplayHint.setAttribute("role", "status");
  autoplayHint.hidden = true;
  compared.append(rows, autoplayHint, ...notes(document, comparison.closest === "none"), takeChips(editor), practiceLine(document));
  cleanups.push(() => autoplay.end());
  view.cleanup = combine(cleanups);
}

/** A chip per take; pressing one selects it and plays it. */
function takeChips(editor: Editor): HTMLElement {
  const { document, state, payload } = editor;
  const chips = element(document, "div", "lh-speaking-takes");
  state.takes.forEach((entry, place) => {
    const chip = button(document, "lh-speaking-chip", "");
    chip.setAttribute("aria-pressed", String(place === state.selected));
    chip.setAttribute("aria-label", SPEAKING_CARD_TEXT.chipLabel(entry.index));
    const icon = element(document, "span", "lh-speaking-chip__play");
    icon.innerHTML = PLAY_ICON;
    chip.append(icon, element(document, "b", "lh-speaking-chip__title", SPEAKING_CARD_TEXT.chipTitle(entry.index)),
      element(document, "span", "lh-speaking-chip__sub", place === 0 ? SPEAKING_CARD_TEXT.chipAnswer(entry.seconds) : SPEAKING_CARD_TEXT.chipPractice(entry.seconds)),
      ...chipSummary(document, entry.comparison.summary, entry.comparison.targets, payload.language));
    chip.addEventListener("click", () => {
      if (!editor.active) return;
      dispatch(editor, { type: "select", index: place });
      void editor.comparedView.take?.play();
    });
    chips.append(chip);
  });
  return chips;
}

function message(document: Document, title: string, sub?: string, extra?: string): HTMLElement {
  const box = element(document, "div", "lh-speaking-msg");
  box.setAttribute("role", "status");
  box.append(element(document, "p", "lh-speaking-msg__title", title));
  if (sub) box.append(element(document, "p", "lh-speaking-msg__sub", sub));
  if (extra) box.append(element(document, "p", "lh-speaking-msg__sub lh-speaking-msg__detail", extra));
  return box;
}

function actions(document: Document, ...nodes: HTMLElement[]): HTMLElement {
  const row = element(document, "div", "lh-speaking-actions");
  row.append(...nodes);
  return row;
}

/** The recorder box of a phase: its round button, then its lines. */
function recBox(editor: Editor, buttonNode: HTMLElement | undefined, ...main: HTMLElement[]): HTMLElement {
  const box = element(editor.document, "div", "lh-speaking-rec");
  box.dataset.state = editor.state.phase;
  const body = element(editor.document, "div", "lh-speaking-rec__main");
  body.append(...main);
  if (buttonNode) box.append(buttonNode);
  box.append(body);
  return box;
}

function recLines(document: Document, title: string, sub: string): HTMLElement[] {
  return [element(document, "p", "lh-speaking-rec__title", title), element(document, "p", "lh-speaking-rec__sub", sub)];
}

/** Skip before take 1, Cancel after it. */
function leaveButton(editor: Editor): HTMLButtonElement {
  const { document, state } = editor;
  if (!state.takes.length) {
    const node = button(document, "lh-listening-button lh-speaking-skip", SPEAKING_CARD_TEXT.skip);
    node.setAttribute("aria-pressed", String(state.pressed === "skip"));
    node.addEventListener("click", () => { if (editor.active) dispatch(editor, { type: "toggle", press: "skip" }); });
    return node;
  }
  const node = button(document, "lh-listening-button lh-speaking-cancel", SPEAKING_CARD_TEXT.cancel);
  node.addEventListener("click", () => { if (editor.active) { editor.pending = undefined; dispatch(editor, { type: "cancel" }); } });
  return node;
}

/** The note above the recorder after the loop came back to it. */
function recorderMessage(editor: Editor): HTMLElement | undefined {
  const { document, state } = editor;
  if (state.message === "nothing_heard") return message(document, SPEAKING_CARD_TEXT.nothingHeardTitle, SPEAKING_CARD_TEXT.nothingHeardSub);
  if (state.message === "too_short") return message(document, SPEAKING_CARD_TEXT.tooShortTitle);
  if (state.message === "recording_failed") return message(document, SPEAKING_CARD_TEXT.recordingFailedTitle);
  if (state.message === "takes_lost") return message(document, SPEAKING_CARD_TEXT.takesLost);
  if (state.message === "unusable" && editor.failure) return message(document, editor.failure);
  return undefined;
}

/** Each phase's recorder part. A part sets the view's main control, and adds the cleanups of what it mounts. */
const RECORDER_PARTS: Record<SpeakingPhase, (editor: Editor, cleanups: (() => void)[]) => HTMLElement | undefined> = {
  idle(editor) {
    const record = iconButton(editor.document, "lh-speaking-rec__button", MIC_ICON, SPEAKING_CARD_TEXT.record);
    record.addEventListener("click", () => { void startTake(editor); });
    editor.recorderView.primary = record;
    return recBox(editor, record, ...recLines(editor.document, SPEAKING_CARD_TEXT.idleTitle, SPEAKING_CARD_TEXT.idleSub));
  },
  compared(editor) {
    const { document, state, submit } = editor;
    const again = button(document, "lh-listening-button lh-speaking-again", SPEAKING_CARD_TEXT.sayAgain);
    again.disabled = state.takesLeft <= 0;
    again.addEventListener("click", () => { void startTake(editor); });
    editor.recorderView.primary = again;
    const hint = state.takesLeft <= 0 ? SPEAKING_CARD_TEXT.lastTakeHint(submit) : SPEAKING_CARD_TEXT.sendHint(submit);
    return actions(document, again, element(document, "span", "lh-speaking-hint", hint));
  },
  requesting(editor) {
    const waiting = iconButton(editor.document, "lh-speaking-rec__button", MIC_ICON, SPEAKING_CARD_TEXT.record);
    waiting.disabled = true;
    return recBox(editor, waiting, ...recLines(editor.document, SPEAKING_CARD_TEXT.requestingTitle, SPEAKING_CARD_TEXT.requestingSub));
  },
  recording(editor) {
    const { document, recorderView: view } = editor;
    const stop = iconButton(document, "lh-speaking-rec__button", STOP_RECORDING_ICON, SPEAKING_CARD_TEXT.stopRecording);
    stop.dataset.recording = "true";
    stop.addEventListener("click", () => { void stopRecording(editor); });
    view.primary = stop;
    const line = element(document, "div", "lh-speaking-rec__line");
    view.timer = element(document, "span", "lh-speaking-rec__timer", clock(editor.recorder?.elapsed() ?? 0));
    line.append(view.timer, element(document, "span", "lh-speaking-rec__sub", SPEAKING_CARD_TEXT.recordingSub));
    const meter = element(document, "div", "lh-speaking-meter");
    meter.setAttribute("aria-hidden", "true");
    view.meterBars = Array.from({ length: METER_BARS }, () => document.createElement("i"));
    meter.append(...view.meterBars);
    const cap = element(document, "div", "lh-speaking-cap");
    cap.title = SPEAKING_CARD_TEXT.cap;
    view.capFill = document.createElement("i");
    cap.append(view.capFill);
    const box = recBox(editor, stop, line, meter, cap);
    paintRecording(editor);
    return box;
  },
  review(editor, cleanups) {
    const { document, deps, pending: take } = editor;
    if (!take) return undefined;
    const box = element(document, "div", "lh-speaking-review");
    box.append(element(document, "p", "lh-speaking-rec__title", SPEAKING_CARD_TEXT.review(take.seconds)));
    const player = mountSpeakingPlayer(box, { load: async () => ({ blob: take.blob }), slot: deps.store, media: deps.media, levels: take.levels, seconds: take.seconds, watch: watchOf(deps) });
    cleanups.push(() => player.dispose());
    const rerecord = button(document, "lh-listening-button lh-speaking-rerecord", SPEAKING_CARD_TEXT.rerecord);
    rerecord.addEventListener("click", () => { void startTake(editor, true); });
    const compare = button(document, "lh-listening-button lh-speaking-compare", SPEAKING_CARD_TEXT.compare);
    compare.dataset.variant = "primary";
    compare.addEventListener("click", () => { if (editor.active) { dispatch(editor, { type: "compare" }); void send(editor); } });
    box.append(actions(document, rerecord, ...(editor.state.takes.length ? [leaveButton(editor)] : []), compare));
    const rec = element(document, "div", "lh-speaking-rec");
    rec.dataset.state = editor.state.phase;
    rec.append(box);
    editor.recorderView.primary = compare;
    return rec;
  },
  transcribing(editor) {
    const { document } = editor;
    const spinner = element(document, "span", "lh-speaking-spinner");
    spinner.setAttribute("aria-hidden", "true");
    const [title, sub] = recLines(document, SPEAKING_CARD_TEXT.transcribingTitle, SPEAKING_CARD_TEXT.transcribingSub);
    title!.setAttribute("role", "status");
    return recBox(editor, spinner, title!, sub!);
  },
  refused(editor) {
    const box = message(editor.document, SPEAKING_CARD_TEXT.refusedTitle, SPEAKING_CARD_TEXT.refusedSub);
    const again = button(editor.document, "lh-listening-button lh-speaking-retry", SPEAKING_CARD_TEXT.tryAgain);
    again.addEventListener("click", () => { void startTake(editor); });
    editor.recorderView.primary = again;
    box.append(actions(editor.document, again, leaveButton(editor)));
    return box;
  },
  unsupported(editor) {
    const box = message(editor.document, SPEAKING_CARD_TEXT.unsupportedTitle, SPEAKING_CARD_TEXT.unsupportedSub);
    box.append(actions(editor.document, leaveButton(editor)));
    return box;
  },
  failed(editor) {
    const box = message(editor.document, SPEAKING_CARD_TEXT.failedTitle, SPEAKING_CARD_TEXT.failedSub, editor.failure);
    const again = button(editor.document, "lh-listening-button lh-speaking-retry", SPEAKING_CARD_TEXT.tryAgain);
    again.addEventListener("click", () => { if (editor.active && editor.pending) { dispatch(editor, { type: "retry" }); void send(editor); } });
    editor.recorderView.primary = again;
    box.append(actions(editor.document, again, leaveButton(editor)));
    return box;
  },
};

/** The recorder for the current state: the message above it, then the phase's part. */
function drawRecorder(editor: Editor) {
  const view = editor.recorderView;
  view.cleanup?.();
  view.cleanup = undefined;
  view.primary = undefined;
  view.timer = view.capFill = undefined;
  view.meterBars = [];
  editor.recorderArea.replaceChildren();
  const cleanups: (() => void)[] = [];
  const parts = [recorderMessage(editor), RECORDER_PARTS[editor.state.phase](editor, cleanups)].filter((part): part is HTMLElement => !!part);
  editor.recorderArea.append(...parts);
  view.cleanup = combine(cleanups);
}

/** The timer, the meter and the cap bar while recording. */
function paintRecording(editor: Editor) {
  const { recorder, recorderView: view, meterLevels } = editor;
  if (!recorder || editor.state.phase !== "recording") return;
  const elapsed = recorder.elapsed();
  if (view.timer) view.timer.textContent = clock(elapsed);
  meterLevels.push(recorder.level());
  while (meterLevels.length > METER_BARS) meterLevels.shift();
  view.meterBars.forEach((bar, i) => {
    const level = meterLevels[meterLevels.length - METER_BARS + i] ?? 0;
    bar.style.height = `${Math.max(2, Math.round(level * 22))}px`;
  });
  if (view.capFill) view.capFill.style.width = `${Math.min(100, (elapsed / MAX_TAKE_SECONDS) * 100)}%`;
}

function createFooter(editor: Pick<Editor, "document" | "submit">, toggle: (press: SpeakingPress) => void): Footer {
  const { document } = editor;
  const foot = element(document, "div", "lh-speaking-foot");
  const dontKnow = dontKnowButton(document, () => toggle("dont_know"));
  const skip = button(document, "lh-listening-button lh-speaking-skip", SPEAKING_CARD_TEXT.skip);
  skip.addEventListener("click", () => toggle("skip"));
  const toggles = element(document, "div", "lh-speaking-foot__toggles");
  toggles.append(dontKnow.button, skip);
  const sentenceHint = element(document, "span", "lh-speaking-hint lh-speaking-foot__hint", SPEAKING_CARD_TEXT.fullSentence);
  const skipHint = element(document, "p", "lh-speaking-hint lh-speaking-skip-hint", SPEAKING_CARD_TEXT.skipHint(editor.submit));
  skipHint.setAttribute("role", "status");
  foot.append(toggles, sentenceHint);
  return { foot, toggles, dontKnow, skip, sentenceHint, skipHint };
}

// ---- Focus ----

/** Each state's main control: Record, Stop, Compare, Say it again (the selected chip at the limit), or the first
 * button of a message. */
function primary(editor: Editor): HTMLElement | null {
  const control = editor.recorderView.primary;
  if (control && !control.disabled && control.isConnected) return control;
  if (editor.state.phase === "compared") return editor.compared.querySelector<HTMLElement>(".lh-speaking-chip[aria-pressed='true']");
  return editor.recorderArea.querySelector<HTMLElement>(".lh-speaking-msg button:not([disabled])");
}

/** After a redraw, keyboard focus that was in the card stays in it: on the new state's main control when the state
 * changed, else on the control that stands where the focused one was. Focus elsewhere on the page is never taken. */
function placeFocus(editor: Editor, before: Element | null, inside: boolean, phaseBefore: string | undefined) {
  const { document, root, state } = editor;
  if (!editor.active || !(inside || (editor.focusCarried && (!before || before === document.body)))) { editor.focusCarried = false; return; }
  const now = document.activeElement;
  const stillInside = !!now && now !== document.body && root.contains(now);
  let target: HTMLElement | null = null;
  if (state.phase !== phaseBefore || !stillInside) {
    if (state.phase === phaseBefore && inside && before) {
      target = before.classList.contains("lh-speaking-chip") ? editor.compared.querySelector<HTMLElement>(".lh-speaking-chip[aria-pressed='true']")
        : [...root.querySelectorAll<HTMLButtonElement>("button:not([disabled])")].find(node => node.className === before.className && node.textContent === before.textContent) ?? null;
    }
    target ??= primary(editor);
  }
  if (target) { target.focus(); editor.focusCarried = false; }
  else editor.focusCarried = !stillInside;
}

// ---- A take ----

/** Record, Say it again, Try again and Re-record: ask for the microphone and record. */
async function startTake(editor: Editor, again = false) {
  if (!editor.active || editor.disposed) return;
  const before = editor.state;
  dispatch(editor, { type: again ? "rerecord" : "record" });
  if (editor.state === before || editor.state.phase !== "requesting") return;
  // Nothing plays while the learner speaks.
  editor.deps.store.stopPlayback();
  editor.pending = undefined;
  editor.failure = undefined;
  editor.recorder?.cancel();
  const mine = editor.recorder = (editor.deps.recorder ?? (() => createRecorder(browserRecorderDeps(editor.document.defaultView as (Window & typeof globalThis) | null))))();
  try {
    await mine.start();
  } catch (error) {
    if (editor.disposed || editor.recorder !== mine) return;
    editor.recorder = undefined;
    dispatch(editor, { type: error instanceof RecorderError && error.code === "unsupported" ? "unsupported" : "refused" });
    return;
  }
  if (editor.disposed || editor.recorder !== mine || editor.state.phase !== "requesting") { mine.cancel(); return; }
  editor.meterLevels.length = 0;
  dispatch(editor, { type: "granted" });
  editor.stopTicking = editor.timers.every(LEVEL_INTERVAL_MS, () => {
    paintRecording(editor);
    // The recorder stops itself at the cap; the card picks the take up here.
    if (mine.elapsed() >= MAX_TAKE_SECONDS) void stopRecording(editor);
  });
}

/** Stop, Enter or Space while recording, and the cap. */
async function stopRecording(editor: Editor) {
  const mine = editor.recorder;
  if (!mine || editor.state.phase !== "recording") return;
  editor.stopTicking?.();
  editor.stopTicking = undefined;
  editor.recorder = undefined;
  try {
    const take = await mine.stop();
    if (editor.disposed || editor.state.phase !== "recording") return;
    editor.pending = take;
    dispatch(editor, { type: "recorded" });
  } catch (error) {
    if (editor.disposed || editor.state.phase !== "recording") return;
    dispatch(editor, { type: error instanceof RecorderError && error.code === "failed" ? "recording_failed" : "too_short" });
  }
}

/** The takes and the count the backend holds for this card, which are the truth. */
async function readTakes(editor: Editor) {
  const read = ((await editor.deps.call("speaking-takes", { chatId: editor.props.chatId, ...editor.owner })) ?? {}) as { takes?: unknown; takesLeft?: unknown };
  return { takes: Array.isArray(read.takes) ? read.takes.filter(isTakeView) : [], takesLeft: typeof read.takesLeft === "number" ? read.takesLeft : editor.state.takesLeft };
}

/** Before the host sends take 1: whether the backend still holds the takes the card shows. When they are gone (a
 * restart), the card takes the backend's count as `resync` does, which shows the takes lost and publishes no answer. A
 * failed read does not hold the send back. */
async function takesHeld(editor: Editor): Promise<boolean> {
  const shown = editor.state.takes.length;
  if (!shown || editor.disposed) return true;
  let read: Awaited<ReturnType<typeof readTakes>>;
  try { read = await readTakes(editor); } catch { return true; }
  if (editor.disposed || read.takes.length >= shown) return true;
  editor.local.clear();
  dispatch(editor, { type: "sync", ...read });
  return false;
}

function resync(editor: Editor) {
  if (editor.syncing || editor.disposed) return;
  editor.syncing = true;
  void readTakes(editor).then(read => {
    if (editor.disposed) return;
    // Takes the backend no longer holds can't play from here either.
    if (read.takes.length < editor.state.takes.length) editor.local.clear();
    dispatch(editor, { type: "sync", ...read });
  }, () => {}).finally(() => { editor.syncing = false; });
}

/** Compare and Try again: the pending take to the backend. */
async function send(editor: Editor) {
  const take = editor.pending;
  if (!take) return;
  try {
    const result = await editor.deps.call("speaking-transcribe", {
      chatId: editor.props.chatId, ...editor.owner, expected: editor.state.takes.length,
      take: { mimeType: take.mimeType, audioBase64: await base64Of(take.blob), seconds: take.seconds },
    }) as { take?: unknown; empty?: unknown; takesLeft?: unknown } | null;
    if (editor.disposed || editor.state.phase !== "transcribing") return;
    const takesLeft = typeof result?.takesLeft === "number" ? result.takesLeft : editor.state.takesLeft;
    if (result?.empty === true) { editor.pending = undefined; dispatch(editor, { type: "empty", takesLeft }); return; }
    if (!isTakeView(result?.take)) throw new Error();
    editor.local.set(result.take.index, take);
    editor.pending = undefined;
    const missed = result.take.index !== editor.state.takes.length + 1;
    dispatch(editor, { type: "transcribed", take: result.take, takesLeft });
    // The backend held takes this card could not read: it goes on after them, so the card takes them too.
    if (missed) { resync(editor); return; }
    // Once, after take 1: the natural sentence, then the take, unless the setting is off; then the Play hint shows.
    // Later takes play on a press.
    if (editor.state.takes.length === 1 && !editor.state.autoplayed) {
      dispatch(editor, { type: "autoplayed" });
      if (editor.deps.autoplay?.() ?? true) void editor.autoplay.start(); else editor.autoplay.blocked();
    }
  } catch (error) {
    if (editor.disposed || editor.state.phase !== "transcribing") return;
    // The backend lost its count too: the card records again from the allowance it now has.
    if (error instanceof Error && error.message === TAKES_LOST) { editor.pending = undefined; editor.local.clear(); dispatch(editor, { type: "takes_lost" }); resync(editor); return; }
    if (error instanceof Error && (error.message === TOO_LONG || error.message === BAD_AUDIO)) {
      editor.pending = undefined;
      editor.failure = error.message;
      dispatch(editor, { type: "unusable" });
      // A billed call may have been spent; the backend knows how many are left.
      resync(editor);
      return;
    }
    editor.failure = error instanceof Error && error.message ? readableError(error) : undefined;
    dispatch(editor, { type: "failed" });
  }
}

// ---- The mount ----

function createEditor(container: HTMLElement, props: SpeakingEditorProps, deps: SpeakingDeps): Editor {
  const document = container.ownerDocument;
  const owner: SpeakingOwner = "problemId" in props ? { problemId: props.problemId } : { questionId: props.questionId };
  const submit = SPEAKING_CARD_TEXT.submit("problemId" in owner);
  const root = element(document, "div", "lh-listening-editor lh-speaking-editor");
  const compared = element(document, "div", "lh-speaking-compared");
  const recorderArea = element(document, "div", "lh-speaking-recorder");
  const timers = timersOf(deps);
  const editor: Editor = {
    document, props, deps, owner, submit, payload: payloadOf(props.input), timers, loudness: loudnessOf(deps, document),
    root, compared, recorderArea,
    footer: createFooter({ document, submit }, press => { if (editor.active) dispatch(editor, { type: "toggle", press }); }),
    autoplay: createAutoplay({ store: deps.store, timers, players: () => editor.comparedView, showHint: shown => { if (editor.comparedView.autoplayHint) editor.comparedView.autoplayHint.hidden = !shown; } }),
    disposed: false, active: props.active, state: step(initialCard(), { type: "adopt", press: pressOf(props.answer) }), local: new Map(),
    comparedView: { key: "" }, recorderView: { key: "", meterBars: [] }, meterLevels: [], syncing: false, focusCarried: false,
  };
  root.append(compared, recorderArea, editor.footer.foot, editor.footer.skipHint);
  container.append(root);
  return editor;
}

/** Enter and Space on the card's buttons are theirs, not the host's submit; while recording both stop the take. */
function listenForKeys(editor: Editor) {
  editor.root.addEventListener("keydown", event => {
    if (editor.state.phase === "recording" && (event.key === " " || event.key === "Enter")) {
      event.preventDefault();
      event.stopPropagation();
      void stopRecording(editor);
      return;
    }
    if ((event.target as HTMLElement | null)?.tagName === "BUTTON" && (event.key === "Enter" || event.key === " ")) event.stopPropagation();
  });
}

/** A card showing takes re-reads them when the learner comes back to it, or after the host's connection resync: a
 * restart loses them, and "Submit answer" is then refused with no signal to the card. A card resting on Record with no
 * takes re-reads too: one mounted while its take 1 was still being written down finds it. Returns the stop function. */
function watchForReturn(editor: Editor): () => void {
  const { document, root } = editor;
  const recheck = () => { if ((editor.state.takes.length || editor.state.phase === "idle") && !editor.disposed) resync(editor); };
  const visible = () => { if (document.visibilityState !== "hidden") recheck(); };
  root.addEventListener("focusin", recheck);
  root.addEventListener("pointerdown", recheck);
  document.addEventListener("visibilitychange", visible);
  document.defaultView?.addEventListener("focus", recheck);
  const offResync = editor.deps.onResync?.(recheck);
  return () => {
    document.removeEventListener("visibilitychange", visible);
    document.defaultView?.removeEventListener("focus", recheck);
    offResync?.();
  };
}

export function mountSpeakingEditor(container: HTMLElement, props: SpeakingEditorProps, deps: SpeakingDeps): PluginQuestionEditorHandle {
  const editor = createEditor(container, props, deps);
  const { document, root } = editor;
  listenForKeys(editor);
  render(editor);
  // The takes the backend holds for this card, after a remount or a reload of the page.
  readTakes(editor).then(read => { if (!editor.disposed) dispatch(editor, { type: "restore", ...read }); }, () => {});
  const stopWatching = watchForReturn(editor);
  const cardKey = speakingCardKey(props.chatId, editor.owner);
  const check = () => takesHeld(editor);
  deps.cards?.set(cardKey, check);

  const dispose = () => {
    if (editor.disposed) return;
    editor.stopTicking?.();
    editor.recorder?.cancel();
    editor.recorder = undefined;
    editor.comparedView.cleanup?.();
    editor.recorderView.cleanup?.();
    editor.disposed = true;
    stopWatching();
    if (deps.cards?.get(cardKey) === check) deps.cards.delete(cardKey);
    props.signal.removeEventListener("abort", dispose);
    root.remove();
  };
  if (props.signal.aborted) dispose();
  else { props.signal.addEventListener("abort", dispose, { once: true }); publish(editor); }

  return {
    update(next) {
      if (editor.disposed) return;
      editor.active = next.active;
      // Adopt only: publishing here would echo the host's own answer back to it.
      editor.state = step(editor.state, { type: "adopt", press: pressOf(next.answer) ?? (next.answer.status === "empty" ? undefined : editor.state.pressed) });
      render(editor);
    },
    focus() {
      if (editor.disposed || !editor.active) return;
      const control = editor.recorderView.primary;
      (control && !control.disabled ? control : root.querySelector<HTMLButtonElement>("button:not([disabled])"))?.focus();
    },
    /** Enter stops a take while recording. On one of the card's buttons it presses that button, so the host does not also
     * send the answer; anywhere else it is the host's. */
    handleKeyDown(key: PluginQuestionEditorKey) {
      if (editor.disposed || key !== "Enter") return "pass";
      if (editor.state.phase === "recording") { void stopRecording(editor); return "handled"; }
      const focused = document.activeElement as HTMLElement | null;
      if (focused && focused.tagName === "BUTTON" && root.contains(focused)) { focused.click(); return "handled"; }
      return "pass";
    },
    dispose,
  };
}
