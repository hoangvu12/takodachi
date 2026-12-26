import { buysWithApp, type AppCall } from "../../packages/shared/app-calls.ts";
import { DECLINED_BEFORE, sendDecline, sendKey } from "../../packages/shared/declined-sends.ts";

import { emailText, mailOf, type EmailReview } from "../../packages/shared/email-review.ts";
import { editedMessageArguments, editedMessageReview, messageReviewOf, type MessageEdits, type MessageReview } from "../../packages/shared/message-review.ts";
import type { ConnectorCall, SendResult } from "../../packages/shared/outbound.ts";
import { DEFAULT_OUTBOUND_POLICY, OUTBOUND_DEFAULT_CAP, reviewsEmail } from "../../packages/shared/outbound.ts";
import type { Notification } from "../../packages/shared/notification.ts";
import { isPurchaseTool, type PurchaseSummary } from "../../packages/shared/purchase.ts";
import type { OptionCardData } from "../../packages/shared/wire.ts";
import { HELD_NOTE } from "./auto-approve.ts";
import { appendDecision } from "./decision-log.ts";
import type { Attachment } from "./email/attachments.ts";
import type { EmailCards } from "./email/cards.ts";
import { buildNotification } from "./notify.ts";
import { serverLine } from "./server-lines.ts";
import type { HeldCall } from "./script-lists.ts";
import type { OutboundCounts } from "./outbound-counts.ts";
import type { OutboundRequestService } from "./outbound-requests.ts";
import { outboundCard } from "./outbound-requests.ts";
import type { BotRecord, Store } from "./store.ts";
import { turnWaitedOnPerson } from "./waiting-on-person.ts";
import { PURCHASE_PASS_MS } from "./purchase-gate.ts";

export const OUTBOUND_HOLD_MS = 9 * 60_000;

export type OutboundHoldBot = Pick<BotRecord, "id" | "name" | "color" | "outbound" | "emailReview" | "avatarUrl" | "notifications">;

export interface OutboundHoldDeps {
  store: Pick<Store, "appendMessage" | "bot" | "messagesFor" | "patchMessage" | "setTaskActivity" | "taskByThread">;
  dataDir: string;
  outboundRequests: OutboundRequestService;
  outboundCounts: OutboundCounts;
  emailCards: Pick<EmailCards, "ask">;
  holdMs: number;
  notify: (notification: Notification | null) => void;
}

export type OutboundHoldAnswer = { ok: true; approved: boolean; approvedCardId?: string } | { ok: false; text: string; waits?: true };

export interface EmailCardDetails {
  files: Attachment[];
  ownMailbox?: string;
  reviewOverrides?: Partial<EmailReview>;
  savedDraft?: EmailReview;
  inReplyToId?: string;
}

export const CONFIRM_PURCHASE_TOOL = "confirm_purchase";
const PURCHASE_TITLE = serverLine(undefined, "server.purchase.title");
const PURCHASE_OPTIONS = ["Confirm purchase", "Cancel"];
const MESSAGE_TITLE = serverLine(undefined, "server.messageReview.title");
const POST_TITLE = serverLine(undefined, "server.messageReview.postTitle");
const MESSAGE_OPTIONS = ["Send", "Don't send"];
const POST_OPTIONS = ["Post", "Don't send"];
const SEND_TITLE = "Send on your behalf?";
export const QUEUED = JSON.stringify({ queued: true });
const QUEUED_SEND = { ok: false, waits: true, text: QUEUED } as const;
const TURN_ENDED = "Tako did not send this: the work that asked for it had already ended.";
export const EMAIL_ALONE = "Tako did not run this call: an email goes out in a call of its own, so the person can read each one. Send each email in its own call, and make the other calls separately.";
export const APP_PURCHASE_REFUSAL = "Tako did not do this: it buys, books, subscribes or pays, which needs the person's confirmation first. Call confirm_purchase with the order summary (items and quantities, total with shipping, masked payment method, delivery address, expected delivery; a total of Free when nothing is paid). It shows the person a card and waits for their tap; once they confirm, make this call again, once. If they cancel, do not buy.";

type Sending = { kind: "purchase" } | { kind: "email"; review: EmailReview | null } | { kind: "email-with-other-calls" } | { kind: "message"; message: MessageReview } | { kind: "send" };

function sendingOf(calls: ConnectorCall[], nonSendingCalls = 0): Sending {
  const mail = calls.map(mailOf).find((one) => one !== null);
  if (mail) return calls.length + nonSendingCalls > 1 ? { kind: "email-with-other-calls" } : { kind: "email", review: mail.review };
  if (calls.some((call) => call.app ? buysWithApp(call as AppCall) : isPurchaseTool(call.slug))) return { kind: "purchase" };
  const message = messageReviewOf(calls);
  return message ? { kind: "message", message } : { kind: "send" };
}

function outboundDailyCap(bot: OutboundHoldBot, fullAccess: boolean, opaque: boolean, sending: Sending): { cap: number; fullAccess: boolean } | null {
  if (sending.kind === "purchase" || sending.kind === "email-with-other-calls") return null;
  if (sending.kind === "email" && (!sending.review || reviewsEmail(bot))) return null;
  if (fullAccess && bot.outbound === undefined) return { cap: OUTBOUND_DEFAULT_CAP, fullAccess: true };
  const policy = bot.outbound ?? DEFAULT_OUTBOUND_POLICY;
  return policy.policy === "allow" && !opaque ? { cap: policy.dailyCap, fullAccess: false } : null;
}

export function purchaseText(summary: PurchaseSummary): string {
  const items = summary.items.map((item) => `${item.quantity} × ${item.name}${item.price ? ` (${item.price})` : ""}`);
  return [summary.merchant, ...items, `Total ${summary.total}${summary.shipping ? `, shipping ${summary.shipping}` : ""}`,
    summary.paymentMethod ? `Paid with ${summary.paymentMethod}` : "", summary.address ? `Deliver to ${summary.address}` : "",
    summary.delivery ? `Arrives ${summary.delivery}` : ""].filter(Boolean).join("\n");
}

function messageText(message: MessageReview): string {
  return `${message.to ? `To ${message.to}\n\n` : ""}${message.text}`;
}

type CardInput = Pick<OptionCardData, "title" | "subtitle" | "options" | "messageReview" | "purchase" | "send"> & { outboundRequest: NonNullable<OptionCardData["outboundRequest"]> };
type Asked = { ok: true; messageId: string; edits: MessageEdits | null } | { ok: false; text: string };

export interface OutboundHold {
  /** A send spends the day's allowance (Full access with no rule of its own, or "allow") or waits on the "Send on your behalf?" card. `fullAccess`: the turn runs at Full access. */
  hold(input: { bot: OutboundHoldBot; threadId: string; tool: string; calls: ConnectorCall[]; opaque: boolean; fullAccess: boolean; active: () => boolean;
    nonSendingCalls?: number;
    attachments?: Attachment[];
    holdForScriptEnd?: (call: HeldCall) => void;
    emailDetails?: () => Promise<EmailCardDetails> }): Promise<OutboundHoldAnswer>;
  /** At dispatch time: a send with an allowance reserves against its cap; otherwise the hold must have been approved. Throws the refusal text. */
  reserve(input: { bot: OutboundHoldBot; threadId: string; tool: string; calls: ConnectorCall[]; opaque: boolean; fullAccess: boolean; approved: boolean }): void;
  showSendResult(threadId: string, cardId: string | undefined, result: SendResult): void;
  /** The "Confirm purchase" card for a purchase the bot makes in its browser; it waits for the person's tap. */
  confirmPurchase(input: { bot: OutboundHoldBot; threadId: string; summary: PurchaseSummary; active: () => boolean }): Promise<OutboundHoldAnswer>;
}

export function createOutboundHold(deps: OutboundHoldDeps): OutboundHold {
  const { store, outboundRequests, outboundCounts, notify } = deps;
  const DATA_DIR = deps.dataDir;
  const { holdMs } = deps;
  const purchasePasses = new Map<string, number>();

  function patchCard(threadId: string, messageId: string, patch: Partial<OptionCardData>): void {
    const card = store.messagesFor(threadId).find((message) => message.id === messageId)?.card;
    if (card) store.patchMessage(threadId, messageId, { card: { ...card, ...patch } });
  }

  async function askOnCard(bot: OutboundHoldBot, threadId: string, tool: string, summary: string, active: () => boolean, input: CardInput): Promise<Asked> {
    const held = outboundRequests.open({ botId: bot.id, threadId, tool, timeoutMs: holdMs });
    const card = store.appendMessage(threadId, {
      role: "bot",
      kind: "options",
      card: { ...input, requestId: held.requestId, tool, held: HELD_NOTE["approval.held.outbound"], heldCode: "approval.held.outbound" },
    });
    appendDecision(DATA_DIR, {
      threadId, requestId: held.requestId, botId: bot.id, botName: bot.name,
      tool, summary, decision: "card-shown", source: "outbound",
    });
    if (store.taskByThread(bot.id, threadId)?.busy) {
      store.setTaskActivity(bot.id, threadId, "waiting-on-you");
    }
    notify(buildNotification("approval", bot, threadId, input.title === SEND_TITLE ? summary : `${input.title}\n${input.subtitle}`, { avatarUrl: bot.avatarUrl }));
    const answer = await held.answer;
    const edits = outboundRequests.edits(held.requestId);
    outboundRequests.forget(held.requestId);
    if (active()) {
      if (turnWaitedOnPerson(store.taskByThread(bot.id, threadId))) {
        store.setTaskActivity(bot.id, threadId, "working");
      }
    }
    if (answer === "allow") return { ok: true, messageId: card.id, edits };
    if (answer === "deny" && input.send) {
      const row = store.messagesFor(threadId).find((message) => message.id === card.id);
      if (row?.card?.send) store.patchMessage(threadId, row.id, { card: { ...row.card, send: { ...row.card.send, declined: true } } });
    }
    if (answer === "timeout" || answer === "replied") {
      const stale = store.messagesFor(threadId).find((message) => message.id === card.id);
      if (stale?.card && !stale.card.answered) {
        store.patchMessage(threadId, stale.id, { card: { ...stale.card, answered: "unavailable", dismissed: true } });
      }
    }
    const what = input.title === PURCHASE_TITLE ? "buy this" : "send this";
    return {
      ok: false,
      text: answer === "replied"
        ? `Tako did not ${what}: the person wrote in the chat instead of answering the card. Read their message and do what it says; if they clearly said to go ahead, ask again on a new card.`
        : answer === "timeout"
        ? `Tako did not ${what}: nobody answered the approval in time. Ask the user before trying again.`
        : `Tako did not ${what}: the user declined. Do not retry it; ask the user what they would like instead.`,
    };
  }

  return {
    async hold({ bot: currentSender, threadId, tool: outboundTool, calls: outboundCalls, opaque, fullAccess, active, nonSendingCalls, attachments = [], holdForScriptEnd, emailDetails }) {
      const refuseOutbound = (text: string): OutboundHoldAnswer => ({ ok: false, text });
      const ask = sendingOf(outboundCalls, nonSendingCalls);
      const sent = sendKey(outboundCalls);
      const decline = sendDecline(store.messagesFor(threadId), sent);
      if (decline === "refused-until-person-writes") {
        appendDecision(DATA_DIR, { threadId, botId: currentSender.id, botName: currentSender.name, tool: outboundTool, decision: "auto-denied", source: "outbound", rule: "declined-before" });
        return refuseOutbound(DECLINED_BEFORE);
      }
      if (ask.kind === "email-with-other-calls") {
        appendDecision(DATA_DIR, { threadId, botId: currentSender.id, botName: currentSender.name, tool: outboundTool, decision: "auto-denied", source: "outbound", rule: "email-alone" });
        return refuseOutbound(EMAIL_ALONE);
      }
      if (ask.kind === "purchase") {
        const until = purchasePasses.get(threadId);
        purchasePasses.delete(threadId);
        const confirmed = until !== undefined && until > Date.now();
        appendDecision(DATA_DIR, { threadId, botId: currentSender.id, botName: currentSender.name, tool: outboundTool,
          decision: confirmed ? "auto-approved" : "auto-denied", source: "outbound", rule: confirmed ? "purchase-confirmed" : "purchase-needs-summary" });
        return confirmed ? { ok: true, approved: true } : refuseOutbound(APP_PURCHASE_REFUSAL);
      }
      const allowance = decline === "needs-new-card" ? null : outboundDailyCap(currentSender, fullAccess, opaque, ask);
      const { app, calls, summary } = outboundCard(outboundCalls);
      const capNote = (count: number, full: boolean) =>
        `Tako did not send this. ${currentSender.name} has reached its daily limit of ${count} outbound action${count === 1 ? "" : "s"}${full ? " at “Just do it”" : ""}. Tell the user it was not sent, and ask them to ${full ? "set a sending rule" : "raise the limit"} under the bot's Permissions before trying again.`;
      if (allowance) {
        let today: number;
        try { today = outboundCounts.today(currentSender.id); }
        catch { return refuseOutbound("Tako did not send this: the daily allowance could not be read. Nothing was sent."); }
        if (today + outboundCalls.length > allowance.cap) {
          appendDecision(DATA_DIR, {
            threadId, botId: currentSender.id, botName: currentSender.name,
            tool: outboundTool, summary, decision: "auto-denied", source: "outbound", rule: `${allowance.fullAccess ? "full-access-cap" : "daily-cap"}:${allowance.cap}`,
          });
          return refuseOutbound(capNote(allowance.cap, allowance.fullAccess));
        }
        return { ok: true, approved: false };
      }
      if (ask.kind === "email") {
        const { files, ownMailbox, reviewOverrides, savedDraft, inReplyToId } = await emailDetails?.() ?? { files: [] };
        if (!active()) return refuseOutbound(TURN_ENDED);
        const review = ask.review ? { ...ask.review, ...reviewOverrides } : savedDraft ?? null;
        const sized = review && files.length ? { ...review, files: files.map(({ filename, size }, index) => ({ name: review.files?.[index]?.name ?? filename, size })) } : review;
        if (holdForScriptEnd) {
          holdForScriptEnd({ kind: "send", title: `Send an email from ${ownMailbox ?? app ?? outboundTool}`, text: sized ? emailText(sized) : outboundCard(outboundCalls, Infinity).summary, call: outboundCalls[0]!, email: { review: sized, ownMailbox, inReplyToId }, files });
          return QUEUED_SEND;
        }
        return { ok: false, waits: true, text: deps.emailCards.ask({ bot: currentSender, threadId, call: outboundCalls[0]!, review: sized, files, ownMailbox, inReplyToId }) };
      }
      if (holdForScriptEnd) {
        const [title, text] = ask.kind === "message" ? [`${ask.message.post ? "Post" : "Send a message"} with ${app ?? outboundTool}`, messageText(ask.message)] : [`Use ${[app, calls[0]!.label].filter(Boolean).join(": ")}`, outboundCard(outboundCalls, Infinity).summary];
        holdForScriptEnd({ kind: "send", title, text, call: outboundCalls[0]!, files: attachments });
        return QUEUED_SEND;
      }
      const outboundRequest = { tool: outboundTool, app, calls };
      const card: CardInput = ask.kind === "message"
        ? { title: ask.message.post ? POST_TITLE : MESSAGE_TITLE, subtitle: messageText(ask.message), options: ask.message.post ? POST_OPTIONS : MESSAGE_OPTIONS, messageReview: ask.message, outboundRequest }
        : { title: SEND_TITLE, subtitle: summary, options: ["Allow", "Deny"], outboundRequest };
      const asked = await askOnCard(currentSender, threadId, outboundTool, summary, active, { ...card, send: { key: sent } });
      if (!asked.ok) return refuseOutbound(asked.text);
      const notSent = (text: string) => {
        patchCard(threadId, asked.messageId, { sendResult: { state: "failed" } });
        return refuseOutbound(text);
      };
      if (ask.kind === "message" && asked.edits) {
        const call = outboundCalls[0]!, edited = ask.message.fixed ? null : editedMessageArguments(call, asked.edits);
        if (!edited) return notSent("Tako did not send this: its text is formatted for the app, and the person changed it on the card. Write it again with their changes, then send it.");
        Object.assign(call.arguments as Record<string, unknown>, edited);
        const shown = editedMessageReview(ask.message, asked.edits);
        patchCard(threadId, asked.messageId, { messageReview: shown, subtitle: messageText(shown) });
      }
      if (!active()) return notSent(TURN_ENDED);
      patchCard(threadId, asked.messageId, { sendResult: { state: "sending" } });
      return { ok: true, approved: true, approvedCardId: asked.messageId };
    },
    showSendResult(threadId, cardId, result) {
      if (cardId) patchCard(threadId, cardId, { sendResult: result });
    },
    reserve({ bot: fresh, threadId, tool: outboundTool, calls: outboundCalls, opaque, fullAccess, approved: outboundApproved }) {
      const refuseDispatch: (text: string) => never = (text) => {
        throw new Error(text);
      };
      const allowance = outboundDailyCap(fresh, fullAccess, opaque, sendingOf(outboundCalls));
      if (allowance && !outboundApproved) {
        let reserved: number | null;
        try { reserved = outboundCounts.reserve(fresh.id, outboundCalls.length, allowance.cap); }
        catch { refuseDispatch("The daily allowance could not be saved. Nothing was sent."); }
        if (reserved === null) refuseDispatch("This bot has reached its daily outbound limit. Nothing was sent.");
        appendDecision(DATA_DIR, { threadId, botId: fresh.id, botName: fresh.name,
          tool: outboundTool, decision: "auto-approved", source: "outbound", rule: `${allowance.fullAccess ? "full-access" : "daily-allowance"}:${reserved}/${allowance.cap}` });
      } else if (!outboundApproved) {
        refuseDispatch("The outbound policy changed. Ask for approval again before sending.");
      }
    },
    async confirmPurchase({ bot, threadId, summary, active }) {
      const text = purchaseText(summary);
      const asked = await askOnCard(bot, threadId, CONFIRM_PURCHASE_TOOL, text, active, {
        title: PURCHASE_TITLE, subtitle: text, options: PURCHASE_OPTIONS, purchase: summary, outboundRequest: { tool: CONFIRM_PURCHASE_TOOL, app: null, purchase: true },
      });
      if (!asked.ok) return { ok: false, text: asked.text };
      purchasePasses.set(threadId, Date.now() + PURCHASE_PASS_MS);
      return { ok: true, approved: true };
    },
  };
}

export type OwnEmailAnswer = { ok: true } | { ok: false; text: string; waits?: true };

export async function holdOwnEmail(hold: OutboundHold, input: { bot: OutboundHoldBot | null | undefined; threadId: string; call: ConnectorCall; mail: EmailCardDetails; fullAccess: boolean; active: () => boolean; holdForScriptEnd?: (call: HeldCall) => void }): Promise<OwnEmailAnswer> {
  const { bot, active, mail, holdForScriptEnd, ...rest } = input;
  if (!bot) return { ok: false, text: "This bot no longer exists." };
  const send = { bot, threadId: rest.threadId, tool: rest.call.slug, calls: [rest.call], opaque: false, fullAccess: rest.fullAccess };
  const answer = await hold.hold({ ...send, emailDetails: async () => mail, active, holdForScriptEnd });
  if (!answer.ok) return answer;
  try {
    hold.reserve({ ...send, approved: answer.approved });
  } catch (error) {
    return { ok: false, text: error instanceof Error ? error.message : String(error) };
  }
  return { ok: true };
}
