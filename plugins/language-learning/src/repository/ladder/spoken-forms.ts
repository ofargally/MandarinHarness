/** The spoken ladder's forms and the tests they stand for. Pure. */
import { FORM_TESTS, type DrillForm } from "../questions/drill.ts";
import type { TaskId } from "../../speech/speaking-contract.ts";
import { SPOKEN_FORMS, type SpokenForm } from "./spoken-form-list.ts";

export { SPOKEN_FORMS, type SpokenForm };
/** A step of any ladder: a drill form on the written or heard track, or a spoken form. */
export type LadderForm = DrillForm | SpokenForm;

/** What a spoken answer is saved as: always spoken; with a cue to say for the three easier forms, free for the two
 * harder ones. */
export const SPOKEN_TESTS: Record<SpokenForm, { modality: "spoke"; task: "cued_recall" | "free_recall" }> = {
  say_read: { modality: "spoke", task: "cued_recall" },
  say_repeat: { modality: "spoke", task: "cued_recall" },
  say_translate: { modality: "spoke", task: "cued_recall" },
  say_reply: { modality: "spoke", task: "free_recall" },
  say_own: { modality: "spoke", task: "free_recall" },
};

/** The spoken form a speaking task tests. */
export const TASK_FORMS: Record<TaskId, SpokenForm> = {
  read_aloud: "say_read", repeat: "say_repeat", translate: "say_translate", reply: "say_reply", use_word: "say_own",
};

export const isSpokenForm = (form: unknown): form is SpokenForm => (SPOKEN_FORMS as readonly unknown[]).includes(form);

/** The modality and task an answer to a ladder form is saved with. */
export function formTest(form: LadderForm): { modality: string | null; task: string } {
  const { modality, task } = isSpokenForm(form) ? SPOKEN_TESTS[form] : FORM_TESTS[form];
  return { modality, task };
}
