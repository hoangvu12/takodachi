import { serverLine } from "../server-lines.ts";
import { randomUUID } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isAbsolute, join, relative, resolve } from "node:path";
import { z } from "zod";

import type { Notification } from "../../../packages/shared/notification.ts";
import { mergeEventBlock } from "../app-events.ts";
import { botMoveRefusal } from "../bot-moves.ts";
import type { json as sendJson } from "../harness/http.ts";
import { buildNotification } from "../notify.ts";
import type { RoutineManager } from "../routines.ts";
import { PASS } from "../routes/table.ts";
import { JOB_TOOL } from "../drivers/agents-job-tools.ts";
import type { BotRecord, Store } from "../store.ts";
import { bringStateAlong, createJobLauncher, envNameRefusal, JOB_NOTIFY_PATH, nodeScriptCommand, TELEGRAM_WATCH_SCRIPT, type LaunchDeps } from "./launch.ts";
import { DEFAULT_ON_NOTIFY, jobBlock, jobRunPrompt, TELEGRAM_NOTE } from "./prompt.ts";
import { JOB_TOKEN_PREFIX, JobRefusal, JobSupervisor, type JobLimits, type JobNote, type JobRecord, type JobSpec, type JobUsage } from "./supervisor.ts";
import { newId } from "../contracts.ts";

export const JOBS_PATH = "/api/internal/jobs";
export { JOB_NOTIFY_PATH };

export const JOB_MESSAGES = {
  notYours: "This conversation is not yours.",
  notPerson: "Only the person can have you start or stop a background job, in their own chat with you; work from a routine, an outside event or another bot cannot.",
  asked: "A card now asks the person to keep it running in the background; it starts the moment they allow it, and they see that in this chat. Tell them in one sentence what it will watch, then end your turn. Do not start it again.",
  none: "You have no background jobs.",
  noJob: "None of your background jobs has that id. Use action list.",
} as const;

export interface JobTurn {
  owned: boolean; depth: number; handedOff: boolean; routineRun: boolean; outsideDriven: boolean; personStarted: boolean;
  asksFirst: boolean;
}

export function jobTurnRefusal(turn: JobTurn, action: "start" | "stop" | "read"): string | null {
  if (!turn.owned) return JOB_MESSAGES.notYours;
  if (action === "read") return null;
  if (turn.depth > 0 || turn.handedOff || turn.outsideDriven || (!turn.personStarted && !(action === "stop" && turn.routineRun))) return JOB_MESSAGES.notPerson;
  return null;
}

const name = z.string().trim().min(1);
const startSchema = z.object({
  action: z.literal("start"),
  label: z.string().trim().min(1).max(80).refine((value) => !/\p{Cc}/u.test(value), "label must be one line"),
  command: z.string().min(1).max(4_000).optional(),
  template: z.enum(["telegram_watch"]).optional(),
  secret: z.string().trim().min(1).max(120).optional(),
  chats: z.array(name.max(120)).max(20).optional(),
  keywords: z.array(name.max(120)).max(40).optional(),
  cwd: z.string().min(1).max(1_024).optional(),
  env: z.record(z.string(), z.string().max(4_000)).optional(),
  secrets: z.record(z.string(), z.string().trim().min(1).max(120)).optional(),
  on_notify: z.string().trim().max(2_000).optional(),
}).strict();
const stopSchema = z.object({ action: z.literal("stop"), id: z.string().min(1).max(128) }).strict();
const logsSchema = z.object({ action: z.literal("logs"), id: z.string().min(1).max(128), bytes: z.number().int().min(200).max(16_000).optional() }).strict();
const listSchema = z.object({ action: z.literal("list") }).strict();
const requestSchema = z.discriminatedUnion("action", [startSchema, stopSchema, logsSchema, listSchema]);

export interface JobsHostDeps extends Omit<LaunchDeps, "secret"> {
  file?: string;
  store: Pick<Store, "bot" | "appendMessage" | "patchTask" | "messagesFor" | "patchMessage">;
  openCards?(tool: string): Array<{ threadId: string; messageId: string }>;
  secret(label: string, botId: string): Promise<string | null>;
  directChat(botId: string, threadId: string): boolean;
  mainThread(botId: string): string | undefined;
  threadBusy(botId: string, threadId: string): boolean;
  wrote(bot: BotRecord, threadId: string): void;
  notify(notification: Notification | null): void;
  routines(): Pick<RoutineManager, "enqueueWebhook" | "mergeIntoQueuedRun">;
  limits?: Partial<JobLimits>;
  now?: () => number;
  log?: (line: string) => void;
  changed?(): void;
}

export interface JobRouteContext {
  method: string; path: string; res: ServerResponse; json: typeof sendJson;
  botId: string; threadId: string;
  readBody: () => Promise<unknown>;
  turn: () => JobTurn;
  folders: () => Promise<string[]>;
  started?: (jobId: string) => void;
}

const iso = (ms?: number) => (ms ? new Date(ms).toISOString() : "never");
const inside = (path: string, root: string) => { const rel = relative(resolve(root), resolve(path)); return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)); };

export function describeJob(job: JobRecord): string {
  const state = job.state === "running" ? (job.crashes ? `restarting after ${job.lastExit} (${job.crashes} in a row)` : "running") : job.state === "done" ? "finished by itself" : `stopped (${job.stopReason ?? "stopped"})`;
  return `- ${job.label} (id ${job.id}): ${state}; started ${job.starts} times, last ${iso(job.lastStartAt)}; runs \`${job.command.slice(0, 160)}\` in ${job.cwd}`;
}

export function psUsage(pids: readonly number[]): Promise<Map<number, JobUsage>> {
  return new Promise((done) => {
    execFile("ps", ["-A", "-o", "pgid=,rss=,time="], { timeout: 10_000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
      const wanted = new Set(pids), usage = new Map<number, JobUsage>();
      if (error) return done(usage);
      for (const line of stdout.split("\n")) {
        const [pgid, rss, time] = line.trim().split(/\s+/);
        const group = Number(pgid);
        if (!wanted.has(group)) continue;
        const sum = usage.get(group) ?? { rssBytes: 0, cpuMs: 0 };
        sum.rssBytes += Number(rss) * 1024;
        sum.cpuMs += cpuTimeMs(time ?? "");
        usage.set(group, sum);
      }
      done(usage);
    });
  });
}

/** `ps` time: [[dd-]hh:]mm:ss[.cc]. */
export function cpuTimeMs(time: string): number {
  const [days, rest] = time.includes("-") ? time.split("-") as [string, string] : ["0", time];
  const parts = rest.split(":").map(Number);
  while (parts.length < 3) parts.unshift(0);
  const [h, m, s] = parts as [number, number, number];
  const total = ((Number(days) * 24 + h) * 60 + m) * 60 + s;
  return Number.isFinite(total) ? Math.round(total * 1000) : 0;
}

export function processStamp(pid: number): string | null {
  try {
    return execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", timeout: 5_000 }).trim() || null;
  } catch {
    return null;
  }
}

const TELLS_KEPT = 50;

export function createJobsHost(deps: JobsHostDeps) {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((line: string) => console.warn(line));
  const launch = createJobLauncher(deps);
  const pendingTells: Array<{ job: JobRecord; text: string }> = [];

  const chatOf = (job: JobRecord) => (deps.directChat(job.botId, job.threadId) ? job.threadId : deps.mainThread(job.botId));
  const post = (job: JobRecord, text: string): boolean => {
    const bot = deps.store.bot(job.botId), threadId = chatOf(job);
    if (!bot || !threadId) return true;
    if (deps.threadBusy(job.botId, threadId)) return false;
    deps.store.appendMessage(threadId, { role: "bot", kind: "text", text });
    deps.store.patchTask(job.botId, threadId, { unread: true });
    deps.wrote(bot, threadId);
    deps.notify(buildNotification("done", bot, threadId, text, { avatarUrl: bot.avatarUrl }));
    return true;
  };
  let tellTimer: ReturnType<typeof setInterval> | null = null;
  const stopTellTimer = () => {
    if (!tellTimer) return;
    clearInterval(tellTimer);
    tellTimer = null;
  };
  const flushTells = () => {
    for (const pending of pendingTells.splice(0)) {
      if (!post(pending.job, pending.text)) pendingTells.push(pending);
    }
    if (pendingTells.length === 0) stopTellTimer();
  };
  const tell = (job: JobRecord, text: string) => {
    if (post(job, text)) return;
    pendingTells.push({ job, text });
    if (!tellTimer) {
      tellTimer = setInterval(flushTells, 5_000);
      tellTimer.unref?.();
    }
  };

  const deliver = (job: JobRecord, note: JobNote): string | undefined => {
    if (note.tell) {
      const chat = chatOf(job);
      if (pendingTells.filter((pending) => pending.job.botId === job.botId && chatOf(pending.job) === chat).length >= TELLS_KEPT) {
        return `This message was not taken: ${TELLS_KEPT} already wait for this chat to be free. Send it again later.`;
      }
      return void tell(job, note.text);
    }
    const delivery = { id: randomUUID(), at: now(), text: note.text };
    const webhookId = `job:${job.id}`;
    const routines = deps.routines();
    const merged = routines.mergeIntoQueuedRun(webhookId, delivery.id, (prompt) => mergeEventBlock(prompt, jobBlock(job, delivery)));
    if (merged) return undefined;
    const chat = deps.directChat(job.botId, job.threadId) ? job.threadId : undefined;
    routines.enqueueWebhook({
      webhookId, webhookName: job.label, prompt: jobRunPrompt(job, delivery), botId: job.botId, runOn: "here",
      deliveryId: delivery.id, receivedAt: delivery.at, eventSource: "job", ...(chat ? { resultsThreadId: chat } : {}),
    });
    return undefined;
  };

  const supervisor = new JobSupervisor({
    file: deps.file ?? join(deps.dataDir, "jobs.json"),
    logDir: join(deps.dataDir, "job-logs"),
    launch,
    deliver,
    crashing: (job) => {
      const text = serverLine(undefined, "server.jobs.crashing", { label: job.label, reason: job.lastExit ?? serverLine(undefined, "server.jobs.crashReason").toLowerCase() });
      tell(job, text);
    },
    usage: psUsage,
    stamp: processStamp,
    limits: deps.limits,
    now,
    log,
    changed: deps.changed,
  });

  const asking = new Map<string, { spec: JobSpec; messageId: string }>();
  function askToRun(spec: JobSpec, what: string): string {
    const requestId = newId();
    const message = deps.store.appendMessage(spec.threadId, {
      role: "bot", kind: "options",
      card: { title: serverLine(undefined, "server.jobs.askTitle", { label: spec.label }), subtitle: what.slice(0, 300), options: ["Allow", "Deny"], requestId, requestType: "permission", tool: JOB_TOOL, actionKind: "start-work", fixedOptions: true },
    });
    asking.set(requestId, { spec, messageId: message.id });
    const bot = deps.store.bot(spec.botId);
    if (bot) deps.notify(buildNotification("approval", bot, spec.threadId, serverLine(undefined, "server.jobs.askTitle", { label: spec.label }), { avatarUrl: bot.avatarUrl }));
    return requestId;
  }

  const settleCard = (threadId: string, messageId: string, answered: string, dismissed: boolean) => {
    const card = deps.store.messagesFor(threadId).find((line) => line.id === messageId)?.card;
    if (card && !card.answered) deps.store.patchMessage(threadId, messageId, { card: { ...card, answered, dismissed } });
  };

  function ownCards(requestId: string, behavior: "allow" | "deny" | "answer"): boolean {
    const pending = asking.get(requestId);
    if (!pending) return false;
    asking.delete(requestId);
    const { spec, messageId } = pending;
    const allowed = behavior === "allow";
    settleCard(spec.threadId, messageId, allowed ? "allow" : "deny", false);
    if (!allowed) return true;
    const job = { ...spec, id: "pending" } as JobRecord;
    void supervisor.start(spec).then(() => {
      tell(job, serverLine(undefined, "server.jobs.started", { label: spec.label }));
    }, (error: unknown) => {
      tell(job, serverLine(undefined, "server.jobs.couldNotStart", { label: spec.label, why: error instanceof JobRefusal ? error.message : serverLine(undefined, "server.jobs.tryAgain") }));
      if (!(error instanceof JobRefusal)) log(`jobs: an allowed start failed: ${error instanceof Error ? error.message : String(error)}`);
    });
    return true;
  }

  function closeStaleCards(): void {
    for (const { threadId, messageId } of deps.openCards?.(JOB_TOOL) ?? []) {
      const card = deps.store.messagesFor(threadId).find((line) => line.id === messageId)?.card;
      if (card?.requestId && !card.answered && !card.dismissed && !asking.has(card.requestId)) settleCard(threadId, messageId, "deny", true);
    }
  }

  async function start(ctx: JobRouteContext, body: z.infer<typeof startSchema>, startsNow: boolean): Promise<{ status: number; body: Record<string, unknown> }> {
    const fail = (error: string, status = 400) => ({ status, body: { error } });
    if (!body.command === !body.template) return fail("Give either command (your own program) or template (telegram_watch), not both.");
    const env: Record<string, string> = { ...body.env };
    const secrets: Record<string, string> = { ...body.secrets };
    let command = body.command ?? "";
    if (body.template === "telegram_watch") {
      if (!body.secret) return fail("telegram_watch needs secret: the label the person's Telegram bot token is saved under (request_credential first if you don't have it).");
      secrets.TELEGRAM_BOT_TOKEN = body.secret;
      if (body.chats?.length) env.TELEGRAM_WATCH_CHATS = JSON.stringify(body.chats);
      if (body.keywords?.length) env.TELEGRAM_WATCH_KEYWORDS = JSON.stringify(body.keywords);
      command = nodeScriptCommand(TELEGRAM_WATCH_SCRIPT, deps.execPath);
    } else if (body.secret || body.chats || body.keywords) {
      return fail("secret, chats and keywords go with a template; for your own command use secrets ({ \"ENV_NAME\": \"Vault label\" }) and env.");
    }
    for (const key of [...Object.keys(body.env ?? {}), ...Object.keys(body.secrets ?? {})]) {
      const refusal = envNameRefusal(key);
      if (refusal) return fail(refusal);
    }
    if (Object.keys(env).length + Object.keys(secrets).length > 24) return fail("At most 24 environment names.");
    for (const label of Object.values(secrets)) {
      if (await deps.secret(label, ctx.botId) === null) {
        return fail(`${label} is not in the person's Vault for you. Ask for it with request_credential (label "${label}"), make sure they keep it in their Vault (a value they paste in chat is kept there), then start the job again. Never put a secret in env or the command.`);
      }
    }
    const folders = await ctx.folders();
    const cwd = body.cwd ? resolve(body.cwd) : folders[0];
    if (!cwd || !folders.some((root) => inside(cwd, root))) return fail(`cwd must be inside a folder you work in: ${folders.join(", ")}.`);
    if (folders.includes(cwd)) mkdirSync(cwd, { recursive: true, mode: 0o700 });
    const spec: JobSpec = { botId: ctx.botId, threadId: ctx.threadId, label: body.label, command, cwd, env, secrets, onNotify: body.on_notify || DEFAULT_ON_NOTIFY };
    const telegram = body.template === "telegram_watch" || /telegram/i.test(`${command} ${Object.keys(secrets).join(" ")} ${Object.keys(env).join(" ")}`);
    if (!startsNow) {
      const asked = askToRun(spec, body.template ? (body.chats?.length ? serverLine(undefined, "server.jobs.telegramWatcherFor", { chats: body.chats.join(", ") }) : serverLine(undefined, "server.jobs.telegramWatcher")) : command);
      return { status: 202, body: { text: [JOB_MESSAGES.asked, ...(telegram ? [TELEGRAM_NOTE] : [])].join(" "), requestId: asked } };
    }
    try {
      const { job, replaced } = await supervisor.start(spec);
      ctx.started?.(job.id);
      const text = [
        `${replaced ? "Replaced and started" : "Started"} background job ${job.label} (id ${job.id}). It keeps running after this turn and starts again by itself if it stops with an error or this computer restarts.`,
        `Each \`tako-notify "<text>"\` it runs wakes you with that text and your on_notify instructions; \`tako-notify --tell "<text>"\` posts the text in this chat as is.`,
        "Check it once in a few seconds with action logs, then tell the person in one sentence what it watches and when they'll hear from you; do not keep checking.",
        ...(telegram ? [TELEGRAM_NOTE] : []),
      ].join(" ");
      return { status: 201, body: { text, id: job.id } };
    } catch (error) {
      if (error instanceof JobRefusal) return fail(error.message, error.status);
      log(`jobs: a start failed: ${error instanceof Error ? error.message : String(error)}`);
      return fail(error instanceof Error ? error.message : "The job could not start.", 500);
    }
  }

  async function internal(ctx: JobRouteContext): Promise<typeof PASS | void> {
    if (ctx.path !== JOBS_PATH) return PASS;
    const { res, json } = ctx;
    if (ctx.method !== "POST") return void json(res, 405, { error: "POST" });
    const parsed = requestSchema.safeParse(await ctx.readBody());
    if (!parsed.success) return void json(res, 400, { error: parsed.error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`).join("; ") });
    const body = parsed.data;
    const refusal = jobTurnRefusal(ctx.turn(), body.action === "start" ? "start" : body.action === "stop" ? "stop" : "read");
    if (refusal) return void json(res, 403, { error: refusal });
    if (body.action === "start") {
      const answer = await start(ctx, body, !ctx.turn().asksFirst);
      return void json(res, answer.status, answer.body);
    }
    if (body.action === "list") {
      const mine = supervisor.list(ctx.botId);
      return void json(res, 200, {
        text: mine.length ? mine.map(describeJob).join("\n") : JOB_MESSAGES.none,
        data: { jobs: mine.map(({ id, label, state, starts, lastStartAt, command, cwd }) => ({ id, label, state, starts, lastStartAt, command, cwd })) },
      });
    }
    if (body.action === "stop") {
      const stopped = supervisor.stop(body.id, ctx.botId);
      return void json(res, stopped ? 200 : 404, stopped ? { text: `Stopped ${stopped.label}. It stays stopped until you start it again.` } : { error: JOB_MESSAGES.noJob });
    }
    const job = supervisor.get(body.id, ctx.botId);
    if (!job) return void json(res, 404, { error: JOB_MESSAGES.noJob });
    const tail = supervisor.logs(body.id, ctx.botId, body.bytes) ?? "";
    return void json(res, 200, { text: `${describeJob(job)}\n\nOutput (newest last):\n${tail || "(nothing yet)"}` });
  }

  async function notifyRoute(req: IncomingMessage, res: ServerResponse, json: typeof sendJson, readBody: () => Promise<unknown>): Promise<void> {
    if (req.method !== "POST") return void json(res, 405, { error: "POST" });
    const header = req.headers.authorization ?? "";
    const token = header.startsWith(`Bearer ${JOB_TOKEN_PREFIX}`) ? header.slice(7) : "";
    const job = token ? supervisor.byToken(token) : null;
    if (!job) return void json(res, 401, { error: "This job's notify token is not valid: it ended or was restarted." });
    const body = await readBody().catch(() => null) as { text?: unknown; tell?: unknown } | null;
    const moving = botMoveRefusal(deps.store.bot(job.botId));
    if (moving) return void json(res, 409, { error: moving });
    if (!body || typeof body.text !== "string") return void json(res, 400, { error: "Send { \"text\": \"…\" }." });
    try {
      const answer = supervisor.notify(token, { text: body.text, tell: body.tell === true });
      return void json(res, answer.ok ? 202 : answer.status, answer.ok ? { ok: true } : { error: answer.error });
    } catch (error) {
      log(`jobs: a notify failed: ${error instanceof Error ? error.message : String(error)}`);
      return void json(res, 503, { error: "Tako could not take this notification now; send it again shortly." });
    }
  }

  return {
    supervisor,
    internal,
    notifyRoute,
    ownCards,
    start: () => {
      closeStaleCards();
      try { bringStateAlong(deps.dataDir, supervisor.list()); }
      catch (error) { log(`jobs: saved state could not be brought along: ${error instanceof Error ? error.message : String(error)}`); }
      void supervisor.restore();
    },
    /** A Cloud stays awake while a job should be running. */
    busy: () => supervisor.running() > 0,
    tellsWaiting: (botId: string) => pendingTells.some(({ job }) => job.botId === botId),
    removeForBot: (botId: string) => supervisor.removeForBot(botId),
    stop: () => { stopTellTimer(); supervisor.shutdown(); },
  };
}

export type JobsHost = ReturnType<typeof createJobsHost>;
