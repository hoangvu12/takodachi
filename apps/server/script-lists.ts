import { randomUUID } from "node:crypto";

import { SCRIPT_LIST_CARD } from "../../packages/shared/ask-first.ts";
import type { ScriptListItem } from "../../packages/shared/script-list.ts";
import type { ConnectorCall } from "../../packages/shared/outbound.ts";
import type { Attachment } from "./email/attachments.ts";
import type { CardEmail } from "./email/cards.ts";
import type { HeldAction } from "./host/tako-actions.ts";
import { oneLine } from "./host/text-clip.ts";
import { buildNotification, type Notification } from "./notify.ts";
import type { BotRecord } from "./store.ts";
import { WaitingCards, type WaitingCard, type WaitingCardsDeps } from "./waiting-cards.ts";

interface HeldAppCall { title: string; text: string; call: ConnectorCall; files: Attachment[] }
export interface HeldSend extends HeldAppCall { kind: "send"; email?: Pick<CardEmail, "review" | "ownMailbox" | "inReplyToId"> }
export interface HeldChange extends HeldAppCall { kind: "change" }
export type HeldCall = HeldAction | HeldSend | HeldChange;
export type HeldOutcome = { state: "done"; error?: string } | { state: "failed"; error: string } | { state: "unknown" };

interface ScriptList extends WaitingCard {
  calls: HeldCall[];
  items: ScriptListItem[];
  state: "waiting" | "running" | "settled";
}

export interface ScriptListsDeps extends WaitingCardsDeps {
  run(by: { bot: { id: string; name: string }; threadId: string }, call: HeldCall): Promise<HeldOutcome>;
  notify(notification: Notification | null): void;
}

const NEWS_TURN = "News about the list from your script.";
const NEWS_CHARS = 160;
const NOTHING_CONFIRMED = "nothing confirmed whether it happened. Check before you try it again.";
const TAKO_RESTARTED = "Tako restarted before it got to this one, so it was not done.";

const lineOf = ({ title, text }: ScriptListItem) => oneLine(`${title}: ${text}`, NEWS_CHARS);
const numbered = (lines: readonly string[]) => lines.map((line, index) => `${index + 1}. ${line}`).join("\n");

function outcomeInWords(item: ScriptListItem): string {
  if (item.state === "done") return item.error ? `done, but ${item.error}` : "done";
  return item.state === "failed" ? `not done: ${item.error}` : NOTHING_CONFIRMED;
}

const saidYes = (items: readonly ScriptListItem[]) =>
  `The person said yes to the list from your script. This is what became of it:\n${numbered(items.map((item) => `${lineOf(item)} -> ${outcomeInWords(item)}`))}\nDo not do any of it again. Go on with anything that waited for it; if nothing did, send nothing.`;
const saidNo = (items: readonly ScriptListItem[]) =>
  `The person said no to the list from your script, so none of it was done:\n${numbered(items.map(lineOf))}\nDo not ask again or do it another way, unless they bring it up.`;

export function createScriptLists(deps: ScriptListsDeps) {
  const { store } = deps;
  const lists = new WaitingCards<ScriptList>(deps, { file: "script-lists.json", newsTurn: NEWS_TURN, newsHeading: "Tako script list update" });

  function mark(list: ScriptList, index: number, state: Pick<ScriptListItem, "state" | "error">): ScriptList {
    const next = { ...list, items: list.items.map((item, at) => (at === index ? { ...item, ...state } : item)) };
    if (lists.get(list.requestId)) lists.save(next);
    lists.patchCard(next, { scriptList: { items: next.items } });
    return next;
  }

  function settleRun(list: ScriptList): void {
    lists.settle({ ...list, state: "settled", news: { text: saidYes(list.items), wakes: true } }, { scriptList: { items: list.items } });
  }

  async function runAll(approved: ScriptList, bot: { id: string; name: string }): Promise<void> {
    let list = approved;
    for (const [index, call] of approved.calls.entries()) {
      list = mark(list, index, { state: "running" });
      list = mark(list, index, await deps.run({ bot, threadId: list.threadId }, call).catch(() => ({ state: "unknown" as const })));
    }
    settleRun(list);
  }

  return {
    show({ bot, threadId, calls }: { bot: Pick<BotRecord, "id" | "name" | "color" | "avatarUrl" | "notifications">; threadId: string; calls: HeldCall[] }): string {
      const requestId = randomUUID(), items = calls.map(({ title, text }): ScriptListItem => ({ title, text }));
      const title = calls.length === 1 ? items[0]!.title : `${bot.name} wants to do ${calls.length} things that can't be undone`;
      const subtitle = calls.length === 1 ? items[0]!.text : items.map((item, index) => `${index + 1}. ${item.title}\n${item.text}`).join("\n\n");
      lists.show(threadId, { title, subtitle, options: ["Allow", "Deny"], waits: true, requestId, tool: SCRIPT_LIST_CARD, scriptList: { items } },
        (messageId) => ({ requestId, botId: bot.id, threadId, messageId, calls, items, state: "waiting" }));
      deps.notify(buildNotification("approval", bot, threadId, `${title}\n${subtitle}`, { avatarUrl: bot.avatarUrl }));
      return `${calls.length === 1 ? "1 queued call waits" : `${calls.length} queued calls wait`} for the person on one card in this chat, and nothing of ${calls.length === 1 ? "it" : "them"} is done yet. That can take hours. Do not make the calls again. Go on with other work, or end your turn: you hear in this chat, once, what the person decided and what became of each.`;
    },

    answer({ threadId, requestId, behavior }: { threadId: string; requestId: string; behavior: "allow" | "deny" | "answer" }): { status: number; body: Record<string, unknown> } | null {
      const card = store.messagesFor(threadId).find((message) => message.card?.requestId === requestId)?.card;
      if (!card?.scriptList) return null;
      const list = lists.get(requestId), bot = list && store.bot(list.botId);
      if (!bot || list.state !== "waiting") return lists.alreadySettled(threadId, requestId);
      if (behavior === "answer") return { status: 400, body: { error: "Answer this list with yes or no." } };
      if (behavior === "deny") {
        lists.settle({ ...list, state: "settled", news: { text: saidNo(list.items), wakes: false } }, { answered: "deny" });
        return { status: 200, body: { ok: true, outcome: "rejected" } };
      }
      const running: ScriptList = { ...list, state: "running" };
      lists.save(running);
      lists.patchCard(running, { answered: "allow" });
      void runAll(running, { id: bot.id, name: bot.name }).catch((error) => console.error("Script list: what became of it could not be saved:", error));
      return { status: 200, body: { ok: true, outcome: "allowed-once" } };
    },

    takeNews: (threadId: string): string => lists.takeNews(threadId),
    onTurnEnd: (threadId: string, ok: boolean): void => lists.onTurnEnd(threadId, ok),

    start(): void {
      for (const list of lists.all().filter(({ state }) => state === "running")) {
        settleRun({ ...list, items: list.items.map((item): ScriptListItem => (item.state === "running" ? { ...item, state: "unknown" } : item.state ? item : { ...item, state: "failed", error: TAKO_RESTARTED })) });
      }
      lists.startNewsTurns();
    },
  };
}
