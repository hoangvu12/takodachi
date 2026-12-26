import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { EMAIL_MCP_SERVER, EMAIL_SLUG, type EmailToolName } from "../../../packages/shared/email.ts";
import { connectorAccessDecision, describeConnectorScopes, type ConnectorScopes } from "../../../packages/shared/connector-scopes.ts";
import type { ConnectorToolGrant } from "../../../packages/shared/wire.ts";
import { connectorRefusalText, connectorScopeRefusalText, evaluateConnectorTools } from "../connector-verdict.ts";
import { appendDecision } from "../decision-log.ts";
import { savedFilesDir } from "../conversation-folders.ts";
import { harnessMcpTokenEnv } from "../harness-mcp-token.ts";
import type { EmailCardDetails, OwnEmailAnswer } from "../outbound-hold.ts";
import { AGENTS_NODE_FLAG, SPAWNED_PROXIES } from "../proxy-paths.ts";
import type { HeldCall } from "../script-lists.ts";
import { emailAttachments, readUnchanged, type MailFile } from "./attachments.ts";
import type { CardEmail, MailOutcome } from "./cards.ts";
import { archiveMessages, EmailError, LIST_MAX, listMailboxes, listMessages, markMessages, moveMessages, readMessage, searchMessages, sendMessage } from "./client.ts";
import { EMAIL_INSTRUCTIONS, EMAIL_NOT_CONNECTED_TEXT, EMAIL_PROMPT } from "./instructions.ts";
import type { EmailService } from "./service.ts";
import type { EmailAccount } from "./store.ts";
import { EMAIL_TOOLS, emailError, emailText, emailToolCallProblem, isEmailRead, isEmailToolName, type EmailTool, type EmailToolResult } from "./tools.ts";

export const EMAIL_INTERNAL_MCP_PATH = "/api/internal/email/mcp";

export interface EmailBot {
  id: string;
  name: string;
  color?: string;
  composio?: boolean;
  connectorTools?: Record<string, ConnectorToolGrant>;
  connectorScopes?: ConnectorScopes;
}

export interface EmailHostDeps {
  service: EmailService;
  dataDir: string;
  bot(id: string, threadId: string): EmailBot | undefined | null;
  appendMessage(threadId: string, message: Record<string, unknown>): void;
  attachableRoots?(botId: string, threadId: string): string[];
  /** Mail is outside text: the conversation that read some is outside work from then on (apps/server/host/outside-lineage.ts). */
  markOutside(threadId: string): void;
  reviewSend(input: { botId: string; threadId: string; call: { slug: EmailToolName; arguments: Record<string, unknown> }; mail: EmailCardDetails; active: () => boolean; holdForScriptEnd?: (call: HeldCall) => void }): Promise<OwnEmailAnswer>;
  /** An organisation's policy can keep this app off. */
  appAllowed?(): boolean;
  onChange?(listener: (change: { type: string; threadId?: string; botId?: string }) => void): unknown;
  /** Test seams. */
  run?: Partial<{ listMailboxes: typeof listMailboxes; listMessages: typeof listMessages; searchMessages: typeof searchMessages; readMessage: typeof readMessage; moveMessages: typeof moveMessages; archiveMessages: typeof archiveMessages; markMessages: typeof markMessages; sendMessage: typeof sendMessage }>;
}

export function emailAllowedFor(bot: Pick<EmailBot, "composio" | "connectorScopes" | "connectorTools">): boolean {
  if (bot.composio === false) return false;
  if (bot.connectorScopes && !Object.hasOwn(bot.connectorScopes.apps, EMAIL_SLUG)) return false;
  if (bot.connectorTools !== undefined && !Object.hasOwn(bot.connectorTools, EMAIL_SLUG)) return false;
  return true;
}

const action = (name: string) => { const words = name.replace(/^EMAIL_/u, "").replace(/_+/gu, " ").toLowerCase(); return words ? words[0]!.toUpperCase() + words.slice(1) : name; };

type Verdict = { ok: true; rule: string } | { ok: false; text: string; rule: string };

export function emailAccess(bot: EmailBot, name: string): Verdict {
  if (!emailAllowedFor(bot)) return { ok: false, rule: `scope:${EMAIL_SLUG}:app`, text: connectorScopeRefusalText("app", bot.name, "Email", action(name)) };
  const verdict = evaluateConnectorTools([name], bot.connectorTools, [EMAIL_SLUG]);
  if (!verdict.allowed) return { ok: false, rule: `connectorTools.${EMAIL_SLUG}`, text: connectorRefusalText(verdict.denials) };
  const access = connectorAccessDecision(bot.connectorScopes, [{ slug: name }], [EMAIL_SLUG]);
  if (!access.ok) return { ok: false, rule: `scope:${EMAIL_SLUG}:${access.reason}`, text: connectorScopeRefusalText(access.reason, bot.name, "Email", action(name)) };
  return { ok: true, rule: verdict.legacy ? `scope:${EMAIL_SLUG}` : verdict.rule };
}

export const mailboxesFor = (_bot: EmailBot, all: readonly EmailAccount[]): readonly EmailAccount[] => all;

const PASSWORD_REFUSED = "The mail server stopped accepting this password. Connect it again.";
const CANNOT_SEND = "Reading works. Sending doesn't yet.";

export function createEmailHost(deps: EmailHostDeps) {
  const { service } = deps;
  deps.onChange?.((change) => {
    const root = join(deps.dataDir, "box-uploads");
    const gone = (path: string) => { try { rmSync(path, { recursive: true, force: true }); } catch (error) { console.warn("Email: a saved attachment could not be removed:", error); } };
    const id = (value: string | undefined): value is string => typeof value === "string" && /^[\w-]{1,128}$/u.test(value);
    if (change.type === "bot.deleted" && id(change.botId)) gone(join(root, change.botId));
    if (change.type === "thread.deleted" && id(change.threadId)) {
      let bots: string[] = [];
      try { bots = readdirSync(root); } catch {}
      for (const bot of bots) gone(join(root, bot, change.threadId));
    }
  });
  const run = { listMailboxes, listMessages, readMessage, searchMessages, moveMessages, archiveMessages, markMessages, sendMessage, ...deps.run };
  const allowedHere = () => deps.appAllowed?.() ?? true;
  const mailboxesOf = (bot: EmailBot | null | undefined) => (bot ? mailboxesFor(bot, service.store.list()) : []);
  const mailboxOf = (bot: EmailBot | null | undefined, address: string) => mailboxesOf(bot).find((one) => one.address.toLowerCase() === address.toLowerCase());
  const mounts = (bot: EmailBot) => allowedHere() && mailboxesOf(bot).length > 0 && emailAllowedFor(bot);

  function account(bot: EmailBot | null | undefined, address: unknown): EmailAccount | EmailToolResult {
    const accounts = mailboxesOf(bot);
    if (!accounts.length) return emailError(EMAIL_NOT_CONNECTED_TEXT);
    if (typeof address === "string" && address) return mailboxOf(bot, address) ?? emailError(`No mailbox ${address} is connected. Connected: ${accounts.map((one) => one.address).join(", ")}.`);
    if (accounts.length > 1) return emailError(`Say which mailbox with account: ${accounts.map((one) => one.address).join(", ")}.`);
    return accounts[0]!;
  }

  async function call(name: EmailToolName, args: Record<string, any>, mailbox: EmailAccount, files: MailFile[], inReplyToId: string | undefined, capability: { botId: string; threadId: string }): Promise<EmailToolResult> {
    const { guard } = service;
    const box = typeof args.mailbox === "string" && args.mailbox ? args.mailbox : "INBOX";
    const limit = Math.min(args.limit ?? 20, LIST_MAX);
    const from = mailbox.address;
    switch (name) {
      case "EMAIL_LIST_MAILBOXES": return emailText({ account: from, mailboxes: await run.listMailboxes(mailbox, guard) });
      case "EMAIL_LIST_MESSAGES": return emailText({ account: from, mailbox: box, ...await run.listMessages(mailbox, guard, { mailbox: box, limit, ...(args.before_uid ? { beforeUid: args.before_uid } : {}) }) });
      case "EMAIL_SEARCH_MESSAGES": return emailText({ account: from, mailbox: box, ...await run.searchMessages(mailbox, guard, { mailbox: box, limit, ...pick(args, ["text", "from", "to", "subject", "since", "before", "unread"]) }) });
      case "EMAIL_READ_MESSAGE": return emailText({ account: from, mailbox: box, ...await run.readMessage(mailbox, guard, { mailbox: box, uid: args.uid, ...(args.save_attachments === true ? { saveTo: savedFilesDir(deps.dataDir, capability.botId, capability.threadId) } : {}) }) });
      case "EMAIL_MOVE_MESSAGES": return emailText({ account: from, from: box, to: args.to_mailbox, ...await run.moveMessages(mailbox, guard, { mailbox: box, uids: args.uids, to: args.to_mailbox }) });
      case "EMAIL_ARCHIVE_MESSAGES": return emailText({ account: from, from: box, ...await run.archiveMessages(mailbox, guard, { mailbox: box, uids: args.uids }) });
      case "EMAIL_MARK_MESSAGES": return emailText({ account: from, mailbox: box, ...pick(args, ["read", "flagged"]), ...await run.markMessages(mailbox, guard, { mailbox: box, uids: args.uids, ...pick(args, ["read", "flagged"]) }) });
      case "EMAIL_SEND_MESSAGE": {
        return emailText({ account: from, ...await send(args, mailbox, files, inReplyToId), ...(files.length ? { attached: files.map((file) => file.name) } : {}) });
      }
    }
  }

  async function answered(args: Record<string, any>, mailbox: EmailAccount): Promise<{ inReplyToId?: string; inReplyTo?: string }> {
    if (!args.reply_to_uid) return {};
    const { messageId, subject, from } = await run.readMessage(mailbox, service.guard, { mailbox: args.mailbox || "INBOX", uid: args.reply_to_uid });
    return { inReplyToId: messageId, inReplyTo: [subject, from].filter(Boolean).join(" · ") };
  }

  function send(args: Record<string, any>, mailbox: EmailAccount, files: MailFile[], inReplyTo: string | undefined) {
    return run.sendMessage(mailbox, service.guard, { to: args.to ?? [], subject: args.subject, text: args.text, ...pick(args, ["cc", "bcc"]), ...(inReplyTo ? { inReplyTo } : {}), ...(files.length ? { attachments: files } : {}) });
  }

  function failureOf(error: unknown, mailbox: EmailAccount): EmailError {
    const failed = error instanceof EmailError ? error : new EmailError("server", "The mail server did not finish this call.");
    if (failed.code === "password") service.store.markProblem(mailbox.address, mailbox.password, PASSWORD_REFUSED);
    return failed;
  }

  return {
    mounts,

    async sendApproved(email: CardEmail, files: MailFile[]): Promise<MailOutcome> {
      const bot = deps.bot(email.botId, email.threadId);
      const access = bot && emailAccess(bot, email.call.slug);
      if (!access?.ok) return { outcome: "failed", reason: access?.text ?? "This bot no longer exists." };
      const mailbox = mailboxOf(bot, email.ownMailbox ?? "");
      if (!mailbox || !allowedHere()) return { outcome: "failed", reason: `The mailbox ${email.ownMailbox} is not connected any more.` };
      try {
        const sent = await send(email.call.arguments as Record<string, unknown>, mailbox, files, email.inReplyToId);
        return { outcome: "sent", messageId: sent.messageId, refused: sent.rejected };
      } catch (error) {
        const { code, message } = failureOf(error, mailbox);
        return { outcome: code === "maybe-sent" ? "unknown" : "failed", reason: code === "password" ? `The mail server stopped accepting the password for ${mailbox.address}. Connect the mailbox again.` : message };
      }
    },
    integration(bot: EmailBot, mint: () => string, harnessUrl: string): { command: string; args: string[]; env: Record<string, string> } | null {
      if (!mounts(bot)) return null;
      return { command: process.execPath, args: [SPAWNED_PROXIES.harnessMcp, EMAIL_MCP_SERVER], env: { ...AGENTS_NODE_FLAG, [harnessMcpTokenEnv("email")]: mint(), TAKO_HARNESS_URL: harnessUrl } };
    },
    prompt(bot: EmailBot): string {
      if (!allowedHere() || service.status().state === "unavailable" || !emailAllowedFor(bot) || !mailboxesOf(bot).length) return "";
      const scopes = bot.connectorScopes ? { apps: { [EMAIL_SLUG]: bot.connectorScopes.apps[EMAIL_SLUG]! } } : undefined;
      const grant = bot.connectorTools?.[EMAIL_SLUG];
      const granted = grant && grant.tools !== "*" ? ` Of the email tools, this bot was granted only: ${grant.tools.join(", ")}.` : "";
      return EMAIL_PROMPT(mailboxesOf(bot).map((one) => one.address)) + granted + describeConnectorScopes(scopes);
    },
    toolListing: () => (service.status().state === "unavailable" ? null : { email: EMAIL_TOOLS.map(({ name, description }) => ({ name, description })) }),

    async handle(body: unknown, capability: { botId: string; threadId: string }, assertActive: () => void, holdForScriptEnd?: (call: HeldCall) => void): Promise<{ tools: EmailTool[]; instructions: string } | EmailToolResult> {
      const request = (body ?? {}) as { method?: unknown; params?: unknown };
      // Re-read the live bot on every call, so a permission change wins over a request authenticated under the old one.
      const verdict = (name: string): Verdict => { const bot = deps.bot(capability.botId, capability.threadId); return bot ? emailAccess(bot, name) : { ok: false, text: "This bot no longer exists.", rule: "bot" }; };
      if (request.method === "tools/list") {
        assertActive();
        return { tools: EMAIL_TOOLS.filter((tool) => verdict(tool.name).ok), instructions: EMAIL_INSTRUCTIONS };
      }
      if (request.method !== "tools/call") throw Object.assign(new Error("unsupported email method"), { status: 400 });
      const params = (request.params && typeof request.params === "object" ? request.params : {}) as { name?: unknown; arguments?: unknown };
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      const problem = emailToolCallProblem(params.name, args);
      if (problem || !isEmailToolName(params.name)) return emailError(problem ?? "Unknown Email tool.");
      const name = params.name;
      assertActive();
      const allowed = verdict(name);
      const bot = deps.bot(capability.botId, capability.threadId);
      appendDecision(deps.dataDir, { threadId: capability.threadId, botId: capability.botId, ...(bot ? { botName: bot.name } : {}), tool: name, decision: allowed.ok ? "auto-approved" : "auto-denied", source: "connector-scope", rule: allowed.rule });
      if (!allowed.ok) return emailError(allowed.text);
      const mailbox = account(bot, args.account);
      if ("content" in mailbox) return mailbox;
      // Before anything comes back: a failure halfway must not leave mail in a conversation not marked as outside work.
      let files: MailFile[] = [], inReplyToId: string | undefined;
      if (name === "EMAIL_MARK_MESSAGES" && args.read === undefined && args.flagged === undefined) return emailError("Say how to mark them, in read or flagged.");
      if (isEmailRead(name)) deps.markOutside(capability.threadId);
      if (name === "EMAIL_SEND_MESSAGE") {
        if (![args.to, args.cc, args.bcc].some(Boolean)) return emailError("Say who it goes to, in to, cc or bcc.");
        const attached = emailAttachments(args.attachments, [...(deps.attachableRoots?.(capability.botId, capability.threadId) ?? []), savedFilesDir(deps.dataDir, capability.botId, capability.threadId)]);
        if (!attached.ok) return emailError(attached.error);
        const active = () => { try { assertActive(); return true; } catch { return false; } };
        let answers: Awaited<ReturnType<typeof answered>>;
        try { answers = await answered(args, mailbox); } catch (error) { return emailError(failureOf(error, mailbox).message); }
        inReplyToId = answers.inReplyToId;
        const mail = { files: attached.files, ownMailbox: mailbox.address, inReplyToId, reviewOverrides: { app: mailbox.address, from: mailbox.address, ...(answers.inReplyTo ? { inReplyTo: answers.inReplyTo } : {}) } };
        const review = await deps.reviewSend({ botId: capability.botId, threadId: capability.threadId, call: { slug: name, arguments: args }, mail, active, holdForScriptEnd });
        if (!review.ok) return review.waits ? { content: [{ type: "text", text: review.text }] } : emailError(review.text);
        const read = readUnchanged(attached.files);
        if ("problem" in read) return emailError(`${read.problem.what} ${read.problem.kind === "gone" ? "was removed" : "changed"} while this email was being sent. Nothing was sent; send it again.`);
        files = read.files;
      }
      let result: EmailToolResult;
      try {
        result = await call(name, args, mailbox, files, inReplyToId, capability);
      } catch (error) {
        const failed = failureOf(error, mailbox);
        return emailError(failed.code === "password"
          ? `The mail server stopped accepting the password for ${mailbox.address}. Ask the person to connect it again with request_credential, credential_id email, then end this turn.`
          : failed.message);
      }
      assertActive();
      if (mailbox.problem && !result.isError) service.store.markProblem(mailbox.address, mailbox.password, mailbox.smtp ? undefined : mailbox.problem === PASSWORD_REFUSED ? CANNOT_SEND : mailbox.problem);
      if (name === "EMAIL_SEND_MESSAGE" && !result.isError) {
        deps.appendMessage(capability.threadId, {
          role: "bot", kind: "activity", tool: { name: `mcp__${EMAIL_MCP_SERVER}__${name}`, ok: true, summary: `Sent from ${mailbox.address} to ${[args.to, args.cc, args.bcc].flat().filter(Boolean).length} recipient(s)` },
        });
      }
      return result;
    },

    /** Merges {email:{connected}} into the Cloud health connectors report, only while a mailbox is saved. */
    health(base: Promise<Record<string, { connected: boolean; pending?: boolean }>> | null) {
      if (!service.mounted()) return base;
      const email = { connected: service.store.list().some((one) => !one.problem) };
      return (base ?? Promise.resolve({})).then((connectors) => ({ ...connectors, email }), () => ({ email }));
    },
  };
}

function pick<T extends Record<string, unknown>>(source: T, names: readonly string[]): Record<string, any> {
  return Object.fromEntries(names.filter((name) => source[name] !== undefined).map((name) => [name, source[name]]));
}
