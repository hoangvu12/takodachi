import { describe, expect, it } from "vite-plus/test";

import type { Message } from "@/state/store";
import { landedReply, LINE_BACK_AFTER_REPLY_MS, PHONE_LINE_BACK_AFTER_REPLY_MS, replyHidesLine, sendNotYetDelivered, showWorkingDots } from "./turn-tail";

const msg = (m: Partial<Message>): Message => ({ id: "m1", role: "bot", kind: "text", at: 1, ...m });

describe("showWorkingDots", () => {
  it("hides the dots when the bot is idle", () => {
    expect(showWorkingDots(false, msg({ role: "user" }))).toBe(false);
  });

  it("shows the dots while a turn runs with nothing settled yet", () => {
    expect(showWorkingDots(true, undefined)).toBe(true);
    expect(showWorkingDots(true, msg({ role: "user" }))).toBe(true);
    expect(showWorkingDots(true, msg({ kind: "activity" }))).toBe(true);
    expect(showWorkingDots(true, msg({ kind: "options" }))).toBe(true);
  });

  it("stays through the bot's words in the middle of a turn: a sentence is not the turn's end", () => {
    expect(showWorkingDots(true, msg({}))).toBe(true);
  });

  it("keeps the dots hidden after the reply settles and the turn has ended, while busy winds down", () => {
    expect(showWorkingDots(true, msg({}), true)).toBe(false);
  });

  it("an ended turn hides nothing a newer row says is running", () => {
    expect(showWorkingDots(true, msg({ role: "user" }), true)).toBe(true);
    expect(showWorkingDots(true, msg({ kind: "activity" }), true)).toBe(true);
  });
});

describe("a landed reply and the working line", () => {
  const ask = msg({ id: "ask", role: "user" });
  const reply = msg({ id: "reply", from: { botId: "a", name: "A", color: "blue" } });
  const tool = msg({ id: "tool", kind: "activity" });

  it("finds the bot's words after the person's newest message", () => {
    expect(landedReply([ask, reply])).toBe(reply);
    expect(landedReply([ask, reply, tool])).toBe(reply);
    expect(landedReply([reply, ask])).toBeUndefined();
  });

  it("does not take words said on a call for a reply in the chat", () => {
    expect(landedReply([ask, msg({ via: "call" })])).toBeUndefined();
  });

  it("hides the line in the frame the reply lands, whatever the engine still calls the turn", () => {
    for (const phase of [undefined, "friendly:generic", "friendly:thinking", "friendly:chat.typing"]) {
      expect(replyHidesLine(0, phase)).toBe(true);
    }
    expect(replyHidesLine(null, "friendly:chat.typing"), "no reply yet").toBe(false);
  });

  it("lets the line back for a named step, or once the turn has run on a while", () => {
    expect(replyHidesLine(0, "friendly:code")).toBe(false);
    expect(replyHidesLine(LINE_BACK_AFTER_REPLY_MS - 1, "friendly:generic")).toBe(true);
    expect(replyHidesLine(LINE_BACK_AFTER_REPLY_MS, "friendly:generic")).toBe(false);
  });

  it("on the phone keeps the line away through a turn's wrap-up, and brings it back for a bot still thinking long after", () => {
    expect(replyHidesLine(LINE_BACK_AFTER_REPLY_MS, "friendly:thinking", true)).toBe(true);
    expect(replyHidesLine(PHONE_LINE_BACK_AFTER_REPLY_MS - 1, "friendly:thinking", true)).toBe(true);
    expect(replyHidesLine(PHONE_LINE_BACK_AFTER_REPLY_MS, "friendly:thinking", true)).toBe(false);
    expect(replyHidesLine(Infinity, "friendly:thinking", true), "a reply that landed before the chat was opened").toBe(false);
    expect(replyHidesLine(0, "friendly:code", true), "a named step").toBe(false);
  });
});

describe("sendNotYetDelivered", () => {
  it("holds while the newest words are still on their way and the server has not started the turn", () => {
    expect(sendNotYetDelivered(true, { id: "optimistic-abc" })).toBe(true);
    expect(sendNotYetDelivered(true, { id: "m1" }), "the server has the message").toBe(false);
    expect(sendNotYetDelivered(false, { id: "optimistic-abc" }), "the turn is running").toBe(false);
    expect(sendNotYetDelivered(true, undefined)).toBe(false);
  });
});
