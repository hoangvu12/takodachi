import { readUnchanged, type MailFile } from "./email/attachments.ts";
import type { CardEmail, MailOutcome } from "./email/cards.ts";
import type { AppDoor } from "./app-door/door.ts";
import type { OutboundCounts } from "./outbound-counts.ts";
import type { HeldChange, HeldOutcome, HeldSend } from "./script-lists.ts";

export interface HeldAppCallDeps {
  apps: Pick<AppDoor, "runApproved">;
  sendEmail(email: CardEmail, files: MailFile[]): Promise<MailOutcome>;
  outboundCounts: Pick<OutboundCounts, "record">;
}

export async function runHeldAppCall({ apps, sendEmail, outboundCounts }: HeldAppCallDeps, { bot, threadId }: { bot: { id: string }; threadId: string }, held: HeldSend | HeldChange): Promise<HeldOutcome> {
  const read = readUnchanged(held.files);
  if ("problem" in read) return { state: "failed", error: `${read.problem.what} ${read.problem.kind === "gone" ? "is no longer there" : "changed after the script ran"}.` };
  const outcome = held.kind === "send" && held.email
    ? await sendEmail({ ...held.email, requestId: "", messageId: "", botId: bot.id, threadId, call: held.call, files: held.files, revision: 1, edited: false, state: "sending" }, read.files)
    : await apps.runApproved({ botId: bot.id, threadId, call: held.call, files: read.files });
  switch (outcome.outcome) {
    case "failed": return { state: "failed", error: outcome.reason };
    case "changed": return { state: "failed", error: `${outcome.what} changed after the script ran.` };
    case "sent":
    case "unknown":
      if (held.kind === "send") outboundCounts.record(bot.id);
      if (outcome.outcome === "unknown") return { state: "unknown" };
      return { state: "done", ...(outcome.refused?.length ? { error: `it was refused for ${outcome.refused.join(", ")}` } : {}) };
  }
}
