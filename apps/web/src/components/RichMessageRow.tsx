import { AppWindow, Crosshair } from "../icons";
import type { Message } from "@/state/store";
import { t } from "@/lib/i18n";
import { numbersOf } from "../../../../packages/shared/app-frame/point";
import { isMessengerPlatform, MESSENGER_LABELS } from "../../../../packages/shared/messengers";
import { isDesignPick } from "../../../../packages/shared/design/pick";
import { isScreenPick } from "../../../../packages/shared/screen-pick";
import { AppMessage } from "./app/AppMessage";
import { GoalRunRow } from "./GoalRunCard";
import { DesignCard } from "./designs/DesignCard";
import { pickInWords } from "./designs/picks";
import { MessageBoundary } from "./MessageBoundary";
import { CardsMessage } from "./cards/CardsMessage";
import { UiCardMessage } from "./ui-card/UiCardMessage";
import { WidgetMessage } from "./widget/WidgetMessage";

export function richRowKind(message: Message): Message["kind"] {
  // Tako's follow-up is text the model reads, drawn under its intro's card row (OptionsCardRow).
  if (message.helperFollowup) return "options";
  if (message.kind === "goal.run" && message.goalRun) return "widget";
  if (message.kind === "widget" && message.cards) return "widget";
  if (message.kind === "widget" && !message.widget) return "text";
  if (message.kind === "app" && !message.app) return "text";
  if (message.kind === "ui" && !message.ui) return "text";
  if (message.kind === "design" && !message.design) return "text";
  return message.kind;
}

export function RichMessageRow({ botId, botName, threadId, message, isArriving = false }: { botId: string; botName: string; threadId?: string; message: Message; isArriving?: boolean }) {
  return (
    <MessageBoundary fallbackText={message.text ?? ""}>
      {message.cards
        ? <CardsMessage botId={botId} threadId={threadId} messageId={message.id} card={message.cards} />
        : message.design
        ? <DesignCard design={message.design} isArriving={isArriving} />
        : message.kind === "goal.run"
          ? <GoalRunRow botId={botId} threadId={threadId} message={message} />
          : message.kind === "app"
            ? <AppMessage botId={botId} botName={botName} threadId={threadId} message={message} />
            : message.kind === "ui"
              ? <UiCardMessage botId={botId} threadId={threadId} message={message} />
              : <WidgetMessage botId={botId} threadId={threadId} message={message} />}
    </MessageBoundary>
  );
}

export function UserLineNote({ message }: { message: Message }) {
  if (message.pointed?.length) {
    const parts = message.pointed.map((part) => (isDesignPick(part) ? pickInWords(part) : isScreenPick(part) ? [part.app, part.label].filter(Boolean).join(": ") : part.label));
    const label = t("chat.preview.pointedAt", { parts: parts.join(", ") }), numbers = numbersOf(message.pointed);
    return (
      <span data-pointed-note className="mt-1 flex min-w-0 flex-col gap-1 text-[11px] text-ink-tertiary" title={label}>
        {(numbers[0] ? parts : [label]).map((words, index) => {
          const number = numbers[index];
          return (
            <span key={index} className="flex min-w-0 items-center gap-1">
              {number
                ? <span className="grid size-3.5 shrink-0 place-items-center rounded-full bg-inset text-[10px] font-semibold leading-none tabular-nums">{number}</span>
                : <Crosshair aria-hidden="true" size={11} className="shrink-0" />}
              <bdi dir="auto" className="min-w-0 truncate">{words}</bdi>
            </span>
          );
        })}
      </span>
    );
  }
  if (message.fromApp?.title) {
    const label = t("app.sentFrom", { title: message.fromApp.title });
    return (
      <span data-sent-from-app={message.fromApp.messageId} className="mt-1 flex items-center gap-1 text-[11px] text-ink-tertiary" title={label}>
        <AppWindow aria-hidden="true" size={11} className="shrink-0" />
        <bdi dir="auto" className="min-w-0 truncate">{label}</bdi>
      </span>
    );
  }
  if (isMessengerPlatform(message.via)) return <span data-from-chat-app={message.via} className="mt-1 text-[11px] text-ink-tertiary">{t("chatApps.from", { app: MESSENGER_LABELS[message.via] })}</span>;
  return null;
}

export function chatAppDelivery(message: Message): string | null {
  if (message.role !== "bot") return null;
  if (message.notSent) return t("chatApps.notSentTo", { app: MESSENGER_LABELS[message.notSent] });
  return isMessengerPlatform(message.via) ? t("chatApps.sentTo", { app: MESSENGER_LABELS[message.via] }) : null;
}
