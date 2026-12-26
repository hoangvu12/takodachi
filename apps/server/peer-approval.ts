import { newId } from "./contracts.ts";
import { optionCardsForTools } from "./message-db.ts";
import { buildNotification, type Notification } from "./notify.ts";
import { peerAllowKey, type PeerAction } from "./peer-approval-key.ts";
import type { BotRecord, Message, Store } from "./store.ts";
import { turnWaitedOnPerson } from "./waiting-on-person.ts";

export { peerAllowKey } from "./peer-approval-key.ts";

/** "Ask before contacting other bots" is the person's explicit ask, so it holds at every approval level, Full access
 * included, the way Sending on your behalf: Ask every time does. */
export function peerReviewRequired(bot: Pick<BotRecord, "approvePeerComms">): boolean {
  return bot.approvePeerComms === true;
}

/** Only allow authorizes work; absence of an answer is not a user decision. */
export type PeerApprovalOutcome = "allow" | "deny" | "cancelled";
export type PeerApprovalFailure = Exclude<PeerApprovalOutcome, "allow">;

export function peerApprovalFailure(outcome: PeerApprovalFailure): {
  error: string;
  approvalOutcome: PeerApprovalFailure;
  approvalSource: "user" | "system";
} {
  return {
    error: outcome === "deny" ? "denied by user"
      : "the approval was cancelled before a decision",
    approvalOutcome: outcome,
    approvalSource: outcome === "deny" ? "user" : "system",
  };
}

export interface ApprovalBus {
  store: Store;
  notify?: (notification: Notification | null) => void;
  autoApply?: (botId: string, threadId: string) => boolean;
}

interface Pending {
  resolve: (result: PeerApprovalOutcome) => void;
  fromBotId: string;
  toBotId: string;
  message: string;
  threadId: string;
  messageId: string;
  bus: ApprovalBus;
}

function settleCard(pending: Pending, behavior: string, source: "user" | "system"): void {
  const existing = pending.bus.store
    .messagesFor(pending.threadId)
    .find((m) => m.id === pending.messageId);
  if (!existing?.card || existing.card.answered) return;
  pending.bus.store.patchMessage(pending.threadId, pending.messageId, {
    card: { ...existing.card, answered: behavior, dismissed: source !== "user" },
  });
  const store = pending.bus.store;
  const task = store.projectBotForTask(pending.fromBotId, pending.threadId);
  if (task) {
    if (turnWaitedOnPerson(task)) store.setTaskActivity(task.id, pending.threadId, "working");
  }
}

const pendingComms = new Map<string, Pending>();

function allowKeyAllowed(from: BotRecord, allowKey: string): boolean {
  return from.alwaysAllow?.includes(allowKey) ?? false;
}

export interface PeerApprovalTarget {
  id: string;
  name: string;
}

const ACTION_VERB: Record<PeerAction, string> = {
  ask_bot: "contact",
  delegate_bot: "delegate to",
};

function pushApprovalCard(
  bus: ApprovalBus,
  from: BotRecord,
  target: PeerApprovalTarget,
  message: string,
  action: PeerAction,
  requestId: string,
  sourceThreadId: string,
  files: readonly string[],
): Message {
  const subtitle = [message.length > 200 ? `${message.slice(0, 200)}…` : message, ...(files.length ? [files.join(", ")] : [])].join(" · ");
  const note = bus.store.appendMessage(sourceThreadId, {
    role: "bot",
    kind: "options",
    card: {
      title: `@${from.name} wants to ${ACTION_VERB[action]} @${target.name}`,
      subtitle,
      options: ["Allow", "Deny", "Always allow"],
      requestId,
      tool: action,
      actionKind: "message-bot",
      allowKey: peerAllowKey(action, target.id),
    },
  });
  return note;
}

function announceCard(bus: ApprovalBus, from: BotRecord, card: Message, sourceThreadId: string): void {
  const task = bus.store.projectBotForTask(from.id, sourceThreadId);
  if (task) {
    if (task.busy) bus.store.setTaskActivity(from.id, sourceThreadId, "waiting-on-you");
  }
  const title = card.card?.title ?? "";
  const detail = card.card?.subtitle ? `${title}: ${card.card.subtitle}` : title;
  bus.notify?.(buildNotification("approval", from, sourceThreadId, detail, { avatarUrl: from.avatarUrl }));
}

export function requestPeerApproval(
  bus: ApprovalBus,
  from: BotRecord,
  target: PeerApprovalTarget,
  message: string,
  action: PeerAction,
  sourceThreadId = from.threadId,
  files: readonly string[] = [],
): Promise<PeerApprovalOutcome> {
  if (bus.autoApply?.(from.id, sourceThreadId) || allowKeyAllowed(from, peerAllowKey(action, target.id))) {
    return Promise.resolve("allow");
  }
  return new Promise((resolve) => {
    const requestId = newId();
    // The card must exist before the entry, so an answer or a cancellation can always settle it.
    const card = pushApprovalCard(bus, from, target, message, action, requestId, sourceThreadId, files);
    announceCard(bus, from, card, sourceThreadId);
    pendingComms.set(requestId, {
      resolve,
      fromBotId: from.id,
      toBotId: target.id,
      message,
      threadId: sourceThreadId,
      messageId: card.id,
      bus,
    });
  });
}

export function resolvePeerComms(
  requestId: string,
  behavior: string | undefined,
): boolean {
  const pending = pendingComms.get(requestId);
  if (!pending) return false;
  pendingComms.delete(requestId);
  const allow = behavior === "allow";
  settleCard(pending, allow ? "allow" : "deny", "user");
  pending.resolve(allow ? "allow" : "deny");
  return true;
}

export function cancelPeerApprovalsFor(botId: string): void {
  for (const [requestId, pending] of Array.from(pendingComms)) {
    if (pending.fromBotId !== botId && pending.toBotId !== botId) continue;
    pendingComms.delete(requestId);
      settleCard(pending, "deny", "system");
    pending.resolve("cancelled");
  }
}

export function cancelPeerApprovalsForThread(threadId: string): void {
  for (const [requestId, pending] of pendingComms) {
    if (pending.threadId !== threadId) continue;
    pendingComms.delete(requestId);
      settleCard(pending, "deny", "system");
    pending.resolve("cancelled");
  }
}

function peerCardThreads(bus: ApprovalBus): Set<string> {
  const threadIds = new Set<string>();
  for (const bot of bus.store.bots) {
    threadIds.add(bot.threadId);
    for (const task of bot.tasks ?? []) threadIds.add(task.threadId);
  }
  return threadIds;
}

export function dismissStalePeerCards(bus: ApprovalBus): number {
  let dismissed = 0;
  const threads = peerCardThreads(bus);
  for (const { threadId, messageId } of optionCardsForTools(Object.keys(ACTION_VERB))) {
    if (!threads.has(threadId)) continue;
    const card = bus.store.messagesFor(threadId).find((message) => message.id === messageId)?.card;
    if (!card?.requestId || card.answered || card.dismissed) continue;
    if (pendingComms.has(card.requestId)) continue;
    const patched = bus.store.patchMessage(threadId, messageId, {
      card: { ...card, answered: "deny", dismissed: true },
    });
    if (patched) dismissed += 1;
  }
  return dismissed;
}
