import { randomUUID } from "node:crypto";

import { sendKey } from "../../../packages/shared/declined-sends.ts";
import { editedEmailArguments, editedEmailReview, emailText, normalizeEmailEdits, reachesSomeone, type EmailProblem, type EmailReview } from "../../../packages/shared/email-review.ts";
import type { ConnectorCall } from "../../../packages/shared/outbound.ts";
import type { OptionCardData } from "../../../packages/shared/wire.ts";
import { HELD_NOTE } from "../auto-approve.ts";
import { appendDecision } from "../decision-log.ts";
import type { OutboundCounts } from "../outbound-counts.ts";
import { outboundCard } from "../outbound-requests.ts";
import { serverLine } from "../server-lines.ts";
import type { BotRecord } from "../store.ts";
import { WaitingCards, type WaitingCard, type WaitingCardsDeps } from "../waiting-cards.ts";
import { fileNow, readUnchanged, type Attachment, type MailFile } from "./attachments.ts";

export type MailOutcome =
  | { outcome: "sent"; messageId?: string; refused?: string[] }
  | { outcome: "failed"; reason: string; nextTap?: Pick<CardEmail, "call" | "review"> }
  | { outcome: "unknown"; reason: string }
  | { outcome: "changed"; what: string; review?: EmailReview };

export interface CardEmail extends WaitingCard {
  call: ConnectorCall;
  review: EmailReview | null;
  files: Attachment[];
  ownMailbox?: string;
  inReplyToId?: string;
  revision: number;
  edited: boolean;
  state: "waiting" | "sending" | "settled";
}

export interface EmailCardsDeps extends WaitingCardsDeps {
  outboundCounts: Pick<OutboundCounts, "record">;
  send(email: CardEmail, files: MailFile[]): Promise<MailOutcome>;
}

type Answer = { status: number; body: Record<string, unknown> };

const MAX_WAITING = 50;
const EMAIL_WAITS = "Tako has not sent this yet: the email is on a card in this chat, waiting for the person to read it and tap Send. That can take hours. Do not send it again and do not say it was sent. Go on with other work, or end your turn: you hear in this chat, once, what the person did with it.";
const ALREADY_WAITS = "Tako has not sent this yet: this exact email is already on a card in this chat, waiting for the person. Do not send it again; you hear in this chat, once, what the person did with it.";
const TOO_MANY_WAIT = `Tako did not make a card for this email: ${MAX_WAITING} of your emails already wait for the person. Tell them, and make this one again once they have answered some.`;
export const EMAIL_NEWS_TURN = "News about an email you prepared.";

const addressed = ({ review }: CardEmail) => {
  const everyone = [...review?.to ?? [], ...review?.cc ?? [], ...review?.bcc ?? []];
  return `${everyone.length ? ` to ${everyone.join(", ")}` : ""}${review?.subject ? ` ("${review.subject}")` : ""}`;
};

function sentNews(email: CardEmail, refused: string[] | undefined): string {
  return [
    `The person sent your email${addressed(email)}${email.edited ? ", with changes of their own." : ", as you wrote it."}`,
    refused?.length ? `It did not reach ${refused.join(", ")}: the mail server refused ${refused.length === 1 ? "that address" : "those addresses"}.` : "",
    "Do not send it again. Go on with anything that waited for it; if nothing did, send nothing.",
    email.edited && email.review ? `This is what went out:\n\n${emailText(email.review)}` : "",
  ].filter(Boolean).join(" ");
}

export function createEmailCards(deps: EmailCardsDeps) {
  const { store } = deps;
  const emails = new WaitingCards<CardEmail>(deps, { file: "email-cards.json", newsTurn: EMAIL_NEWS_TURN, newsHeading: "Tako email update" });

  const shown = ({ review, revision }: CardEmail): Partial<OptionCardData> => ({ revision, ...(review ? { email: review, subtitle: emailText(review) } : {}) });

  function settle(email: CardEmail, card: Partial<OptionCardData>, news: NonNullable<CardEmail["news"]>): void {
    emails.settle({ ...email, state: "settled", news }, card);
  }

  function reopen(email: CardEmail, problem: EmailProblem, files = email.files): void {
    if (!emails.get(email.requestId)) return;
    const review = email.review && files.length ? { ...email.review, files: files.map(({ filename, size }, index) => ({ name: email.review?.files?.[index]?.name ?? filename, size })) } : email.review;
    const next: CardEmail = { ...email, review, files, revision: email.revision + 1, state: "waiting" };
    emails.save(next);
    emails.patchCard(next, { ...shown(next), answered: undefined, sendResult: undefined, emailProblem: problem });
  }

  async function deliver(email: CardEmail): Promise<void> {
    const read = readUnchanged(email.files);
    if ("problem" in read) return reopen(email, read.problem, email.files.map((file) => fileNow(file.path) ?? file));
    const result = await deps.send(email, read.files).catch((): MailOutcome => ({ outcome: "unknown", reason: "" }));
    switch (result.outcome) {
      case "failed": return reopen({ ...email, ...result.nextTap }, { kind: "failed", reason: result.reason });
      case "changed": return reopen({ ...email, ...(result.review ? { review: result.review, edited: true } : {}) }, { kind: "changed", what: result.what });
      case "sent": return went(email, { state: "sent", ...(result.refused?.length ? { refused: result.refused } : {}) }, sentNews(email, result.refused));
      case "unknown": return went(email, { state: "unknown" }, unsureNews(email));
    }
  }

  const unsureNews = (email: CardEmail) => `The person sent your email${addressed(email)}, but nothing confirmed that it went out. It may have. Do not send it again; ask the person to look in their Sent folder.`;

  function went(email: CardEmail, sendResult: NonNullable<OptionCardData["sendResult"]>, text: string): void {
    try { deps.outboundCounts.record(email.botId); } catch (error) { console.warn("Email: the day's count could not be saved:", error); }
    settle(email, { sendResult }, { text, wakes: true });
  }

  return {
    waitingOf: (botId: string): string[] => emails.all().filter((email) => email.botId === botId && email.state === "waiting")
      .map(({ review, call }) => review?.subject || review?.to.join(", ") || (outboundCard([call]).app ?? call.slug)),

    ask(input: { bot: Pick<BotRecord, "id" | "name">; threadId: string; call: ConnectorCall; review: EmailReview | null; files: Attachment[]; ownMailbox?: string; inReplyToId?: string }): string {
      const { bot, threadId, call, review, files, ownMailbox, inReplyToId } = input;
      const key = sendKey([call]);
      const waiting = emails.all().filter((email) => email.botId === bot.id && email.state !== "settled");
      if (waiting.some((email) => email.threadId === threadId && store.messagesFor(threadId).find((message) => message.id === email.messageId)?.card?.send?.key === key)) return ALREADY_WAITS;
      if (waiting.length >= MAX_WAITING) return TOO_MANY_WAIT;
      const requestId = randomUUID();
      const { app, calls, summary } = outboundCard([call], Infinity);
      const subtitle = review ? emailText(review) : summary;
      emails.show(threadId, {
        title: serverLine(undefined, "server.emailReview.title"), subtitle, options: ["Send email", "Don't send"], ...(review ? { email: review } : {}),
        waits: true, revision: 1, requestId, tool: call.slug, outboundRequest: { tool: call.slug, app, calls }, send: { key },
        held: HELD_NOTE["approval.held.outbound"], heldCode: "approval.held.outbound",
      }, (messageId) => ({ requestId, botId: bot.id, threadId, messageId, call: structuredClone(call), review, files, ...(ownMailbox ? { ownMailbox } : {}), ...(inReplyToId ? { inReplyToId } : {}), revision: 1, edited: false, state: "waiting" }));
      appendDecision(deps.dataDir, { threadId, requestId, botId: bot.id, botName: bot.name, tool: call.slug, summary: subtitle, decision: "card-shown", source: "outbound" });
      return EMAIL_WAITS;
    },

    answer(input: { threadId: string; requestId: string; behavior: "allow" | "deny" | "answer"; edits?: unknown; revision?: unknown }): Answer | null {
      const card = store.messagesFor(input.threadId).find((message) => message.card?.requestId === input.requestId)?.card;
      if (!card?.waits) return null;
      const email = emails.get(input.requestId);
      if (!email || email.state !== "waiting") {
        return emails.alreadySettled(input.threadId, input.requestId);
      }
      const decided = (decision: "user-approved" | "user-denied") => appendDecision(deps.dataDir, { threadId: email.threadId, requestId: email.requestId, botId: email.botId, botName: store.bot(email.botId)?.name, tool: email.call.slug, summary: card.subtitle, decision, source: "user" });
      if (input.behavior === "deny") {
        settle(email, { answered: "deny", emailProblem: undefined, ...(card.send ? { send: { ...card.send, declined: true } } : {}) },
          { text: `The person decided not to send your email${addressed(email)}. Do not send it again, reword it or reach them another way, unless they ask for it.`, wakes: false });
        decided("user-denied");
        return { status: 200, body: { ok: true, outcome: "rejected" } };
      }
      if (input.revision !== email.revision) return { status: 409, body: { error: "This email changed since you opened it. Read it again before you send it." } };
      let next = email;
      if (input.edits !== undefined) {
        const edits = normalizeEmailEdits(input.edits);
        const args = edits && editedEmailArguments(email.call, edits);
        const review = edits && email.review && editedEmailReview(email.review, edits);
        if (!args || !review || !reachesSomeone(review)) return { status: 400, body: { error: "Check the addresses and the text of this email." } };
        next = { ...email, call: { ...email.call, arguments: args }, review, revision: email.revision + 1, edited: true };
      }
      if (input.behavior === "answer") {
        emails.save(next);
        emails.patchCard(next, { ...shown(next), emailProblem: undefined });
        return { status: 200, body: { ok: true, outcome: "saved" } };
      }
      next = { ...next, state: "sending" };
      emails.save(next);
      emails.patchCard(next, { ...shown(next), answered: "allow", sendResult: { state: "sending" }, emailProblem: undefined });
      decided("user-approved");
      void deliver(next).catch((error) => console.error("Email: what became of a send could not be saved:", error));
      return { status: 200, body: { ok: true, outcome: "allowed-once" } };
    },

    takeNews: (threadId: string): string => emails.takeNews(threadId),
    onTurnEnd: (threadId: string, ok: boolean): void => emails.onTurnEnd(threadId, ok),

    start(): void {
      for (const email of emails.all().filter(({ state }) => state === "sending")) went(email, { state: "unknown" }, unsureNews(email));
      emails.startNewsTurns();
    },
  };
}

export type EmailCards = ReturnType<typeof createEmailCards>;
