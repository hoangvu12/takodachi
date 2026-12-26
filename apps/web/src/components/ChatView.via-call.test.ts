import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it, vi } from "vite-plus/test";
import type { Bot, InstanceInfo, Message } from "@/state/store";

vi.hoisted(() => {
  vi.stubGlobal("window", {});
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
});
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return { ...original, useStore: () => ({
    state: { ...original.initialState, instances: [{ instanceId: "test", driverKind: "codex", displayName: "Test", snapshot: { state: "available" } } as InstanceInfo] },
    dispatch: vi.fn(),
  }) };
});
vi.mock("./DesktopCapabilities", async (importOriginal) => ({
  ...await importOriginal<typeof import("./DesktopCapabilities")>(),
  useDesktopCapabilities: () => ({ capabilities: { dictation: { available: false }, host: { packaged: true, platform: "other" } }, ready: true }),
}));
vi.mock("./ModelPicker", () => ({ ModelPicker: () => createElement("span") }));
vi.mock("./ApprovalModeSelector", () => ({ ApprovalModeSelector: () => createElement("span") }));

const { ChatView } = await import("./ChatView");
const { forgetTurnStatuses, noteTurnEvent } = await import("@/state/turn-status");
const { resetLandedReplies } = await import("@/hooks/use-landed-reply");
afterAll(() => vi.unstubAllGlobals());

const message = (id: string, text: string, extra: Partial<Message> = {}): Message =>
  ({ id, role: "user", kind: "text", text, at: 1_700_000_000_000, ...extra }) as Message;

const bot = (messages: Message[]): Bot => ({
  id: "bot", threadId: "t1", name: "Pepper", title: "", description: "", color: "green",
  notifications: true, unread: false, busy: false, messages,
  modelSelection: { instanceId: "test", model: "m" },
});

describe("what was said on a call", () => {
  it("is no message in the chat, whoever said it", () => {
    const markup = renderToStaticMarkup(createElement(ChatView, {
      bot: bot([message("m1", "typed words"), message("m2", "spoken words", { via: "call" }), message("m3", "words the bot said aloud", { role: "bot", via: "call" })]),
    }));
    expect(markup).toContain("typed words");
    expect(markup).not.toContain("spoken words");
    expect(markup).not.toContain("words the bot said aloud");
  });

  it("draws a finished call's row as its record, without the task handed over on it", () => {
    const markup = renderToStaticMarkup(createElement(ChatView, {
      bot: bot([
        message("m1", "spoken words", { via: "call", callId: "c1" }),
        message("r1", "call with Pepper · 0:42", {
          role: "bot",
          kind: "call",
          call: { callId: "c1", botId: "bot", client: "ios", startedAt: 1_700_000_000_000, endedAt: 1_700_000_042_000, seconds: 42, endReason: "hung-up" },
        }),
      ]),
    }));
    expect(markup).toContain('data-testid="call-record"');
    expect(markup).toContain("Call with Pepper");
    expect(markup).not.toContain("spoken words");
    expect(markup).not.toContain("call with Pepper · 0:42");
  });
});

describe("a chat app's lines", () => {
  const draw = (messages: Message[]) => renderToStaticMarkup(createElement(ChatView, { bot: bot(messages) }));

  it("says which words came from a chat app and which answers went there", () => {
    const markup = draw([
      message("m1", "typed words"), message("b1", "typed answer", { role: "bot" }),
      message("m2", "words from afar", { via: "telegram" }), message("b2", "answer sent", { role: "bot", via: "telegram" }),
      message("m3", "more from afar", { via: "discord" }), message("b3", "answer lost", { role: "bot", notSent: "discord" }),
    ]);
    const inOrder = ["typed words", "typed answer", "words from afar", ">From Telegram<", "answer sent", ">Sent to Telegram<", "more from afar", ">From Discord<", "answer lost", ">Not sent to Discord<"];
    const places = inOrder.map((text) => markup.indexOf(text));
    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((a, b) => a - b));
    expect(markup.match(/>(From|Sent to|Not sent to) (Telegram|Discord)</g)).toHaveLength(4);
  });

  it("says it once under answers in a row, and again when one of them did not arrive", () => {
    const answers = (last: Partial<Message>) => draw([
      message("m1", "words from afar", { via: "telegram" }),
      message("b1", "first answer", { role: "bot", via: "telegram", requestMessageId: "m1" }), message("b2", "second answer", { role: "bot", requestMessageId: "m1", ...last }),
    ]);
    const arrived = answers({ via: "telegram" });
    expect(arrived.match(/Sent to Telegram/g)).toHaveLength(1);
    expect(arrived.indexOf("Sent to Telegram")).toBeGreaterThan(arrived.indexOf("second answer"));
    const lost = answers({ notSent: "telegram" });
    expect(lost.match(/>(Sent|Not sent) to Telegram</g)).toEqual([">Sent to Telegram<", ">Not sent to Telegram<"]);
  });

  it("names who wrote in a group", () => {
    const markup = draw([message("m1", "which book is next?", { via: "telegram", sender: { name: "Robin" } })]);
    expect(markup.indexOf(">Robin<")).toBeGreaterThan(-1);
    expect(markup.indexOf(">Robin<")).toBeLessThan(markup.indexOf("which book is next?"));
  });
});

describe("a call's record at the end of a chat that is still working", () => {
  const record = message("r1", "call with Pepper · 0:42", {
    role: "bot",
    kind: "call",
    call: { callId: "c1", botId: "bot", client: "ios", startedAt: 1_700_000_000_000, endedAt: 1_700_000_042_000, seconds: 42, endReason: "hung-up" },
  });
  const spoken = message("m1", "run the tests", { via: "call", callId: "c1" });
  const drawWorking = (messages: Message[]) =>
    resetLandedReplies() ?? renderToStaticMarkup(createElement(ChatView, { bot: { ...bot(messages), busy: true } }));

  it("keeps naming the step that is running when the call ended under it", () => {
    const markup = drawWorking([
      spoken,
      message("a1", "", { role: "bot", kind: "activity", requestMessageId: "m1", tool: { name: "Bash", spoken: "running the tests", itemId: "item-a1" } }),
      record,
    ]);
    expect(markup).toContain('data-testid="call-record"');
    expect(markup).toContain("running the tests");
  });

  it("shows no working line for a reply that settled just before the call ended, once the turn has ended", () => {
    const settled = [spoken, message("b1", "All tests pass.", { role: "bot", requestMessageId: "m1" }), record];
    forgetTurnStatuses();
    expect(drawWorking(settled), "the turn has not ended yet: the reply may be words mid-turn").toContain("data-turn-status");
    noteTurnEvent({ eventId: "end", provider: "claudeAgent", threadId: "t1", createdAt: "2026-10-23T12:00:00.000Z", turnId: "u1", type: "turn.completed", ok: true });
    const markup = drawWorking(settled);
    forgetTurnStatuses();
    expect(markup).toContain("All tests pass.");
    expect(markup).not.toContain("data-turn-status");
  });

  it("still shows the working line for a request nobody has answered yet", () => {
    const markup = drawWorking([spoken, record]);
    expect(markup).toContain("data-turn-status");
  });
});
