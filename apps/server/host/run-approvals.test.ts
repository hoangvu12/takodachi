import { rmSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { askFirst, resolveAskFirst } from "../ask-first.ts";
import { DATA_DIR } from "../config.ts";
import { closeMessageDb } from "../message-db.ts";
import { requestPeerApproval, resolvePeerComms, type ApprovalBus } from "../peer-approval.ts";
import type { RoutineRun } from "../routines.ts";
import { flushDeferredSaves } from "../save-batch.ts";
import { Store } from "../store.ts";
import { createRunApprovals } from "./run-approvals.ts";

const MINUTE = 60_000;

beforeEach(() => rmSync(DATA_DIR, { recursive: true, force: true }));
afterEach(() => { flushDeferredSaves(); closeMessageDb(); });

function world(status: RoutineRun["status"] | null = "waiting") {
  let now = Date.now();
  const store = new Store(() => ({ instanceId: "claude", model: "claude-sonnet-5" }));
  const bot = store.createBot({ name: "Pepper" }), teammate = store.createBot({ name: "Olive" });
  const bus: ApprovalBus = { store };
  const approvals = createRunApprovals({ store, now: () => now, denyEngineAsk: () => {},
    runs: () => status ? [{ threadId: bot.threadId, status }] : [],
    denyOwnAsk: (requestId) => resolvePeerComms(requestId, "deny") || resolveAskFirst(requestId, "deny") });
  const answers: string[] = [];
  const ended = new AbortController();
  void requestPeerApproval(bus, bot, teammate, "Send Olive the numbers", "ask_bot").then((answer) => answers.push(`teammate ${answer}`));
  void askFirst({ store }, bot, bot.threadId, { tool: "tako_action_card", kind: "delete-data", subject: "Delete the old chats", change: "14 chats" }, ended.signal).then((answer) => answers.push(`ask ${answer}`));
  const cards = () => store.messagesFor(bot.threadId).flatMap((message) => message.card?.requestId ? [message.card] : []);
  return {
    approvals, cards,
    pass: async (minutes: number) => { now += minutes * MINUTE; approvals.tick(); await Promise.resolve(); },
    answers: async () => { await Promise.resolve(); return answers; },
    typed: () => approvals.typedOver(bot.threadId),
    answerFirst: () => resolvePeerComms(cards()[0]!.requestId!, "allow"),
  };
}

describe("what the app's own tools ask during a routine's run", () => {
  it("is denied and shown as expired after 30 minutes, not before", async () => {
    const w = world();
    await w.pass(29);
    expect(w.cards().map((card) => card.answered)).toEqual([undefined, undefined]);
    expect(await w.answers()).toEqual([]);
    await w.pass(2);
    expect(w.cards()).toMatchObject([{ answered: "deny", expired: true }, { answered: "deny", expired: true }]);
    expect(await w.answers()).toEqual(["teammate deny", "ask deny"]);
  });

  it("stays open as long as it takes in a chat no run works in", async () => {
    const w = world(null);
    await w.pass(24 * 60);
    w.typed();
    expect(w.cards().map((card) => card.answered)).toEqual([undefined, undefined]);
  });

  it("closes as expired at once when the person writes in the chat instead", async () => {
    const w = world();
    w.typed();
    expect(w.cards()).toMatchObject([{ answered: "deny", expired: true }, { answered: "deny", expired: true }]);
    expect(await w.answers()).toEqual(["teammate deny", "ask deny"]);
  });

  it("keeps an answer the person gave in time", async () => {
    const w = world();
    w.answerFirst();
    await w.pass(31);
    expect(w.cards()[0]).toMatchObject({ answered: "allow" });
    expect(w.cards()[0]!.expired).toBeUndefined();
    expect(await w.answers()).toEqual(["teammate allow", "ask deny"]);
  });
});
