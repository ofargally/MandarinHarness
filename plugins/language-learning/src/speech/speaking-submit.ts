/** The check before a speaking answer is sent. Takes live in backend memory, so after a restart a card left open can
 * still show a take 1 the backend no longer holds. Before the host sends that answer, the card re-reads its takes; when
 * they are gone it shows so, and the send is cancelled with the learner's input kept. */
import type { PluginSubmissionInterceptor } from "learnharness-plugin-api";
import { SPEAKING_PRACTICE_TYPE_ID, SPEAKING_TYPE_ID } from "./speaking-contract.ts";

/** A lesson card is named by its question id, a practice card by its problem id. */
type Owner = { questionId: string } | { problemId: string };
/** Each open card's check, under its chat and its card: true while the backend still holds the takes it shows. */
export type SpeakingCards = Map<string, () => Promise<boolean>>;

export const speakingCardKey = (chatId: string, owner: Owner) =>
  JSON.stringify("questionId" in owner ? [chatId, "q", owner.questionId] : [chatId, "p", owner.problemId]);

const answered = (value: unknown) => !!value && typeof value === "object" && (value as { status?: unknown }).status === "answered";

/** Only a speaking answer with take 1 is checked, with one read of the takes; every other send goes on untouched. */
export function speakingSubmitCheck(pluginId: () => string, cards: SpeakingCards): PluginSubmissionInterceptor {
  return {
    id: "speaking-takes",
    async intercept(input, context) {
      let owner: Owner | undefined;
      if (input.type === "plugin-question-answer" && context.type === "plugin-question-answer" && answered(input.answer)
        && context.question.pluginId === pluginId() && context.question.typeId === SPEAKING_TYPE_ID) owner = { questionId: context.question.questionId };
      else if (input.type === "plugin-problem-submission" && context.type === "plugin-problem-submission" && answered(input.submission)
        && context.problem.pluginId === pluginId() && context.problem.typeId === SPEAKING_PRACTICE_TYPE_ID) owner = { problemId: context.problem.problemId };
      const check = owner && cards.get(speakingCardKey(context.sessionId, owner));
      if (!check) return undefined;
      return (await check()) ? undefined : null;
    },
  };
}
