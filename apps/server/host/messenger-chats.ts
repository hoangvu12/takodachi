import { resolveMentions } from "../../../packages/shared/bot-mentions.ts";
import type { MessengerPlatform } from "../../../packages/shared/messengers.ts";
import type { DirectSendInput } from "../direct-send.ts";
import type { EmailCards } from "../email/cards.ts";
import type { MessengerHostDeps } from "../messengers/host.ts";
import type { RequestAuth } from "../request-auth.ts";
import type { Store } from "../store.ts";
import { UNFIT_ANSWER, type createAskCards } from "./ask-cards.ts";

type MessengerChats = Pick<MessengerHostDeps, "botOf" | "mainThread" | "groupOf" | "findGroupThread" | "openGroupThread" | "threadsToResume" | "busy" | "messages" | "mark" | "noteSent" | "send" | "answerCard">;

const OWNER: RequestAuth = { kind: "loopback", scopes: ["admin", "client"] };

export interface MessengerChatsDeps {
  store: Pick<Store, "bots" | "botByThread" | "taskByThread" | "tasks" | "createTask" | "patchTask" | "messagesFor" | "patchMessage" | "appendMessage">;
  mainThread(botId: string): string | undefined;
  threadBusy(botId: string, threadId: string): boolean;
  accept(input: DirectSendInput): Promise<unknown>;
  typedAnswer: ReturnType<typeof createAskCards>["typed"];
  typedOverHeldCards(threadId: string): void;
  answerWaitingCard: EmailCards["answer"];
  respond(input: { auth: RequestAuth; threadId: string; requestId: string; behavior: "allow" | "deny" | "answer"; message?: string; lineVia: MessengerPlatform }): Promise<{ ok: true } | { ok: false; error: string }>;
}

export function createMessengerChats(deps: MessengerChatsDeps): MessengerChats {
  const { store } = deps;
  const taskOf = (threadId: string) => { const bot = store.botByThread(threadId); return bot && store.taskByThread(bot.id, threadId); };
  return {
    botOf: (threadId) => store.botByThread(threadId)?.id,
    mainThread: (botId) => deps.mainThread(botId) ?? store.createTask(botId)?.threadId ?? null,
    groupOf: (threadId) => taskOf(threadId)?.chatGroup,
    findGroupThread: (botId, app, chatId) => store.tasks(botId).find((task) => task.chatGroup?.app === app && task.chatGroup.chatId === chatId)?.threadId ?? null,
    openGroupThread(botId, app, chatId, title) {
      const made = store.createTask(botId, title, false, undefined, undefined, "ask");
      if (made) store.patchTask(botId, made.threadId, { chatGroup: { app, chatId }, outside: true });
      return made?.threadId ?? null;
    },
    threadsToResume: (botIds) => [...new Set(botIds.flatMap((botId) => [...(deps.mainThread(botId) ? [deps.mainThread(botId)!] : []), ...store.tasks(botId).filter((task) => task.chatGroup).map((task) => task.threadId)]))],
    busy: (threadId) => { const bot = store.botByThread(threadId); return Boolean(bot && deps.threadBusy(bot.id, threadId)); },
    messages: (threadId) => store.messagesFor(threadId),
    mark: (threadId, messageId, patch) => void store.patchMessage(threadId, messageId, patch),
    noteSent(botId, text, via) {
      const threadId = deps.mainThread(botId);
      if (threadId) store.appendMessage(threadId, { role: "bot", kind: "text", text, via });
    },
    async send({ botId, threadId, text, words, sendId, from, platform: via }) {
      if (from !== undefined) {
        await deps.accept({ botId, threadId, text, sendId, via, sender: { name: from }, trigger: { kind: "user", label: from }, personPresent: false, relayed: true });
        return;
      }
      const namesAnotherBot = resolveMentions(words ?? "", store.bots.filter((one) => one.id !== botId)).bots.length > 0;
      const answered = words && !namesAnotherBot ? await deps.typedAnswer(OWNER, threadId, words, undefined, { sendId, via }) : null;
      if (answered?.error) throw Object.assign(new Error(answered.error), answered.status === UNFIT_ANSWER ? { code: "unfit_answer" } : {});
      if (answered) return;
      deps.typedOverHeldCards(threadId);
      await deps.accept({ botId, threadId, text, sendId, via, trigger: { kind: "owner" }, personPresent: true });
    },
    async answerCard(threadId, requestId, reply, lineVia, emailRevision) {
      const waiting = deps.answerWaitingCard({ threadId, requestId, behavior: reply.behavior, revision: emailRevision });
      if (!waiting) return deps.respond({ auth: OWNER, threadId, requestId, ...reply, lineVia });
      const { error, outcome } = waiting.body as { error?: string; outcome?: string };
      return error ? { ok: false, error } : outcome === "unavailable" ? { ok: false, error: "This is no longer waiting." } : { ok: true };
    },
  };
}
