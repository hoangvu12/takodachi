import { Fragment, memo, useState, type ReactNode } from "react";
import { lowerFirst, upperFirst } from "../lib/lower-first";
import { ChevronDown, Send, ShieldCheck, TriangleAlert } from "../icons";
import { useStore, type Bot, type Message } from "@/state/store";
import { cn } from "@/lib/cn";
import { t, tFromServer } from "@/lib/i18n";
import { useAnswerFailed } from "@/lib/use-answer-failed";
import type { LocaleKey } from "@/locales";
import { SkillRequestPreview } from "@/components/SkillRequestPreview";
import { RevealedText } from "@/components/RevealedText";
import { allowLabel, AppActionLogo, titledCard, toolLabel } from "./ApprovalCard";
import { appActionLine } from "@/lib/app-action";
import { AskDetail, CARD_BUTTON_MD, CardTitlebar, cardPrimary, cardSecondary, cardTertiary, type Asker } from "./AskCard";
import { AllowAllMenu, type AllowAll } from "./AllowAllMenu";
import { BotAvatar } from "./Avatar";
import { outboundSummary } from "@/lib/approval-summary";
import { reviewedSkillSha256 } from "../../../../packages/shared/skill-request";
import { useOwnerOrAdmin } from "@/lib/use-owner-or-admin";
import { EmailApprovalMenu } from "./EmailApprovalMenu";
import { yourComputerAsk } from "@/lib/your-computer";
import { settingsTitle, settingWords } from "@/lib/settings-change";
import { SettingRows, SettingsTitle } from "./SettingsChangeCard";
import { askFirstLine } from "@/lib/ask-first";
import { scriptListLine, waitsAsEmail } from "@/lib/script-list";
import { RUN_COMMAND_TOOL } from "../../../../packages/shared/ask-first";
import { EmailProblemLine, PurchaseSummaryView } from "./ReviewCards";
import { isDraftCard } from "./DraftCard";

interface ApprovalLabels {
  [tool: string]: LocaleKey;
}

export interface Pending {
  message: Message;
  requestId: string;
  tool: string;
  allowKey?: string;
  allowSession?: boolean;
  allowTask?: boolean;
  commandAllowlist?: { command: string; cwd: string; providerInstanceId: string };
  detail: string;
  held?: string;
  heldCode?: string;
}

/** Security: the persisted payload is the marker; provider-authored tool names can collide with ours. */
export function isRoutineApproval(pending: Pending): boolean {
  return Boolean(pending.message.card?.routineRequest);
}

export function isSkillApproval(pending: Pending): boolean {
  return Boolean(pending.message.card?.skillRequest);
}

export function isProfileApproval(pending: Pending): boolean {
  return Boolean(pending.message.card?.profileRequest);
}

const isOpen = (m: Message): boolean => Boolean(m.kind === "options" && m.card?.requestId && m.card.tool && !m.card.answered && !m.card.dismissed && !m.card.expired);

export function pendingApprovals(messages: Message[]): Pending[] {
  return messages.flatMap((message) => (message.card?.waits ? [] : openApproval(message) ?? []));
}

export const inTheChat = ({ card }: Message): boolean => Boolean(card?.waits || card?.computer || isDraftCard(card));

export function approvalsByPlace(messages: Message[]): { docked: Pending[]; inChat: Pending | undefined; draft: Pending | undefined } {
  const asks = pendingApprovals(messages);
  return {
    docked: asks.filter(({ message }) => !inTheChat(message)),
    inChat: asks.find(({ message }) => message.card?.computer),
    draft: asks.find(({ message }) => isDraftCard(message.card)),
  };
}

export function openApproval(m: Message): Pending | undefined {
  return isOpen(m) ? {
      message: m,
      requestId: m.card!.requestId!,
      tool: m.card!.tool!,
      allowKey: m.card!.allowKey,
      allowSession: m.card!.allowSession,
      allowTask: m.card!.allowTask,
      commandAllowlist: m.card!.commandAllowlist,
      detail: m.card!.subtitle,
      held: m.card!.held,
      heldCode: m.card!.heldCode,
    } : undefined;
}

export function spokenApprovalPrompt(pending: Pending, requester: string): string {
  const ask = yourComputerAsk(pending.message.card, requester);
  const card = pending.message.card;
  if (ask) return `${ask.line}. ${ask.detail}`;
  if (card && titledCard(card)) return `${requester}: ${card.title} review the details and choose ${card.options[0]} or ${card.options[1] ?? "cancel"}.`;
  const appLine = card && !outboundSummary(card) ? appActionLine(card) : undefined;
  if (appLine) return t("approval.voice.app", { requester, action: lowerFirst(appLine) });
  const isSkillRequest = isSkillApproval(pending);
  const isProfileRequest = isProfileApproval(pending);
  if (isSkillRequest) {
    const updating = pending.message.card?.skillRequest?.action === "update";
    const title = pending.message.card?.title.trim() || t(
      updating ? "approval.voice.defaultUpdateSkill" : "approval.voice.defaultEnableSkill",
    );
    return t("approval.voice.skill", {
      requester,
      title: `${title}${/[.!?]$/.test(title) ? "" : "."}`,
      action: t(updating ? "approval.voice.actionUpdate" : "approval.voice.actionEnable"),
    });
  }
  if (isProfileRequest) {
    const title = pending.message.card?.title.trim() || t("approval.voice.defaultUpdateProfile");
    return t("approval.voice.profile", { requester, title });
  }
  return t("approval.voice.command", { requester, tool: lowerFirst(toolLabel(pending.tool)), detail: pending.detail });
}

function label(pending: Pending): string {
  const card = pending.message.card;
  if (card && titledCard(card)) return card.title;
  if (isSkillApproval(pending)) {
    return pending.message.card?.skillRequest?.action === "update"
      ? t("approval.label.updateSkill")
      : t("approval.label.enableSkill");
  }
  if (isProfileApproval(pending)) {
    return t("approval.label.confirmProfileChange");
  }
  const nice: ApprovalLabels = {
    Bash: "approval.label.commandRequested",
    shell: "approval.label.commandRequested",
    Read: "approval.label.fileReadRequested",
    Write: "approval.label.fileChangeRequested",
    Edit: "approval.label.fileChangeRequested",
    edit: "approval.label.fileChangeRequested",
  };
  const key = nice[pending.tool];
  return key ? t(key) : t("approval.label.requested");
}

const COMMAND_TOOLS = new Set(["Bash", "shell", RUN_COMMAND_TOOL]);

export function questionUnderName(line: string, name: string | undefined): string {
  return name && line.startsWith(`${name} `) ? upperFirst(line.slice(name.length + 1)) : line;
}

function readsAsCode(tool: string, text: string): boolean {
  return COMMAND_TOOLS.has(tool) || /^\s*[[{]/.test(text);
}

function isDurable(pending: Pending): boolean {
  const card = pending.message.card;
  return isSkillApproval(pending) || isProfileApproval(pending) ||
    titledCard(card) || Boolean(card?.modelRequest);
}

function approvalWords(pending: Pending, botName?: string): { line: string; summary?: string; inline?: string; detail: string } {
  const card = pending.message.card;
  const outbound = card ? outboundSummary(card) : undefined;
  const ask = yourComputerAsk(card, botName ?? t("approval.someone"));
  const detail = (pending.commandAllowlist?.command ?? pending.detail).trim();
  if (card?.purchase) return { line: t("purchase.title"), detail: "" };
  if (card?.outboundRequest?.purchase) return { line: t("purchase.title"), ...(outbound?.summary ? { summary: outbound.summary } : {}), inline: detail, detail: "" };
  if (card?.scriptList) return { line: scriptListLine(card.scriptList, botName ?? t("approval.someone")), inline: detail, detail: "" };
  if (card?.waits) return { line: t("emailReview.title"), ...(outbound?.summary ? { summary: outbound.summary } : {}), inline: detail, detail: "" };
  if (outbound) return { line: outbound.headline, ...(outbound.summary ? { summary: outbound.summary } : {}), detail };
  if (ask) return { line: ask.line, summary: ask.detail, detail: "" };
  if (card?.settingsChange) return { line: settingsTitle(card.settingsChange, settingWords([])), detail: "" };
  const askLine = askFirstLine(card, botName ?? t("approval.someone"));
  if (askLine) return { line: askLine, inline: detail, detail };
  const appLine = appActionLine(card);
  if (appLine) return { line: appLine, detail };
  if (card?.mcpRequest) return { line: card.title, inline: detail, detail };
  if (isDurable(pending)) return { line: label(pending), detail };
  const action = COMMAND_TOOLS.has(pending.tool) ? t("approval.tool.runCommand") : toolLabel(pending.tool);
  return { line: botName ? t("approval.card.namedWantsTo", { name: botName, action: lowerFirst(action) }) : label(pending), inline: detail, detail };
}

export const PendingApprovalPanel = memo(function PendingApprovalPanel({
  pending,
  pager,
  botName,
  asker,
  askerNamedAbove = false,
  actions,
  more,
  bot,
}: {
  pending: Pending;
  bot?: Bot;
  pager?: ReactNode;
  botName?: string;
  asker?: Asker;
  askerNamedAbove?: boolean;
  actions?: ReactNode;
  more?: ReactNode;
}) {
  const [openFor, setOpenFor] = useState<string>();
  const open = openFor === pending.requestId;
  const outbound = pending.message.card ? outboundSummary(pending.message.card) : undefined;
  const purchase = pending.message.card?.purchase;
  const settings = pending.message.card?.settingsChange;
  const waits = waitsAsEmail(pending.message.card), problem = pending.message.card?.emailProblem;
  const buys = Boolean(purchase || waits || pending.message.card?.outboundRequest?.purchase);
  const heldNote = buys ? undefined : outbound?.opaque && pending.heldCode === "approval.held.outbound"
    ? t("approval.outbound.directNote")
    : tFromServer(pending.heldCode, pending.held);
  const { line: asked, summary, inline, detail } = approvalWords(pending, botName ?? asker?.name);
  const line = questionUnderName(asked, botName ?? asker?.name);
  const detailsId = `approval-details-${pending.requestId}`;
  const hidden = detail && detail !== inline ? detail : "";
  const skill = pending.message.card?.skillRequest;
  const icon = asker
    ? <BotAvatar bot={asker} state="happy" size={14} animated={false} motion="none" motionKey={0} label="" />
    : <ShieldCheck size={12} aria-hidden="true" />;
  const source = asker?.name ?? botName ?? t("approval.someone");
  const hasMore = Boolean(hidden || skill || more || (waits && bot));
  const titled = !askerNamedAbove || hasMore;
  return (
    <div
      role="region"
      aria-label={
        isSkillApproval(pending)
          ? t("approval.aria.pendingSkill")
          : isRoutineApproval(pending)
            ? t("approval.aria.pendingRoutine")
            : isProfileApproval(pending)
              ? t("approval.aria.pendingProfile")
              : t("approval.aria.pending")
      }
      data-ask-card="approval"
    >
      {titled && <CardTitlebar icon={askerNamedAbove ? null : icon} label={askerNamedAbove ? "" : source} trailing={hasMore ? <>
        {waits && bot && <EmailApprovalMenu bot={bot} />}
        {(hidden || skill || more) && (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={detailsId}
            aria-label={open ? t("approval.applied.hideDetails") : t("approval.applied.details")}
            title={open ? t("approval.applied.hideDetails") : t("approval.applied.details")}
            onClick={() => setOpenFor(open ? undefined : pending.requestId)}
            className="-me-1 flex size-6 shrink-0 items-center justify-center rounded-full text-ink-tertiary hover:bg-ink/[0.07] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus pointer-coarse:size-9"
          >
            <ChevronDown size={16} aria-hidden="true" className={cn(open && "rotate-180")} />
          </button>
        )}
      </> : undefined} />}
      <div key={pending.requestId} data-approval-body="" className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <div className={cn("px-4 py-1", !titled && "pt-3.5")} aria-live="polite">
        {settings ? <SettingsTitle change={settings} /> : pending.message.card?.appAction && !outbound ? (
          <p dir="auto" className="flex items-start gap-2 break-words text-[15px] font-semibold leading-[22px] text-ink">
            <span className="mt-px flex shrink-0"><AppActionLogo card={pending.message.card} /></span>
            <span className="min-w-0">{line}</span>
          </p>
        ) : <p dir="auto" className="break-words text-[15px] font-semibold leading-[22px] text-ink">{line}</p>}
        {summary && <p dir="auto" className="break-words text-[14px] leading-5 text-ink-secondary">{summary}</p>}
      </div>
      {settings && <div className="px-4 pb-1.5 pt-2"><SettingRows change={settings} /></div>}
      {purchase && <div className="px-4 pt-2"><PurchaseSummaryView purchase={purchase} /></div>}
      {problem && <div className="px-4 pt-3"><EmailProblemLine problem={problem} /></div>}
      {(inline || heldNote || open) && (
        <div className="space-y-2 p-4">
          {inline && <AskDetail text={inline} mono={readsAsCode(pending.tool, inline)} label={t("approval.aria.reviewDetails")} />}
          {heldNote && (outbound && !outbound.opaque ? (
            <p className="flex items-center gap-1.5 text-[13px] leading-[18px] text-warning">
              <Send size={13} aria-hidden="true" className="shrink-0" />
              <span title={heldNote}>{t("approval.compact.maySend")}</span>
            </p>
          ) : (
            <p className="flex items-start gap-1.5 text-[13px] leading-[18px] text-warning">
              <TriangleAlert size={13} aria-hidden="true" className="mt-0.5 shrink-0" />
              <span>{heldNote}</span>
            </p>
          ))}
          <div id={detailsId} hidden={!open} className="space-y-2">
            {hidden && (
              <pre tabIndex={0} aria-label={t("approval.aria.reviewDetails")}
                className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-[12px] border border-transparent bg-(--card-code-fill) px-3 py-2 font-mono text-[13px] leading-[18px] text-ink">
                <RevealedText text={hidden} />
              </pre>
            )}
            {skill && <SkillRequestPreview request={skill} />}
            {more}
          </div>
        </div>
      )}
      </div>
      <div className={cn("flex flex-wrap items-center justify-end gap-2 px-4 pb-4", inline || heldNote || open ? "pt-0" : "pt-2.5")}>{pager}{actions}</div>
    </div>
  );
});

export function PendingApprovalActions({
  pending,
  threadId,
  bot,
  onCancelTurn,
  part,
  tag,
  allowAll,
  arrowSpace,
}: {
  pending: Pending;
  threadId: string;
  bot?: Bot;
  onCancelTurn?: () => void;
  part: "primary" | "more";
  tag?: string;
  allowAll?: AllowAll;
  arrowSpace?: "inside" | "beside";
}) {
  const { dispatch } = useStore();
  const answerFailed = useAnswerFailed();
  const ownerOrAdmin = useOwnerOrAdmin();
  const isRoutineRequest = isRoutineApproval(pending);
  const isSkillRequest = isSkillApproval(pending);
  const isProfileRequest = isProfileApproval(pending);
  const titled = titledCard(pending.message.card);
  const durableRequest = isRoutineRequest || isSkillRequest || isProfileRequest || titled;
  const canRememberCommand = ownerOrAdmin === true && !durableRequest && !pending.allowKey && Boolean(pending.commandAllowlist);
  const reviewedSha256 = pending.message.card?.skillRequest
    ? reviewedSkillSha256(pending.message.card.skillRequest)
    : undefined;
  const purchase = pending.message.card?.purchase ?? pending.message.card?.outboundRequest?.purchase;
  const waits = waitsAsEmail(pending.message.card), listed = pending.message.card?.scriptList?.items.length ?? 0;
  const computer = pending.message.card?.computer;
  const settings = Boolean(pending.message.card?.settingsChange);
  const decide = (behavior: "allow" | "deny", always = false, rememberCommand = false) =>
    dispatch({
      type: "decideRequest",
      threadId,
      requestId: pending.requestId,
      behavior,
      message: behavior === "deny" ? "Denied by the user." : undefined,
      reviewedSha256: behavior === "allow" ? reviewedSha256 : undefined,
      alwaysAllow: always && bot && pending.allowKey ? { botId: bot.id, key: pending.allowKey } : undefined,
      always: always && !pending.allowKey && (pending.allowSession || pending.allowTask || computer) ? true : undefined,
      rememberCommand: rememberCommand || undefined,
      ...(waits ? { revision: pending.message.card?.revision } : {}),
      onError: (_, showBanner) => answerFailed({ botId: bot?.id, threadId, messageId: pending.message.id }, showBanner),
    });

  const allow = cardPrimary(CARD_BUTTON_MD);
  const marked = (action: string) => (tag ? { [`data-${tag}-action`]: action } : {});
  const always = (durableRequest && !(titled && pending.allowTask)) || purchase || (computer && ownerOrAdmin === false) ? null
    : computer ? { name: t("approval.action.alwaysAllow"), hint: t("approval.computer.alwaysHint"), run: () => decide("allow", true) }
    : bot && pending.allowKey && settings
      ? { name: t("settingsCard.always"), hint: t("settingsCard.alwaysHint", { name: bot.name }), run: () => decide("allow", true) }
    : bot && pending.allowKey
      ? { name: t("approval.action.alwaysAllow"), hint: t("approval.action.stopAsking", { name: bot.name, key: pending.allowKey }), run: () => decide("allow", true) }
      : canRememberCommand && pending.commandAllowlist
        ? { name: t("approval.action.alwaysAllowCommand"), hint: t("approval.action.alwaysAllowCommandHint", { cwd: pending.commandAllowlist.cwd }), run: () => decide("allow", false, true) }
        : !pending.allowKey && pending.allowTask
          ? { name: t("approval.action.allowTask"), hint: t("approval.action.allowTaskHint"), run: () => decide("allow", true) }
        : !pending.allowKey && pending.allowSession
          ? { name: t("approval.action.alwaysAllowSession"), hint: t("approval.action.alwaysAllowSessionHint"), run: () => decide("allow", true) }
          : null;
  if (part === "more") return durableRequest ? null : (
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" onClick={onCancelTurn} className={cardTertiary(CARD_BUTTON_MD)}>
        {t("approval.action.cancelTurn")}
      </button>
    </div>
  );
  const alwaysButton = always && (
    <button
      type="button"
      onClick={always.run}
      aria-label={always.name}
      title={always.hint}
      className={settings ? cn(cardTertiary(CARD_BUTTON_MD), "-ms-3.5 me-auto") : cardSecondary(CARD_BUTTON_MD)}
    >
      {settings ? always.name : pending.allowTask && !pending.allowKey ? t("approval.action.allowTask") : t("approval.action.alwaysAllow")}
    </button>
  );
  return (
    <Fragment key={pending.requestId}>
      {!computer && alwaysButton}
      <span data-approval-column={computer ? "" : undefined} className="flex flex-wrap items-center justify-end gap-2">
        <button
          {...marked("deny")}
          data-approval-deny=""
          type="button"
          onClick={() => decide("deny")}
          className={cardTertiary(CARD_BUTTON_MD)}
        >
          {isRoutineRequest || isProfileRequest || titled || purchase ? t("approval.action.cancel") : waits ? t("emailReview.dontSend") : t("approval.action.deny")}
        </button>
        {computer && alwaysButton}
        <span className={cn("inline-flex shrink-0", arrowSpace === "beside" && "ps-5 pointer-coarse:ps-[38px]")}>
          <button
            {...marked("allow")}
            data-approval-allow=""
            type="button"
            onClick={() => decide("allow")}
            disabled={isSkillRequest && !reviewedSha256}
            className={cn(allow, allowAll ? "rounded-e-none pe-2 active:[scale:none]!" : arrowSpace === "inside" && "pe-[34px] pointer-coarse:pe-[52px]")}
          >
            {titled ? pending.message.card?.options[0] : purchase ? t("purchase.confirm") : waits ? t("emailReview.send") : listed > 1 ? t("scriptList.allow", { count: listed }) : isSkillRequest
              ? pending.message.card?.skillRequest?.action === "update"
                ? t("approval.action.update")
                : t("approval.action.enable")
              : isRoutineRequest || isProfileRequest
                ? t("approval.action.confirm")
                : t(allowLabel(pending.message.card))}
          </button>
          {allowAll && <AllowAllMenu {...allowAll} />}
        </span>
      </span>
    </Fragment>
  );
}
