import type { AppCall } from "../../../packages/shared/app-calls.ts";
import { appActionKind } from "../../../packages/shared/kinds-of.ts";
import type { AppListing } from "../../../packages/shared/connected-apps.ts";
import type { DecisionRow } from "../decision-log.ts";
import { appActionCard, toolCallFacts } from "../mcp-tool-hints.ts";
import { buildNotification, type Notification } from "../notify.ts";
import type { OutboundRequestService } from "../outbound-requests.ts";
import { redactSecretsInText } from "../redact.ts";
import { mayRepeat } from "../script-run.ts";
import { serverLine } from "../server-lines.ts";
import type { BotRecord, Store } from "../store.ts";
import { turnWaitedOnPerson } from "../waiting-on-person.ts";

const SHOWN_CHARS = 2_000;

export interface ChangeCardDeps {
  store: Pick<Store, "appendMessage" | "messagesFor" | "patchMessage" | "setTaskActivity" | "taskByThread">;
  requests: Pick<OutboundRequestService, "open" | "forget">;
  holdMs: number;
  language(threadId: string): string | undefined;
  notify(notification: Notification | null): void;
  decide(row: Omit<DecisionRow, "at">): void;
}

export type AskForChange = (input: { bot: Pick<BotRecord, "id" | "name" | "avatarUrl" | "notifications">; threadId: string; call: AppCall; app: AppListing; active(): boolean; forScript?: true }) => Promise<string | null>;

function shownInput(call: AppCall, language: string | undefined): string {
  const text = redactSecretsInText(JSON.stringify(call.arguments ?? {}, null, 1));
  return text.length > SHOWN_CHARS ? `${text.slice(0, SHOWN_CHARS)}… (${serverLine(language, "server.approval.charactersLeft", { count: text.length - SHOWN_CHARS })})` : text;
}

function appAction(call: AppCall, app: AppListing) {
  const input = (call.arguments ?? {}) as Record<string, unknown>;
  const shown = { id: app.id, label: app.label, domain: app.website && URL.canParse(app.website) ? new URL(app.website).hostname : null };
  return call.app.raw
    ? appActionCard("api_request", shown, undefined, toolCallFacts({ method: input.method, path: input.path }))
    : appActionCard(call.app.action, shown, { title: call.app.label, readOnly: call.app.effect === "read", destructive: call.app.effect === "delete" }, toolCallFacts(input));
}

export function createChangeCard({ store, requests, holdMs, language, notify, decide }: ChangeCardDeps): AskForChange {
  return async ({ bot, threadId, call, app, active, forScript }) => {
    const held = requests.open({ botId: bot.id, threadId, tool: call.slug, timeoutMs: holdMs });
    const spoken = language(threadId);
    const subtitle = `${shownInput(call, spoken)}${forScript ? `\n${mayRepeat(bot.name, spoken)}` : ""}`;
    const card = store.appendMessage(threadId, {
      role: "bot", kind: "options",
      card: { title: serverLine(spoken, "server.approval.title"), subtitle, options: ["Allow", "Deny"], requestId: held.requestId, requestType: "permission", tool: call.slug, actionKind: appActionKind(call), appAction: appAction(call, app), ...(forScript ? { forScript } : {}) },
    });
    const row = { threadId, requestId: held.requestId, botId: bot.id, botName: bot.name, tool: call.slug, summary: subtitle.slice(0, 240) };
    decide({ ...row, decision: "card-shown", source: "connector-scope", rule: `ask:${app.id}` });
    if (store.taskByThread(bot.id, threadId)?.busy) store.setTaskActivity(bot.id, threadId, "waiting-on-you");
    notify(buildNotification("approval", bot, threadId, `${app.label}: ${call.app.label}`, { avatarUrl: bot.avatarUrl, requestId: held.requestId }));
    const answer = await held.answer;
    requests.forget(held.requestId);
    if (active() && turnWaitedOnPerson(store.taskByThread(bot.id, threadId))) store.setTaskActivity(bot.id, threadId, "working");
    if (answer === "allow") return null;
    if (answer === "deny") return "The person said no to this. Don't try it again; ask what they would like instead.";
    const shown = store.messagesFor(threadId).find((message) => message.id === card.id);
    if (shown?.card && !shown.card.answered) store.patchMessage(threadId, card.id, { card: { ...shown.card, answered: "unavailable", dismissed: true } });
    return answer === "replied"
      ? "Not done: the person wrote in the chat instead of answering the card. Do what their message says."
      : "Not done: nobody answered the approval card in time. Ask the person before trying again.";
  };
}
