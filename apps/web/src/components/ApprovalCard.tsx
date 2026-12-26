import { useState, type ReactNode } from "react";
import { Check, ShieldCheck, X } from "../icons";
import { api, type Bot, type Message, type OptionCardData } from "@/state/store";
import { cn } from "@/lib/cn";
import { t, tFromServer } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import { SkillFiles, SkillRequestPreview } from "@/components/SkillRequestPreview";
import { outboundSummary } from "@/lib/approval-summary";
import { appToolWords } from "@/lib/app-tools";
import { ReviewRecord, ScriptListRecord, showsReviewRecord } from "./ReviewCards";
import { DraftRecord, isDraftCard } from "./DraftCard";
import { formatTime } from "@/lib/format-time";
import { cadenceWhen, niceDate, scheduleLabel } from "@/lib/schedule-label";
import { cronCadence, cronScheduleLabel } from "../../../../packages/shared/cron-label";
import { routineSetsScript, type RoutineRequestSchedule } from "../../../../packages/shared/routine-request";
import type { SkillsChange } from "../../../../packages/shared/skills-change";
import { cardAutomation } from "@/lib/automations";
import { computerAnswerLine, yourComputerAsk } from "@/lib/your-computer";
import { askFirstLine } from "@/lib/ask-first";
import { TriggerCard } from "./TriggerCard";
import { ASK_CARD_LIFT, ASK_CARD_RING } from "./AskCard";
import { EventRow, LINE_ACTION } from "./EventRow";
import { listOf, type EventLine, type LineIcon, type LineOpens } from "@/lib/event-of";
import type { IconName } from "./Icon";
import { CardHint } from "./CardHint";
import { lowerFirst } from "../lib/lower-first";
import { appActionLine } from "@/lib/app-action";
import { RevealedText } from "./RevealedText";
import { settledSettings } from "@/lib/settings-change";
import { SettingsChangedCard } from "./SettingsChangeCard";
import { ServiceTile } from "./ServiceIcon";
import { appLogo } from "./connect-apps/logos";
import { friendlyError } from "@/lib/plain-error";

interface ToolLabels {
  [tool: string]: LocaleKey;
}

const ROUTINE_SETTLED_LABEL = {
  create: "approval.status.routineScheduled",
  update: "approval.status.routineUpdated",
  pause: "approval.status.routinePaused",
  resume: "approval.status.routineResumed",
  run_now: "approval.status.routineRunQueued",
  delete: "approval.status.routineDeleted",
} as const;

const SKILL_SETTLED_LABEL = {
  create: "approval.status.skillEnabled",
  update: "approval.status.skillUpdated",
} as const;

/** A routine card no one answered is from before Triggers v2 applied changes on their own: nothing can confirm it now.
 * A script check is the exception, its card waits on the person. */
const staleRoutineCard = (card: OptionCardData) => Boolean(card.routineRequest && !card.answered && !routineSetsScript(card.routineRequest.operation));

export const titledCard = (card: OptionCardData | undefined) => Boolean(card?.teamSetupRequest || card?.mcpRequest);

export function allowLabel(card: OptionCardData | undefined): LocaleKey {
  if (card?.computer) return "approval.action.allowChat";
  if (card?.forScript) return "approval.action.allowScript";
  return card?.settingsChange && !card.allowKey ? "ambient.allow" : "approval.action.allowOnce";
}

export function approvalCardOutcome(card: OptionCardData): string | undefined {
  const isProposal = Boolean(card.routineRequest || card.skillRequest || card.profileRequest || card.modelRequest || titledCard(card));
  if (card.expired === true || staleRoutineCard(card)) return t(isProposal || !card.tool ? "approval.status.expired" : "approval.status.timedOut");
  if (!card.answered) return undefined;
  if (card.undone === true) return t("approval.status.undone");
  if (card.answered !== "allow") return isProposal ? t("approval.status.cancelled") : t("approval.status.denied");
  if (card.teamSetupRequest) return card.teamSetupRequest.deletion ? "Bot deleted" : "Team setup applied";
  const routineAction = card.routineRequest?.operation.action;
  if (routineAction) return t(ROUTINE_SETTLED_LABEL[routineAction]);
  const skillAction = card.skillRequest?.action;
  if (skillAction) return t(SKILL_SETTLED_LABEL[skillAction]);
  if (card.profileRequest) return t("approval.status.profileUpdated");
  if (card.modelRequest) return t("approval.status.modelChanged");
  return t("approval.status.allowed");
}

export function toolLabel(tool?: string): string {
  if (!tool) return t("approval.tool.takeAction");
  const bare = tool.replace(/^mcp__[^_]+__/, "").replace(/_/g, " ");
  const nice: ToolLabels = {
    Bash: "approval.tool.runCommand",
    Read: "approval.tool.readFile",
    Write: "approval.tool.writeFile",
    Edit: "approval.tool.editFile",
    WebFetch: "approval.tool.fetchWebPage",
    WebSearch: "approval.tool.searchWeb",
    schedule_routine: "approval.tool.scheduleRoutine",
    manage_routine: "approval.tool.changeRoutine",
    stage_skill: "approval.tool.enableSkill",
    update_skill: "approval.tool.updateSkill",
    update_profile: "approval.tool.updateProfile",
    // ACP drivers may send the protocol's toolCall kind as the tool, so every kind maps to a phrase ("shell" is
    // execute; "tool" is no kind at all).
    shell: "approval.tool.runCommand",
    edit: "approval.tool.editFile",
    read: "approval.tool.readFile",
    fetch: "approval.tool.fetchWebPage",
    delete: "approval.tool.deleteFile",
    think: "approval.tool.think",
    other: "approval.tool.takeAction",
    tool: "approval.tool.useTool",
  };
  const key = nice[tool];
  if (key) return t(key);
  return appToolWords(tool) ?? bare;
}

export function plainWhen(schedule: RoutineRequestSchedule): string {
  if (schedule.type === "once") {
    return new Date(schedule.at).toDateString() === new Date().toDateString()
      ? t("approval.applied.today", { time: formatTime(schedule.at) })
      : `${niceDate(schedule.at)}, ${formatTime(schedule.at)}`;
  }
  if (schedule.type === "cron") {
    const cadence = cronCadence(schedule.expression);
    if (cadence) return cadenceWhen(cadence);
    const label = cronScheduleLabel(schedule);
    return label.startsWith("Cron ") ? "" : label;
  }
  if (schedule.type === "interval") return scheduleLabel({ ...schedule, anchorAt: schedule.anchorAt ?? 0 });
  if (schedule.type === "limit_reset") return scheduleLabel({ ...schedule, at: null });
  return scheduleLabel(schedule);
}

const ROUTINE_LINE = {
  create: ["chat.line.routineCreated", "chat.event.routineCreated"],
  update: ["chat.line.routineUpdated", "chat.event.routineUpdated"],
  pause: ["chat.line.routinePaused", "chat.event.routinePaused"],
  resume: ["chat.line.routineResumed", "chat.event.routineResumed"],
  run_now: ["chat.line.routineRan", "chat.event.routineRan"],
  delete: ["chat.line.routineDeleted", "chat.event.routineDeleted"],
} as const satisfies Record<string, readonly [LocaleKey, LocaleKey]>;
const WAIT_LINE = {
  waiting: "chat.line.waitingFor",
  fired: "chat.line.finishedWaiting",
  expired: "chat.line.stoppedWaiting",
  cancelled: "chat.line.stoppedWaiting",
} as const satisfies Record<string, LocaleKey>;

const SKILLS_LINE = {
  import: "chat.line.skillsImported", add: "chat.line.skillsAdded", update: "chat.line.skillsUpdated",
  enable: "chat.line.skillsOn", disable: "chat.line.skillsOff", remove: "chat.line.skillsRemoved",
} as const satisfies Record<SkillsChange["did"], LocaleKey>;
const SKILLS_NAMED = 3;

const quiet = (icon: LineIcon, words: string, behind?: string, ring = false): EventLine =>
  ({ icon, words, ring, arrow: Boolean(behind) && !ring, tone: "quiet", ...(behind ? { opens: { kind: "text" as const, text: behind } } : {}) });
const glyph = (name: IconName): LineIcon => ({ kind: "glyph", name });
const leading = (line: EventLine, opens: LineOpens): EventLine => ({ ...line, opens, arrow: true });
const forBot = (line: EventLine, bot: { name: string } | undefined): EventLine =>
  bot ? { ...line, words: t("chat.line.forBot", { line: line.words, name: bot.name }) } : line;
const routineWords = (action: keyof typeof ROUTINE_LINE, name: string) => name ? t(ROUTINE_LINE[action][0], { name }) : t(ROUTINE_LINE[action][1]);

function skillsLine({ did, skills, bots }: SkillsChange): EventLine {
  const counted = skills.length > SKILLS_NAMED;
  const which = counted ? t("chat.line.skillsCounted", { count: skills.length }) : skills.length > 1 ? t("chat.line.skillsNamed", { names: listOf(skills) }) : t("chat.line.skillNamed", { name: skills[0]! });
  const line = quiet(glyph("skills"), t(SKILLS_LINE[did], { skills: which }), counted ? listOf(skills) : undefined);
  return forBot(line, bots === "everyone" ? { name: t("chat.line.everyBot") } : bots?.length ? { name: listOf(bots) } : undefined);
}

export function appliedLines(card: OptionCardData): EventLine[] {
  const routine = card.routineRequest;
  if (routine) {
    const operation = routine.operation;
    const name = routine.undo?.name ?? (operation.action === "create" ? operation.routine.name : "");
    const when = routine.undo?.schedule && operation.action !== "pause" && operation.action !== "delete" && operation.action !== "run_now"
      ? (operation.action === "create" && operation.routine.probe?.event?.says) || plainWhen(routine.undo.schedule) : "";
    return [forBot(quiet(glyph("clock"), routineWords(operation.action, name), when), operation.forBot)];
  }
  const wait = card.waitRequest;
  if (wait) return [quiet(glyph("hourglass"), t(WAIT_LINE[wait.settled ?? "waiting"], { name: wait.label }), undefined, !wait.settled)];
  const webhook = card.webhookRequest;
  if (webhook) return [forBot(quiet(glyph("lightning"), routineWords(webhook.operation.action, webhook.undo?.name ?? "")), webhook.operation.forBot)];
  const skill = card.skillRequest;
  if (skill) {
    const key = skill.action === "create" ? "chat.line.skillAdded" : "chat.line.skillUpdated";
    return [{ ...quiet(glyph("skills"), t(key, { name: skill.name })), arrow: Boolean(skill.preview) }];
  }
  if (card.skillsChange) return [skillsLine(card.skillsChange)];
  const setup = card.teamSetupRequest;
  if (setup?.deletion) return [quiet({ kind: "bot", name: setup.deletion.name }, t("chat.line.botDeleted", { name: setup.deletion.name }))];
  if (setup?.result) {
    const bots = (action: "created" | "updated") => setup.result!.bots.filter((bot) => bot.action === action);
    const named = (key: "chat.line.botCreated" | "chat.line.botUpdated", made: ReturnType<typeof bots>) =>
      made.length ? [quiet({ kind: "bot", botId: made[0]!.id, name: made[0]!.name }, t(key, { name: listOf(made.map((bot) => bot.name)) }))] : [];
    const created = bots("created");
    return [
      ...named("chat.line.botCreated", created).map((line) => created.length === 1 ? leading(line, { kind: "bot", botId: created[0]!.id }) : line),
      ...named("chat.line.botUpdated", bots("updated")),
      ...setup.result.newTeams.map((name) => quiet(glyph("people"), t("chat.line.sectionCreated", { name }))),
    ];
  }
  return [];
}

function AppliedChangeLine({
  card,
  threadId,
}: {
  card: OptionCardData;
  threadId?: string;
}) {
  const [error, setError] = useState<string>();
  const [undoing, setUndoing] = useState(false);
  const undone = card.undone === true;
  const skill = card.skillRequest;
  const undoable = Boolean((skill || card.skillsChange) && card.autoApplied) || card.routineRequest?.operation.action === "delete";
  const canUndo = Boolean(undoable && !undone && threadId && card.requestId && (card.skillsChange || (skill ? skill.action === "create" || skill.previous : card.routineRequest?.undo?.before)));
  const undo = () => {
    if (!threadId || !card.requestId || undoing) return;
    setUndoing(true);
    setError(undefined);
    api(`/api/threads/${threadId}/undo`, { method: "POST", body: JSON.stringify({ requestId: card.requestId }) })
      .catch((failure: unknown) => setError(friendlyError(failure)))
      .finally(() => setUndoing(false));
  };
  const lines = appliedLines(card);
  const last = lines.length - 1;
  const note = "shrink-0 whitespace-nowrap text-ink-tertiary";
  return (
    <div className="flex w-full flex-col items-center gap-1" data-applied-change="">
      {lines.map((line, index) => <EventRow key={index} line={line} botId="" behind={skill?.preview ? (
        <div className="w-full max-w-[560px] rounded-[12px] bg-(--card-code-fill) px-3 pb-2 text-start"><SkillFiles request={skill} /></div>
      ) : undefined} beside={index === last && (
        <>
          {undone && !card.waitRequest && <span className={note}>· {t("approval.applied.undone")}</span>}
          {canUndo && <button type="button" onClick={undo} disabled={undoing} className={LINE_ACTION}>{undoing ? t("automations.card.undoing") : t("automations.card.undo")}</button>}
        </>
      )} />)}
      {error && <div role="alert" className="text-center text-[12px] leading-4 text-warning">{error}</div>}
    </div>
  );
}

export function showsSettledChange(card: OptionCardData | undefined): card is OptionCardData {
  return Boolean(card && card.answered === "allow" && !card.held && !card.expired && card.requestId && (settledSettings(card) || appliedLines(card).length > 0));
}

export function SettledChangeEvent({ message, threadId }: { message: Message; threadId?: string }) {
  const card = message.card;
  if (!showsSettledChange(card)) return null;
  const change = settledSettings(card);
  if (change) return <SettingsChangedCard change={change} at={message.at} threadId={threadId} requestId={card.requestId!} undone={card.undone === true} />;
  return <AppliedChangeLine card={card} threadId={threadId} />;
}

export function AppActionLogo({ card, size = 20 }: { card: Pick<OptionCardData, "appAction">; size?: number }) {
  const action = card.appAction;
  if (!action) return null;
  const logo = appLogo(action.app);
  return (
    <ServiceTile size={size} card={logo
      ? { label: action.app, image: logo.src, padded: logo.padded }
      : { label: action.app, domain: action.domain ?? null, padded: true }} />
  );
}

const DONE_STEP: Partial<Record<string, LocaleKey>> = {
  Bash: "chat.now.ranCommand", shell: "chat.now.ranCommand",
  Read: "chat.now.readFile", read: "chat.now.readFile",
  Write: "chat.now.wroteFile",
  Edit: "chat.now.editedFile", edit: "chat.now.editedFile",
  WebFetch: "chat.now.readPage", fetch: "chat.now.readPage",
  WebSearch: "chat.now.searchedWeb",
};

export function doneStepLine(tool: string | undefined): string | null {
  const key = tool ? DONE_STEP[tool] : undefined;
  return key ? t(key) : null;
}

const DENIED_STEP: Partial<Record<string, LocaleKey>> = {
  Bash: "chat.line.deniedCommand", shell: "chat.line.deniedCommand", execute: "chat.line.deniedCommand",
  Write: "chat.line.deniedEdit", Edit: "chat.line.deniedEdit", edit: "chat.line.deniedEdit",
  Read: "chat.line.deniedRead", read: "chat.line.deniedRead",
  WebFetch: "chat.line.deniedPage", fetch: "chat.line.deniedPage",
};

function deniedLine(tool: string | undefined): string {
  const key = tool ? DENIED_STEP[tool] : undefined;
  return key ? t(key) : t("chat.line.deniedOther", { what: lowerFirst(toolLabel(tool)) });
}

function firstLineOf(text: string): string {
  const line = text.split("\n", 1)[0] ?? "";
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

function CompactApprovalRow({
  header,
  summary,
  detail,
  showDetailInline,
  outcome,
  byVoice,
  waiting,
}: {
  header: string;
  summary?: string;
  detail: string;
  showDetailInline: boolean;
  outcome?: string;
  byVoice: ReactNode;
  waiting: boolean;
}) {
  if (waiting) {
    return (
      <div data-approval-row="pending" className="sr-only">
        {header}{summary ? ` ${summary}` : ""}{detail && showDetailInline && <> <RevealedText text={firstLineOf(detail)} /></>}. {t("approval.status.waitingAnswer")}
      </div>
    );
  }
  const behind = [summary, detail].filter(Boolean).join("\n");
  return (
    <div data-approval-row="settled" className="contents">
      <span className="sr-only" aria-live="polite">{outcome}</span>
      <EventRow botId="" line={{ icon: { kind: "glyph", name: "shield" }, words: header, ring: false, arrow: Boolean(behind), tone: "quiet" }} beside={byVoice}
        behind={behind ? (
          <pre tabIndex={0} aria-label={t("approval.aria.details")}
            className="max-h-40 w-full max-w-[560px] overflow-auto whitespace-pre-wrap break-words rounded-[12px] border border-transparent bg-(--card-code-fill) px-3 py-2 text-start font-mono text-[13px] leading-[18px] text-ink">
            <RevealedText text={behind} />
          </pre>
        ) : undefined} />
    </div>
  );
  }

export function ApprovalCard({
  bot,
  message,
  threadId,
}: {
  bot?: Pick<Bot, "name">;
  message: Message;
  threadId?: string;
}) {
  const card = message.card;
  if (!card) return null;
  if (showsReviewRecord(card)) return card.scriptList ? <ScriptListRecord card={card} /> : isDraftCard(card) ? <DraftRecord card={card} /> : <ReviewRecord card={card} />;
  if (cardAutomation(card)) return <TriggerCard card={card} threadId={threadId} />;
  if (showsSettledChange(card) && (card.autoApplied === true || card.settingsChange)) return <SettledChangeEvent message={message} threadId={threadId} />;
  const settled = card.answered;
  const expired = card.expired === true || staleRoutineCard(card);
  const via = card.answeredBy?.via;
  const byVoice = via ? <span className="text-ink-tertiary">· {t(via === "call" ? "approval.status.byVoice" : "approval.status.byReaction")}</span> : null;
  const isRoutineRequest = Boolean(card.routineRequest);
  const isSkillRequest = Boolean(card.skillRequest);
  const isProfileRequest = Boolean(card.profileRequest);
  const titled = titledCard(card);
  const routineAction = card.routineRequest?.operation.action;
  const skillAction = card.skillRequest?.action;
  const heldNote = tFromServer(card.heldCode, card.held);
  const outcome = approvalCardOutcome(card);
  const outbound = outboundSummary(card);
  const displayTool = isRoutineRequest
    ? routineAction === "create" ? "schedule_routine" : "manage_routine"
    : isSkillRequest
      ? skillAction === "update" ? "update_skill" : "stage_skill"
    : isProfileRequest
      ? "update_profile"
    : card.tool;
  const profileHeader = isProfileRequest && card.profileRequest
    ? card.profileRequest.targetBotId === card.profileRequest.botId
      ? t("approval.card.profileWantsToOwn", { name: bot?.name ?? t("approval.someone") })
      : t("approval.card.profileWantsToOther", {
          name: bot?.name ?? t("approval.someone"),
          target: card.profileRequest.targetName,
        })
    : undefined;

  if (!isRoutineRequest && !isSkillRequest && !isProfileRequest && !titled && !card.modelRequest) {
    const waiting = !settled && !expired;
    const ask = yourComputerAsk(card, bot?.name ?? t("approval.someone"));
    const allowed = settled === "allow" && !expired;
    const done = !waiting && allowed && !ask && !outbound ? doneStepLine(displayTool) : null;
    const appLine = !ask && !outbound ? appActionLine(card) : undefined;
    const settledWords = waiting ? null : expired ? t("chat.line.expired", { name: bot?.name ?? t("approval.someone") }) : allowed ? null : card.settingsChange ? t("chat.line.deniedSettings") : deniedLine(displayTool);
    const header = (waiting || expired ? undefined : computerAnswerLine(card, bot?.name ?? t("approval.someone"))) ?? settledWords ?? done ?? appLine ?? askFirstLine(card, bot?.name ?? t("approval.someone")) ?? (ask ? ask.line : outbound
      ? waiting ? outbound.headline : outbound.headline.replace(/\s*[?？]$/, "")
      : bot
        ? t("approval.card.namedWantsTo", { name: bot.name, action: lowerFirst(toolLabel(displayTool)) })
        : t("approval.card.wantsTo", { action: lowerFirst(toolLabel(displayTool)) }));
    const row = (
      <CompactApprovalRow
        header={header}
        summary={outbound?.summary || undefined}
        detail={card.computer ? "" : card.subtitle}
        showDetailInline={waiting && !outbound && !appLine}
        outcome={outcome}
        byVoice={byVoice}
        waiting={waiting}
      />
    );
    return waiting && card.requestId && card.tool ? <div className="flex w-full flex-col gap-1">{row}<CardHint id="spot.approval" /></div> : row;
  }

  return (
    <div
      data-tour={settled || expired ? undefined : "approval"}
      className={cn("w-full max-w-[560px] rounded-[24px] px-4 pb-4 pt-3.5", ASK_CARD_RING, ASK_CARD_LIFT, (settled || expired) && "opacity-70")}
    >
      <div className="flex items-baseline justify-between gap-3">
        <div className="text-[15px] font-semibold text-ink">
          {titled ? card.title : profileHeader ?? (
            <>
              {bot
                ? t("approval.card.namedWantsTo", { name: bot.name, action: lowerFirst(toolLabel(displayTool)) })
                : t("approval.card.wantsTo", { action: lowerFirst(toolLabel(displayTool)) })}
            </>
          )}
        </div>
        {displayTool && !titled && <span className="shrink-0 font-mono text-[11px] text-ink-secondary">{displayTool}</span>}
      </div>

      <pre
        tabIndex={0}
        aria-label={
          isRoutineRequest
            ? t("approval.aria.routineDetails")
            : isSkillRequest
              ? t("approval.aria.skillDetails")
              : isProfileRequest
                ? t("approval.aria.profileChange")
                : t("approval.aria.details")
        }
        className="mt-3 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-[12px] border border-transparent bg-(--card-code-fill) px-3 py-2 font-mono text-[13px] leading-[18px] text-ink"
      >
        <RevealedText text={card.subtitle} />
      </pre>

      {card.skillRequest && <SkillRequestPreview request={card.skillRequest} />}

      {heldNote && (
        <div className="mt-2 text-[13px] text-warning">
          {heldNote}
        </div>
      )}

      <div className="mt-3 flex items-center gap-1.5 text-[13px] text-ink-secondary">
        {outcome ? (
          <>
            {settled === "allow" && !expired ? <Check size={14} className="text-success" /> : <X size={14} />} {outcome}
            {byVoice}
          </>
        ) : (
          <>
            <ShieldCheck size={14} className="text-accent" />
            {isRoutineRequest || isSkillRequest || isProfileRequest || card.modelRequest || titled
              ? t("approval.status.waitingConfirmation")
              : t("approval.status.waitingAnswer")}
          </>
        )}
      </div>
    </div>
  );
}
