/** The speaking card's state, pure: where the take loop stands and the answer the card publishes. The host's "Submit
 * answer" sends it, so the card only says when an answer is ready: take 1 once the card is back in its compared view, or
 * a press of Skip or "I don't know" before take 1. */
import type { PluginQuestionAnswerState } from "learnharness-plugin-api";
import { MAX_TAKE_CALLS, type TakeView } from "./speaking-takes.ts";

export type SpeakingPhase = "idle" | "requesting" | "recording" | "review" | "transcribing" | "compared" | "refused" | "unsupported" | "failed";
/** A note shown above Record after the loop came back to it. */
export type SpeakingMessage = "nothing_heard" | "too_short" | "recording_failed" | "takes_lost" | "unusable";
export type SpeakingPress = "skip" | "dont_know";

export interface SpeakingCardState {
  phase: SpeakingPhase;
  message?: SpeakingMessage;
  pressed?: SpeakingPress;
  takes: TakeView[];
  /** The take shown in the compared view, as a place in `takes`. */
  selected: number;
  takesLeft: number;
  /** The natural sentence and take 1 played once by themselves (or that moment has passed). */
  autoplayed: boolean;
}

export type SpeakingEvent =
  | { type: "record" }
  | { type: "rerecord" }
  | { type: "granted" }
  | { type: "refused" }
  | { type: "unsupported" }
  | { type: "recorded" }
  | { type: "too_short" }
  | { type: "recording_failed" }
  | { type: "compare" }
  | { type: "retry" }
  | { type: "transcribed"; take: TakeView; takesLeft: number }
  | { type: "empty"; takesLeft: number }
  | { type: "failed" }
  | { type: "unusable" }
  | { type: "sync"; takesLeft: number; takes?: TakeView[] }
  | { type: "takes_lost" }
  | { type: "cancel" }
  | { type: "toggle"; press: SpeakingPress }
  | { type: "adopt"; press: SpeakingPress | undefined }
  | { type: "select"; index: number }
  | { type: "autoplayed" }
  | { type: "restore"; takes: TakeView[]; takesLeft: number };

export const initialCard = (): SpeakingCardState => ({ phase: "idle", takes: [], selected: 0, takesLeft: MAX_TAKE_CALLS, autoplayed: false });

/** Where the loop rests: the compared view once a take exists, else Record. */
const rest = (state: SpeakingCardState): SpeakingPhase => (state.takes.length ? "compared" : "idle");
/** Skip and "I don't know" sit beside Record, the review and the failures, before take 1 only. */
const PRESSABLE: readonly SpeakingPhase[] = ["idle", "review", "refused", "unsupported", "failed"];
/** A take is asked for, recorded or written down: no press is held or adopted. */
const BUSY: readonly SpeakingPhase[] = ["requesting", "recording", "transcribing"];
/** Cancel leaves a later take's review or failure for the compared view. */
const CANCELLABLE: readonly SpeakingPhase[] = ["review", "refused", "unsupported", "failed"];

export function step(state: SpeakingCardState, event: SpeakingEvent): SpeakingCardState {
  const { message: _message, pressed: _pressed, ...plain } = state;
  switch (event.type) {
    case "record":
    case "rerecord": {
      const from: readonly SpeakingPhase[] = event.type === "rerecord" ? ["review"] : ["idle", "compared", "refused"];
      if (!from.includes(state.phase)) return state;
      if (state.phase === "compared" && state.takesLeft <= 0) return state;
      return { ...plain, phase: "requesting" };
    }
    case "granted": return state.phase === "requesting" ? { ...state, phase: "recording" } : state;
    case "refused":
    case "unsupported": return state.phase === "requesting" ? { ...state, phase: event.type } : state;
    case "recorded": return state.phase === "recording" ? { ...state, phase: "review" } : state;
    case "too_short":
    case "recording_failed": return state.phase === "recording" ? { ...state, phase: rest(state), message: event.type } : state;
    // Sending a take drops a press: the take is then the answer.
    case "compare": return state.phase === "review" ? { ...plain, phase: "transcribing" } : state;
    case "retry": return state.phase === "failed" ? { ...plain, phase: "transcribing" } : state;
    case "transcribed": {
      if (state.phase !== "transcribing") return state;
      const takes = [...state.takes, event.take];
      return { ...plain, phase: "compared", takes, selected: takes.length - 1, takesLeft: event.takesLeft };
    }
    case "empty": return state.phase === "transcribing" ? { ...state, phase: rest(state), message: "nothing_heard", takesLeft: event.takesLeft } : state;
    case "failed": return state.phase === "transcribing" ? { ...state, phase: "failed" } : state;
    // Sending the same take again can never work: back to recording a new one.
    case "unusable": return state.phase === "transcribing" ? { ...plain, phase: rest(state), message: "unusable" } : state;
    // The backend's takes and count are the truth. A card that missed some of its takes (it could not read them) takes
    // them; at rest it shows the newest, already past the playback after take 1.
    case "sync": {
      // Fewer takes than the card shows: they were lost (a restart), and the backend lost its count too. A card at rest
      // records again from the backend's allowance; one with a take on its way finds out when it lands.
      if (event.takes && event.takes.length < state.takes.length) {
        if (BUSY.includes(state.phase) || state.phase === "review") return state;
        return { ...plain, phase: "idle", takes: [], selected: 0, message: "takes_lost", takesLeft: event.takesLeft };
      }
      if (!event.takes || event.takes.length === state.takes.length) return { ...state, takesLeft: event.takesLeft };
      const atRest = state.phase === "idle" || state.phase === "compared";
      return { ...plain, takesLeft: event.takesLeft, takes: [...event.takes], ...(atRest ? { phase: "compared" as const, selected: event.takes.length - 1, autoplayed: true } : {}) };
    }
    case "takes_lost": return { ...plain, phase: "idle", takes: [], selected: 0, message: "takes_lost" };
    case "cancel": return state.takes.length && CANCELLABLE.includes(state.phase) ? { ...state, phase: "compared" } : state;
    case "toggle": {
      if (state.takes.length || !PRESSABLE.includes(state.phase)) return state;
      const kept = { ...plain, ...(state.message ? { message: state.message } : {}) };
      return state.pressed === event.press ? kept : { ...kept, pressed: event.press };
    }
    case "adopt": {
      if (state.takes.length || BUSY.includes(state.phase)) return state;
      return event.press ? { ...state, pressed: event.press } : { ...plain, ...(state.message ? { message: state.message } : {}) };
    }
    case "select": return event.index >= 0 && event.index < state.takes.length ? { ...state, selected: event.index } : state;
    case "autoplayed": return { ...state, autoplayed: true };
    case "restore": {
      // Only a card that has done nothing yet takes the backend's takes; one already in use keeps its own.
      if (state.phase !== "idle" || state.takes.length) return state;
      if (!event.takes.length) return { ...state, takesLeft: event.takesLeft };
      return { ...plain, phase: "compared", takes: [...event.takes], selected: event.takes.length - 1, takesLeft: event.takesLeft, autoplayed: true };
    }
  }
}

/** Take 1 is ready once the card is back in its compared view; while a later take is on its way, Submit waits. */
export function publishedAnswer(state: SpeakingCardState): PluginQuestionAnswerState {
  if (state.takes.length) return { status: state.phase === "compared" ? "ready" : "unready", value: { status: "answered" } };
  if (BUSY.includes(state.phase)) return { status: "empty" };
  if (state.pressed === "skip") return { status: "ready", value: { status: "skipped" } };
  if (state.pressed === "dont_know") return { status: "ready", value: { status: "dont_know" } };
  return { status: "empty" };
}
