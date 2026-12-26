import { appMailOf } from "../../../packages/shared/app-mail.ts";
import type { AppCallTarget } from "../../../packages/shared/connected-apps.ts";
import { addressList, type EmailFile, type EmailReview } from "../../../packages/shared/email-review.ts";
import type { ConnectorCall } from "../../../packages/shared/outbound.ts";
import { isRecord } from "../../../packages/shared/json.ts";
import type { EmailCardDetails } from "../outbound-hold.ts";
import { decodeEntities } from "../page-reader.ts";
import type { Attachment, MailFile } from "./attachments.ts";
import type { CardEmail, MailOutcome } from "./cards.ts";

export interface AppMailbox {
  runRead(input: { botId: string; app: string; account: string; action: string; input: unknown }): Promise<unknown>;
  runApproved(input: { botId: string; threadId: string; call: ConnectorCall; files: MailFile[] }): Promise<MailOutcome>;
  withAccountNow(call: ConnectorCall): Promise<ConnectorCall | null>;
}

type AppMailCall = ConnectorCall & { app: AppCallTarget };
interface Read { action: string; idField: string }
interface StoredMail { from: string[]; replyTo: string[]; to: string[]; cc: string[]; bcc: string[]; subject: string; body: string; files: EmailFile[] }

const READS: Readonly<Record<string, { draft: Read; message: Read }>> = {
  gmail: { draft: { action: "gmail_get_draft", idField: "draft_id" }, message: { action: "gmail_get_message", idField: "message_id" } },
  outlook: { draft: { action: "outlook_get_message", idField: "messageId" }, message: { action: "outlook_get_message", idField: "messageId" } },
};
const ATTACHMENT_LIST = { action: "outlook_list_message_attachments", idField: "messageId" };

const recordsIn = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isRecord) : []);

function addressesIn(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(addressesIn);
  if (!isRecord(value)) return addressList(value);
  if (Array.isArray(value.value)) return addressesIn(value.value);
  const { name, address } = isRecord(value.emailAddress) ? value.emailAddress : value;
  if (typeof address !== "string" || !address) return [];
  return [typeof name === "string" && name && name !== address ? `${name} <${address}>` : address];
}

function partText(part: Record<string, unknown>, type: string): string {
  const data = isRecord(part.body) ? part.body.data : undefined;
  if (part.mimeType === type && !part.filename && typeof data === "string") return Buffer.from(data, "base64url").toString("utf8");
  return recordsIn(part.parts).map((child) => partText(child, type)).find(Boolean) ?? "";
}

function filesInParts(part: Record<string, unknown>): EmailFile[] {
  const size = isRecord(part.body) ? part.body.size : undefined;
  const own = typeof part.filename === "string" && part.filename ? [{ name: part.filename, ...(typeof size === "number" ? { size } : {}) }] : [];
  return [...own, ...recordsIn(part.parts).flatMap(filesInParts)];
}

const textOfHtml = (html: string) => decodeEntities(html
  .replace(/<!--[\s\S]*?-->|<(head|style|script|title)\b[\s\S]*?<\/\1\s*>/giu, " ")
  .replace(/<br\b[^>]*>|<\/(?:p|div|li|tr|h[1-6])\s*>/giu, "\n")
  .replace(/<[^>]+>/gu, " "))
  .replace(/[ \t\u00a0]+/gu, " ").replace(/ ?\r?\n ?/gu, "\n").replace(/\n{3,}/gu, "\n\n").trim();

function gmailDraftIn(output: unknown): StoredMail | null {
  const payload = isRecord(output) && isRecord(output.message) ? output.message.payload : undefined;
  if (!isRecord(payload)) return null;
  const header = (wanted: string) => recordsIn(payload.headers).find(({ name }) => String(name).toLowerCase() === wanted)?.value;
  const body = partText(payload, "text/plain") || textOfHtml(partText(payload, "text/html"));
  return { from: addressList(header("from")), replyTo: [], to: addressList(header("to")), cc: addressList(header("cc")), bcc: addressList(header("bcc")), subject: String(header("subject") ?? ""), body, files: filesInParts(payload) };
}

function textOfBody(body: unknown): string {
  if (!isRecord(body)) return "";
  const content = String(body.content ?? "");
  return String(body.contentType).toLowerCase() === "html" ? textOfHtml(content) : content;
}

function messageIn(output: unknown): StoredMail | null {
  if (!isRecord(output) || (!output.from && !output.subject && !output.body)) return null;
  const { body } = output;
  return {
    from: addressesIn(output.from), replyTo: addressesIn(output.replyTo), to: addressesIn(output.to ?? output.toRecipients), cc: addressesIn(output.cc ?? output.ccRecipients), bcc: addressesIn(output.bccRecipients),
    subject: String(output.subject ?? ""), body: textOfBody(body), files: [],
  };
}

async function draftNow(apps: Pick<AppMailbox, "runRead">, botId: string, { app }: AppMailCall, id: string): Promise<EmailReview | null> {
  const read = READS[app.id]?.draft;
  if (!read) return null;
  const from = { botId, app: app.id, account: app.account };
  const output = await apps.runRead({ ...from, action: read.action, input: { [read.idField]: id } });
  const mail = app.id === "gmail" ? gmailDraftIn(output) : messageIn(output);
  if (!mail) return null;
  if (isRecord(output) && output.hasAttachments === true) {
    const listed = await apps.runRead({ ...from, action: ATTACHMENT_LIST.action, input: { [ATTACHMENT_LIST.idField]: id } });
    const rows = recordsIn(isRecord(listed) ? listed.value ?? listed.attachments : listed);
    if (!rows.length) return null;
    mail.files = rows.map(({ name, size }) => ({ name: String(name ?? ""), ...(typeof size === "number" ? { size } : {}) }));
  }
  const { to, cc, bcc, subject, body, files } = mail;
  if (!body.trim()) return null;
  return { app: app.id === "gmail" ? "Gmail" : "Outlook", ...(app.from ? { from: app.from } : {}), to, ...(cc.length ? { cc } : {}), ...(bcc.length ? { bcc } : {}), subject, body, ...(files.length ? { files } : {}), draft: true };
}

const bare = (address: string) => (/<([^>]+)>$/u.exec(address)?.[1] ?? address).toLowerCase();

async function answeredBy(apps: Pick<AppMailbox, "runRead">, botId: string, call: AppMailCall, review: EmailReview): Promise<Partial<EmailReview>> {
  const { app } = call, read = READS[app.id]?.message;
  const id = read && isRecord(call.arguments) ? call.arguments[read.idField] : undefined;
  if (!read || !id) return {};
  const original = messageIn(await apps.runRead({ botId, app: app.id, account: app.account, action: read.action, input: { [read.idField]: id } }));
  if (!original) return {};
  const sender = original.replyTo.length ? original.replyTo : original.from;
  const everyone = [...sender, ...original.to, ...original.cc].filter((address, index, all) => bare(address) !== app.from?.toLowerCase() && all.findIndex((other) => bare(other) === bare(address)) === index);
  return { inReplyTo: [original.subject, original.from[0]].filter(Boolean).join(" · "), to: review.toEveryone ? everyone : sender };
}

function senderOf({ app }: AppMailCall, named: string | undefined): string | undefined {
  return named && app.from && !named.includes("@") ? `${named} <${app.from}>` : named ?? app.from;
}

export async function appMailDetails(apps: Pick<AppMailbox, "runRead">, botId: string, call: AppMailCall, files: Attachment[]): Promise<EmailCardDetails> {
  const mail = appMailOf(call);
  if (mail?.draftId) return { files, savedDraft: await draftNow(apps, botId, call, mail.draftId).catch(() => null) ?? undefined };
  if (!mail?.review) return { files };
  const answers = mail.review.reply && !mail.review.to.length ? await answeredBy(apps, botId, call, mail.review).catch(() => ({})) : {};
  return { files, reviewOverrides: { ...answers, from: senderOf(call, mail.review.from) } };
}

export async function sendThroughApp(apps: AppMailbox, { botId, threadId, call, review }: CardEmail, files: MailFile[]): Promise<MailOutcome> {
  const target = call as AppMailCall, draftId = appMailOf(call)?.draftId;
  if (draftId && review) {
    const now = await draftNow(apps, botId, target, draftId).catch((error: unknown) => String((error as Error).message));
    if (typeof now === "string") return { outcome: "failed", reason: now };
    if (!now) return { outcome: "failed", reason: "This draft can't be read any more." };
    if (JSON.stringify(now) !== JSON.stringify(review)) return { outcome: "changed", what: review.subject ? `"${review.subject}"` : "The draft", review: now };
  }
  const result = await apps.runApproved({ botId, threadId, call, files });
  if (result.outcome !== "changed") return result;
  const again = await apps.withAccountNow(call).catch(() => null);
  return { outcome: "failed", reason: `${result.what[0]!.toUpperCase()}${result.what.slice(1)}.`, ...(again?.app ? { nextTap: { call: again, review: review && { ...review, from: senderOf(again as AppMailCall, appMailOf(again)?.review?.from) } } } : {}) };
}
