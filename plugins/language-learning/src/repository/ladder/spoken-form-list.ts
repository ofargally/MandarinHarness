/** The spoken ladder's forms, on their own so the schema can name them without the question modules. */

/** The spoken ladder's forms, easiest first: read a sentence aloud, say back a sentence heard, say a sentence from its
 * meaning, use the word in a spoken reply, use it in a spoken sentence of one's own. */
export const SPOKEN_FORMS = ["say_read", "say_repeat", "say_translate", "say_reply", "say_own"] as const;
export type SpokenForm = typeof SPOKEN_FORMS[number];
