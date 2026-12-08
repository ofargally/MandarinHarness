/** The marked sentences: a sentence drawn unit by unit with its differing units and gaps marked, and which unit is lit
 * while a clip of it plays. */
import { element } from "./dom.ts";
import { compareTake, speakingUnits, type Unit } from "./speaking-compare.ts";
import { SPEAKING_CARD_TEXT } from "./speaking-text.ts";
import { inLanguage } from "../repository/page/words-nodes.ts";

/** A sentence with its units in spans, the text between them (spaces, punctuation) as it is, and each gap unit at its
 * place. Returns the unit spans in the order of `units`. */
export function sentenceNode(document: Document, text: string, units: readonly Unit[], language: string): { node: HTMLElement; unitNodes: HTMLElement[] } {
  const node = inLanguage(element(document, "p", "lh-speaking-sent lh-prose"), language);
  const unitNodes: HTMLElement[] = [];
  let at = 0;
  for (const unit of units) {
    if (unit.start > at) node.append(text.slice(at, unit.start));
    const span = element(document, "span", "lh-speaking-unit");
    if (unit.gap) {
      span.dataset.gap = "true";
      span.dataset.differs = "true";
      span.title = SPEAKING_CARD_TEXT.gapTitle;
      span.append(element(document, "span", "lh-speaking-unit__text", SPEAKING_CARD_TEXT.gap), element(document, "span", "lh-speaking-unit__sub", SPEAKING_CARD_TEXT.gapSub));
    } else {
      span.textContent = text.slice(unit.start, unit.end);
      if (unit.differs) { span.dataset.differs = "true"; span.title = SPEAKING_CARD_TEXT.differs; }
    }
    node.append(span);
    unitNodes.push(span);
    at = Math.max(at, unit.end);
  }
  if (at < text.length) node.append(text.slice(at));
  return { node, unitNodes };
}

/** A sentence's units with nothing marked. */
export function plainUnits(text: string, language: string): Unit[] {
  return speakingUnits(text, language).map(({ key: _key, ...unit }) => unit);
}

/** The answered card's marks: the closest sentence and take 1 compared again, the same way the live card compared them,
 * so a repeated word is marked at the same place. The grading result keeps only the differences, not where they were. */
export function answeredMarks(natural: string, heard: string, language: string): { naturalUnits: Unit[]; heardUnits: Unit[] } {
  const { naturalUnits, heardUnits } = compareTake({ heard, sentence: natural, alsoAccepted: [], targets: [], language });
  return { naturalUnits, heardUnits };
}

export type Span = { start: number; end: number } | null;

/** When each unit of the natural sentence is spoken, estimated from its length over the clip's duration (the voice gives
 * no word times). A gap unit is never spoken. */
export function naturalUnitTimes(units: readonly Unit[], duration: number): Span[] {
  const weights = units.map(unit => (unit.gap ? 0 : [...unit.text].length));
  const total = weights.reduce((sum, weight) => sum + weight, 0) || 1;
  let at = 0;
  return units.map((unit, i) => {
    if (unit.gap) return null;
    const start = (at / total) * duration;
    at += weights[i]!;
    return { start, end: (at / total) * duration };
  });
}

/** When each heard unit is spoken, from the transcript's word times: each word is found in the heard text in order, and
 * a unit inside a word gets its share of the word's time by place. A unit no word covers is not lit. */
export function takeUnitTimes(units: readonly Unit[], words: readonly { text: string; start: number; end: number }[], heard: string): Span[] {
  const placed: { from: number; to: number; start: number; end: number }[] = [];
  let cursor = 0;
  for (const word of words) {
    const from = word.text ? heard.indexOf(word.text, cursor) : -1;
    if (from < 0) continue;
    placed.push({ from, to: from + word.text.length, start: word.start, end: word.end });
    cursor = from + word.text.length;
  }
  return units.map(unit => {
    if (unit.gap) return null;
    const word = placed.find(entry => unit.start >= entry.from && unit.start < entry.to);
    if (!word) return null;
    const length = word.to - word.from;
    const share = (offset: number) => word.start + ((word.end - word.start) * (Math.min(offset, word.to) - word.from)) / length;
    return { start: share(unit.start), end: share(unit.end) };
  });
}

/** The unit spoken at `time`, or -1. */
export function litUnit(times: readonly Span[], time: number): number {
  if (time < 0) return -1;
  return times.findIndex(span => !!span && time >= span.start && time < span.end);
}

/** Lights the unit spoken at `time` and only it; a negative time clears them. */
export function light(unitNodes: readonly HTMLElement[], times: readonly Span[], time: number) {
  const place = litUnit(times, time);
  unitNodes.forEach((node, i) => { if (i === place) node.dataset.lit = "true"; else delete node.dataset.lit; });
}
