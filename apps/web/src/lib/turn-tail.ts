import type { Message } from "@/state/store";
import { saidOnACall } from "@/lib/hidden-chat-line";

export function showWorkingDots(
  busy: boolean | undefined,
  lastMessage: Message | undefined,
  turnEnded = false,
): boolean {
  if (!busy) return false;
  if (!lastMessage) return true;
  const settledReply = lastMessage.role === "bot" && lastMessage.kind === "text";
  if (!settledReply) return true;
  return !turnEnded;
}

export const LINE_BACK_AFTER_REPLY_MS = 1_500;
export const PHONE_LINE_BACK_AFTER_REPLY_MS = 6_000;
const QUIET_PHASES: ReadonlySet<string | undefined> = new Set([undefined, "friendly:generic", "friendly:thinking", "friendly:chat.typing"]);

export function landedReply(messages: readonly Message[]): Message | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role === "user" && message.kind === "text" && !message.reaction) return undefined;
    if (message.role === "bot" && message.kind === "text" && !saidOnACall(message)) return message;
  }
  return undefined;
}

export function replyHidesLine(sinceReplyMs: number | null, phase: string | undefined, phone = false): boolean {
  return sinceReplyMs !== null && sinceReplyMs < lineBackAfterReplyMs(phone) && QUIET_PHASES.has(phase);
}

export function lineBackAfterReplyMs(phone = false): number {
  return phone ? PHONE_LINE_BACK_AFTER_REPLY_MS : LINE_BACK_AFTER_REPLY_MS;
}

export function sendNotYetDelivered(sending: boolean, lastSaid: Pick<Message, "id"> | undefined): boolean {
  return sending && Boolean(lastSaid?.id.startsWith("optimistic-"));
}
