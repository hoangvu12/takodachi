import { useSyncExternalStore } from "react";
import { Check, Clock, CreditCard, MapPin, Store, TriangleAlert, X } from "../icons";
import { t } from "@/lib/i18n";
import type { OptionCardData } from "@/state/store";
import type { EmailEdits, EmailReview } from "../../../../packages/shared/email-review";
import type { MessageEdits, MessageReview } from "../../../../packages/shared/message-review";
import type { PurchaseSummary } from "../../../../packages/shared/purchase";
import type { ScriptListItem } from "../../../../packages/shared/script-list";
import { AskDetail } from "./AskCard";

const ADDRESS = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/u;

export interface EmailDraft { to: string; cc: string; bcc: string; subject: string; body: string }

export const draftKey = (requestId: string, card: OptionCardData | undefined): string => (card?.revision ? `${requestId}:${card.revision}` : requestId);

const drafts = new Map<string, EmailDraft>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function useEmailDraft(requestId: string): [EmailDraft | null, (next: EmailDraft | null) => void] {
  const read = () => drafts.get(requestId) ?? null;
  const draft = useSyncExternalStore(subscribe, read, read);
  const set = (next: EmailDraft | null) => {
    if (next) drafts.set(requestId, next);
    else drafts.delete(requestId);
    for (const listener of listeners) listener();
  };
  return [draft, set];
}

const listOf = (addresses: readonly string[] | undefined) => (addresses ?? []).join(", ");

export const draftOf = (email: EmailReview): EmailDraft => ({ to: listOf(email.to), cc: listOf(email.cc), bcc: listOf(email.bcc), subject: email.subject, body: email.body });

export function draftEdits(email: EmailReview, draft: EmailDraft): EmailEdits | null {
  const [to, cc, bcc] = [draft.to, draft.cc, draft.bcc].map((line) => line.split(/[,;]/u).map((part) => part.trim()).filter(Boolean)) as [string[], string[], string[]];
  const noTo = email.reply || (!to.length && !email.to.length);
  if (!draft.body.trim() || (!noTo && !to.length) || ![...(noTo ? [] : to), ...cc, ...bcc].every((address) => ADDRESS.test(address))) return null;
  if (!email.reply && !to.length && !cc.length && !bcc.length) return null;
  return {
    ...(noTo ? {} : { to }),
    ...(email.cc?.length ? { cc } : {}),
    ...(email.bcc?.length ? { bcc } : {}),
    ...(email.reply ? {} : { subject: draft.subject }),
    body: draft.body,
  };
}

export const messageDraftOf = (message: MessageReview): EmailDraft => ({ to: message.to, cc: "", bcc: "", subject: "", body: message.text });

export const messageDraftEdits = (draft: EmailDraft): MessageEdits | null => draft.body.trim() ? { text: draft.body } : null;

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 gap-3 text-[13px] leading-5">
      <span className="w-16 shrink-0 text-ink-tertiary">{label}</span>
      <span dir="auto" className="min-w-0 flex-1 break-words text-ink">{children}</span>
    </div>
  );
}

export function EmailProblemLine({ problem }: { problem: NonNullable<OptionCardData["emailProblem"]> }) {
  return (
    <p role="alert" className="flex items-start gap-1.5 text-[13px] leading-[18px] text-warning">
      <TriangleAlert size={13} aria-hidden="true" className="mt-0.5 shrink-0" />
      <span className="min-w-0 break-words">{problem.kind === "failed" ? t("emailReview.refused", { reason: problem.reason }) : t(problem.kind === "gone" ? "emailReview.fileGone" : "emailReview.changed", { what: problem.what })}</span>
    </p>
  );
}

export function PurchaseSummaryView({ purchase }: { purchase: PurchaseSummary }) {
  return (
    <div data-purchase-summary="" className="space-y-2.5 rounded-[14px] bg-(--card-code-fill) px-3.5 py-3">
      <p dir="auto" className="flex items-center gap-1.5 text-[13px] text-ink-secondary">
        <Store size={13} aria-hidden="true" className="shrink-0" />
        <span className="min-w-0 truncate">{purchase.merchant}</span>
      </p>
      <ul data-purchase-items="" tabIndex={0} aria-label={t("purchase.recordTitle", { merchant: purchase.merchant })} className="max-h-40 space-y-1 overflow-y-auto overscroll-contain">
        {purchase.items.map((item, index) => (
          <li key={index} className="flex min-w-0 items-baseline gap-2 text-[14px] leading-5 text-ink">
            <span className="shrink-0 tabular-nums text-ink-secondary">{item.quantity} ×</span>
            <span dir="auto" className="min-w-0 flex-1 break-words">{item.name}</span>
            {item.price && <span className="shrink-0 tabular-nums">{item.price}</span>}
          </li>
        ))}
      </ul>
      <div className="space-y-1">
        {purchase.shipping && <Row label={t("purchase.shipping")}>{purchase.shipping}</Row>}
        <div className="flex items-baseline justify-between gap-3 text-[15px] font-semibold leading-[22px] text-ink">
          <span>{t("purchase.total")}</span>
          <span className="tabular-nums">{purchase.total}</span>
        </div>
      </div>
      {(purchase.paymentMethod || purchase.address || purchase.delivery) && (
        <div className="space-y-1">
          {purchase.paymentMethod && <p dir="auto" className="flex items-center gap-1.5 text-[13px] text-ink-secondary"><CreditCard size={13} aria-hidden="true" className="shrink-0" />{purchase.paymentMethod}</p>}
          {purchase.address && <p dir="auto" className="flex items-start gap-1.5 text-[13px] text-ink-secondary"><MapPin size={13} aria-hidden="true" className="mt-0.5 shrink-0" /><span className="min-w-0 break-words">{purchase.address}</span></p>}
          {purchase.delivery && <Row label={t("purchase.arrives")}>{purchase.delivery}</Row>}
        </div>
      )}
    </div>
  );
}

type Outcome = { mark: "done" | "not-done" | "waiting" | "warning"; line: string };

const appOf = ({ email, messageReview, outboundRequest }: OptionCardData): string => email?.app ?? messageReview?.app ?? outboundRequest?.app ?? "";

export function sendOutcome({ sendResult, ...card }: OptionCardData): Outcome {
  switch (sendResult?.state) {
    case undefined: return { mark: "done", line: t("emailReview.approved") };
    case "sending": return { mark: "waiting", line: t("emailReview.sending") };
    case "failed": return { mark: "not-done", line: t("emailReview.failed") };
    case "unknown": return { mark: "warning", line: t("emailReview.unknown", { app: appOf(card) }) };
    case "sent": return sendResult.refused?.length
      ? { mark: "warning", line: t("emailReview.sentExcept", { addresses: sendResult.refused.join(", ") }) }
      : { mark: "done", line: t("emailReview.sent") };
  }
}

function reviewOutcome(card: OptionCardData): Outcome {
  const allowed = card.answered === "allow" && !card.expired;
  if (card.purchase) {
    if (card.purchase.recorded) return { mark: "done", line: t("purchase.recorded") };
    return { mark: allowed ? "done" : "not-done", line: t(allowed ? "purchase.confirmed" : card.answered === "unavailable" || card.expired ? "purchase.expired" : "purchase.cancelled") };
  }
  if (allowed) return sendOutcome(card);
  if (card.waits && card.answered === "unavailable") return { mark: "not-done", line: t("emailReview.gone") };
  return { mark: "not-done", line: t(card.answered === "unavailable" || card.expired ? "emailReview.expired" : "emailReview.notSent") };
}

const OUTCOME_MARK = {
  done: <Check size={14} className="shrink-0 text-success" aria-hidden="true" />,
  "not-done": <X size={14} className="shrink-0" aria-hidden="true" />,
  waiting: <Clock size={14} className="shrink-0" aria-hidden="true" />,
  warning: <TriangleAlert size={14} className="shrink-0 text-warning" aria-hidden="true" />,
};

export function ReviewRecord({ card }: { card: OptionCardData }) {
  const outcome = reviewOutcome(card);
  return (
    <div data-review-record={card.purchase ? "purchase" : "email"} className="w-full max-w-[460px] space-y-2 rounded-[20px] bg-panel p-3">
      <p className="px-1 text-[14px] font-semibold leading-5 text-ink">{card.purchase ? t("purchase.recordTitle", { merchant: card.purchase.merchant }) : t("emailReview.recordTitle", { app: appOf(card) })}</p>
      {card.purchase ? <PurchaseSummaryView purchase={card.purchase} /> : <AskDetail text={card.subtitle} />}
      <p className="flex items-center gap-1.5 px-1 text-[13px] text-ink-secondary">
        {OUTCOME_MARK[outcome.mark]}
        <span className="min-w-0 break-words">{outcome.line}</span>
      </p>
    </div>
  );
}

const ITEM_MARK = { done: "done", failed: "not-done", unknown: "warning", running: "waiting" } as const;

function listOutcome(items: readonly ScriptListItem[], card: OptionCardData): Outcome {
  if (card.answered !== "allow") return { mark: "not-done", line: t(card.answered === "deny" ? "scriptList.denied" : "scriptList.gone") };
  const done = items.filter(({ state }) => state === "done").length, settled = items.every(({ state }) => state && state !== "running");
  const line = t(settled ? "scriptList.done" : "scriptList.running", { done, count: items.length });
  return { mark: !settled ? "waiting" : done === items.length ? "done" : "warning", line };
}

export function ScriptListRecord({ card }: { card: OptionCardData }) {
  const { items } = card.scriptList!;
  const outcome = listOutcome(items, card);
  return (
    <div data-review-record="script-list" className="w-full max-w-[460px] space-y-2 rounded-[20px] bg-panel p-3">
      <p aria-live="polite" className="flex items-center gap-1.5 px-1 text-[14px] font-semibold leading-5 text-ink">
        {OUTCOME_MARK[outcome.mark]}
        <span className="min-w-0 break-words">{outcome.line}</span>
      </p>
      <ul className="max-h-60 space-y-2 overflow-auto px-1 text-[13px] leading-[18px]">
        {items.map((item, index) => (
          <li key={index} className="flex items-start gap-1.5">
            {item.state && <span className="mt-0.5 shrink-0">{OUTCOME_MARK[ITEM_MARK[item.state]]}</span>}
            <span className="min-w-0 break-words text-ink-secondary">
              <span className="block text-ink">{item.title}</span>
              <span className="block whitespace-pre-wrap">{item.text}</span>
              {item.error && <span className="block">{item.error}</span>}
              {item.state === "unknown" && <span className="block">{t("scriptList.unknown")}</span>}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export const showsReviewRecord = (card: OptionCardData | undefined): boolean =>
  Boolean(card && (card.purchase || card.email || card.messageReview || card.waits) && (card.answered || card.expired || card.dismissed));
