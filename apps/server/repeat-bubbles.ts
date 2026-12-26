import type { Message } from "./store.ts";

export const REPEAT_WINDOW_MS = 10 * 60_000;
const NEAR_MIN_WORDS = 3;
const NEAR_MAX_WORDS = 40;

const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const FILLER = new Set(["i", "ll", "will", "m", "am", "now", "the", "a", "an"]);
const stem = (word: string) => word.length > 4 ? word.replace(/(?:ing|es|s)$/, "") : word;
const factsOf = (text: string) => plain(text).split(" ").filter((word) => word && !FILLER.has(word)).map(stem);

export function nearSameLine(a: string, b: string): boolean {
  const facts = factsOf(a);
  return facts.length >= NEAR_MIN_WORDS && facts.length <= NEAR_MAX_WORDS && facts.join(" ") === factsOf(b).join(" ");
}

/** The bot already said this in the chat in the last ten minutes and the person has not written since: the same words
 * from a resumed or carried-on turn, or the same line in other words earlier in this very turn (a status line restated
 * after a tool call). Codex: "avoid duplicate user-visible messages within a turn or across turns". Someone asking
 * again gets the answer again. */
export function repeatedBubble(path: readonly Pick<Message, "role" | "kind" | "text" | "at" | "from" | "turnId" | "via">[], text: string, now: number, botId?: string, turnId?: string): boolean {
  const said = plain(text);
  if (!said) return false;
  for (let i = path.length - 1; i >= 0; i--) {
    const message = path[i]!;
    if (message.at < now - REPEAT_WINDOW_MS) return false;
    if (message.role === "user") return false;
    if (message.role !== "bot" || message.kind !== "text" || message.via === "call" || (botId && message.from && message.from.botId !== botId)) continue;
    if (plain(message.text ?? "") === said) return true;
    if (turnId && message.turnId === turnId && nearSameLine(message.text ?? "", text)) return true;
  }
  return false;
}
