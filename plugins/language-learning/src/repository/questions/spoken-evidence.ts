/** What a speaking answer saves, in a lesson and in practice alike, as pure rules: its answer text, the card's result on
 * each target word of take 1, and how that result overrules the extractor's rows. The extractor judges from the tutor's
 * reply, as for a typed answer. The code overrules it twice: a word the card read "not heard" is always a miss, and a
 * word the accepted sentence did not hold saves nothing. */
import type { TargetResult } from "../../speech/speaking-compare.ts";
import { targetResultOf } from "../../speech/speaking-contract.ts";
import { DONT_KNOW_MARKER } from "../db/schema.ts";
import type { CodeObservation } from "./practice-types.ts";
import { object } from "./json.ts";

/** The card's result on one target word, as the tutor reads it. */
export type SpokenResult = "heard" | "not heard" | "not used" | "not checked";
/** A declared target entry, as a code observation names it. */
type DeclaredEntry = CodeObservation["entry"];
/** One target word of a speaking answer: its declared entry, the card's result, and the form it looked for. */
export interface SpokenTarget { entry: DeclaredEntry; result: SpokenResult; lookedFor?: string }

/** Stands for an empty take 1 transcript, so it can be quoted. */
export const SPEAKING_NOTHING_HEARD = "(nothing heard)";

const RESULTS: Record<TargetResult, SpokenResult> = { heard: "heard", not_heard: "not heard", not_used: "not used", not_checked: "not checked" };

/** A declared entry as a code observation names it, or null for one that cannot be read. */
function declaredEntry(value: unknown): DeclaredEntry | null {
  const entry = object(value);
  if (!entry) return null;
  if (typeof entry.id === "number" && Number.isInteger(entry.id)) return { id: entry.id };
  if (typeof entry.form !== "string") return null;
  return { form: entry.form, ...(typeof entry.meaning === "string" ? { meaning: entry.meaning } : {}), ...(entry.new === true ? { new: true } : {}) };
}

/** Each declared target entry with the card's result on it, read from a speaking grading result: take 1's targets by
 * order. When they do not line up with the declared entries, the card made no claim on any of them: each is not
 * checked. Empty for a skipped or "I don't know" grading; null when the value is no speaking result (a grading error, an
 * edited record). */
export function spokenTargets(target: unknown, grading: unknown): SpokenTarget[] | null {
  const result = object(grading);
  if (result?.modality !== "speaking") return null;
  if (result.outcome === "skipped" || result.outcome === "dont_know") return [];
  const targets = object(result.take1)?.targets;
  if (result.outcome !== "answered" || !Array.isArray(targets)) return null;
  const entries = Array.isArray(target) ? target : [];
  const lined = targets.length === entries.length;
  return entries.flatMap((value, i) => {
    const entry = declaredEntry(value);
    if (!entry) return [];
    const read = lined ? object(targets[i]) : null;
    const code = read ? targetResultOf(read.result) : undefined;
    const spoken = code ? RESULTS[code] : "not checked";
    const lookedFor = read && (spoken === "heard" || spoken === "not heard") && typeof read.lookedFor === "string" ? read.lookedFor : undefined;
    return [{ entry, result: spoken, ...(lookedFor !== undefined ? { lookedFor } : {}) }];
  });
}

/** Take 1's transcript as a quote: the text as written, or the stand-in when it is empty. */
const spokenQuote = (transcript: string) => (transcript.trim() ? transcript.trim() : SPEAKING_NOTHING_HEARD);

/** The parts of an extractor row the rules read and change. */
interface SpokenRowFields { outcome: string | null; help: string | null; claim: string | null; used_form: string | null; spelling: boolean }

/** One extractor row of a speaking answer, on the target word with this result (none for any other word): null when
 * it is dropped. Not used: dropped. Not heard: always a miss, wrong and unaided, a claim included, with the extractor's
 * form used or else the transcript. Heard: the extractor's outcome, with the form looked for as the form used. Not
 * checked or another word: as the extractor gave it. Never a spelling: nothing was written. The shown or played
 * sentence is the task, in a lesson and in practice alike, so "primed" on a target word is no help. */
export function spokenRow<R extends SpokenRowFields>(row: R, target: SpokenTarget | null, transcript: string): R | null {
  if (target?.result === "not used") return null;
  const out = { ...row, spelling: false };
  if (target?.result === "not heard") return { ...out, claim: null, outcome: "wrong", help: "none", used_form: out.used_form ?? spokenQuote(transcript) };
  if (out.claim !== null || !target) return out;
  if (out.help === "primed") out.help = "none";
  if (target.result === "heard" && target.lookedFor !== undefined) return { ...out, used_form: target.lookedFor };
  return out;
}

/** The rows the code writes on a speaking answer: a wrong, unaided row from take 1 on each word the card read not heard.
 * Each is saved only where the extractor recorded nothing on that word. */
export function spokenWritten(spoken: readonly SpokenTarget[], transcript: string): CodeObservation[] {
  const quote = spokenQuote(transcript);
  return spoken.filter(target => target.result === "not heard").map(target => ({ entry: target.entry, quote, usedForm: quote, outcome: "wrong" as const, help: "none" }));
}

/** Take 1's transcript in a speaking grading result, or "" when it holds none. */
function takeOneHeard(result: unknown): string {
  const heard = object(object(result)?.take1)?.heard;
  return typeof heard === "string" ? heard : "";
}

/** The answer text of a speaking answer, in a lesson or in practice: the "I don't know" marker, or else take 1 as a
 * quote (spokenQuote) read from the grading result. */
export const spokenAnswerText = (result: unknown, dontKnow: boolean): string => (dontKnow ? DONT_KNOW_MARKER : spokenQuote(takeOneHeard(result)));

/** What "I don't know" on a speaking question writes: a dont_know claim on each declared target entry that can be read. */
export function spokenDontKnowClaims(target: unknown): CodeObservation[] {
  return (Array.isArray(target) ? target : []).flatMap(value => {
    const entry = declaredEntry(value);
    return entry ? [{ entry, quote: DONT_KNOW_MARKER, claim: "dont_know" as const }] : [];
  });
}
