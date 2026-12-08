/** The speaking question's checks that the schema cannot express: a pose's fields, its target words in each accepted
 * sentence, and an answer against the takes held. The texts they return live in the contract. */
import { profileOf } from "../repository/sessions/language-profiles.ts";
import { formKey } from "../repository/words/normalize.ts";
import { holdsForm, holdsWord } from "../repository/words/word-match.ts";
import {
  acceptedRepeat, appearsAsCountRefusal, codesOf, formNotInSentenceRefusal, LINE_ONLY_REPLY, MAX_SENTENCE, MAX_SPEAKER, MAX_WORD_MEANING, MAX_WORD_TEXT,
  NEEDS_LINE, NEEDS_MEANING, NEEDS_WORD, PRONUNCIATION_LANGUAGES, pronunciationNeeded, speakingLanguageRefusal, speakingTooLong, TAKES_LOST, takeOneIsAnswer,
  WORD_ONLY_USE_WORD, wordNotInSentenceRefusal, type SpeakingAnswer, type SpeakingPayload,
} from "./speaking-contract.ts";
import { codePointLength, spokenTextProblem } from "./engine/limits.ts";
import { baseLanguage, type ModelInfo } from "./engine/provider.ts";

/** Each task's own field is required there and refused in the other tasks. */
function taskFieldProblems({ task, meaning, line, word }: SpeakingPayload): string[] {
  const problems: string[] = [];
  if (task === "translate" && meaning === undefined) problems.push(NEEDS_MEANING);
  if (task === "reply" && line === undefined) problems.push(NEEDS_LINE);
  if (task === "use_word" && word === undefined) problems.push(NEEDS_WORD);
  if (task !== "reply" && line !== undefined) problems.push(LINE_ONLY_REPLY);
  if (task !== "use_word" && word !== undefined) problems.push(WORD_ONLY_USE_WORD);
  return problems;
}

/** The spoken texts must be speakable, every text must keep to its length, and each appears_as list needs one entry per
 * target. */
function textProblems(payload: SpeakingPayload): string[] {
  const problems: string[] = [];
  const spoken = (field: string, value: string) => { const problem = spokenTextProblem(value); if (problem) problems.push(`${field}: ${problem}`); };
  const limit = (field: string, value: string | undefined, max: number) => {
    if (value === undefined) return;
    const length = codePointLength(value);
    if (length > max) problems.push(speakingTooLong(field, length, max));
  };
  const count = (field: string, forms: unknown[] | undefined) => { if (forms !== undefined && forms.length !== payload.target.length) problems.push(appearsAsCountRefusal(field, payload.target.length)); };
  const accepted = payload.alsoAccepted ?? [];
  spoken("payload.sentence", payload.sentence);
  limit("payload.sentence", payload.sentence, MAX_SENTENCE);
  limit("payload.pronunciation", payload.pronunciation, MAX_SENTENCE);
  limit("payload.meaning", payload.meaning, MAX_SENTENCE);
  count("payload.appears_as", payload.appears_as);
  accepted.forEach((entry, index) => count(`payload.alsoAccepted[${index}].appears_as`, entry.appears_as));
  accepted.forEach((entry, index) => {
    spoken(`payload.alsoAccepted[${index}].sentence`, entry.sentence);
    limit(`payload.alsoAccepted[${index}].sentence`, entry.sentence, MAX_SENTENCE);
    limit(`payload.alsoAccepted[${index}].pronunciation`, entry.pronunciation, MAX_SENTENCE);
  });
  if (payload.line) {
    spoken("payload.line.text", payload.line.text);
    limit("payload.line.text", payload.line.text, MAX_SENTENCE);
    limit("payload.line.meaning", payload.line.meaning, MAX_SENTENCE);
    limit("payload.line.speaker", payload.line.speaker, MAX_SPEAKER);
  }
  if (payload.word) {
    limit("payload.word.text", payload.word.text, MAX_WORD_TEXT);
    limit("payload.word.meaning", payload.word.meaning, MAX_WORD_MEANING);
  }
  return problems;
}

/** Mandarin and Japanese show the sentence's pronunciation after the first take, so every accepted sentence needs one. */
function pronunciationProblems(payload: SpeakingPayload, language: string): string[] {
  if (!(PRONUNCIATION_LANGUAGES as readonly string[]).includes(language)) return [];
  const notation = profileOf(language)?.notation ?? "";
  return [
    ...(payload.pronunciation === undefined ? [pronunciationNeeded("payload.pronunciation", notation)] : []),
    ...(payload.alsoAccepted ?? []).flatMap((entry, index) => (entry.pronunciation === undefined ? [pronunciationNeeded(`payload.alsoAccepted[${index}].pronunciation`, notation)] : [])),
  ];
}

/** An accepted sentence may not repeat the main one or an earlier one. */
function repeatProblems(payload: SpeakingPayload, language: string): string[] {
  const problems: string[] = [];
  const seen = new Set([formKey(payload.sentence, language)]);
  (payload.alsoAccepted ?? []).forEach((entry, index) => {
    const key = formKey(entry.sentence, language);
    if (seen.has(key)) problems.push(acceptedRepeat(index, entry.sentence.trim()));
    seen.add(key);
  });
  return problems;
}

/** Authoring problems the schema cannot express, besides the target (checked by the repository). The voice model comes
 * from the saved settings. */
export function speakingProblems(payload: SpeakingPayload, model: ModelInfo): string[] {
  const language = baseLanguage(payload.language);
  return [
    ...taskFieldProblems(payload),
    ...(model.languages.includes(language) ? [] : [speakingLanguageRefusal(payload.language, model.label, codesOf(model))]),
    ...textProblems(payload),
    ...pronunciationProblems(payload, language),
    ...repeatProblems(payload, language),
  ];
}

/** Each target in each accepted sentence: a named form must stand there, compared as hinge reading and dictogloss
 * compare it ("…" between split parts, in one sentence); null marks a sentence without the word; with no form named, the
 * word must stand there by its saved form or a spelling. `words` gives each target's keys, in target order; when it does
 * not line up with the target, nothing is checked here. */
export function speakingTargetFormProblems(payload: SpeakingPayload, words: readonly { word: string; keys: readonly string[] }[]): string[] {
  if (words.length !== payload.target.length) return [];
  const { language } = payload;
  const sentences = [{ text: payload.sentence, forms: payload.appears_as, field: "payload.sentence", formsField: "payload.appears_as" },
    ...(payload.alsoAccepted ?? []).map((entry, index) => ({ text: entry.sentence, forms: entry.appears_as, field: `payload.alsoAccepted[${index}].sentence`, formsField: `payload.alsoAccepted[${index}].appears_as` }))];
  const problems: string[] = [];
  for (const sentence of sentences) {
    // A list of the wrong length is refused by speakingProblems.
    if (sentence.forms !== undefined && sentence.forms.length !== words.length) continue;
    words.forEach(({ word, keys }, i) => {
      const form = sentence.forms?.[i];
      if (form === null) return;
      if (typeof form === "string") { if (!holdsForm(sentence.text, form, language)) problems.push(formNotInSentenceRefusal(word, form.trim(), sentence.field)); }
      else if (!holdsWord(sentence.text, keys, language)) problems.push(wordNotInSentenceRefusal(word, sentence.field, sentence.formsField));
    });
  }
  return problems;
}

/** An answered card needs take 1 in memory; Skip and "I don't know" exist only before take 1. `inPractice`: the refusal
 * names the dock's button as it reads in practice. */
export function speakingAnswerProblems(answer: SpeakingAnswer, takeCount: number, inPractice = false): string[] {
  if (answer.status === "answered") return takeCount > 0 ? [] : [TAKES_LOST];
  return takeCount > 0 ? [takeOneIsAnswer(inPractice)] : [];
}
