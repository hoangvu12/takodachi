import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import type { OptionCardData } from "../../packages/shared/wire.ts";
import { createScriptLists, type HeldCall, type HeldOutcome, type ScriptListsDeps } from "./script-lists.ts";

let dir: string;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  dir = mkdtempSync(join(tmpdir(), "script-lists-"));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

const bot = { id: "b1", name: "Scout", color: "teal" as const, notifications: false };
const call = (name: string): HeldCall => ({ kind: "action", action: "bot.delete", input: { id: name }, title: "Delete a bot", text: `bot: ${name}`, staysBehind: "" });

function place(outcomeOf: (name: string) => HeldOutcome | Promise<HeldOutcome>) {
  const rows: Array<{ id: string; card: OptionCardData }> = [];
  const store = {
    appendMessage: (_threadId: string, { card }: { card: OptionCardData }) => { const row = { id: `m${rows.length + 1}`, card }; rows.push(row); return row; },
    bot: () => bot,
    messagesFor: () => rows,
    patchMessage: (_threadId: string, id: string, { card }: { card: OptionCardData }) => { rows.find((row) => row.id === id)!.card = card; },
    onChange: () => () => {},
  } as unknown as ScriptListsDeps["store"];
  const done: string[] = [], turns: string[] = [];
  const start = () => {
    const lists = createScriptLists({
      store, dataDir: dir, notify: () => {}, cannotStartNow: () => false,
      startTurn: async (_botId, threadId) => { turns.push(threadId); },
      run: async (_by, held) => { const name = held.text.replace("bot: ", ""); done.push(name); return outcomeOf(name); },
    });
    lists.start();
    return lists;
  };
  const card = () => rows[0]!.card;
  return { start, card, done, turns, settled: () => vi.advanceTimersByTimeAsync(1_000), tap: (lists: ReturnType<typeof start>, behavior: "allow" | "deny" | "answer") => lists.answer({ threadId: "t1", requestId: card().requestId!, behavior }) };
}

const show = (lists: ReturnType<typeof createScriptLists>, names: string[]) => lists.show({ bot, threadId: "t1", calls: names.map(call) });

it("waits through a restart, then runs in order past a failure and tells the bot once what became of each", async () => {
  const at = place((name) => {
    if (name === "Lost") throw new Error("connection closed");
    return name === "Busy" ? { state: "failed", error: "It is working." } : { state: "done" };
  });
  show(at.start(), ["One", "Busy", "Lost", "Two"]);
  const lists = at.start();
  await at.settled();
  expect([at.done, at.turns, at.card().answered]).toEqual([[], [], undefined]);

  expect(at.tap(lists, "allow")).toMatchObject({ status: 200 });
  expect(at.tap(lists, "allow")).toMatchObject({ body: { alreadySettled: true } });
  await at.settled();
  expect(at.done).toEqual(["One", "Busy", "Lost", "Two"]);
  expect(at.card().scriptList!.items.map(({ state, error }) => [state, error])).toEqual([["done", undefined], ["failed", "It is working."], ["unknown", undefined], ["done", undefined]]);
  expect(at.turns).toEqual(["t1"]);
  const news = lists.takeNews("t1");
  expect(news).toContain("2. Delete a bot: bot: Busy -> not done: It is working.");
  expect(news).toContain("3. Delete a bot: bot: Lost -> nothing confirmed whether it happened.");
  lists.onTurnEnd("t1", true);
  await at.settled();
  expect([lists.takeNews("t1"), at.turns]).toEqual(["", ["t1"]]);
});

it("runs none after a no, and the bot hears of it in its next turn", async () => {
  const at = place(() => ({ state: "done" })), lists = at.start();
  show(lists, ["One", "Two"]);
  at.tap(lists, "deny");
  await at.settled();
  expect([at.done, at.turns, at.card().answered]).toEqual([[], [], "deny"]);
  expect(lists.takeNews("t1")).toContain("none of it was done:\n1. Delete a bot: bot: One\n2. Delete a bot: bot: Two");
});

it("does not go on after a restart in the middle, and says which one may have happened", async () => {
  const at = place((name) => (name === "Two" ? new Promise(() => {}) : { state: "done" })), before = at.start();
  show(before, ["One", "Two", "Three"]);
  at.tap(before, "allow");
  await at.settled();
  at.start();
  await at.settled();
  expect(at.done).toEqual(["One", "Two"]);
  expect(at.card().scriptList!.items.map(({ state }) => state)).toEqual(["done", "unknown", "failed"]);
});
