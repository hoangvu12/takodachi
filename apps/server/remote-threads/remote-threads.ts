import { rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

import { approvalModeFor, narrowerApprovalMode, type ApprovalMode } from "../../../packages/shared/approval-mode.ts";
import { DEVICE_THREAD_CARD } from "../../../packages/shared/ask-first.ts";
import { isStoppedTurnName, PERSON_STOPPED_TURN_NAME } from "../../../packages/shared/client-cancel.ts";
import { failedTurnCause } from "../../../packages/shared/failed-turn.ts";
import type { AskFirstOutcome, AskFirstRequest } from "../ask-first.ts";
import { readSavedStateOrEmpty, writeFileAtomicIfChanged } from "../atomic.ts";
import { soulHash } from "../bot-folder.ts";
import { rotationColor } from "../bot-look.ts";
import { botMoveRefusal } from "../bot-moves.ts";
import { livesOn } from "../device-move/moved-out.ts";
import { newId } from "../contracts.ts";
import { onlineDevice, whyNotOnline, type DeviceLink } from "../device-link/link.ts";
import { DeviceLinkError } from "../device-link/route.ts";
import type { DefaultSelectionContext } from "../default-model-selection.ts";
import { signInWarning, threadEngine, type DeviceEngine } from "../device-engines.ts";
import { passOn, type PersonWords } from "../passed-on.ts";
import { filesIn, RECEIVER_FETCHES_FILES_TIMEOUT_MS, type JobFiles } from "../host/job-files.ts";
import { openedFrom } from "../host/opened-from.ts";
import type { ThreadStart } from "../host/thread-start.ts";
import { jobFilesSchema, stoppedBySchema } from "../runtime/store.ts";
import { workOrigin, workOriginSchema, type WorkOrigin } from "../peer-provenance.ts";
import { ownerOrAdmin, pressedByPerson } from "../request-auth.ts";
import { conversationLanguage, serverLine } from "../server-lines.ts";
import { hasQueuedSteeredMessages, queuedThreadPosition } from "../steer-queue.ts";
import { savedTask, threadTitleFrom, type BotRecord, type Message, type Store, type TaskRecord } from "../store.ts";
import { PASS, type RouteHandler } from "../routes/table.ts";
import { limitRemoteThreads, remoteParent, remoteThreadState, remoteThreadStates, registerRemoteThread, reportRemoteThread, startRemoteThread, type RemoteThreadState } from "./link-routes.ts";
import { appsOf, botApps, botLimits, createPersonas, hostedBot, remoteScope, UNKNOWN_LIMITS, type BotLimits, type HostedBot, type PersonasDeps } from "./persona.ts";
import { createThreadMessages } from "./thread-messages.ts";
import { createWorkerThreads, notYoursToMessage, type WorkerThreadsDeps } from "./worker-threads.ts";
import type { OpenedLines } from "../host/opened-lines.ts";
import { type ResultWakes, THREAD_RESULT_NOTE } from "../host/result-wakes.ts";
import type { Coordinator } from "../coordinator.ts";

const REDELIVER_MS = 10_000;
const STATES_TIMEOUT_MS = 3_000;
const EQUIP_TIMEOUT_MS = 60_000;

const startedSchema = z.object({
  threadId: z.string(),
  deviceId: z.string(),
  title: z.string(),
  parent: remoteParent,
  origin: workOriginSchema,
  startedAt: z.number(),
  state: remoteThreadState,
  heardAt: z.number().optional(),
  handedBack: z.string().optional(),
  stopOwed: stoppedBySchema.optional(),
  toldComputer: z.string().optional(),
});

const taskSchema = z.custom<TaskRecord>((value) => typeof value === "object" && value !== null && typeof (value as TaskRecord).threadId === "string");

const hostedSchema = z.object({
  threadId: z.string(),
  bot: hostedBot.optional(),
  botName: z.string().default(""),
  title: z.string(),
  parentDeviceId: z.string(),
  plain: z.boolean().optional(),
  toolScope: remoteScope.optional(),
  apps: botApps.optional(),
  computer: z.string().optional(),
  parent: remoteParent,
  depth: z.number().int().min(1).default(1),
  startedAt: z.number(),
  reported: z.object({ messageId: z.string(), ok: z.boolean(), result: z.string(), stopped: z.boolean().optional(), files: jobFilesSchema.optional(), delivered: z.boolean() }).optional(),
  task: taskSchema.optional(),
});

const keptSchema = z.object({ threadId: z.string(), bot: hostedBot, limits: botLimits.optional(), task: taskSchema.optional() });

const savedSchema = z.object({ started: z.array(startedSchema).default([]), hosted: z.array(hostedSchema).default([]), kept: z.array(keptSchema).default([]) });

type Saved = z.infer<typeof savedSchema>;
type HostedRemoteThread = Omit<Saved["hosted"][number], "bot" | "task"> & { bot: HostedBot };
type KeptThread = Omit<Saved["kept"][number], "task">;

interface RemoteThreadRow {
  threadId: string;
  title: string;
  device: string;
  state: RemoteThreadState;
  startedAt: number;
  lastActivityAt?: number;
  knownAt?: number;
  offline?: string;
}

type Opened = { state: "running" } | { state: "queued"; position?: number } | { state: "failed"; error: string };

export interface RemoteThreadsDeps {
  dataDir: string;
  link: DeviceLink;
  store: Pick<Store, "bots" | "bot" | "ownBot" | "createTask" | "hostThreads" | "patchBot" | "deleteBot" | "botByThread" | "patchTask" | "taskByThread" | "computerSetting" | "activePath" | "appendMessage" | "onChange" | "tasks">;
  movedOut: PersonasDeps["movedOut"];
  ownerNow: PersonasDeps["ownerNow"];
  skills: PersonasDeps["skills"];
  mcp: PersonasDeps["mcp"];
  threadStart: ThreadStart;
  staysHere(mcpServer: string): boolean;
  computerRefusal(botId: string, threadId: string, deviceId: string): string | null;
  desktopManaged: boolean;
  returned(threadId: string): void;
  indexedTitle(threadId: string): string | undefined;
  openThread(botId: string, threadId: string, text: string, origin: WorkOrigin, asker: { botId: string; name: string }, passedOn: Message["passedOn"]): Promise<Opened>;
  sourceApprovalMode(botId: string, threadId: string): z.infer<typeof startRemoteThread.input>["approvalMode"];
  outside(threadId: string): boolean;
  worksInBotChat(threadId: string): boolean;
  checkModel(raw: unknown): { ok: true; selection: { instanceId: string; model: string } } | { ok: false; error: string };
  threadDepth(threadId: string): number;
  engines(): Promise<DeviceEngine[]>;
  engineContext: DefaultSelectionContext;
  threadBusy(botId: string, threadId: string): boolean;
  workUnder(botId: string, threadId: string): boolean;
  awaitingAnswer(threadId: string): boolean;
  drainQueue(): void;
  workers: Pick<WorkerThreadsDeps, "state" | "answerableQuestion" | "answer" | "steer" | "queue" | "stop" | "messaged" | "stopped" | "stopJobs"> & { lines: OpenedLines };
  files: Pick<JobFiles, "bring">;
  results: Pick<ResultWakes, "deliver">;
  jobs: Pick<Coordinator, "waitForHelper" | "helperNotStarted" | "helperResult">;
  settleLocal(): void;
}

const load = (file: string): Saved => readSavedStateOrEmpty(file, savedSchema, savedSchema.parse({}));

const REPORT_CAP = 16_000;

export const clippedReport = (result: string) => result.length <= REPORT_CAP ? result
  : `${result.slice(0, REPORT_CAP)}\n\n[Cut at ${REPORT_CAP.toLocaleString("en")} characters: read the whole report with read_thread.]`;

export const STOPPED_BEFORE_ANSWER = { ok: false, result: "It was stopped in that thread before it answered." };
const stopped = (message: Message) => message.kind === "activity" && isStoppedTurnName(message.tool?.name ?? "");
export const endedWithoutReply = (rows: readonly Message[]): { ok: boolean; result: string; hostError?: true } =>
  rows.some(stopped) ? STOPPED_BEFORE_ANSWER : { ok: false, result: "The thread ended without a reply.", hostError: true };

export const endedWithoutResult = (title: string, threadId: string, why: string) => `#${title} ended without a result [thread id: ${threadId}]: ${why}.`;
export const STOPPED_BY_PERSON = "the person stopped it";
export const stoppedByPerson = (path: readonly Message[]): boolean => path.slice(path.findLastIndex((row) => row.role === "user") + 1)
  .some((row) => row.kind === "activity" && row.tool?.name === PERSON_STOPPED_TURN_NAME);

export function lastOutcome(path: readonly Message[], deliveredThrough?: string): { messageId: string; ok: boolean; result: string; hostError?: boolean } | null {
  const sent = path.findLastIndex((message) => message.role === "user" && (!message.steered || message.requestPending !== undefined));
  const delivered = deliveredThrough === undefined ? -1 : path.findIndex((message) => message.id === deliveredThrough);
  const after = sent < 0 ? [] : path.slice(Math.max(sent, delivered) + 1);
  const last = after.at(-1);
  if (!last || after.some((message) => message.kind === "activity" && message.tool?.name === PERSON_STOPPED_TURN_NAME)) return null;
  const said = (message: Message) => message.role === "bot" && message.kind === "text" && !message.sideReply && !message.autoSummary && Boolean(message.text?.trim());
  const finished = after.filter((message) => said(message) && message.turnTerminal);
  const replies = finished.length ? finished : after.filter(said).slice(-1);
  const report = replies.at(-1);
  const reportAt = report ? after.lastIndexOf(report) : -1;
  const failure = after.findLast((message, index) => index > reportAt && message.kind === "activity" && message.tool?.ok === false && failedTurnCause(message.tool.name) !== null)?.tool?.name;
  const text = replies.map((reply) => reply.text!.trim()).join("\n\n");
  if (report && !failure && report.turnSucceeded !== false) return { messageId: last.id, ok: true, result: text };
  if (report) return { messageId: last.id, ok: false, result: `${failure ?? "The turn failed"} after this reply:\n\n${text}` };
  if (delivered > sent) return null;
  return { messageId: last.id, ...(failure ? { ok: false, result: failure } : endedWithoutReply(after)) };
}

const isHolder = (bot: BotRecord) => (bot as { hostsThreads?: unknown }).hostsThreads === true;

export function createRemoteThreads(deps: RemoteThreadsDeps) {
  const { link, store } = deps;
  const file = join(deps.dataDir, "remote-threads.json");
  const loaded = load(file);
  const holder = store.bots.find(isHolder);
  const asBots = new Map<string, BotRecord>();

  function hostedBotRecord(bot: HostedBot, name: string, task: TaskRecord): BotRecord {
    const known = asBots.get(bot.botId);
    if (known) {
      known.tasks = [task, ...(known.tasks ?? []).filter((one) => one.threadId !== task.threadId)];
      return known;
    }
    const made: BotRecord = {
      id: bot.botId, threadId: task.threadId, name, title: "", description: "", soul: "", soulHash: soulHash(""), notifications: true, color: rotationColor(0),
      unread: false, modelSelection: structuredClone(task.modelSelection!), approvalMode: "ask", resumeCursors: {}, createdAt: task.createdAt, cloudBackend: "vps", tasks: [task],
    };
    asBots.set(bot.botId, made);
    return made;
  }

  const legacyTask = (threadId: string, task: TaskRecord | undefined): TaskRecord | undefined => {
    const found = task ?? holder?.tasks?.find((one) => one.threadId === threadId);
    return found && { ...found, modelSelection: found.modelSelection ?? holder?.modelSelection };
  };
  const saved: { started: Saved["started"]; hosted: HostedRemoteThread[]; kept: KeptThread[] } = { started: loaded.started, hosted: [], kept: [] };
  for (const { task, ...row } of loaded.hosted) {
    const bot = row.bot ?? { ownerDeviceId: row.parentDeviceId, botId: row.parent.botId };
    const kept = legacyTask(row.threadId, task);
    const record: HostedRemoteThread = { ...row, bot, ...(row.bot ? {} : { plain: true }), botName: row.botName || row.parent.botName };
    saved.hosted.push(record);
    if (kept) hostedBotRecord(bot, record.botName, kept);
  }
  for (const { task, ...row } of loaded.kept) {
    saved.kept.push(row);
    const kept = legacyTask(row.threadId, task);
    if (kept) hostedBotRecord(row.bot, "", kept);
  }

  const taskOf = (botId: string, threadId: string) => asBots.get(botId)?.tasks?.find((task) => task.threadId === threadId);
  const save = () => {
    const withTask = <T extends { threadId: string; bot: HostedBot }>(row: T) => {
      const task = taskOf(row.bot.botId, row.threadId);
      return task ? { ...row, task: savedTask({ ...task, modelSelection: task.modelSelection ?? asBots.get(row.bot.botId)!.modelSelection }) } : row;
    };
    writeFileAtomicIfChanged(file, `${JSON.stringify({ started: saved.started, hosted: saved.hosted.map(withTask), kept: saved.kept.map(withTask) }, null, 2)}\n`);
  };
  const hosted = new Map(saved.hosted.filter((record) => !store.ownBot(record.bot.botId)).map((record) => [record.threadId, record]));
  const hostedFor = (threadId: string) => hosted.get(threadId)?.bot ?? saved.kept.find((record) => record.threadId === threadId)?.bot;
  const hostedAbove = (threadId: string) => hosted.get(threadId) ?? [...openedFrom(store, threadId)].map((task) => hosted.get(task.threadId)).find(Boolean);

  /** Security: the setting holds for every way onto a device except the one the bot lives on and the one its thread already runs on. */
  const whyNotOn = (botId: string, threadId: string, deviceId: string): string | null =>
    [link.id, hostedFor(threadId)?.ownerDeviceId].includes(deviceId) ? null : deps.computerRefusal(botId, threadId, deviceId);
  const whyNotAgainHere = (botId: string, threadId: string) => (hostedFor(threadId) ? deps.computerRefusal(botId, threadId, link.id) : null);

  store.hostThreads({
    bot: (id) => asBots.get(id),
    botByThread: (threadId) => {
      const bot = hostedFor(threadId);
      return bot && taskOf(bot.botId, threadId) ? asBots.get(bot.botId) : undefined;
    },
    limitsOf,
    save,
  });
  save();
  if (holder) {
    store.patchBot(holder.id, { tasks: [], threadId: newId() });
    store.deleteBot(holder.id);
  }

  const deviceName = (id: string) => link.devices().find((device) => device.id === id)?.name ?? id;
  const keptHere = (threadId: string) => saved.kept.find((record) => record.threadId === threadId && !store.ownBot(record.bot.botId));
  const personas = createPersonas(deps, (threadId) => {
    const record = hostedAbove(threadId), kept = record ? undefined : keptHere(threadId);
    if (record) return { ...record, learn: (limits) => { Object.assign(record, limits); save(); } };
    return kept && { bot: kept.bot, kept: true, learn: (limits) => { kept.limits = { ...UNKNOWN_LIMITS, ...limits }; save(); } };
  }, (threadId) => saved.started.find((record) => record.threadId === threadId)?.parent.threadId);
  rmSync(join(deps.dataDir, "remote-personas.json"), { force: true });
  const slotOwner = (threadId?: string) => threadId ? hosted.get(threadId)?.parent.botId : undefined;
  function limitsOf(bot: BotRecord, threadId: string): BotLimits {
    if (store.ownBot(bot.id)) return { apps: appsOf(bot), toolScope: bot.toolScope, computer: bot.computer };
    const record = hosted.get(threadId), openedIn = store.taskByThread(bot.id, threadId)?.openedBy?.threadId;
    if (record) return { apps: record.apps ?? UNKNOWN_LIMITS.apps, toolScope: record.toolScope, computer: record.computer };
    return keptHere(threadId)?.limits ?? (openedIn ? limitsOf(bot, openedIn) : UNKNOWN_LIMITS);
  }

  function liveState({ bot: { botId }, threadId }: HostedRemoteThread): "running" | "queued" | "waiting-on-you" | null {
    const task = store.taskByThread(botId, threadId);
    if (!task) return null;
    if (task.activity === "waiting-on-you" || deps.awaitingAnswer(threadId)) return "waiting-on-you";
    if (deps.threadBusy(botId, threadId)) return "running";
    if (queuedThreadPosition(botId, threadId) !== null || hasQueuedSteeredMessages(botId, threadId)) return "queued";
    return null;
  }

  function hostedState(record: HostedRemoteThread): RemoteThreadState {
    const live = liveState(record);
    if (live) return live;
    if (!record.reported) return store.taskByThread(record.bot.botId, record.threadId) ? "running" : "failed";
    return record.reported.ok ? "done" : "failed";
  }

  const sending = new WeakSet<NonNullable<HostedRemoteThread["reported"]>>();
  async function deliver(record: HostedRemoteThread): Promise<void> {
    const reported = record.reported;
    if (!reported || reported.delivered || sending.has(reported)) return;
    sending.add(reported);
    try {
      await link.call(record.parentDeviceId, reportRemoteThread, { threadId: record.threadId, parentThreadId: record.parent.threadId, messageId: reported.messageId, ok: reported.ok, result: reported.result, files: reported.files, ...(reported.stopped ? { stopped: true } : {}) },
        reported.files?.length ? { timeoutMs: RECEIVER_FETCHES_FILES_TIMEOUT_MS } : {});
    } catch (error) {
      if (!(error instanceof DeviceLinkError) || error.status >= 500) return;
      if (error.status === 409 && record.reported === reported && !reported.delivered) {
        const line = store.appendMessage(record.threadId, { role: "bot", kind: "activity", tool: { name: serverLine(conversationLanguage(record.threadId), "server.teammates.sendFailed", { detail: error.message }), ok: false } });
        reported.messageId = line.id;
      }
    } finally {
      sending.delete(reported);
    }
    if (record.reported !== reported) return;
    reported.delivered = true;
    save();
  }

  const unsettled = new Set(saved.hosted.map((record) => record.threadId));
  function settle(): void {
    let changed = false;
    for (const record of saved.hosted) {
      if (liveState(record)) unsettled.add(record.threadId);
      if (!unsettled.has(record.threadId) || liveState(record) || deps.workUnder(record.bot.botId, record.threadId)) continue;
      unsettled.delete(record.threadId);
      const path = store.activePath(record.threadId);
      const outcome = !store.taskByThread(record.bot.botId, record.threadId) ? { messageId: "deleted", ok: false, result: "The thread was deleted." }
        : stoppedByPerson(path) ? { messageId: path.at(-1)!.id, ok: false, result: "", stopped: true }
        : lastOutcome(path, record.reported?.messageId);
      if (!outcome || outcome.messageId === record.reported?.messageId) continue;
      const files = filesIn(path.slice(path.findIndex((row) => row.id === record.reported?.messageId) + 1));
      record.reported = { ...outcome, ...(files.length ? { files } : {}), delivered: false };
      changed = true;
      void deliver(record);
    }
    if (changed) save();
  }

  async function readToOpen(threadId: string) {
    const read = await personas.readToOpen(threadId);
    if (read) unsettled.add(threadId);
    return read;
  }

  function queueWaitsForRead(threadId: string): boolean {
    const waits = personas.queueWaitsForRead(threadId);
    if (waits) unsettled.add(threadId);
    return waits;
  }

  function owesResult(threadId: string): boolean {
    settle();
    return unsettled.has(threadId) || saved.hosted.some((record) => record.threadId === threadId && record.reported?.delivered === false);
  }

  let settling = false;
  function settleSoon(): void {
    if (settling || !saved.hosted.length) return;
    settling = true;
    setImmediate(() => {
      settling = false;
      settle();
    });
  }
  store.onChange(settleSoon);

  const telling = new Set<string>();
  async function tellComputerSettings(deviceId: string): Promise<void> {
    const changed = saved.started.flatMap((record) => {
      if (record.deviceId !== deviceId || !store.bot(record.parent.botId)) return [];
      const computer = store.computerSetting(record.parent.botId, record.parent.threadId);
      return computer === record.toldComputer ? [] : [{ record, computer }];
    });
    if (!changed.length || telling.has(deviceId)) return;
    telling.add(deviceId);
    try {
      await link.call(deviceId, limitRemoteThreads, { computers: Object.fromEntries(changed.map(({ record, computer }) => [record.threadId, computer ?? null])) });
    } catch (error) {
      if (error instanceof DeviceLinkError) return;
      throw error;
    } finally {
      telling.delete(deviceId);
    }
    for (const { record, computer } of changed) record.toldComputer = computer;
    save();
    await tellComputerSettings(deviceId);
  }
  function tellDevicesOnline(): void {
    if (saved.started.length) for (const { id, online } of link.devices()) if (online) void tellComputerSettings(id);
  }
  store.onChange(({ type }) => { if (type === "bot") tellDevicesOnline(); });
  link.handle(limitRemoteThreads, async ({ computers }, caller) => {
    for (const record of saved.hosted) if (record.parentDeviceId === caller.id && record.threadId in computers) record.computer = computers[record.threadId] ?? undefined;
    save();
    tellDevicesOnline();
    return {};
  });
  const redeliver = setInterval(() => {
    for (const record of saved.hosted) void deliver(record);
    tellDevicesOnline();
    const online = new Set(link.devices().filter((device) => device.online).map((device) => device.id));
    for (const { threadId, deviceId, parent, stopOwed } of saved.started) if (stopOwed && online.has(deviceId)) void workers.stopThreads({ id: parent.botId, name: parent.botName }, [threadId], stopOwed);
    if ([...saved.hosted, ...saved.kept].some(({ bot, threadId }) => hasQueuedSteeredMessages(bot.botId, threadId))) deps.drainQueue();
  }, REDELIVER_MS);
  redeliver.unref();

  const starting = new Map<string, Pick<Saved["started"][number], "deviceId" | "parent" | "origin" | "toldComputer"> & { jobId?: string; equip(threadId: string, title: string): Promise<void> }>();
  link.handle(registerRemoteThread, async ({ startId, threadId, title }, caller) => {
    const pending = starting.get(startId);
    if (!pending || pending.deviceId !== caller.id || saved.started.some((child) => child.threadId === threadId)) {
      throw new DeviceLinkError(409, "No matching thread start is pending.");
    }
    const { jobId, equip, ...started } = pending;
    if (jobId && !deps.jobs.waitForHelper(jobId, { threadId, title })) throw new DeviceLinkError(409, "The job this thread was for has ended.");
    starting.delete(startId);
    saved.started.push({ ...started, threadId, title, startedAt: Date.now(), state: "running" });
    save();
    await equip(threadId, title);
    return { registered: true };
  });

  link.handle(startRemoteThread, async (input, caller) => {
    const engines = await deps.engines();
    const picked = deps.checkModel(threadEngine(engines, input.modelSelection, input.engineNamed, deps.engineContext));
    if (!picked.ok) throw new DeviceLinkError(400, picked.error);
    const warning = signInWarning(engines, picked.selection, link.name);
    const bot = { ownerDeviceId: input.ownerDeviceId ?? caller.id, botId: input.botId };
    const createdAt = Date.now();
    const own = store.ownBot(input.botId);
    const approvalMode = own ? narrowerApprovalMode(approvalModeFor(own), input.approvalMode) : input.approvalMode;
    const task: TaskRecord | null = own ? store.createTask(own.id, input.title, false, undefined, undefined, undefined, picked.selection, undefined, false, true) : {
      threadId: newId(), title: threadTitleFrom(input.title), createdAt, updatedAt: createdAt, resumeCursors: {}, modelSelection: picked.selection,
      approvalMode, autoApprove: approvalMode === "auto", alwaysAllow: [], unread: false, activity: "idle", busy: false,
    };
    if (!task) throw new DeviceLinkError(409, "That bot is no longer on its device.");
    const record: HostedRemoteThread = {
      threadId: task.threadId, bot, botName: input.botName, title: task.title, parentDeviceId: caller.id, ...(input.plain ? { plain: true } : {}), toolScope: input.toolScope, apps: input.apps,
      computer: input.computer, parent: input.parent, depth: input.depth, startedAt: createdAt,
    };
    saved.hosted.push(record);
    unsettled.add(task.threadId);
    if (!own) {
      hosted.set(task.threadId, record);
      hostedBotRecord(bot, input.botName, task);
    }
    store.patchTask(bot.botId, task.threadId, { parent: { botId: input.parent.botId, threadId: input.parent.threadId, ...(input.worksInBotChat ? { worksInBotChat: true as const } : {}) }, approvalMode, autoApprove: approvalMode === "auto", ...(input.projectId ? { projectId: input.projectId } : {}), ...(input.outside ? { outside: true as const } : {}) });
    if (input.startId) await link.call(caller.id, registerRemoteThread, { startId: input.startId, threadId: task.threadId, title: task.title }, { timeoutMs: EQUIP_TIMEOUT_MS });
    const opened = await deps.openThread(bot.botId, task.threadId, input.message, input.origin, { botId: input.botId, name: input.botName }, input.passedOn);
    if (opened.state === "failed") {
      record.reported = { messageId: "not-started", ok: false, result: opened.error, delivered: true };
      unsettled.delete(task.threadId);
      save();
      return { threadId: task.threadId, botId: input.botId, title: task.title, state: "failed" as const, error: opened.error, warning };
    }
    return { threadId: task.threadId, botId: input.botId, title: task.title, state: opened.state, ...(opened.state === "queued" ? { position: opened.position } : {}), warning };
  });

  const handingBack = new Map<string, Promise<void>>();
  const bringingFiles = new Set<Saved["started"][number]>();
  link.handle(reportRemoteThread, async (input, caller) => {
    const record = saved.started.find((started) => started.threadId === input.threadId && started.deviceId === caller.id && started.parent.threadId === input.parentThreadId);
    if (!record) throw new DeviceLinkError(404, "No thread was started from here with that id.");
    if (input.messageId !== undefined && record.handedBack === input.messageId) return { delivered: true };
    const parent = store.bot(record.parent.botId);
    const gone = parent ? null : deps.movedOut.get(record.parent.botId);
    const moved = gone ? livesOn(gone, deviceName(gone.to)) : botMoveRefusal(parent);
    record.state = input.ok && !moved ? "done" : "failed";
    record.heardAt = Date.now();
    save();
    if (moved) throw new DeviceLinkError(409, moved);
    if (input.stopped) deps.workers.stopped(record.threadId);
    else deps.returned(record.threadId);
    if (!parent || (!store.taskByThread(parent.id, record.parent.threadId) && parent.threadId !== record.parent.threadId)) return { delivered: true };
    deps.workers.lines.ended(record.parent.threadId, record.threadId, { ok: input.ok, stopped: input.stopped === true });
    bringingFiles.add(record);
    try { await deps.files.bring(caller.id, input.files); } finally { bringingFiles.delete(record); }
    const where = `#${record.title} on ${deviceName(record.deviceId)}`;
    const text = `${input.ok ? `${where} finished` : `${where} failed`} [thread id: ${record.threadId}]:\n\n${clippedReport(input.result)}`;
    const report = `${record.threadId}:${input.messageId ?? newId()}`;
    if (input.stopped) {
      deps.jobs.helperResult(record.threadId, { id: report, text: endedWithoutResult(`${record.title} on ${deviceName(record.deviceId)}`, record.threadId, STOPPED_BY_PERSON) });
      deps.settleLocal();
      return { delivered: true };
    }
    const handing = handingBack.get(report) ?? new Promise<void>((resolve) => deps.results.deliver(parent.id, record.parent.threadId, {
      threadId: record.threadId, id: report, text, files: input.files, peerAsk: { botId: parent.id, name: parent.name }, origin: record.origin,
      prompt: `${text}\n\n${THREAD_RESULT_NOTE}`,
      accepted: () => {
        record.handedBack = input.messageId;
        save();
        resolve();
      },
    }));
    handingBack.set(report, handing);
    await handing;
    handingBack.delete(report);
    return { delivered: true };
  });

  link.handle(remoteThreadStates, async ({ threadIds }, caller) => {
    const states: Record<string, RemoteThreadState> = {}, lastActivityAt: Record<string, number> = {};
    for (const record of saved.hosted) {
      if (record.parentDeviceId !== caller.id || !threadIds.includes(record.threadId)) continue;
      states[record.threadId] = hostedState(record);
      const task = store.taskByThread(record.bot.botId, record.threadId);
      if (task) lastActivityAt[record.threadId] = task.updatedAt ?? task.createdAt;
    }
    return { states, lastActivityAt };
  });

  const levelHandedOn = (from: BotRecord, fromThreadId: string): ApprovalMode => {
    const level = deps.sourceApprovalMode(from.id, fromThreadId);
    return store.ownBot(from.id) ? narrowerApprovalMode(approvalModeFor(from), level) : level;
  };
  const levelHandedOnHere = (from: BotRecord, fromThreadId: string): ApprovalMode | undefined =>
    [...openedFrom(store, fromThreadId)].some((task) => task.parent) ? levelHandedOn(from, fromThreadId) : undefined;

  function checkFields(from: BotRecord, fromThreadId: string, body: Record<string, unknown>, device: string): ReturnType<ThreadStart["check"]> {
    const named = (["skills", "mcpServers", "folder"] as const).filter((field) => (Array.isArray(body[field]) ? (body[field] as unknown[]).length : body[field]));
    const above = hostedAbove(fromThreadId);
    if (above && named.length) return { error: `Skills, MCP servers and folders can be named only in a thread on ${deviceName(above.bot.ownerDeviceId)}, where you live. Leave them out to start this on ${device}.` };
    if (body.plain === true && named.some((field) => field !== "folder")) return { error: "plain sends only the message: leave skills and mcp_servers out, or leave plain out." };
    return deps.threadStart.check(from, fromThreadId, body);
  }

  async function start(from: BotRecord, fromThreadId: string, origin: WorkOrigin, body: Record<string, unknown>, startRefusal: (deviceId: string) => string | null, scope?: { ask(request: AskFirstRequest): Promise<AskFirstOutcome>; personWords: PersonWords; jobId?: string }): Promise<{ status: number; body: Record<string, unknown> }> {
    const wanted = typeof body.device === "string" ? body.device : "";
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (!wanted.trim() || !title || !message) return { status: 400, body: { error: "device, title and message are required" } };
    if (title.length > 80 || /[\r\n]/.test(title)) return { status: 400, body: { error: "title must be one line of at most 80 characters" } };
    const device = onlineDevice(link, wanted);
    if (device instanceof DeviceLinkError) return { status: device.status, body: { error: device.message } };
    if (device.self) return { status: 200, body: { here: true, device: device.name } };
    const refused = startRefusal(device.id);
    if (refused) return { status: 403, body: { error: refused } };
    const fields = checkFields(from, fromThreadId, body, device.name);
    if ("error" in fields) return { status: 400, body: fields };
    if ("existing" in fields) return { status: 200, body: { ...fields.existing, existing: true } };
    const travels = fields.servers.filter((name) => !deps.staysHere(name));
    let mcp = fields.servers.filter((name) => deps.staysHere(name)).map((name) => `${name}: not on that thread, it runs only on ${link.name}. Only servers reached by a web address go along.`);
    const asked = await scope?.ask({ tool: DEVICE_THREAD_CARD, kind: "other-device", subject: device.name, change: `#${title}\n\n${message}`, oncePerScript: `${DEVICE_THREAD_CARD}:${device.id}` });
    if (asked === "deny") return { status: 403, body: { error: `The person did not allow starting #${title} on ${device.name}, so it did not start.` } };
    const parent = { botId: from.id, botName: from.name, threadId: fromThreadId };
    const sentOrigin: WorkOrigin = origin.kind === "user" ? { kind: "user", request: origin.request } : origin;
    const startId = newId(), limits = limitsOf(from, fromThreadId);
    starting.set(startId, { deviceId: device.id, parent, origin, toldComputer: limits.computer, ...(scope?.jobId ? { jobId: scope.jobId } : {}),
      equip: async (id, threadTitle) => { mcp = [...await deps.threadStart.equip(from, fromThreadId, { ...fields, servers: travels }, { id, title: threadTitle }), ...mcp]; } });
    let opened: z.output<typeof startRemoteThread.output>;
    try {
      opened = await link.call(device.id, startRemoteThread, { startId, parent, title, message, projectId: fields.projectId, origin: sentOrigin, passedOn: scope?.personWords(passOn) ?? [], approvalMode: levelHandedOn(from, fromThreadId), ...limits, depth: deps.threadDepth(fromThreadId) + 1, outside: deps.outside(fromThreadId), worksInBotChat: deps.worksInBotChat(fromThreadId), botId: from.id, ownerDeviceId: hostedAbove(fromThreadId)?.bot.ownerDeviceId, botName: from.name, plain: body.plain === true, engineNamed: body.modelSelection !== undefined, modelSelection: (body.modelSelection as { instanceId: string; model: string } | undefined) ?? { instanceId: from.modelSelection.instanceId, model: from.modelSelection.model } },
        travels.length ? { timeoutMs: EQUIP_TIMEOUT_MS + 30_000 } : {});
    } catch (error) {
      if (!(error instanceof DeviceLinkError)) throw error;
      const text = error.status === 504 ? error.message : `${device.name} refused it: ${error.message}`;
      return { status: error.status === 400 || error.status === 409 ? error.status : 502, body: { error: text } };
    } finally {
      starting.delete(startId);
    }
    const registered = saved.started.find((child) => child.threadId === opened.threadId && child.deviceId === device.id);
    const alreadyBack = registered?.heardAt !== undefined;
    if (!registered) {
      saved.started.push({ threadId: opened.threadId, deviceId: device.id, title: opened.title, parent, origin, toldComputer: limits.computer, startedAt: Date.now(), state: opened.state, heardAt: Date.now() });
    } else if (!registered.heardAt) {
      registered.state = opened.state;
      registered.heardAt = Date.now();
    }
    save();
    const taskId = scope && deps.threadStart.track(from, fromThreadId, fields, { id: opened.threadId, title: opened.title }, opened.state !== "failed");
    if (alreadyBack) deps.returned(opened.threadId);
    if (scope?.jobId && opened.state === "failed") deps.jobs.helperNotStarted(scope.jobId, opened.threadId);
    deps.workers.lines.opened(fromThreadId, { botId: opened.botId, threadId: opened.threadId, title: opened.title, device: device.name });
    if (opened.state === "failed") deps.workers.lines.set(fromThreadId, opened.threadId, { state: "failed" });
    return { status: 201, body: { ...opened, device: device.name, ...(taskId ? { taskId } : {}), ...(mcp.length ? { mcp } : {}) } };
  }

  const heard = new Map<string, { state: RemoteThreadState; at: number }>();
  async function list(from: BotRecord): Promise<RemoteThreadRow[]> {
    const mine = saved.started.filter((record) => record.parent.botId === from.id);
    const live = new Map<string, { state: RemoteThreadState; lastActivityAt?: number }>(), offline = new Map<string, string>();
    await Promise.all([...new Set(mine.map((record) => record.deviceId))].map(async (deviceId) => {
      const device = link.devices().find((one) => one.id === deviceId) ?? { name: deviceId, online: false };
      if (!device.online) return void offline.set(deviceId, whyNotOnline(device));
      const records = mine.filter((record) => record.deviceId === deviceId);
      try {
        const answer = await link.call(deviceId, remoteThreadStates, { threadIds: records.map((record) => record.threadId) }, { timeoutMs: STATES_TIMEOUT_MS });
        for (const [threadId, state] of Object.entries(answer.states)) {
          live.set(threadId, { state, lastActivityAt: answer.lastActivityAt?.[threadId] });
          heard.set(threadId, { state, at: Date.now() });
        }
      } catch {
        offline.set(deviceId, `${device.name} didn't answer in ${STATES_TIMEOUT_MS / 1_000} s.`);
      }
    }));
    return mine.sort((a, b) => b.startedAt - a.startedAt).map((record) => {
      const now = live.get(record.threadId), heardHere = heard.get(record.threadId), away = offline.get(record.deviceId);
      const known = heardHere && heardHere.at > (record.heardAt ?? 0) ? heardHere : { state: record.state, at: record.heardAt ?? record.startedAt };
      return {
        threadId: record.threadId, title: deps.indexedTitle(record.threadId) ?? record.title, device: deviceName(record.deviceId), startedAt: record.startedAt,
        ...(now ? { state: now.state, ...(now.lastActivityAt ? { lastActivityAt: now.lastActivityAt } : {}) }
          : { state: known.state, knownAt: known.at, ...(away ? { offline: away } : {}) }),
      };
    });
  }

  const messages = createThreadMessages({ ...deps, families: saved, whyNotAgainHere });
  const workers = createWorkerThreads({ ...deps.workers, link, store, families: saved, whyNotAgainHere, outside: deps.outside, stopOwed(threadId, by) {
    saved.started.find((record) => record.threadId === threadId)!.stopOwed = by;
    save();
  } });
  const internalRoutes = (scope: {
    from: BotRecord; fromThreadId: string; origin: () => WorkOrigin; personWords: PersonWords;
    ownsThread: (botId: string, threadId: string) => boolean; startRefusal: () => string | null;
    ask: (request: AskFirstRequest) => Promise<AskFirstOutcome>;
    stopJobs: () => string[];
    jobId?: string;
  }): RouteHandler =>
    async ({ req, res, path, method, json, readBody }) => {
      const messaging = path === "/api/internal/thread-messages";
      const working = path === "/api/internal/worker-threads";
      if (path !== "/api/internal/remote-threads" && !messaging && !working) return PASS;
      if (!scope.ownsThread(scope.from.id, scope.fromThreadId)) return json(res, 403, { error: "source conversation does not belong to sender" });
      if (messaging || working) {
        if (method !== "POST") return PASS;
        const body = await readBody(req, 200_000);
        if (working && body.action === "stop" && body.all === true) return json(res, 200, { text: await workers.stopAll(scope.from, scope.fromThreadId, scope.stopJobs) });
        const label = messages.label(scope.from.id, scope.fromThreadId);
        const acted = await workers.act(scope.from, scope.fromThreadId, label, scope.origin(), scope.personWords, messaging ? { ...body, action: "message" } : body);
        if (acted.status === 200 && messaging && "label" in acted.body) {
          const messaged = saved.started.find((record) => record.threadId === String(body.thread_id).trim());
          if (messaged) {
            messaged.state = "running";
            save();
            deps.workers.messaged(messaged.threadId);
          }
          const waitedFor = scope.jobId ? workers.threadUnder(scope.fromThreadId, String(body.thread_id).trim()) : undefined;
          if (waitedFor) deps.jobs.waitForHelper(scope.jobId!, waitedFor);
          store.appendMessage(scope.fromThreadId, {
            role: "bot", kind: "activity",
            tool: { name: serverLine(conversationLanguage(scope.fromThreadId), "server.threadMessages.sent", { thread: acted.body.label, device: acted.body.device }), ok: true },
          });
        }
        if (acted.status !== 403 || !messaging || deps.outside(scope.fromThreadId)) return json(res, acted.status, acted.body);
        const sent = await messages.send(scope.from, scope.fromThreadId, scope.origin(), scope.personWords, body);
        const refused = sent.status === 403 || sent.status === 404;
        return json(res, refused ? 403 : sent.status, refused ? { error: notYoursToMessage(String(body.thread_id).trim()) } : sent.body);
      }
      if (method === "GET") return json(res, 200, { threads: await list(scope.from) });
      if (method !== "POST") return PASS;
      const started = await start(scope.from, scope.fromThreadId, scope.origin(), await readBody(req, 200_000),
        (deviceId) => whyNotOn(scope.from.id, scope.fromThreadId, deviceId) ?? scope.startRefusal(), scope);
      return json(res, started.status, started.body);
    };

  const routes: RouteHandler = async ({ req, res, path, method, auth, json, readBody }) => {
    const asked = /^\/api\/bots\/([^/]+)\/(devices|device-threads)$/.exec(path);
    const bot = asked && ownerOrAdmin(auth) ? store.bot(decodeURIComponent(asked[1]!)) : undefined;
    if (!bot) return PASS;
    if (asked![2] === "devices") return method === "GET" ? json(res, 200, { devices: link.devices() }) : PASS;
    if (method !== "POST") return PASS;
    const body = await readBody(req, 200_000);
    const threadId = typeof body.threadId === "string" ? body.threadId : "";
    if (!store.taskByThread(bot.id, threadId) && bot.threadId !== threadId) return json(res, 404, { error: "That conversation is not this bot's." });
    const message = typeof body.message === "string" ? body.message.trim() : "";
    const started = await start(bot, threadId, workOrigin({ role: "user", kind: "text", text: message }),
      { device: body.device, title: message.split("\n", 1)[0]!.trim().slice(0, 80), message },
      (deviceId) => (pressedByPerson(auth, req, deps.desktopManaged) ? null : whyNotOn(bot.id, threadId, deviceId)));
    return json(res, started.status, started.body);
  };

  function keepOpened(fromThreadId: string, task: TaskRecord): void {
    const bot = hostedFor(fromThreadId);
    if (!bot) return;
    task.modelSelection ??= structuredClone(asBots.get(bot.botId)!.modelSelection);
    saved.kept.push({ threadId: task.threadId, bot });
    save();
  }

  function keepUnder(bot: HostedBot, from: BotRecord, threadIds: string[]): void {
    const moving = (from.tasks ?? []).filter((task) => threadIds.includes(task.threadId));
    if (!moving.length) return;
    const archivedAt = Date.now();
    for (const task of moving) hostedBotRecord(bot, "", { ...task, modelSelection: task.modelSelection ?? from.modelSelection, archivedAt: task.archivedAt ?? archivedAt });
    saved.kept.push(...moving.map((task) => ({ threadId: task.threadId, bot })));
    store.patchBot(from.id, { tasks: (from.tasks ?? []).filter((task) => !threadIds.includes(task.threadId)) });
  }

  const waitsElsewhere = (threadId: string) => saved.started.some((record) => record.parent.threadId === threadId && (bringingFiles.has(record) || ["running", "queued", "waiting-on-you"].includes(record.state)));
  const hosts = (botId: string) => asBots.has(botId);
  const hostedBots = () => [...asBots.values()];
  const hostedDepth = (threadId: string) => saved.hosted.find((record) => record.threadId === threadId)?.depth;
  const startedThread = (threadId: string): { title: string; state: RemoteThreadState } | undefined => {
    const record = saved.started.find((one) => one.threadId === threadId);
    return record && { title: deps.indexedTitle(threadId) ?? record.title, state: record.state };
  };
  const startedLive = (threadId: string) => ["running", "queued", "waiting-on-you"].includes(startedThread(threadId)?.state ?? "");
  return { whyNotOn, startedThread, startedLive, internalRoutes, personas, readToOpen, queueWaitsForRead, routes, slotOwner, limitsOf, hostedFor, hostedDepth, levelHandedOnHere, hosts, hostedBots, keepOpened, keepUnder, settleSoon, families: saved, owesResult, waitsElsewhere, stopThreads: workers.stopThreads };
}
