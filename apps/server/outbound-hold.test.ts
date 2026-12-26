import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { Notification } from "../../packages/shared/notification.ts";
import { flushDecisionLog, readDecisions } from "./decision-log.ts";
import { OutboundCounts } from "./outbound-counts.ts";
import { DECLINED_BEFORE, sendKey } from "../../packages/shared/declined-sends.ts";
import { APP_PURCHASE_REFUSAL, createOutboundHold, EMAIL_ALONE, holdOwnEmail, type OutboundHold, type OutboundHoldDeps } from "./outbound-hold.ts";
import { OutboundRequestService } from "./outbound-requests.ts";
import type { HeldCall } from "./script-lists.ts";

type HoldBot = Parameters<OutboundHold["hold"]>[0]["bot"];

const dirs: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  // a held send logs its decision in the background; let it land before the folder goes
  for (const dir of dirs.splice(0)) {
    await flushDecisionLog(dir);
    rmSync(dir, { recursive: true, force: true });
  }
});

const calls = [{ slug: "GOOGLEDRIVE_SHARE_FILE", arguments: { to: "ana@example.com", file: "Plan" } }];

function appCall<T extends Record<string, unknown>>(slug: string, input: T) {
  const [id, action] = slug.split("/") as [string, string];
  return { slug, arguments: input, app: { id, action, label: action, effect: "write" as const, account: "a1", connectedAt: 1, version: "1.0.0" } };
}

const EMAIL = { receiver: ["ana@example.com"], subject: "Hi", body: "Hello" };

function setup(bot: HoldBot) {
  const dataDir = mkdtempSync(join(tmpdir(), "outbound-hold-"));
  dirs.push(dataDir);
  const appended: Array<{ threadId: string; message: { id: string; card?: Record<string, unknown> } & Record<string, unknown> }> = [];
  const patches: Array<{ threadId: string; messageId: string; patch: Record<string, unknown> }> = [];
  const activity: string[] = [];
  const notified: Array<Notification | null> = [];
  const store = {
    appendMessage: (threadId: string, message: Record<string, unknown>) => {
      const row = { ...message, id: `m${appended.length + 1}` };
      appended.push({ threadId, message: row });
      return row;
    },
    bot: (id: string) => (id === bot.id ? bot : undefined),
    messagesFor: (threadId: string) => appended.filter((entry) => entry.threadId === threadId).map((entry) => entry.message),
    patchMessage: (threadId: string, messageId: string, patch: Record<string, unknown>) => {
      patches.push({ threadId, messageId, patch });
      Object.assign(appended.find((entry) => entry.message.id === messageId)!.message, patch);
      return null;
    },
    setTaskActivity: (_botId: string, _threadId: string, value: string) => {
      activity.push(`task:${value}`);
      return null;
    },
    taskByThread: () => ({ busy: true }),
  };
  const outboundRequests = new OutboundRequestService();
  const outboundCounts = new OutboundCounts(join(dataDir, "outbound-counts.json"));
  const waiting: unknown[] = [];
  const deps: OutboundHoldDeps = {
    emailCards: { ask: (email) => { waiting.push(email); return "it waits"; } },
    store: store as unknown as OutboundHoldDeps["store"],
    dataDir,
    outboundRequests,
    outboundCounts,
    holdMs: 1_000,
    notify: (notification) => notified.push(notification),
  };
  const input = { bot, threadId: "t1", tool: "GOOGLEDRIVE_SHARE_FILE", calls, opaque: false, fullAccess: false };
  return { hold: createOutboundHold(deps), waiting, dataDir, appended, patches, activity, notified, outboundRequests, outboundCounts, input };
}

const bot = (outbound: HoldBot["outbound"], notifications = true): HoldBot => ({ id: "b1", name: "Scout", color: "green", outbound, notifications });

describe("createOutboundHold", () => {
  it("allow policy under the cap approves without a card and records the row", async () => {
    const { hold, dataDir, appended, notified, input } = setup(bot({ policy: "allow", dailyCap: 2 }));
    await expect(hold.hold({ ...input, active: () => true })).resolves.toEqual({ ok: true, approved: false });
    expect(appended).toEqual([]);
    expect(notified).toEqual([]);

    hold.reserve({ ...input, approved: false });
    hold.reserve({ ...input, approved: false });
    expect(() => hold.reserve({ ...input, approved: false })).toThrow(/daily outbound limit/);

    await flushDecisionLog(dataDir);
    const rows = readDecisions(dataDir, 10);
    expect(rows.map((row) => row.rule)).toEqual(["daily-allowance:1/2", "daily-allowance:2/2"]);
    expect(rows[0]).toMatchObject({ threadId: "t1", botId: "b1", botName: "Scout", tool: "GOOGLEDRIVE_SHARE_FILE", decision: "auto-approved", source: "outbound" });

    // The cap is spent: the next hold refuses before any card.
    await expect(hold.hold({ ...input, active: () => true })).resolves.toMatchObject({ ok: false, text: expect.stringMatching(/daily limit of 2 outbound actions/) });
  });

  it("ask policy posts the card and resolves on allow", async () => {
    const { hold, dataDir, appended, activity, notified, outboundRequests, input } = setup(bot({ policy: "ask", dailyCap: 10 }));
    const pending = hold.hold({ ...input, active: () => true });

    expect(appended).toHaveLength(1);
    const card = appended[0].message;
    expect(appended[0].threadId).toBe("t1");
    expect(card).toMatchObject({
      role: "bot",
      kind: "options",
      card: {
        title: "Send on your behalf?",
        options: ["Allow", "Deny"],
        requestId: expect.any(String),
        tool: "GOOGLEDRIVE_SHARE_FILE",
        heldCode: "approval.held.outbound",
        outboundRequest: { tool: "GOOGLEDRIVE_SHARE_FILE", app: "Google Drive" },
      },
    });
    expect(card).not.toHaveProperty("from");
    expect(activity).toEqual(["task:waiting-on-you"]);
    expect(notified).toMatchObject([{ kind: "approval", botId: "b1", threadId: "t1" }]);

    const requestId = card.card!.requestId as string;
    expect(outboundRequests.resolve({ threadId: "t1", requestId, behavior: "allow" })).toEqual({ claimed: true, state: "allowed" });
    await expect(pending).resolves.toEqual({ ok: true, approved: true, approvedCardId: "m1" });
    expect(outboundRequests.pending("t1")).toEqual([]);

    await flushDecisionLog(dataDir);
    expect(readDecisions(dataDir, 10)).toMatchObject([{ requestId, decision: "card-shown", source: "outbound", tool: "GOOGLEDRIVE_SHARE_FILE" }]);
    // An approved hold lets the dispatch through without spending the allowance.
    expect(() => hold.reserve({ ...input, bot: bot({ policy: "ask", dailyCap: 10 }), approved: true })).not.toThrow();

    // A bot the user muted still posts the card, but sends no notification.
    const muted = setup(bot({ policy: "ask", dailyCap: 10 }, false));
    const mutedPending = muted.hold.hold({ ...muted.input, active: () => true });
    expect(muted.appended).toHaveLength(1);
    expect(muted.notified).toEqual([null]);
    muted.outboundRequests.resolve({ threadId: "t1", requestId: muted.appended[0].message.card!.requestId as string, behavior: "allow" });
    await expect(mutedPending).resolves.toEqual({ ok: true, approved: true, approvedCardId: "m1" });
  });

  it("a line typed while the card waits stops the wait, so the turn reads it; the card shows it is no longer waiting", async () => {
    const typed = setup(bot({ policy: "ask", dailyCap: 10 }));
    const pending = typed.hold.hold({ ...typed.input, active: () => true });
    const elsewhere = typed.outboundRequests.open({ botId: "b1", threadId: "t2", tool: "GOOGLEDRIVE_SHARE_FILE", timeoutMs: 60_000 });
    expect(typed.outboundRequests.replied("t1")).toEqual([typed.appended[0].message.card!.requestId]);
    await expect(pending).resolves.toEqual({ ok: false, text: expect.stringMatching(/wrote in the chat instead of answering the card\. Read their message/) });
    expect(typed.patches).toMatchObject([{ threadId: "t1", messageId: "m1", patch: { card: { answered: "unavailable", dismissed: true } } }]);
    expect(typed.outboundRequests.pending("t2")).toEqual([elsewhere.requestId]);
    expect(typed.outboundRequests.replied("t1")).toEqual([]);
  });

  it("deny answers the decline text; timeout marks the card unavailable", async () => {
    const denied = setup(bot(undefined));
    const pending = denied.hold.hold({ ...denied.input, active: () => true });
    const requestId = denied.appended[0].message.card!.requestId as string;
    denied.outboundRequests.resolve({ threadId: "t1", requestId, behavior: "deny" });
    await expect(pending).resolves.toEqual({ ok: false, text: expect.stringMatching(/the user declined/) });
    expect(denied.patches.map((one) => one.patch)).toEqual([{ card: expect.objectContaining({ send: expect.objectContaining({ declined: true }) }) }]);

    vi.useFakeTimers();
    const timed = setup(bot(undefined));
    const waiting = timed.hold.hold({ ...timed.input, active: () => true });
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(waiting).resolves.toEqual({ ok: false, text: expect.stringMatching(/nobody answered/) });
    expect(timed.patches).toHaveLength(1);
    expect(timed.patches[0]).toMatchObject({ threadId: "t1", messageId: timed.appended[0].message.id, patch: { card: { answered: "unavailable", dismissed: true, title: "Send on your behalf?" } } });
  });

  it("reserve refuses when the hold was not approved and the policy is ask", async () => {
    const { hold, input } = setup(bot({ policy: "ask", dailyCap: 10 }));
    expect(() => hold.reserve({ ...input, fullAccess: false, approved: false })).toThrow(/outbound policy changed/);
  });
});

describe("Full access with no sending rule of its own", () => {
  const send = async (held: ReturnType<typeof setup>) => {
    const answer = await held.hold.hold({ ...held.input, fullAccess: true, active: () => true });
    if (answer.ok) held.hold.reserve({ ...held.input, fullAccess: true, approved: answer.approved });
    return answer;
  };

  it("sends 25 a day without a card and refuses the 26th, sending nothing", async () => {
    const held = setup(bot(undefined));
    for (let sent = 0; sent < 25; sent++) await expect(send(held)).resolves.toEqual({ ok: true, approved: false });
    await expect(send(held)).resolves.toEqual({ ok: false, text: expect.stringMatching(/did not send this\. Scout has reached its daily limit of 25 outbound actions at “Just do it”\. Tell the user it was not sent/) });
    expect(held.appended, "never a card").toEqual([]);
    expect(held.notified).toEqual([]);
    expect(held.outboundRequests.pending("t1")).toEqual([]);
    // A send that passed the hold just before the 25th was spent is still stopped at dispatch.
    expect(() => held.hold.reserve({ ...held.input, fullAccess: true, approved: false })).toThrow(/daily outbound limit\. Nothing was sent/);
    await flushDecisionLog(held.dataDir);
    const rules = readDecisions(held.dataDir, 100).map((row) => row.rule);
    expect(rules[0]).toBe("full-access:1/25");
    expect(rules[24]).toBe("full-access:25/25");
    expect(rules[25]).toBe("full-access-cap:25");
  });

  it("starts the count again the next day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 4, 23, 30));
    const held = setup(bot(undefined));
    for (let sent = 0; sent < 25; sent++) await send(held);
    await expect(send(held)).resolves.toMatchObject({ ok: false });
    vi.setSystemTime(new Date(2026, 10, 5, 0, 5));
    await expect(send(held)).resolves.toEqual({ ok: true, approved: false });
    await flushDecisionLog(held.dataDir);
    expect(readDecisions(held.dataDir, 100).map((row) => row.rule).at(-1)).toBe("full-access:1/25");
  });

  it("keeps a stored rule exactly as set: ask still asks, allow keeps its own cap", async () => {
    const asking = setup(bot({ policy: "ask", dailyCap: 100 }));
    const pending = asking.hold.hold({ ...asking.input, fullAccess: true, active: () => true });
    expect(asking.appended).toHaveLength(1);
    asking.outboundRequests.resolve({ threadId: "t1", requestId: asking.appended[0].message.card!.requestId as string, behavior: "allow" });
    await expect(pending).resolves.toEqual({ ok: true, approved: true, approvedCardId: "m1" });

    const allowing = setup(bot({ policy: "allow", dailyCap: 30 }));
    for (let sent = 0; sent < 30; sent++) await expect(send(allowing)).resolves.toEqual({ ok: true, approved: false });
    await expect(send(allowing)).resolves.toEqual({ ok: false, text: expect.stringMatching(/daily limit of 30 outbound actions\. Tell the user it was not sent, and ask them to raise the limit/) });
  });

  it("counts a call it cannot inspect too, and never turns it into a card", async () => {
    const held = setup(bot(undefined));
    for (let sent = 0; sent < 25; sent++) await held.hold.hold({ ...held.input, opaque: true, fullAccess: true, active: () => true }).then((answer) => answer.ok && held.hold.reserve({ ...held.input, opaque: true, fullAccess: true, approved: false }));
    await expect(held.hold.hold({ ...held.input, opaque: true, fullAccess: true, active: () => true })).resolves.toMatchObject({ ok: false });
    expect(held.appended).toEqual([]);
  });
});

describe("purchases and emails on their own cards", () => {
  const requestOf = (held: ReturnType<typeof setup>) => held.appended.at(-1)!.message.card!.requestId as string;

  it("an app call that buys is refused until the person confirms its order summary, at Full access and under a daily allowance", async () => {
    for (const rule of [undefined, { policy: "allow" as const, dailyCap: 25 }]) {
      const held = setup(bot(rule));
      const order = [{ slug: "SHOPIFY_CREATE_ORDER", arguments: { line_items: [{ title: "Mug", quantity: 2 }] } }];
      await expect(held.hold.hold({ ...held.input, tool: "SHOPIFY_CREATE_ORDER", calls: order, fullAccess: true, active: () => true }))
        .resolves.toEqual({ ok: false, text: APP_PURCHASE_REFUSAL });
      expect(held.appended, "no card without the order summary").toEqual([]);
      expect(() => held.hold.reserve({ ...held.input, tool: "SHOPIFY_CREATE_ORDER", calls: order, fullAccess: true, approved: false })).toThrow(/Ask for approval again/);
    }
  });

  it("a confirmed order summary lets one app call that buys go ahead, once", async () => {
    const held = setup(bot(undefined));
    const order = [{ slug: "SHOPIFY_CREATE_ORDER", arguments: { line_items: [{ title: "Mug", quantity: 2 }] } }];
    const summary = { merchant: "Acme", items: [{ name: "Mug", quantity: 2, price: "$9.00" }], total: "$23.00" };
    const confirming = held.hold.confirmPurchase({ bot: bot(undefined), threadId: "t1", summary, active: () => true });
    expect(held.appended[0]?.message.card).toMatchObject({ title: "Confirm purchase", options: ["Confirm purchase", "Cancel"], purchase: summary });
    held.outboundRequests.resolve({ threadId: "t1", requestId: requestOf(held), behavior: "allow" });
    await confirming;
    const buy = { ...held.input, tool: "SHOPIFY_CREATE_ORDER", calls: order, fullAccess: false };
    await expect(held.hold.hold({ ...buy, threadId: "t2", active: () => true }), "another conversation").resolves.toMatchObject({ ok: false });
    await expect(held.hold.hold({ ...buy, active: () => true })).resolves.toEqual({ ok: true, approved: true });
    expect(() => held.hold.reserve({ ...buy, approved: true })).not.toThrow();
    await expect(held.hold.hold({ ...buy, active: () => true }), "the pass is spent").resolves.toEqual({ ok: false, text: APP_PURCHASE_REFUSAL });
    expect(held.appended).toHaveLength(1);
  });

  it("a cancelled order summary lets nothing through, and a confirmation runs out", async () => {
    vi.useFakeTimers();
    const held = setup(bot(undefined));
    const order = [{ slug: "STRIPE_CREATE_PAYMENT_INTENT", arguments: { amount: 500 } }];
    const summary = { merchant: "Acme", items: [{ name: "Mug", quantity: 1 }], total: "$5.00" };
    const cancelled = held.hold.confirmPurchase({ bot: bot(undefined), threadId: "t1", summary, active: () => true });
    held.outboundRequests.resolve({ threadId: "t1", requestId: requestOf(held), behavior: "deny" });
    await expect(cancelled).resolves.toMatchObject({ ok: false });
    await expect(held.hold.hold({ ...held.input, tool: order[0]!.slug, calls: order, active: () => true })).resolves.toEqual({ ok: false, text: APP_PURCHASE_REFUSAL });
    const confirmed = held.hold.confirmPurchase({ bot: bot(undefined), threadId: "t1", summary, active: () => true });
    held.outboundRequests.resolve({ threadId: "t1", requestId: requestOf(held), behavior: "allow" });
    await confirmed;
    vi.advanceTimersByTime(11 * 60_000);
    await expect(held.hold.hold({ ...held.input, tool: order[0]!.slug, calls: order, active: () => true })).resolves.toEqual({ ok: false, text: APP_PURCHASE_REFUSAL });
  });

  it("an email from the person's own mailbox goes on a card that waits, with its sender, its files and what it answers", async () => {
    const held = setup(bot(undefined));
    const call = { slug: "EMAIL_SEND_MESSAGE", arguments: { to: ["ana@example.com"], subject: "Friday", text: "See you at 5.", attachments: ["/work/plan.pdf"] } };
    const files = [{ filename: "plan.pdf", path: "/work/plan.pdf", size: 2048, sha256: "x" }];
    const send = { threadId: "t1", call, mail: { files, ownMailbox: "me@shop.example", inReplyToId: "<1@x>", reviewOverrides: { app: "me@shop.example", from: "me@shop.example", inReplyTo: "Lunch · ana@example.com" } }, fullAccess: true, active: () => true };
    await expect(holdOwnEmail(held.hold, { ...send, bot: bot(undefined) })).resolves.toEqual({ ok: false, waits: true, text: "it waits" });
    expect(held.waiting).toMatchObject([{
      threadId: "t1", call, files, ownMailbox: "me@shop.example", inReplyToId: "<1@x>",
      review: { app: "me@shop.example", from: "me@shop.example", inReplyTo: "Lunch · ana@example.com", to: ["ana@example.com"], subject: "Friday", body: "See you at 5.", files: [{ name: "plan.pdf", size: 2048 }] },
    }]);
    expect(held.outboundCounts.today("b1"), "not yet sent").toBe(0);

    await expect(holdOwnEmail(held.hold, { ...send, bot: { ...bot({ policy: "allow", dailyCap: 1 }), emailReview: false } }), "review switched off").resolves.toEqual({ ok: true });
    expect(held.waiting).toHaveLength(1);
    expect(held.outboundCounts.today("b1")).toBe(1);
    await expect(holdOwnEmail(held.hold, { ...send, bot: { ...bot({ policy: "allow", dailyCap: 1 }), emailReview: false } }), "the day is spent").resolves.toEqual({ ok: false, text: expect.stringMatching(/daily limit of 1/) });
  });

  it("keeps a script's email from the person's own mailbox for the end, whole, and shows no card yet", async () => {
    const held = setup(bot(undefined)), kept: HeldCall[] = [];
    const call = { slug: "EMAIL_SEND_MESSAGE", arguments: { to: ["ana@example.com"], subject: "Friday", text: "See you at 5." } };
    const mail = { files: [], ownMailbox: "me@shop.example", inReplyToId: "<1@x>", reviewOverrides: { app: "me@shop.example", from: "me@shop.example" } };
    await expect(holdOwnEmail(held.hold, { bot: bot(undefined), threadId: "t1", call, mail, fullAccess: false, active: () => true, holdForScriptEnd: (one) => kept.push(one) })).resolves.toEqual({ ok: false, waits: true, text: '{"queued":true}' });
    expect(kept).toMatchObject([{ kind: "send", call, title: "Send an email from me@shop.example", email: { ownMailbox: "me@shop.example", inReplyToId: "<1@x>" } }]);
    expect(kept[0]!.text).toContain("See you at 5.");
    expect([held.waiting, held.appended, held.outboundCounts.today("b1")]).toEqual([[], [], 0]);
  });

  it("an app's email goes on its card with what was read from the mailbox: who a reply goes to, or the whole saved draft", async () => {
    const reply = appCall("gmail/gmail_reply_to_thread", { message_id: "m1", reply_type: "reply", body: "Yes" });
    const answered = setup(bot(undefined));
    await answered.hold.hold({ ...answered.input, calls: [reply], active: () => true, emailDetails: async () => ({ files: [], reviewOverrides: { to: ["ana@example.com"], from: "me@example.com", inReplyTo: "Lunch · ana@example.com" } }) });
    expect(answered.waiting).toMatchObject([{ call: reply, review: { app: "Gmail", reply: true, to: ["ana@example.com"], from: "me@example.com", inReplyTo: "Lunch · ana@example.com", body: "Yes" } }]);

    const draft = { app: "Gmail", to: ["sam@example.com"], subject: "Friday", body: "See you at 5.", files: [{ name: "plan.pdf" }], draft: true as const };
    const saved = setup(bot(undefined));
    await saved.hold.hold({ ...saved.input, calls: [appCall("gmail/gmail_send_draft", { draft_id: "r-1" })], active: () => true, emailDetails: async () => ({ files: [], savedDraft: draft }) });
    expect(saved.waiting).toMatchObject([{ review: draft }]);
  });

  it("an email whose turn ended while its mailbox was read makes no card", async () => {
    const held = setup(bot(undefined));
    let live = true;
    await expect(held.hold.hold({ ...held.input, calls: [appCall("gmail/gmail_send_draft", { draft_id: "r-1" })], active: () => live, emailDetails: async () => { live = false; return { files: [] }; } }))
      .resolves.toEqual({ ok: false, text: expect.stringMatching(/already ended/) });
    expect(held.waiting).toEqual([]);
  });

  it("a message below Full access shows where it goes and its text, and goes out as the person edited it", async () => {
    const held = setup(bot(undefined));
    const args: Record<string, unknown> = { to: "+15551234567", text: "On my way", phone_number_id: "1" };
    const pending = held.hold.hold({ ...held.input, tool: "whatsapp/sendMessage", calls: [appCall("whatsapp/sendMessage", args)], active: () => true });
    expect(held.appended[0]?.message.card).toMatchObject({
      title: "Send this message?", subtitle: "To +15551234567\n\nOn my way", options: ["Send", "Don't send"],
      messageReview: { app: "WhatsApp", to: "+15551234567", text: "On my way" },
    });
    expect(held.outboundRequests.resolve({ threadId: "t1", requestId: requestOf(held), behavior: "allow", edits: { body: "email-shaped" } })).toEqual({ claimed: true, state: "denied" });
    await expect(pending).resolves.toMatchObject({ ok: false });
    expect(args.text).toBe("On my way");

    const again = setup(bot(undefined));
    const sent = again.hold.hold({ ...again.input, tool: "whatsapp/sendMessage", calls: [appCall("whatsapp/sendMessage", args)], active: () => true });
    again.outboundRequests.resolve({ threadId: "t1", requestId: requestOf(again), behavior: "allow", edits: { text: "Running 10 late" } });
    await expect(sent).resolves.toMatchObject({ ok: true, approved: true });
    expect(args).toEqual({ to: "+15551234567", text: "Running 10 late", phone_number_id: "1" });
    expect(again.patches.at(-1)!.patch.card).toMatchObject({ messageReview: { text: "Running 10 late" }, subtitle: "To +15551234567\n\nRunning 10 late" });
  });

  it("app-formatted text goes out only as the bot wrote it", async () => {
    const held = setup(bot(undefined));
    const calls = [appCall("microsoft_teams/microsoft_teams_post_chat_message", { chatId: "19:abc", content: "<p>Hi</p>", contentType: "html" })];
    const pending = held.hold.hold({ ...held.input, tool: calls[0]!.slug, calls, active: () => true });
    held.outboundRequests.resolve({ threadId: "t1", requestId: requestOf(held), behavior: "allow", edits: { text: "Changed" } });
    await expect(pending).resolves.toMatchObject({ ok: false, text: expect.stringMatching(/formatted for the app/) });
    expect(calls[0]!.arguments.content).toBe("<p>Hi</p>");
  });

  it("by default (Full access, no sending rule) a message sends without a card, an email waits on its card", async () => {
    const held = setup(bot(undefined));
    const slack = [appCall("slack/slack_post_message", { channel: "launch", text: "Hi" })];
    await expect(held.hold.hold({ ...held.input, tool: "slack/slack_post_message", calls: slack, fullAccess: true, active: () => true })).resolves.toEqual({ ok: true, approved: false });
    expect(held.appended).toEqual([]);
    await expect(held.hold.hold({ ...held.input, fullAccess: true, calls: [appCall("gmail/gmail_send_email", EMAIL)], active: () => true })).resolves.toEqual({ ok: false, waits: true, text: "it waits" });
    expect(held.waiting).toMatchObject([{ review: { to: ["ana@example.com"], subject: "Hi", body: "Hello" } }]);
    await flushDecisionLog(held.dataDir);
  });

  it("an email goes out in a call of its own, whatever the bot's rule: anything beside it sends nothing and shows no card", async () => {
    const mail = appCall("gmail/gmail_send_email", EMAIL);
    const post = appCall("twitter/create-tweet", { text: "We launched." });
    const order = { slug: "SHOPIFY_CREATE_ORDER", arguments: { line_items: [{ title: "Mug", quantity: 2 }] } };
    for (const [batch, nonSendingCalls] of [[[mail, { ...mail }], 0], [[post, mail], 0], [[order, mail], 0], [[mail], 1]] as const) {
      for (const [rule, fullAccess] of [[undefined, true], [undefined, false], [{ policy: "allow", dailyCap: 5 }, true]] as const) {
        const held = setup(bot(rule));
        await expect(held.hold.hold({ ...held.input, calls: [...batch], nonSendingCalls, fullAccess, active: () => true })).resolves.toEqual({ ok: false, text: EMAIL_ALONE });
        expect(held.appended).toEqual([]);
        expect(() => held.hold.reserve({ ...held.input, calls: [...batch, ...(nonSendingCalls ? [post] : [])], fullAccess, approved: false })).toThrow(/Ask for approval again/);
        await flushDecisionLog(held.dataDir);
      }
    }
  });

  it("the person's switch decides whether an email waits: on holds it under an allowance, off lets it follow the sending rule", async () => {
    const email = [appCall("gmail/gmail_send_email", EMAIL)];
    const send = (person: HoldBot, fullAccess: boolean, sent = email) => {
      const held = setup(person);
      return { held, answer: held.hold.hold({ ...held.input, calls: sent, fullAccess, active: () => true }) };
    };
    const allow = { policy: "allow" as const, dailyCap: 5 };
    for (const [person, full] of [[{ ...bot(allow), emailReview: true }, true], [{ ...bot({ policy: "ask", dailyCap: 5 }), emailReview: false }, true], [{ ...bot(undefined), emailReview: false }, false]] as const) {
      const { held, answer } = send(person, full);
      await expect(answer).resolves.toMatchObject({ ok: false, waits: true });
      expect(held.waiting).toMatchObject([{ review: { to: ["ana@example.com"] } }]);
      expect(() => held.hold.reserve({ ...held.input, bot: person, calls: email, fullAccess: full, approved: false })).toThrow(/Ask for approval again/);
    }
    for (const person of [{ ...bot(undefined), emailReview: false }, { ...bot(allow), emailReview: false }]) {
      const { held, answer } = send(person, true);
      await expect(answer).resolves.toEqual({ ok: true, approved: false });
      held.hold.reserve({ ...held.input, bot: person, calls: email, fullAccess: true, approved: false });
      expect(held.outboundCounts.today("b1")).toBe(1);
    }
    const { held, answer } = send({ ...bot(allow), emailReview: false }, true, [appCall("gmail/gmail_send_email", { ...EMAIL, reply_to: "other@example.com" })]);
    await expect(answer, "an email the card can't show whole").resolves.toMatchObject({ ok: false, waits: true });
    expect(held.waiting).toMatchObject([{ review: null }]);
  });

  it("a card says sent only once the app answered, and never when nothing went out", async () => {
    const calls = [appCall("whatsapp/sendMessage", { to: "+15551234567", text: "On my way" })];
    const send = async (active: () => boolean) => {
      const held = setup(bot(undefined));
      const answer = held.hold.hold({ ...held.input, calls, active });
      expect(held.appended[0]!.message.card).not.toHaveProperty("sendResult");
      held.outboundRequests.resolve({ threadId: "t1", requestId: requestOf(held), behavior: "allow" });
      return { held, answer: await answer, result: () => held.appended[0]!.message.card!.sendResult };
    };
    const went = await send(() => true);
    expect(went.result()).toEqual({ state: "sending" });
    went.held.hold.showSendResult("t1", went.answer.ok ? went.answer.approvedCardId : undefined, { state: "sent" });
    expect(went.result()).toEqual({ state: "sent" });
    let live = true;
    const stopped = send(() => live);
    live = false;
    expect(await stopped).toMatchObject({ answer: { ok: false } });
    expect((await stopped).result()).toEqual({ state: "failed" });
  });

  it("an email allowance the person set still sends on its own", async () => {
    const held = setup(bot({ policy: "allow", dailyCap: 5 }));
    const send = [appCall("gmail/gmail_send_email", EMAIL)];
    await expect(held.hold.hold({ ...held.input, calls: send, fullAccess: true, active: () => true })).resolves.toEqual({ ok: true, approved: false });
    expect(held.appended).toEqual([]);
  });

  it("confirm_purchase waits on its summary card", async () => {
    const held = setup(bot(undefined));
    const summary = { merchant: "Acme", items: [{ name: "Kettle", quantity: 1, price: "$40.00" }], total: "$45.00", shipping: "$5.00", paymentMethod: "Visa •••• 4242", address: "1 Main St" };
    const pending = held.hold.confirmPurchase({ bot: bot(undefined), threadId: "t1", summary, active: () => true });
    expect(held.appended[0]?.message.card).toMatchObject({ title: "Confirm purchase", purchase: summary, tool: "confirm_purchase" });
    held.outboundRequests.resolve({ threadId: "t1", requestId: requestOf(held), behavior: "allow" });
    await expect(pending).resolves.toMatchObject({ ok: true, approved: true });
    expect(held.outboundRequests.pending("t1")).toEqual([]);
  });
});

describe("a declined send is final for the chat", () => {
  it.each([
    ["the bot may send on its own", { policy: "allow" as const, dailyCap: 1 }, false],
    ["the bot runs at Full access", undefined, true],
  ])("asks on a new card once the person writes again, even when %s", async (_, outbound, fullAccess) => {
    const sender = bot({ policy: "ask", dailyCap: 10 });
    const state = setup(sender);
    const first = state.hold.hold({ ...state.input, active: () => true });
    state.outboundRequests.resolve({ threadId: "t1", requestId: state.appended[0]!.message.card!.requestId as string, behavior: "deny" });
    await expect(first).resolves.toMatchObject({ ok: false });
    sender.outbound = outbound;
    const input = { ...state.input, fullAccess };
    state.appended.push({ threadId: "t1", message: { id: "m2", role: "user", kind: "text", text: "thanks" } });

    const again = state.hold.hold({ ...input, active: () => true });
    expect(state.appended[2]?.message.card).toMatchObject({ title: "Send on your behalf?" });
    state.outboundRequests.resolve({ threadId: "t1", requestId: state.appended[2]!.message.card!.requestId as string, behavior: "allow" });
    await expect(again).resolves.toMatchObject({ ok: true, approved: true });
    expect(() => state.hold.reserve({ ...input, approved: true })).not.toThrow();

    await expect(state.hold.hold({ ...input, calls: [{ slug: "GOOGLEDRIVE_SHARE_FILE", arguments: { to: "ana@example.com", file: "Budget" } }], active: () => true })).resolves.toEqual({ ok: true, approved: false });
    expect(state.appended).toHaveLength(3);
  });

  it("refuses the same content again without a card until the person asks to send it again", async () => {
    const state = setup(bot({ policy: "ask", dailyCap: 10 }));
    const first = state.hold.hold({ ...state.input, active: () => true });
    state.outboundRequests.resolve({ threadId: "t1", requestId: state.appended[0]!.message.card!.requestId as string, behavior: "deny" });
    await expect(first).resolves.toMatchObject({ ok: false });
    expect(state.appended[0]!.message.card).toMatchObject({ send: { declined: true, key: sendKey(calls) } });

    // the same words, spaced and cased differently: refused, no second card
    const again = [{ slug: "GOOGLEDRIVE_SHARE_FILE", arguments: { file: "plan ", to: "Ana@example.com" } }];
    await expect(state.hold.hold({ ...state.input, calls: again, active: () => true })).resolves.toEqual({ ok: false, text: DECLINED_BEFORE });
    expect(state.appended).toHaveLength(1);

    // other content is a new send and gets its own card
    const other = state.hold.hold({ ...state.input, calls: [{ slug: "GOOGLEDRIVE_SHARE_FILE", arguments: { to: "ana@example.com", file: "Budget" } }], active: () => true });
    expect(state.appended).toHaveLength(2);
    state.outboundRequests.resolve({ threadId: "t1", requestId: state.appended[1]!.message.card!.requestId as string, behavior: "allow" });
    await expect(other).resolves.toEqual({ ok: true, approved: true, approvedCardId: "m2" });
  });

});
