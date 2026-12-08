/** A speaking take compared with the accepted sentences, by spelling. */
import { formKey, markFold, spacedScript } from "../repository/words/normalize.ts";
import { holdsForm, holdsWord } from "../repository/words/word-match.ts";

/** One display unit of a sentence: a word in a script written with spaces, one letter or digit in one written without.
 * `start` and `end` are string offsets in its text. A missing unit is `{ text: "", gap: true, differs: true }`. */
export type Unit = { text: string; start: number; end: number; differs: boolean; gap?: true };

/** Which sentence a take is closest to: the main one, one of the others accepted, or none close enough. */
export type Closest = "sentence" | `alsoAccepted[${number}]` | "none";

/** What a take says about one target word. heard and not_heard: the take is close to an accepted sentence that holds
 * the word, and the form looked for is or is not in what was heard. not_used: the closest accepted sentence does not
 * hold the word. not_checked: no accepted sentence is close, so the take makes no claim about the word. */
export type TargetResult = "heard" | "not_heard" | "not_used" | "not_checked";
/** `form`: the form looked for, the one named for the closest sentence or else the word itself; only when looked for. */
type TargetCheck = { word: string; result: TargetResult; form?: string };

/** How each target stands in one accepted sentence, one entry per target in order: the form as it stands there, or null
 * when the sentence does not hold that word. Absent: every target stands there by its saved form or a spelling. */
type AppearsAs = readonly (string | null)[];

export type Comparison = {
  closest: Closest;
  /** The sentence the Natural row shows: the closest one, or the main one when none is close. */
  natural: { text: string; pronunciation?: string };
  naturalUnits: Unit[];
  heardUnits: Unit[];
  /** One per target entry, in order. */
  targets: TargetCheck[];
  /** Against the closest sentence; "" for a missing or extra unit; [] when none is close. */
  differences: { expected: string; heard: string }[];
  summary: "all_heard" | "not_heard" | "differs" | "not_used" | "other_words";
};

/** A sentence is close to a take from this similarity on; below it the take used other words. */
const CLOSE_SIMILARITY = 0.5;

interface CompareInput {
  heard: string;
  sentence: string;
  pronunciation?: string;
  appearsAs?: AppearsAs;
  alsoAccepted: readonly { sentence: string; pronunciation?: string; appearsAs?: AppearsAs }[];
  /** One per target entry, with every key the word may be written as. */
  targets: readonly { word: string; keys: readonly string[] }[];
  /** The targets do not line up with the posed entries, so none is checked. */
  targetsUnchecked?: true;
  language: string;
}

type Keyed = Unit & { key: string };

/** Words between anything but letters, marks, digits and apostrophes in a script written with spaces; single letters or
 * digits, each with its marks, in one written without. Punctuation is never a unit. */
export function speakingUnits(text: string, language: string): Keyed[] {
  const pattern = spacedScript(language) ? /[\p{L}\p{M}\p{N}'’]+/gu : /[\p{L}\p{N}]\p{M}*/gu;
  return [...text.matchAll(pattern)].map(match => ({
    text: match[0], start: match.index, end: match.index + match[0].length, differs: false, key: markFold(formKey(match[0], language)),
  }));
}

type Step = { natural?: number; heard?: number };

/** One optimal alignment by edit distance over unit keys, from the start of both texts. */
function align(natural: readonly Keyed[], heard: readonly Keyed[]): { distance: number; steps: Step[] } {
  const rows = natural.length, cols = heard.length;
  const cost = Array.from({ length: rows + 1 }, (_, i) => Array.from({ length: cols + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= rows; i++) {
    for (let j = 1; j <= cols; j++) {
      const same = natural[i - 1]!.key === heard[j - 1]!.key ? 0 : 1;
      cost[i]![j] = Math.min(cost[i - 1]![j - 1]! + same, cost[i - 1]![j]! + 1, cost[i]![j - 1]! + 1);
    }
  }
  const steps: Step[] = [];
  let i = rows, j = cols;
  while (i > 0 || j > 0) {
    const here = cost[i]![j]!;
    if (i > 0 && j > 0 && here === cost[i - 1]![j - 1]! + (natural[i - 1]!.key === heard[j - 1]!.key ? 0 : 1)) steps.push({ natural: --i, heard: --j });
    else if (i > 0 && here === cost[i - 1]![j]! + 1) steps.push({ natural: --i });
    else steps.push({ heard: --j });
  }
  return { distance: cost[rows]![cols]!, steps: steps.reverse() };
}

const similarity = (distance: number, a: number, b: number) => (Math.max(a, b) === 0 ? 1 : 1 - distance / Math.max(a, b));
const plain = ({ key: _key, ...unit }: Keyed): Unit => unit;

export function compareTake(input: CompareInput): Comparison {
  const { heard, language } = input;
  const heardKeyed = speakingUnits(heard, language);
  const candidates = [{ text: input.sentence, pronunciation: input.pronunciation, appearsAs: input.appearsAs, closest: "sentence" as Closest },
    ...input.alsoAccepted.map((entry, index) => ({ text: entry.sentence, pronunciation: entry.pronunciation, appearsAs: entry.appearsAs, closest: `alsoAccepted[${index}]` as Closest }))];
  const scored = candidates.map(candidate => {
    const units = speakingUnits(candidate.text, language);
    const alignment = align(units, heardKeyed);
    return { candidate, units, alignment, score: similarity(alignment.distance, units.length, heardKeyed.length) };
  });
  // Ties keep the earlier sentence.
  const best = scored.reduce((closest, next) => (next.score > closest.score ? next : closest));
  const naturalOf = (candidate: (typeof candidates)[number]) => ({ text: candidate.text, ...(candidate.pronunciation !== undefined ? { pronunciation: candidate.pronunciation } : {}) });
  if (best.score < CLOSE_SIMILARITY) {
    return { closest: "none", natural: naturalOf(candidates[0]!), naturalUnits: speakingUnits(input.sentence, language).map(plain), heardUnits: heardKeyed.map(plain),
      targets: input.targets.map(target => ({ word: target.word, result: "not_checked" })), differences: [], summary: "other_words" };
  }
  // Each target is looked for in the form named for the closest sentence, or else by its saved form and spellings.
  const forms = best.candidate.appearsAs;
  const targets = input.targets.map((target, i): TargetCheck => {
    if (input.targetsUnchecked) return { word: target.word, result: "not_checked" };
    const named = forms?.[i];
    if (named === null) return { word: target.word, result: "not_used" };
    if (typeof named === "string") return { word: target.word, result: holdsForm(heard, named, language) ? "heard" : "not_heard", form: named.trim() };
    return { word: target.word, result: holdsWord(heard, target.keys, language) ? "heard" : "not_heard", form: target.word };
  });
  const naturalUnits = best.units.map(plain);
  const heardUnits: Unit[] = [];
  const differences: Comparison["differences"] = [];
  for (const step of best.alignment.steps) {
    const expected = step.natural === undefined ? undefined : naturalUnits[step.natural]!;
    const said = step.heard === undefined ? undefined : { ...plain(heardKeyed[step.heard]!) };
    if (expected && said) {
      if (best.units[step.natural!]!.key !== heardKeyed[step.heard!]!.key) {
        expected.differs = said.differs = true;
        differences.push({ expected: expected.text, heard: said.text });
      }
      heardUnits.push(said);
    } else if (expected) {
      expected.differs = true;
      // The gap sits where the missing unit would be: right after the last heard unit.
      const at = heardUnits.at(-1)?.end ?? 0;
      heardUnits.push({ text: "", start: at, end: at, differs: true, gap: true });
      differences.push({ expected: expected.text, heard: "" });
    } else if (said) {
      said.differs = true;
      heardUnits.push(said);
      differences.push({ expected: "", heard: said.text });
    }
  }
  const summary = targets.some(target => target.result === "not_heard") ? "not_heard" : differences.length ? "differs"
    : targets.some(target => target.result === "not_used") ? "not_used" : "all_heard";
  return { closest: best.candidate.closest, natural: naturalOf(best.candidate), naturalUnits, heardUnits, targets, differences, summary };
}

/** One line per take after the first, for the tutor. */
export function laterTakeLine(index: number, comparison: Comparison): string {
  const named = (result: TargetResult) => comparison.targets.filter(target => target.result === result).map(target => target.word).join(", ");
  const parts = [named("not_heard") && `${named("not_heard")} not heard`, named("not_used") && `${named("not_used")} not in this accepted sentence`].filter(Boolean);
  const targets = comparison.closest === "none" ? "target words not checked" : parts.length ? parts.join(", ") : "all target words heard";
  const count = comparison.differences.length;
  const differences = comparison.closest === "none" ? "no accepted sentence is close"
    : count === 0 ? "same as the closest sentence"
    : `${count} ${count === 1 ? "difference" : "differences"} from the closest sentence`;
  return `Take ${index}: ${targets}; ${differences}.`;
}
