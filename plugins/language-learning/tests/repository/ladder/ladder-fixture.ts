/** Ladder test helpers: two due words with written and heard answers only (the due_items output without the spoken
 * track), and the shape of a spoken answer. */
import type { Store } from "../../../src/repository/db/store.ts";

/** An answer to a speaking question at this spoken form: free recall for say_reply and say_own, cued for the others. */
export const said = (form: string) =>
  ({ modality: "spoke", task: form === "say_reply" || form === "say_own" ? "free_recall" : "cued_recall", question_form: form as string | null, question_type: "speaking" as string | null });

export function ladderFixture(store: Store): { casa: number; perro: number } {
  store.setMeta("reliable_since", "2026-11-01T00:00:00.000Z");
  store.setMeta("two_types_since", "2026-11-01T00:00:00.000Z");
  const shapes: Record<string, [string, string]> = { read_pick: ["read", "options"], write_cued: ["wrote", "cued_recall"], write_free: ["wrote", "free_recall"],
    own_sentence: ["wrote", "free_recall"], hear_pick: ["heard", "options"], hear_type: ["heard", "cued_recall"] };
  const row = (ref: string, n: number, form: string, type: string, outcome: string, help = "none") => ({ modality: shapes[form]![0], task: shapes[form]![1], help, outcome, claim: null,
    used_form: ref, quote: ref, fix: outcome === "right" ? null : ref, chat_id: "c1", message_id: `${ref}-${n}`, occurred_at: `2026-11-${String(2 + n).padStart(2, "0")}T10:00:00.000Z`,
    question_form: form, question_type: type, item_ref: ref });
  const { itemIds: [casa, perro] } = store.saveBatch("c1", "fixture", [
    { ref: "casa", language: "es", kind: "word", form: "casa", form_key: "casa", meaning: "house" },
    { ref: "perro", language: "es", kind: "word", form: "perro", form_key: "perro", meaning: "dog" },
  ], [
    row("casa", 0, "write_cued", "drill", "right"), row("casa", 1, "write_cued", "story_relay", "right"), row("casa", 2, "write_cued", "drill", "right"),
    row("casa", 3, "write_free", "drill", "wrong"), row("casa", 4, "hear_pick", "dialogue", "right"), row("casa", 5, "hear_type", "dictogloss", "partial"),
    row("perro", 0, "read_pick", "hinge_reading", "right"), row("perro", 1, "own_sentence", "drill", "right", "hinted"), row("perro", 2, "hear_type", "drill", "right"),
  ] as never);
  for (const id of [casa!, perro!]) store.db.prepare("UPDATE item_schedule SET due = '2026-11-10T00:00:00.000Z', due_day = NULL WHERE item_id = ?").run(id);
  return { casa: casa!, perro: perro! };
}

/** What due_items gives for the fixture at the tools tests' NOW while speaking is not ready, with speech ready for the
 * language (heard) and not (silent). */
export const DUE_WITHOUT_SPOKEN = {"heard": [{"id": 1, "form": "casa", "kind": "word", "meaning": "house", "level": "not assessed", "due": "2026-11-10T00:00:00.000Z", "abilities": {"read_pick": {"state": "reliable", "types": ["drill", "story_relay"]}, "write_cued": {"state": "reliable", "types": ["drill", "story_relay"]}, "write_free": {"state": "not_passed_yet"}, "own_sentence": {"state": "not_tested"}, "hear_pick": {"state": "passed", "types": ["dialogue"]}, "hear_type": {"state": "not_passed_yet"}}, "next_test": {"modality": "wrote", "task": "free_recall", "form": "write_free"}, "next_heard": {"modality": "heard", "task": "cued_recall", "form": "hear_type"}}, {"id": 2, "form": "perro", "kind": "word", "meaning": "dog", "level": "not assessed", "due": "2026-11-10T00:00:00.000Z", "abilities": {"read_pick": {"state": "passed", "types": ["hinge_reading"]}, "write_cued": {"state": "not_tested"}, "write_free": {"state": "not_tested"}, "own_sentence": {"state": "not_passed_yet"}, "hear_pick": {"state": "passed", "types": ["drill"]}, "hear_type": {"state": "passed", "types": ["drill"]}}, "next_test": {"modality": "wrote", "task": "cued_recall", "form": "write_cued"}, "next_heard": {"modality": "heard", "task": "cued_recall", "form": "hear_type"}}], "silent": [{"id": 1, "form": "casa", "kind": "word", "meaning": "house", "level": "not assessed", "due": "2026-11-10T00:00:00.000Z", "abilities": {"read_pick": {"state": "reliable", "types": ["drill", "story_relay"]}, "write_cued": {"state": "reliable", "types": ["drill", "story_relay"]}, "write_free": {"state": "not_passed_yet"}, "own_sentence": {"state": "not_tested"}}, "next_test": {"modality": "wrote", "task": "free_recall", "form": "write_free"}}, {"id": 2, "form": "perro", "kind": "word", "meaning": "dog", "level": "not assessed", "due": "2026-11-10T00:00:00.000Z", "abilities": {"read_pick": {"state": "passed", "types": ["hinge_reading"]}, "write_cued": {"state": "not_tested"}, "write_free": {"state": "not_tested"}, "own_sentence": {"state": "not_passed_yet"}}, "next_test": {"modality": "wrote", "task": "cued_recall", "form": "write_cued"}}]};
