/** Speaking takes, held in backend memory only: never written to disk, deleted when the card is answered. */
import type { Comparison } from "./speaking-compare.ts";

/** Transcription calls per card: kept takes plus results where nothing was heard. */
export const MAX_TAKE_CALLS = 5;
/** Cards held at once; past this the least recently touched idle card is dropped. */
const MAX_CARDS = 8;

export type TakeView = {
  /** 1-based. */
  index: number;
  seconds: number;
  /** What the service wrote down. */
  heard: string;
  words: { text: string; start: number; end: number }[];
  comparison: Comparison;
};
export type StoredTake = TakeView & { mimeType: string; audio: Uint8Array };
type Card = { chatId: string; takes: StoredTake[]; calls: number; running: boolean; touched: number };
export type TakeRefusal = "busy" | "takes_lost" | "no_takes_left" | "other_chat";

const view = ({ mimeType: _type, audio: _audio, ...take }: StoredTake): TakeView => structuredClone(take);
const wipe = (card: Card) => { for (const take of card.takes) take.audio.fill(0); };

/** Cards are kept under a key the backend chooses per lesson question or practice problem. */
export function createTakeStore({ now }: { now: () => number }) {
  const cards = new Map<string, Card>();
  const touch = (card: Card) => { card.touched = now(); };
  const evict = () => {
    while (cards.size > MAX_CARDS) {
      // A card with a call still running keeps its place, so a billed take is never lost.
      const idle = [...cards].filter(([, card]) => !card.running).sort(([, a], [, b]) => a.touched - b.touched)[0];
      if (!idle) return;
      wipe(idle[1]);
      cards.delete(idle[0]);
    }
  };
  return {
    card(cardKey: string): Readonly<Card> | undefined { return cards.get(cardKey); },
    /** Claims the card for one transcription call. `expected` is the take count the card shows. More than memory holds
     * means the takes were lost (a restart). Fewer means the card missed some (it could not read them); memory's takes
     * are the truth, so they are kept and the next take goes after them. A card is never handed to another chat. */
    begin(cardKey: string, chatId: string, expected: number): TakeRefusal | (() => void) {
      let card = cards.get(cardKey);
      if (card && card.chatId !== chatId) return "other_chat";
      if (card?.running) return "busy";
      if ((card?.takes.length ?? 0) < expected) return "takes_lost";
      if (card && card.calls >= MAX_TAKE_CALLS) return "no_takes_left";
      if (!card) { card = { chatId, takes: [], calls: 0, running: false, touched: 0 }; cards.set(cardKey, card); }
      card.running = true;
      touch(card);
      evict();
      const claimed = card;
      return () => { claimed.running = false; };
    },
    add(cardKey: string, take: StoredTake): void {
      const card = cards.get(cardKey);
      if (!card) return;
      card.takes.push(take);
      card.calls++;
      touch(card);
    },
    /** Nothing was heard: the call is spent, no take is kept. */
    addEmpty(cardKey: string): void {
      const card = cards.get(cardKey);
      if (!card) return;
      card.calls++;
      touch(card);
    },
    takes(cardKey: string): TakeView[] { return (cards.get(cardKey)?.takes ?? []).map(view); },
    takesLeft(cardKey: string): number { return MAX_TAKE_CALLS - (cards.get(cardKey)?.calls ?? 0); },
    delete(cardKey: string): void {
      const card = cards.get(cardKey);
      if (card) wipe(card);
      cards.delete(cardKey);
    },
    /** Deletes every card `ended` says is over. */
    sweep(ended: (cardKey: string, card: Readonly<Card>) => boolean): void {
      for (const [cardKey, card] of [...cards]) if (ended(cardKey, card)) { wipe(card); cards.delete(cardKey); }
    },
    clear(): void {
      for (const card of cards.values()) wipe(card);
      cards.clear();
    },
  };
}
export type TakeStore = ReturnType<typeof createTakeStore>;
