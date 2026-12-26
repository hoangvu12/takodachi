import type { ActionKind } from "../../packages/shared/action-kinds.ts";
import { ASK_FIRST_CARDS, type AskFirstCard } from "../../packages/shared/ask-first.ts";
import type { SettingsChange } from "../../packages/shared/settings-change.ts";
import { newId } from "./contracts.ts";
import { optionCardsForTools } from "./message-db.ts";
import { buildNotification, type Notification } from "./notify.ts";
import type { BotRecord, Store } from "./store.ts";
import { turnWaitedOnPerson } from "./waiting-on-person.ts";

export type AskFirstAnswer = "allow" | "deny";
export type AskFirstOutcome = AskFirstAnswer | "allowed-by-full-access" | "always-allowed";
export const NOT_ALLOWED = "The person did not allow this, so nothing changed. Do not ask again in chat unless they bring it up.";

export interface AskFirstBus {
  store: Store;
  notify?: (notification: Notification | null) => void;
}

export interface AskFirstRequest {
  tool: AskFirstCard;
  kind: ActionKind;
  subject: string;
  change: string;
  evenWithFullAccess?: true;
  allowKey?: string;
  oncePerScript?: string;
  requestId?: string;
  settingsChange?: SettingsChange;
}

export type AskFirstCardRequest = AskFirstRequest & { forScript?: true };

interface Pending {
  threadId: string;
  messageId: string;
  botId: string;
  store: Store;
  resolve: (answer: AskFirstAnswer) => void;
}

const pending = new Map<string, Pending>();

function settle(entry: Pending, answer: AskFirstAnswer, source: "user" | "system"): void {
  const card = entry.store.messagesFor(entry.threadId).find((message) => message.id === entry.messageId)?.card;
  if (card && !card.answered) entry.store.patchMessage(entry.threadId, entry.messageId, { card: { ...card, answered: answer, dismissed: source !== "user" } });
  const task = entry.store.projectBotForTask(entry.botId, entry.threadId);
  if (turnWaitedOnPerson(task)) entry.store.setTaskActivity(task.id, entry.threadId, "working");
}

export function askFirst(
  bus: AskFirstBus,
  bot: Pick<BotRecord, "id" | "name" | "color" | "avatarUrl" | "notifications">,
  threadId: string,
  ask: AskFirstCardRequest,
  ended: AbortSignal,
): Promise<AskFirstAnswer> {
  const { store } = bus;
  const requestId = ask.requestId ?? newId();
  return new Promise<AskFirstAnswer>((resolve) => {
    const message = store.appendMessage(threadId, {
      role: "bot",
      kind: "options",
      card: { title: ask.subject, subtitle: ask.change, options: [ask.forScript ? "Allow for this script" : "Allow once", "Deny"], requestId, requestType: "permission", tool: ask.tool, actionKind: ask.kind, ...(ask.allowKey ? { allowKey: ask.allowKey } : {}), ...(ask.forScript ? { forScript: true } : {}), ...(ask.settingsChange ? { settingsChange: ask.settingsChange } : {}) },
    });
    const entry: Pending = { threadId, messageId: message.id, botId: bot.id, store, resolve };
    pending.set(requestId, entry);
    ended.addEventListener("abort", () => {
      if (!pending.delete(requestId)) return;
      settle(entry, "deny", "system");
      resolve("deny");
    }, { once: true });
    const task = store.projectBotForTask(bot.id, threadId);
    if (task?.busy) store.setTaskActivity(bot.id, threadId, "waiting-on-you");
    bus.notify?.(buildNotification("approval", bot, threadId, `${ask.subject}: ${ask.change}`, {
      avatarUrl: bot.avatarUrl,
    }));
  });
}

export function resolveAskFirst(requestId: string, behavior: string | undefined): boolean {
  const entry = pending.get(requestId);
  if (!entry) return false;
  pending.delete(requestId);
  const answer = behavior === "allow" ? "allow" : "deny";
  settle(entry, answer, "user");
  entry.resolve(answer);
  return true;
}

export function dismissStaleAskFirstCards(store: Store): number {
  let dismissed = 0;
  for (const { threadId, messageId } of optionCardsForTools(ASK_FIRST_CARDS)) {
    const card = store.messagesFor(threadId).find((message) => message.id === messageId)?.card;
    if (!card?.requestId || card.answered || card.dismissed || pending.has(card.requestId)) continue;
    if (store.patchMessage(threadId, messageId, { card: { ...card, answered: "deny", dismissed: true } })) dismissed += 1;
  }
  return dismissed;
}
