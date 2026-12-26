import { describe, expect, it } from "vite-plus/test";

import type { AppCallTarget } from "../../../packages/shared/connected-apps.ts";
import type { EmailReview } from "../../../packages/shared/email-review.ts";
import { appMailDetails, sendThroughApp, type AppMailbox } from "./app-mail.ts";
import type { CardEmail, MailOutcome } from "./cards.ts";

const call = (what: string, args: Record<string, unknown>, more: Partial<AppCallTarget> = {}) => {
  const [id, action] = what.split("/") as [string, string];
  return { slug: what, arguments: args, app: { id, action, label: action, effect: "write" as const, account: "a1", connectedAt: 1, version: "1.0.0", from: "me@example.com", ...more } };
};

const mailbox = (stored: Record<string, unknown>) => ({
  runRead: async ({ action }: { action: string }) => {
    if (!(action in stored)) throw new Error("This account can't be read.");
    return stored[action];
  },
});

const person = (address: string, name = "") => ({ emailAddress: { address, name } });
const encoded = (text: string) => ({ data: Buffer.from(text).toString("base64url"), size: text.length });
const gmailDraft = (body = "See you at 5.") => ({
  id: "d1",
  message: { payload: {
    mimeType: "multipart/mixed", headers: [{ name: "to", value: "Ana <ana@example.com>, bo@example.com" }, { name: "Bcc", value: "boss@example.com" }, { name: "Subject", value: "Friday" }],
    parts: [
      { mimeType: "multipart/alternative", parts: [{ mimeType: "text/plain", body: encoded(body) }, { mimeType: "text/html", body: encoded(`<p>${body}</p>`) }] },
      { mimeType: "text/plain", filename: "notes.txt", body: { size: 2048 } },
    ],
  } },
});
const GMAIL_DRAFT: EmailReview = { app: "Gmail", from: "me@example.com", to: ["Ana <ana@example.com>", "bo@example.com"], bcc: ["boss@example.com"], subject: "Friday", body: "See you at 5.", files: [{ name: "notes.txt", size: 2048 }], draft: true };

describe("what the card of an app's email shows", () => {
  const details = (one: ReturnType<typeof call>, stored: Record<string, unknown> = {}) => appMailDetails(mailbox(stored), "b1", one, []);

  it("a Gmail reply names the message it answers and who gets it: its sender, or everyone but the person", async () => {
    const original = {
      subject: "Lunch", from: { value: [{ address: "ana@example.com", name: "Ana" }] },
      to: { value: [{ address: "Me@example.com", name: "" }, { address: "bo@example.com", name: "" }] }, cc: { value: [{ address: "cy@example.com", name: "" }] },
    };
    const reply = (type: string) => call("gmail/gmail_reply_to_thread", { message_id: "m1", reply_type: type, body: "Yes" });
    expect((await details(reply("reply"), { gmail_get_message: original })).reviewOverrides).toMatchObject({ from: "me@example.com", inReplyTo: "Lunch · Ana <ana@example.com>", to: ["Ana <ana@example.com>"] });
    expect((await details(reply("reply_all"), { gmail_get_message: original })).reviewOverrides).toMatchObject({ to: ["Ana <ana@example.com>", "bo@example.com", "cy@example.com"] });
    expect((await details(reply("reply"), { gmail_get_message: { ...original, replyTo: { value: [{ address: "list@example.com", name: "" }] } } })).reviewOverrides).toMatchObject({ to: ["list@example.com"] });
  });

  it("an Outlook reply does too", async () => {
    const original = { subject: "Lunch", from: person("ana@example.com", "Ana"), toRecipients: [person("me@example.com")], ccRecipients: [person("cy@example.com")], replyTo: [] };
    expect((await details(call("outlook/outlook_reply_to_message", { messageId: "m1", comment: "Yes" }), { outlook_get_message: original })).reviewOverrides).toMatchObject({ inReplyTo: "Lunch · Ana <ana@example.com>", to: ["Ana <ana@example.com>"] });
    expect((await details(call("outlook/outlook_reply_all_to_message", { messageId: "m1", comment: "Yes" }), { outlook_get_message: original })).reviewOverrides).toMatchObject({ to: ["Ana <ana@example.com>", "cy@example.com"] });
  });

  it("a reply whose original can't be read names nobody", async () => {
    expect((await details(call("gmail/gmail_reply_to_thread", { message_id: "m1", reply_type: "reply", body: "Yes" }))).reviewOverrides).toEqual({ from: "me@example.com" });
  });

  it("the sender is the one the email names, else the account", async () => {
    const from = async (args: Record<string, unknown>) => (await details(call("gmail/gmail_send_email", { receiver: ["ana@example.com"], subject: "Hi", body: "Hello", ...args }))).reviewOverrides?.from;
    expect(await from({})).toBe("me@example.com");
    expect(await from({ from: "sales@example.com" })).toBe("sales@example.com");
    expect(await from({ sender_name: "Mia" })).toBe("Mia <me@example.com>");
  });

  it("a saved draft is read whole, with its Bcc and its files", async () => {
    expect((await details(call("gmail/gmail_send_draft", { draft_id: "d1" }), { gmail_get_draft: gmailDraft() })).savedDraft).toEqual(GMAIL_DRAFT);
    const outlook = { subject: "Friday", body: { contentType: "text", content: "See you at 5." }, toRecipients: [person("ana@example.com")], bccRecipients: [person("boss@example.com")], hasAttachments: true };
    const send = call("outlook/outlook_send_draft", { messageId: "d1" });
    expect((await details(send, { outlook_get_message: outlook, outlook_list_message_attachments: { value: [{ name: "plan.pdf", size: 9 }] } })).savedDraft)
      .toEqual({ app: "Outlook", from: "me@example.com", to: ["ana@example.com"], bcc: ["boss@example.com"], subject: "Friday", body: "See you at 5.", files: [{ name: "plan.pdf", size: 9 }], draft: true });
    expect((await details(send, { outlook_get_message: outlook, outlook_list_message_attachments: { value: [] } })).savedDraft, "its files can't be named").toBeUndefined();
    expect((await details(send, { outlook_get_message: { ...outlook, body: { content: " " }, hasAttachments: false } })).savedDraft, "it has no text to show").toBeUndefined();
    expect((await details(send)).savedDraft).toBeUndefined();
    const html = { ...outlook, body: { contentType: "html", content: '<html><head><title>Mail</title><style>p { margin: 0 }</style></head><body><!-- [if mso]>Office<![endif] --><style type="text/css">.x { color: red }</style><p>Tom&nbsp;&amp;&#160;Ana,</p><p>See you <b>at 5.</b> It&#39;s &lt;free&gt;.</p></body></html>' }, hasAttachments: false };
    expect((await details(send, { outlook_get_message: html })).savedDraft).toMatchObject({ body: "Tom & Ana,\nSee you at 5. It's <free>." });
  });
});

describe("an app's email after the person's yes", () => {
  const sending = async (given: { stored?: Record<string, unknown>; card?: Partial<CardEmail>; outcome?: MailOutcome; now?: ReturnType<typeof call> | null } = {}) => {
    const sent: unknown[] = [];
    const apps: AppMailbox = {
      ...mailbox(given.stored ?? {}),
      runApproved: async ({ call: one }) => { sent.push(one); return given.outcome ?? { outcome: "sent", messageId: "x1" }; },
      withAccountNow: async () => given.now ?? null,
    };
    const card: CardEmail = { requestId: "r1", botId: "b1", threadId: "t1", messageId: "m1", files: [], revision: 1, edited: false, state: "sending", call: call("gmail/gmail_send_draft", { draft_id: "d1" }), review: GMAIL_DRAFT, ...given.card };
    return { result: await sendThroughApp(apps, card, []), sent };
  };

  it("a saved draft goes out while it still is what the card showed", async () => {
    expect(await sending({ stored: { gmail_get_draft: gmailDraft() } })).toEqual({ result: { outcome: "sent", messageId: "x1" }, sent: [call("gmail/gmail_send_draft", { draft_id: "d1" })] });
  });

  it("a draft that changed, or that can't be read again, does not", async () => {
    expect(await sending({ stored: { gmail_get_draft: gmailDraft("See you at 6.") } })).toEqual({ result: { outcome: "changed", what: '"Friday"', review: { ...GMAIL_DRAFT, body: "See you at 6." } }, sent: [] });
    expect(await sending()).toEqual({ result: { outcome: "failed", reason: "This account can't be read." }, sent: [] });
  });

  it("another sign-in behind the card sends nothing, and the next tap sends from the account as it is now", async () => {
    const review: EmailReview = { app: "Gmail", from: "me@example.com", to: ["ana@example.com"], subject: "Hi", body: "Hello" };
    const letter = { receiver: ["ana@example.com"], subject: "Hi", body: "Hello" }, now = call("gmail/gmail_send_email", letter, { connectedAt: 2, from: "new@example.com" });
    const outcome: MailOutcome = { outcome: "changed", what: "another sign-in took this account's place" };
    expect((await sending({ outcome, now, card: { call: call("gmail/gmail_send_email", letter), review } })).result)
      .toEqual({ outcome: "failed", reason: "Another sign-in took this account's place.", nextTap: { call: now, review: { ...review, from: "new@example.com" } } });
  });
});
