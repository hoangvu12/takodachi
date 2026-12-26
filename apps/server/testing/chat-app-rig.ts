import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerResponse } from "node:http";
import { expect } from "vite-plus/test";

import type { MessengerPlatform } from "../../../packages/shared/messengers.ts";
import { DATA_DIR } from "../config.ts";
import type { DirectSendInput } from "../direct-send.ts";
import { createEmailCards, type CardEmail, type MailOutcome } from "../email/cards.ts";
import { createAskCards } from "../host/ask-cards.ts";
import { createMessengerChats } from "../host/messenger-chats.ts";
import { createMessengerHost, type MessengerHostDeps } from "../messengers/host.ts";
import { Store, type Message } from "../store.ts";

export async function until<T>(read: () => T | undefined | null | false, ms = 8_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) expect.fail("nothing arrived in time");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export function chatAppRig(options: { env: NodeJS.ProcessEnv; hostDeps?: Partial<MessengerHostDeps> }) {
  rmSync(DATA_DIR, { recursive: true, force: true });
  let dataDir = mkdtempSync(join(tmpdir(), "tako-chat-apps-"));
  const store = new Store(() => ({ instanceId: "claude", model: "claude-sonnet-5" }));
  const bot = store.createBot({ name: "Nova" });
  const accepted: DirectSendInput[] = [];
  const answers: Array<{ threadId: string; requestId: string; behavior: string; message?: string }> = [];
  const emailsSent: CardEmail[] = [];
  const cleared: string[] = [];
  const live = new Set<string>();
  const working = new Set<string>();
  const state: { clear: "cleared" | "busy"; acceptFails: number; moved: boolean; mail: MailOutcome } = { clear: "cleared", acceptFails: 0, moved: false, mail: { outcome: "sent" } };

  const answerCard = (threadId: string, requestId: string, behavior: string, message?: string) => {
    answers.push({ threadId, requestId, behavior, ...(message === undefined ? {} : { message }) });
    const row = store.messagesFor(threadId).find((one) => one.card?.requestId === requestId)!;
    live.delete(requestId);
    store.patchMessage(threadId, row.id, { card: { ...row.card!, answered: behavior, ...(message ? { answeredText: message } : {}) } });
  };
  const emailCards = createEmailCards({
    store, dataDir, outboundCounts: { record: () => {} } as never, cannotStartNow: () => false, startTurn: async () => {},
    send: async (email) => { emailsSent.push(email); return state.mail; },
  });
  const askCards = createAskCards({
    store, name: () => bot.name, node: () => undefined, notify: () => {}, live: (_threadId, requestId) => live.has(requestId), answerNode: () => false,
    answeredIn: (threadId) => threadId,
    answerCard: async (input) => { answerCard(input.threadId, input.requestId, input.behavior, input.message); return { ok: true }; },
  });
  const open = () => createMessengerHost({
    dataDir, key: { get: () => "k".repeat(64), peek: () => "k".repeat(64) }, env: options.env, log: () => {}, retryAfterMs: [5, 5],
    bot: (id) => (id === bot.id ? { id, name: bot.name, moved: state.moved } : null),
    onStoreChange: (listener) => store.onChange(listener as never),
    saveAttachment: async (_bytes, name, mime) => ({ path: `/attachments/${name}`, kind: mime.startsWith("image/") ? "image" : "file", name }),
    readAttachment: (path) => ({ bytes: Buffer.from("report"), mime: path.endsWith(".png") ? "image/png" : "application/pdf", name: path.split("/").pop()! }),
    clear: (_botId, threadId) => { cleared.push(threadId); return state.clear; },
    ...createMessengerChats({
      store, mainThread: () => bot.threadId, threadBusy: (_botId, threadId) => working.has(threadId), typedAnswer: askCards.typed, typedOverHeldCards: () => {},
      answerWaitingCard: emailCards.answer,
      accept: async (input) => {
        if (state.acceptFails > 0) { state.acceptFails--; throw new Error("the store is not ready"); }
        accepted.push(input);
        store.appendMessage(input.threadId, { role: "user", kind: "text", text: input.text, sendId: input.sendId, via: input.via, sender: input.sender, ...(input.relayed ? { relayed: true } : {}) });
      },
      respond: async (input) => { answerCard(input.threadId, input.requestId, input.behavior, input.message); return { ok: true }; },
    }),
    ...options.hostDeps,
  });
  let host = open();
  host.start();

  return {
    get host() { return host; },
    get dataDir() { return dataDir; },
    env: options.env,
    store, bot, main: bot.threadId, accepted, answers, emailsSent, emailCards, cleared, live, working, state,
    rows: (threadId = bot.threadId) => store.messagesFor(threadId),
    write: (text: string, threadId = bot.threadId) => store.appendMessage(threadId, { role: "user", kind: "text", text }),
    reply: (text: string, extra: Partial<Message> = {}, threadId = bot.threadId) => store.appendMessage(threadId, { role: "bot", kind: "text", text, turnTerminal: true, ...extra }),
    card(card: Record<string, unknown> & { requestId: string }, threadId = bot.threadId): Message {
      live.add(card.requestId);
      return store.appendMessage(threadId, { role: "bot", kind: "options", text: "", card: { title: "", subtitle: "", options: [], ...card } });
    },
    changed: (threadId: string) => { const last = store.messagesFor(threadId).at(-1)!; store.patchMessage(threadId, last.id, {}); },
    move(away: boolean) { state.moved = away; store.patchBot(bot.id, { title: away ? "Away" : "Back" }); },
    status: (platform: MessengerPlatform) => host.status(bot.id).platforms.find((one) => one.platform === platform)!,
    async tool(body: unknown, threadId = bot.threadId): Promise<{ status: number; body: { text?: string; error?: string } }> {
      let answer: { status: number; body: { text?: string; error?: string } } | undefined;
      await host.internal({ method: "POST", path: "/api/internal/messengers", res: {} as ServerResponse, botId: bot.id, threadId,
        json: ((_res: ServerResponse, status: number, value: { text?: string; error?: string }) => { answer = { status, body: value }; }) as never, readBody: async () => body });
      return answer!;
    },
    async restart(folder = dataDir) { await host.stop(); dataDir = folder; host = open(); host.start(); },
    async close() { await host.stop(); rmSync(dataDir, { recursive: true, force: true }); },
  };
}
export type ChatAppRig = ReturnType<typeof chatAppRig>;
