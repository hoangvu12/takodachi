import type { Bot, InstanceInfo, Message } from "@/state/store";
import type { TurnLive } from "@/state/turn-status";
import { botShowsUnread } from "@/lib/bot-unread";
import { MASCOT_INK, stateForBot } from "@/lib/mascot";
import { t } from "@/lib/i18n";
import { turnNowPhrases } from "@/lib/live-activity";
import { pendingApprovals, type Pending } from "@/components/PendingApproval";
import { lastLine, lastPreviewable, openWait, sidebarPreviewMessages, waitingLine } from "@/components/sidebar-preview";
import { plainPreviewText } from "@/lib/plain-preview";
import { workingThreadId } from "@/components/SidebarWorkingStep";
import { toolLabel, titledCard } from "@/components/ApprovalCard";
import { lowerFirst } from "@/lib/lower-first";
import { saidOnACall } from "@/lib/hidden-chat-line";
import { answersInOneTap, cardQuestions } from "@/components/QuestionCard";
import { isQuestionCard } from "@/lib/question-card";
import { ambientLabels } from "./labels";
import type { AmbientBot, AmbientMessage, AmbientSnapshot, AmbientStatus, AmbientViewing, AmbientWait } from "./types";
import { liveReply, shownReplyText } from "@/state/live-reply";
import { isReceipt } from "@/lib/receipts";
import { splitTranscriptAttachments } from "@/lib/composer-attachments";
import { mainBotOf } from "../../../../packages/shared/check-in";
import { isClientCancellation } from "../../../../packages/shared/client-cancel";

export function answerableInPlace(pending: Pending): boolean {
  const card = pending.message.card;
  return !(card?.routineRequest || card?.skillRequest || card?.profileRequest || card?.modelRequest || card?.settingsChange || titledCard(card));
}

function statusOf(bot: Bot, waiting: boolean, live: TurnLive, visible: Message[]): AmbientStatus {
  if (waiting) return "needs-you";
  if (bot.busy) return live.status?.activity === "thinking" ? "thinking" : live.status?.activity === "reply" ? "talking" : "working";
  if (stateForBot({ ...bot, messages: visible }) === "failed") return "error";
  if (botShowsUnread(bot)) return "done";
  return "idle";
}

export const ISLAND_CHOICES = 4;

const openQuestion = (message: Message) => {
  const card = message.kind === "options" ? message.card : undefined;
  return card && isQuestionCard(card) && !card.answered && !card.pendingAnswer && !card.dismissed && !card.expired && !card.stopped ? card : null;
};

export function questionOf(visible: Message[]): { card: NonNullable<Message["card"]>; choices: string[] | null; custom: boolean } | null {
  const message = visible.findLast((entry) => openQuestion(entry));
  const card = message && openQuestion(message);
  if (!card) return null;
  const questions = cardQuestions(card);
  const only = questions.length === 1 && !questions[0]!.multiSelect ? questions[0]! : null;
  const choices = only && answersInOneTap(questions) ? only.options.map((option) => option.label) : null;
  const fits = choices && choices.length <= ISLAND_CHOICES && choices.every((label) => label.length <= 60 && label === label.replace(/\s+/g, " ").trim());
  return { card, choices: fits ? choices : null, custom: Boolean(only && only.custom !== false && (fits || !choices)) };
}

export function waitsOnPerson(bot: Bot, visible: Message[] = sidebarPreviewMessages(bot)): boolean {
  return bot.activity === "waiting-on-you" || (bot.tasks ?? []).some((task) => task.activity === "waiting-on-you") || pendingApprovals(visible).length > 0 || Boolean(openWait(bot, visible));
}


export const CHAT_MESSAGES = 6;
const CHAT_CHARS = 500;
export const VIEWED_CHARS = 2000;
export const VIEWED_MAX = 120;
const STREAM_CHARS = 4000;
const WRITTEN_CHARS = 12_000;

export function chatOf(visible: readonly Message[], limit = CHAT_MESSAGES, chars = CHAT_CHARS, written = false): AmbientMessage[] {
  const said: AmbientMessage[] = [];
  for (let index = visible.length - 1; index >= 0 && said.length < limit; index--) {
    const message = visible[index]!;
    if (message.kind !== "text" || isReceipt(message) || saidOnACall(message)) continue;
    const raw = message.role === "user" ? splitTranscriptAttachments(message.text ?? "").display : message.text ?? "";
    const text = (chars > CHAT_CHARS ? raw.split(/\n+/).map(plainPreviewText).filter(Boolean).join("\n") : plainPreviewText(raw)).slice(0, chars);
    if (!text || (message.role !== "user" && isClientCancellation(message.text ?? ""))) continue;
    said.unshift({ id: message.id, from: message.role === "user" ? "you" : "bot", text, at: message.at, ...(written ? { written: raw.slice(0, WRITTEN_CHARS), ...(message.sendId && { sendId: message.sendId }) } : {}) });
  }
  return said;
}

function streamingOf(threadId: string): { streaming?: string } {
  const text = liveReply(threadId)?.text;
  return text ? { streaming: plainPreviewText(shownReplyText(text)).slice(-STREAM_CHARS) } : {};
}

export function fromRoutine(visible: readonly Message[]): boolean {
  const newest = visible.at(-1);
  if (newest?.kind === "routine.run") return true;
  return Boolean(visible.findLast((message) => message.role === "user")?.routineStart);
}

export function ambientBot(bot: Bot, instances: InstanceInfo[], turnLive: (threadId: string) => TurnLive, viewed = 0, written = false): AmbientBot {
  const visible = sidebarPreviewMessages(bot);
  const approvals = pendingApprovals(visible);
  const newest = lastPreviewable(visible);
  const waiting = waitsOnPerson(bot, visible);
  const workingOn = bot.busy ? workingThreadId(bot) : bot.threadId;
  const live = turnLive(workingOn);
  const status = statusOf(bot, waiting, live, visible);
  const inPlace = approvals.find(answerableInPlace);
  const wait = status === "needs-you" ? openWait(bot, visible) : undefined;
  const detail = status === "needs-you"
    ? inPlace && !inPlace.message.card?.computer ? t("ambient.wantsTo", { action: lowerFirst(toolLabel(inPlace.tool)) }) : waitingLine(bot, visible, instances)
    : bot.busy ? turnNowPhrases(live.status, workingOn === bot.threadId ? newest : undefined)?.phrases[0] ?? t("chat.activity.thinking") : "";
  const question = status === "needs-you" ? questionOf(visible) : null;
  const waits: AmbientWait | null = status !== "needs-you" ? null : question ? "question" : approvals.length ? "approval" : wait?.kind ?? "other";
  const answerable = question && question.card.requestId && (question.choices || question.custom);
  return {
    id: bot.id,
    threadId: bot.threadId,
    name: bot.name,
    color: bot.color,
    ink: MASCOT_INK[bot.color],
    look: bot.look ?? null,
    body: bot.takoBody ?? null,
    face: bot.mascotFaceColor ?? null,
    avatar: bot.avatarCrop && bot.avatarCrop !== "mascot" && bot.avatarUrl?.startsWith("/") ? bot.avatarUrl : null,
    status,
    detail,
    line: lastLine(bot, visible, instances),
    at: Math.max(newest?.at ?? 0, bot.turnStartedAt ?? 0),
    unread: botShowsUnread(bot),
    asks: approvals.length,
    approval: inPlace ? { requestId: inPlace.requestId, threadId: bot.threadId, title: inPlace.detail || toolLabel(inPlace.tool) } : null,
    waits,
    question: answerable
      ? { requestId: question.card.requestId!, threadId: bot.threadId, title: cardQuestions(question.card)[0]?.question || question.card.title, choices: question.choices ?? [], custom: question.custom }
      : null,
    step: bot.busy ? live.status?.activity ?? null : null,
    ...(bot.busy && bot.turnStartedAt ? { since: bot.turnStartedAt } : {}),
    ...(fromRoutine(visible) ? { scheduled: true } : {}),
    chat: viewed ? chatOf(visible, Math.min(VIEWED_MAX, viewed), VIEWED_CHARS, written) : chatOf(visible),
    ...(bot.busy ? streamingOf(workingOn) : {}),
    ...(viewed && bot.hasMore ? { hasMore: true } : {}),
  };
}

export interface Watch {
  selectedId: string | null;
  focused: boolean;
  watched: Map<string, string>;
}

function watchKey(busy: boolean, turnStartedAt: number | null | undefined, ambient: AmbientBot): string {
  return busy ? `busy:${turnStartedAt ?? ""}` : `${ambient.status}:${ambient.at}`;
}

function watching(key: string, ambient: AmbientBot, watch: Watch, viewed: boolean): AmbientBot {
  const id = ambient.id;
  if ((watch.focused && watch.selectedId === id) || viewed) watch.watched.set(id, key);
  else if (watch.watched.has(id) && watch.watched.get(id) !== key) watch.watched.delete(id);
  return watch.watched.get(id) === key ? { ...ambient, quiet: true } : ambient;
}

export function ambientSnapshot(bots: Bot[], instances: InstanceInfo[], turnLive: (threadId: string) => TurnLive, lang: string, watch?: Watch, viewing?: AmbientViewing | null, chosenMainBot?: string | null): AmbientSnapshot {
  const shown = bots.filter((bot) => !bot.hidden && !bot.movedTo);
  const viewedOf = (id: string) => (viewing?.botId === id ? viewing.limit : 0);
  const listed = shown.filter((bot) => !bot.sidebarHidden);
  const main = mainBotOf(listed, chosenMainBot) ?? listed[0];
  return {
    bots: shown.map((bot) => {
      const ambient = { ...ambientBot(bot, instances, turnLive, viewedOf(bot.id), viewing?.written), ...(listed.includes(bot) && { inSidebar: true }) };
      return watch ? watching(watchKey(Boolean(bot.busy), bot.turnStartedAt, ambient), ambient, watch, viewing?.botId === bot.id) : ambient;
    }),
    labels: ambientLabels(),
    lang,
    ...(main ? { main: main.id } : {}),
  };
}
