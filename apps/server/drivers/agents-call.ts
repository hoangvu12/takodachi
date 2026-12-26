import { coordinateCall } from "./agents-coordinate-call.ts";
import { callSubmitOutput } from "./agents-submit-output.ts";
import { SUBMIT_OUTPUT_TOOL } from "../runtime/output.ts";
import { execStopText, type ExecStop } from "../exec-outcome.ts";
import { otherChatMessage, otherChatsText } from "./other-chats-text.ts";
import { listChatsCall, readChatCall } from "./past-chats-text.ts";
import { RUNS_NOTHING_NOTE } from "../bot-reach.ts";
import { agentsCallMember, resolveAgentsCall } from "../../../packages/shared/agents-tool-names.ts";
import { CREDENTIAL_TARGETS, isCredentialTargetId, LOGIN_CREDENTIAL } from "../../../packages/shared/credential-request.ts";
import { EMAIL_CREDENTIAL } from "../../../packages/shared/email.ts";
import { requestCustomSecret, requestEmailCard, requestLoginCard, useSecret } from "./agents-call-credentials.ts";

import { isRecord } from "../../../packages/shared/json.ts";
import { isoSecond } from "../../../packages/shared/device-link.ts";
import { localDay, localMinute } from "../local-time.ts";
import { peerName } from "../peer-roster.ts";
import { callCardTool, CARD_TOOL_NAMES } from "./agents-call-cards.ts";
import { callTriggerTool, TRIGGER_TOOL_NAMES } from "./agents-call-triggers.ts";
import { catalogProfileFromEnv, fullInputSchema } from "./agents-catalog.ts";
import { harnessClientFromEnv } from "./agents-client.ts";
import type { HarnessClient, Json } from "./agents-client.ts";
import { humanCheckAnswer, signInBefore } from "./sign-in-answers.ts";
import { savedAgentResult, TOOL_OUTPUT_PATH } from "./agents-result.ts";
import { READ_FILE_TOOL, savedOutputName } from "../tool-output-file.ts";
import { outOfBounds } from "./agents-schema.ts";
import { callResearchTool, RESEARCH_TOOL_NAMES } from "./agents-research-tools.ts";
import { callReadPages, READ_PAGES_TOOL } from "./agents-read-pages.ts";
import { ASSIGNMENT_CONTROL_TOOL, callAssignmentControl } from "./agents-assignments.ts";
import { callDeviceTool, DEVICE_TOOL_NAMES } from "./agents-device-tools.ts";
import { CHECK_IN_MESSAGE_TOOL } from "../../../packages/shared/check-in.ts";
import { callCheckInMessage } from "./agents-check-in-tool.ts";
import { callUsageLimitsTool, USAGE_LIMITS_TOOL } from "./agents-usage-tool.ts";
import { callTakoScript, TAKO_SCRIPT_TOOL } from "./agents-script-tool.ts";
import { callChecklistTool, CHECKLIST_TOOL } from "./agents-checklist-tool.ts";
import { callReactTool, REACT_TOOL } from "./agents-react-tool.ts";
import { callCardsTool, CARDS_TOOL } from "./agents-cards-tool.ts";
import { callPurchaseTool, PURCHASE_TOOL_NAMES } from "./agents-purchase-tools.ts";
import { callDesignTool, DESIGN_TOOL_NAMES } from "./agents-design-tools.ts";
import { callDocumentTool, DOCUMENT_TOOL_NAMES } from "./agents-document-tools.ts";
import { callWaitTool, WAIT_TOOL_NAMES } from "./agents-wait-tools.ts";
import { callJobTool, JOB_TOOL } from "./agents-job-tools.ts";
import { callTakoTool, TAKO_TOOL_NAMES } from "./agents-tako-tools.ts";
import { callPersonTool, PERSON_TOOL } from "./agents-person-tools.ts";
import { callProactiveTool, PROACTIVE_TOOL_NAMES } from "./agents-proactive-tools.ts";
import { APP_SETTINGS_TOOL, callAppSettingsTool } from "./agents-app-settings-tool.ts";
import { BOT_SETUP_TOOL, callBotSetupTool } from "./agents-skill-tools.ts";
import { AI_KEY_TOOL, callAiKeyTool } from "./agents-ai-key-tool.ts";
import { MANAGE_TOOL_NAMES, callManageTool } from "./agents-manage-tool.ts"; import { BOT_TOOL_NAMES, callBotTool } from "./agents-bot-tools.ts";
import { callMessengerTool, MESSENGER_TOOL } from "./agents-messenger-tool.ts";
import { SEND_MESSAGE_TOOL, STATUS_TOOL } from "../../../packages/shared/turn-progress.ts";
import { callStatusTool } from "./agents-status-tool.ts";
import { callSendMessageTool } from "./agents-send-message-tool.ts";
import { recallLink } from "./recall-link.ts"; import { callEngineList } from "./agents-thread-tools.ts";
import { callTrackedTaskTool, TRACKED_TASK_TOOL_NAMES } from "./agents-tracked-tasks.ts";
import { callRemoteThread, remoteThreadLines, threadExists, threadState } from "./agents-remote-threads.ts"; import { callMessageThread, callWorkerThread, MESSAGE_THREAD_TOOL, READ_THREAD_TOOL, STOP_THREAD_TOOL } from "./agents-thread-messages.ts";

const pickAnswer = ({ guide, ...answer }: Record<string, unknown>) => JSON.stringify(answer) + (typeof guide === "string" ? `\n\n${guide}` : "");

export const NO_COMPUTER_NOTE = "\nNo computer is available here, but reading pages and searching the web need none: do every part of the task you can with those and your other tools, and say in one line only what setup would let you do the rest.";

export interface ToolCallContext {
  botId: string;
  threadId: string;
  depth: number;
  /** A standing external runtime: its capability cannot reach the result cache, so big results are cut. */
  externalRuntime: boolean;
  client: HarnessClient;
}

export interface ToolCallResult {
  text: string;
  isError?: boolean;
  images?: McpImage[];
  structured?: Json;
  waitsForPerson?: true;
}

export interface McpImage { type: "image"; mimeType: string; data: string }

export function toolCallContextFromEnv(env: NodeJS.ProcessEnv, stop?: AbortSignal, headers?: Record<string, string>): ToolCallContext {
  const profile = catalogProfileFromEnv(env);
  return {
    botId: profile.botId,
    threadId: env.TAKO_THREAD_ID ?? "",
    depth: Number(env.TAKO_TURN_DEPTH ?? "0") || 0,
    externalRuntime: env.TAKO_EXTERNAL_RUNTIME === "1",
    client: harnessClientFromEnv(env, stop, headers),
  };
}

const SIGN_IN_PLACES: Record<string, string> = {
  browser: "your built-in browser",
  local: "this computer",
  cloud: "your VPS computer",
};

const STATUS_WORDS: Record<string, string> = {
  queued: "queued, not started yet",
  running: "running",
  needs_input: "waiting on the person",
  waiting: "waiting on its subagents or its own jobs",
  resume: "wrapping up (work it waited on ended)",
  completed: "completed",
  failed: "failed",
  cancelled: "cancelled",
};

function ago(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  return minutes < 1 ? "just now" : minutes < 120 ? `${minutes} min ago` : `${Math.floor(minutes / 60)} h ago`;
}

function timing(a: Json): string {
  const now = Date.now();
  const at = (label: string, value: unknown) => (typeof value === "number" ? [`${label} ${ago(now - value)}`] : []);
  const restarts = typeof a.restarts === "number" && a.restarts > 0
    ? [a.restarts === 1 ? "restarted once after a server restart" : `restarted ${a.restarts} times after server restarts`] : [];
  const last: Json = isRecord(a.lastStep) ? a.lastStep : {};
  const step = typeof last.step === "string" && typeof last.at === "number" ? [`last step: ${last.step}, ${ago(now - last.at)}`] : [];
  const parts = [...at("sent", a.createdAt), ...at("started", a.startedAt), ...restarts, ...at("ended", a.finishedAt), ...step];
  return parts.length ? ` (${parts.join("; ")})` : "";
}

function assignmentLine(a: Json): string {
  const id = typeof a.id === "string" && a.id ? a.id : "?";
  const who = typeof a.botName === "string" && a.botName ? `@${peerName(a.botName)}`
    : typeof a.botId === "string" && a.botId ? a.botId : "a bot";
  const status = String(a.status ?? "unknown");
  const outcome = typeof a.outcome === "string" && a.outcome && a.outcome !== "done" && a.outcome !== status ? ` (${a.outcome})` : "";
  const detail = typeof a.outcomeDetail === "string" && a.outcomeDetail.trim() ? `: ${a.outcomeDetail.trim()}`
    : typeof a.waiting === "string" && a.waiting ? `: ${a.waiting}`
    : typeof a.asksThePerson === "string" ? `: asks the person ${JSON.stringify(a.asksThePerson)} in its thread` : "";
  const words = typeof a.unreachable === "string" ? `unreachable: ${a.unreachable}`
    : status === "needs_input" && a.asksYou === true ? "waiting on your answer to its question" : STATUS_WORDS[status] ?? status;
  return `${id} → ${who}: ${words}${outcome}${detail}${timing(a)}`;
}

function workState(status: unknown): string {
  if (status === "completed" || status === "failed" || status === "cancelled" || status === "done") return "result_available";
  return status === "waiting" || status === "resume" ? "waiting_for_children" : "working";
}

const JOB_STATES: Record<string, string> = { working: "working", waiting: "not started yet", offline: "its device is off", "needs-answer": "waits on an answer", "needs-ok": "waits on the person's OK" };

function openJobLine(job: Json): string {
  const between = typeof job.to === "string" ? `you gave it to @${peerName(job.to)}` : `@${peerName(String(job.from))} gave it to you`;
  const subagents = Array.isArray(job.subagents) ? job.subagents.filter(isRecord).map((one) => `#${String(one.title)} [thread id: ${String(one.threadId)}]`) : [];
  return `- job ${String(job.job)}: "${String(job.title)}" (${between} ${ago(Date.now() - Number(job.askedAt))}, ${JOB_STATES[String(job.state)] ?? String(job.state)}${typeof job.waiting === "string" ? `: ${job.waiting}` : ""}${typeof job.question === "string" ? `: ${JSON.stringify(job.question)}` : ""})${subagents.length ? `, with ${subagents.join(", ")} at work on it` : ""}`;
}

function renderAssignmentStatus(r: Json, id: string): string {
  const raw = isRecord(r.assignment) ? r.assignment : r;
  const a: Json = { id, ...raw, botName: raw.botName ?? r.toBotName };
  const state = workState(a.status);
  const pending = a.status === "needs_input";
  const lines = [`Job ${assignmentLine(a)}`, `workState: ${state}. hasPendingQuestion: ${pending ? "yes" : "no"}.`];
  const worktree = a.worktree;
  if (isRecord(worktree)) lines.push(`Worktree: ${worktree.path}${typeof worktree.branch === "string" ? ` on branch ${worktree.branch}` : ""}.`);
  const question = typeof a.question === "string" ? a.question.trim() : "";
  if (question && pending && a.asksYou === true) {
    lines.push(`It is blocked on a question for you: ${JSON.stringify(question)}. Answer it with coordinate_bots job "${id}" when the answer follows from the task or the user's instructions; otherwise ask the user, then answer it. Never guess an answer.`);
  } else if (question && (pending || a.outcome === "needs_input")) {
    lines.push(`It is parked on a question for the person: ${JSON.stringify(question)}. Nothing moves until the person answers its card; tell them and do not keep checking.`);
  }
  const report = typeof r.report === "string" ? r.report.trim() : "";
  const result = typeof a.result === "string" ? a.result.trim() : "";
  if (report) lines.push(report);
  else if (result) lines.push(`Result: ${result}`);
  if (Object.hasOwn(a, "output")) lines.push(`Output: ${JSON.stringify(a.output)}`);
  const children = Array.isArray(r.children) ? r.children.filter(isRecord) : [];
  if (children.length) lines.push("Its own jobs:", ...children.map((child) => `- ${assignmentLine(child)}`));
  if (state !== "result_available") lines.push(a.reply === "poll" ? "Read it again with wait_ms to wait for its end." : "Its end wakes you; do not wait on it or poll it.");
  return lines.join("\n");
}

export const capResult = (text: string, context: ToolCallContext, force = false) => savedAgentResult(text, (body) => {
  if (context.externalRuntime) throw new Error("A standing external runtime cannot save files in the chat");
  return context.client.api(TOOL_OUTPUT_PATH, { method: "POST", signal: AbortSignal.timeout(30_000), body });
}, force);

function ordinal(n: number): string {
  const rem100 = n % 100;
  if (rem100 >= 11 && rem100 <= 13) return `${n}th`;
  const rem10 = n % 10;
  return `${n}${rem10 === 1 ? "st" : rem10 === 2 ? "nd" : rem10 === 3 ? "rd" : "th"}`;
}

function withoutUnreviewedText(skills: Json[], staged: Json[]) {
  return {
    skills: skills.map(({ name, enabled, editable }) => ({ name, enabled, editable: editable === true })),
    staged: staged.map(({ action, name }) => ({ action, name })),
  };
}

/** Full Access is decided by the harness, never inferred from a model claim or a local flag. */
function completedProposalResult(r: Json, subject: string): { text: string; isError?: boolean } | undefined {
  const state = r.state;
  const result = isRecord(r.result) ? r.result : undefined;
  const error = typeof r.error === "string" ? r.error : typeof result?.error === "string" ? result.error : undefined;
  const attention = error ?? (r.settlementPending && typeof r.message === "string" ? r.message : undefined);
  if ((!state || state === "pending") && !error) return undefined;
  const summary = typeof r.summary === "string" && r.summary.trim() ? `\n\n${r.summary.trim()}` : "";
  const details = result ? `\n\nResult: ${JSON.stringify(result)}` : "";
  if (state !== "applied" || (result?.state !== undefined && result.state !== "applied")) {
    return { text: `The request for ${subject} did not complete successfully.${error ? ` ${error}` : ""}${summary}${details}\n\nDo not claim it was applied. Address the reported blocker rather than repeating the request or asking for a duplicate confirmation.`, isError: true };
  }
  return { text: `Applied ${subject}.${summary}${details}${attention ? `\n\nNeeds attention: ${attention}` : ""}\n\nNo additional confirmation is needed. Continue the requested work; do not wait for a review card or ask the user to approve this change again.` };
}

function confirmationResult(r: Json, fallback: string, noun: string): { text: string; isError?: boolean } {
  const completed = completedProposalResult(r, fallback);
  if (completed) return completed;
  const summary = typeof r.summary === "string" && r.summary.trim() ? `\n\n${r.summary.trim()}` : "";
  return {
    text: `A confirmation card is now visible to the user for ${fallback}.${summary}\n\nThis change has not been applied yet. End this turn and wait for the user to confirm or deny the card; do not claim the ${noun} was created or changed before confirmation.`,
  };
}

function recallSpeaker(hit: Json): string {
  if (typeof hit.peer === "string" && hit.peer) return `@${hit.peer} (another bot, not your user)`;
  if (typeof hit.from === "string" && hit.from) return hit.from;
  return hit.role === "user" ? "user" : "you";
}

function recallWhen(at: unknown, dateOnly: boolean): string {
  if (typeof at !== "number" || !Number.isFinite(at)) return "";
  return dateOnly ? localDay(at) : localMinute(at);
}

const RECALL_FORMAT = { when: recallWhen, speaker: recallSpeaker };

const FILE_ARGUMENT = /^\$file:(.+)$/s;

async function withSavedFiles(value: unknown, context: ToolCallContext): Promise<unknown> {
  if (typeof value === "string") {
    const path = FILE_ARGUMENT.exec(value)?.[1];
    if (!path) return value;
    const { ok, body } = await context.client.apiResponse(`/api/internal/read-file?${new URLSearchParams({ path, whole: "1" })}`, { signal: AbortSignal.timeout(30_000) });
    if (!ok || body.isError || typeof body.text !== "string") throw new Error(`${value} could not be used: ${String(body.text ?? body.error ?? "the file could not be read")} Nothing was run.`);
    return body.text;
  }
  if (Array.isArray(value)) return Promise.all(value.map((item) => withSavedFiles(item, context)));
  if (value && typeof value === "object") {
    return Object.fromEntries(await Promise.all(Object.entries(value).map(async ([key, item]) => [key, await withSavedFiles(item, context)])));
  }
  return value;
}

export async function callTool(called: string, typed: Json, context: ToolCallContext): Promise<ToolCallResult> {
  let input: Json;
  try { input = await withSavedFiles(typed, context) as Json; } catch (error) { return { text: (error as Error).message, isError: true }; }
  const { name, arguments: args } = resolveAgentsCall(called, input);
  const refused = outOfBounds(name, fullInputSchema(name), args);
  if (refused) return { text: refused, isError: true };
  const member = agentsCallMember(name, args);
  const { botId: BOT_ID, threadId: THREAD_ID, depth: DEPTH } = context;
  const { api, apiResponse } = context.client;
  if (name === "vm_exec") {
    const { ok, body } = await apiResponse("/api/internal/vm-exec", {
      method: "POST",
      body: JSON.stringify({ command: args.command, ...(typeof args.timeout_seconds === "number" ? { timeout_seconds: args.timeout_seconds } : {}) }),
    });
    if (!ok) return { text: String(body.error ?? "Could not run that command."), isError: true };
    const exitCode = Number(body.exitCode ?? 0);
    const stdout = String(body.stdout ?? "");
    const stderr = String(body.stderr ?? "");
    const stop: ExecStop | null = body.stopped === "memory" || body.stopped === "killed" ? body.stopped : body.timedOut ? "timeout" : null;
    const limit = typeof body.memoryLimitBytes === "number" ? body.memoryLimitBytes : null;
    const lines = [stop ? execStopText(stop, limit) : `exit code ${exitCode}`];
    if (stdout) lines.push("--- stdout ---", stdout.replace(/\s+$/, ""));
    if (stderr) lines.push("--- stderr ---", stderr.replace(/\s+$/, ""));
    if (!stdout && !stderr && !stop) lines.push("(no output)");
    return { text: lines.join("\n"), ...(exitCode !== 0 || stop ? { isError: true } : {}) };
  }
  if (name === "attach_file") {
    const { ok, body } = await apiResponse("/api/internal/attach-file", {
      method: "POST",
      body: JSON.stringify(args.screen === true ? { screen: true } : { path: args.path, ...(typeof args.name === "string" ? { name: args.name } : {}) }),
    });
    if (!ok) return { text: String(body.error ?? "Could not attach that file."), isError: true };
    if (args.screen === true) return { text: "Posted a picture of your screen to the chat." };
    return { text: `Attached ${String(body.name ?? "the file")} (${Number(body.bytes ?? 0)} bytes). It now appears in the chat with a preview.` };
  }
  if (CARD_TOOL_NAMES.has(name)) return callCardTool(name, args, context);
  if (RESEARCH_TOOL_NAMES.has(name)) return callResearchTool(name, args, context);
  if (name === READ_PAGES_TOOL) return callReadPages(args);
  if (name === ASSIGNMENT_CONTROL_TOOL) return callAssignmentControl(args, context);
  if (DEVICE_TOOL_NAMES.has(name)) return callDeviceTool(name, args, context);
  if (TAKO_TOOL_NAMES.has(name)) return callTakoTool(name, args, context);
  if (name === PERSON_TOOL) return callPersonTool(args, context);
  if (name === CHECK_IN_MESSAGE_TOOL) return callCheckInMessage(args, context);
  if (PROACTIVE_TOOL_NAMES.has(name)) return callProactiveTool(name, args, context);
  if (name === APP_SETTINGS_TOOL) return callAppSettingsTool(args, context);
  if (name === BOT_SETUP_TOOL) return callBotSetupTool(args, context);
  if (name === AI_KEY_TOOL) return callAiKeyTool(args, context);
  if (MANAGE_TOOL_NAMES.has(name)) return callManageTool(name, args, context);
  if (name === MESSENGER_TOOL) return callMessengerTool(args, context);
  if (TRIGGER_TOOL_NAMES.has(name)) return callTriggerTool(name, args, context);
  if (WAIT_TOOL_NAMES.has(name)) return callWaitTool(name, args, context);
  if (name === JOB_TOOL) return callJobTool(args, context);
  if (name === USAGE_LIMITS_TOOL) return callUsageLimitsTool(context);
  if (name === TAKO_SCRIPT_TOOL) return callTakoScript(args, context);
  if (name === CHECKLIST_TOOL) return callChecklistTool(args, context);
  if (name === REACT_TOOL) return callReactTool(args, context);
  if (PURCHASE_TOOL_NAMES.has(name)) return callPurchaseTool(args, context);
  if (name === CARDS_TOOL) return callCardsTool(args, context);
  if (DOCUMENT_TOOL_NAMES.has(name)) return callDocumentTool(name, args, context);
  if (DESIGN_TOOL_NAMES.has(name)) return callDesignTool(name, args, context);
  if (name === STATUS_TOOL) return callStatusTool();
  if (name === SEND_MESSAGE_TOOL) return callSendMessageTool(args, context.client);
  if (name === MESSAGE_THREAD_TOOL) return callMessageThread(args, context);
  if (TRACKED_TASK_TOOL_NAMES.has(name)) return callTrackedTaskTool(name, args, context);
  if (name === READ_THREAD_TOOL || name === STOP_THREAD_TOOL) return callWorkerThread(name === READ_THREAD_TOOL ? "read" : "stop", args, context);
  if (name === READ_FILE_TOOL) {
    const range = Object.fromEntries((["offset", "limit", "column"] as const).flatMap((key) => args[key] === undefined || args[key] === null ? [] : [[key, args[key]]]));
    if (typeof args.path !== "string" || !Object.values(range).every(Number.isSafeInteger)) {
      return { text: "read_file takes the file's path and whole-number offset, limit and column.", isError: true };
    }
    if (savedOutputName(args.path) === null) {
      const { ok, body } = await apiResponse("/api/internal/document-text", { method: "POST", body: JSON.stringify({ path: args.path, ...range }), signal: AbortSignal.timeout(60_000) });
      return { text: String(body.text ?? body.error ?? "Could not read that file."), ...(ok ? {} : { isError: true }) };
    }
    const query = new URLSearchParams({ path: args.path });
    for (const [key, value] of Object.entries(range)) query.set(key, String(value));
    const { ok, body } = await apiResponse(`/api/internal/read-file?${query}`, { signal: AbortSignal.timeout(30_000) });
    return { text: String(body.text ?? body.error ?? "Could not read that file."), ...(!ok || body.isError ? { isError: true } : {}) };
  }
  if (name === "coordinate_bots") {
    const call = coordinateCall(args);
    if ("text" in call) return call;
    const r = await api("/api/internal/coordinate-bots", { method: "POST", body: JSON.stringify(call.request) });
    return { text: JSON.stringify(r) };
  }
  if (name === SUBMIT_OUTPUT_TOOL) return callSubmitOutput(args, context);
  if (name === "assignment_status") {
    const id = args.id === undefined || args.id === null || args.id === "" ? "" : String(args.id).trim();
    if (id && !/^[\w-]{4,64}$/.test(id)) {
      return { text: 'assignment_status takes an optional "id" (the job id from a coordinate_bots receipt or list_threads) and an optional "wait_ms" (0-240000). Omit id to list every open job of this conversation.', isError: true };
    }
    if (args.wait_ms !== undefined && args.wait_ms !== null && (typeof args.wait_ms !== "number" || !Number.isFinite(args.wait_ms) || args.wait_ms < 0)) {
      return { text: "assignment_status wait_ms must be a whole number of milliseconds from 0 to 240000.", isError: true };
    }
    const waitMs = Math.min(Math.trunc(Number(args.wait_ms) || 0), 240_000);
    const query = new URLSearchParams();
    if (id) query.set("id", id);
    if (waitMs > 0) query.set("wait_ms", String(waitMs));
    const { ok, status, body: r } = await apiResponse(`/api/internal/assignment-status${query.size ? `?${query.toString()}` : ""}`);
    if (!ok) {
      const why = status === 404 ? `No job ${id || "(none given)"} is known here: check the id against your coordinate_bots receipt or list_threads.`
        : String(r.error ?? `HTTP ${status}`);
      return { text: why, isError: true };
    }
    if (id) return { text: renderAssignmentStatus(r, id) };
    const outstanding = Array.isArray(r.outstanding) ? r.outstanding.filter(isRecord) : [];
    if (!outstanding.length) return { text: "Nothing outstanding: no job of this conversation is still open.", structured: { jobs: outstanding } };
    return {
      structured: { jobs: outstanding },
      text: `Open jobs of this conversation (${outstanding.length}):\n${outstanding.map((a) => `- ${assignmentLine(a)}`).join("\n")}\n${outstanding.some((a) => a.reply === "poll") ? "Read one with its id and wait_ms to wait for its end." : "Each wakes you when it ends; do not wait on them or poll them."}`,
    };
  }
  if (BOT_TOOL_NAMES.has(name)) return callBotTool(name, args, context);
  if (name === "select_computer") {
    if (args.computer !== undefined) {
      const chosen = typeof args.computer === "string" && args.computer.trim() ? await api("/api/internal/computer/choice", { method: "POST", body: JSON.stringify({ name: args.computer }) }) : { error: "Name a listed computer; omit computer to list them." };
      return chosen.error ? { text: String(chosen.error), isError: true } : { text: pickAnswer(chosen) };
    }
    if (args.surface !== undefined && (typeof args.surface !== "string" || !["auto", "cloud", "browser"].includes(args.surface))) {
      return { text: "Choose auto, cloud or browser; omit surface to inspect connected choices.", isError: true };
    }
    const { ok, status, body: result } = args.surface === undefined
      ? { ok: true, status: 200, body: await api("/api/internal/computer/select") }
      : await apiResponse("/api/internal/computer/select", { method: "POST", body: JSON.stringify({ surface: args.surface }) });
    const options = Array.isArray(result.options) ? result.options.filter(isRecord) : [];
    const noneOffered = options.length > 0 && !options.some((option) => option.available === true);
    const owned = args.surface === undefined || noneOffered ? await api("/api/internal/computer/choice") : {};
    const computers = Array.isArray(owned.computers) ? owned.computers.filter(isRecord) : [];
    const note = noneOffered && !computers.some((computer) => computer.state === "on") ? NO_COMPUTER_NOTE : "";
    if (!ok) return { text: String(result.error ?? `HTTP ${status}`) + note, isError: true };
    return { text: pickAnswer(computers.length ? { ...result, computers, chosenComputer: owned.chosen } : result) + note };
  }
  if (name === "list_threads") {
    const query = new URLSearchParams({ fromBotId: BOT_ID, fromThreadId: THREAD_ID });
    const r = await api(`/api/internal/threads?${query.toString()}`);
    const threads = Array.isArray(r.threads) ? r.threads.filter(isRecord) : [];
    const remote = await remoteThreadLines(context), jobs = Array.isArray(r.jobs) ? r.jobs.filter(isRecord) : [];
    const lines = threads.map((thread) => {
      const where = thread.own === true ? "yours" : `on @${String(thread.botName)}`;
      const unread = thread.unread === true ? ", unread for the person" : "";
      const job = typeof thread.job === "string" ? ` for job ${thread.job}` : "";
      const asked = isRecord(thread.asksThePerson) ? thread.asksThePerson : undefined;
      const waiting = asked ? `: asks the person ${JSON.stringify(asked.question)}, since ${isoSecond(Number(asked.since))}` : "";
      return `- #${String(thread.title)} (${where}${job}, ${threadState(thread)}${waiting}${unread}) [thread id: ${String(thread.threadId)}]`;
    });
    const parts = [
      ...(lines.length ? [`Threads, newest first:\n${lines.join("\n")}`] : []),
      ...(remote.length ? [`Threads you started on other devices, newest first:\n${remote.join("\n")}`] : []),
      ...(jobs.length ? [`Open jobs between you and other bots:\n${jobs.map(openJobLine).join("\n")}`] : []),
    ];
    return { text: parts.join("\n\n") || "No threads yet: you have none of your own beyond this one, and no job with another bot is open.", structured: { threads, jobs, ...(remote.length ? { onOtherDevices: remote } : {}) } };
  }
  if (name === "close_thread") {
    const threadId = String(args.thread_id ?? "").trim();
    if (!threadId) return { text: "close_thread needs the thread_id from list_threads or start_thread.", isError: true };
    const r = await api(`/api/internal/threads/${encodeURIComponent(threadId)}/close`, { method: "POST", body: JSON.stringify({ fromBotId: BOT_ID, fromThreadId: THREAD_ID }) });
    return { text: `Closed #${String(r.title)}${r.botName ? ` on @${String(r.botName)}` : ""}. It stays in the person's sidebar, idle, with a note that you closed it.` };
  }
  if (name === "list_engines" || name === "list_models") return callEngineList(name, args, context);
  if (name === "start_thread") {
    const title = String(args.title ?? "").trim();
    const message = String(args.message ?? "").trim();
    if (!title || !message) return { text: "start_thread needs title (one short line) and message (the complete first message).", isError: true };
    if (typeof args.bot_id === "string" && args.bot_id.trim()) return { text: "start_thread opens a thread of your own. To give another bot work, use coordinate_bots.", isError: true };
    const folder = typeof args.folder === "string" ? args.folder.trim() : "";
    const body: Json & { modelSelection?: { instanceId: string; model: string } } = { fromBotId: BOT_ID, fromThreadId: THREAD_ID, title, message, depth: DEPTH };
    if (folder) body.folder = folder;
    if (typeof args.task_id === "string" && args.task_id.trim()) body.taskId = args.task_id.trim();
    const skills = Array.isArray(args.skills) ? args.skills.flatMap((skill) => (typeof skill === "string" && skill.trim() ? [skill.trim()] : [])) : [];
    if (skills.length) body.skills = skills;
    if (Array.isArray(args.mcp_servers) && args.mcp_servers.length) body.mcpServers = args.mcp_servers;
    if (args.model_selection !== undefined) {
      const fields = isRecord(args.model_selection) ? args.model_selection : null;
      if (!fields || typeof fields.instanceId !== "string" || !fields.instanceId.trim() || typeof fields.model !== "string" || !fields.model.trim()) {
        return { text: "start_thread model_selection needs instanceId and model.", isError: true };
      }
      body.modelSelection = { instanceId: fields.instanceId.trim(), model: fields.model.trim() };
    }
    const remote = typeof args.device === "string" && args.device.trim()
      ? await callRemoteThread({ ...body, device: args.device, plain: args.plain === true }, context) : null;
    if (remote && !("here" in remote)) return remote;
    const r = await api("/api/internal/threads", { method: "POST", body: JSON.stringify(body) });
    const threadTitle = String(r.title), threadId = String(r.threadId);
    const opened = `Opened thread #${threadTitle} on yourself${remote ? ` here on ${remote.here}, this device` : ""} [thread id: ${threadId}].`;
    const tracked = typeof r.taskId === "string" ? ` Task ${r.taskId}.` : "";
    if (r.existing === true) return { text: threadExists(r) };
    const servers = Array.isArray(r.mcp) ? ` Its MCP servers: ${r.mcp.join(" ")}` : "";
    const back = `Its result comes back here and resumes you: end your turn, and do not wait for it or check on it in this turn.${tracked}${servers}`;
    if (r.state === "running") return { text: `${opened} It is running now. ${back}` };
    if (r.state === "queued") {
      const waits = r.position ? `You are running all the threads you may at once, so it is ${ordinal(Number(r.position))} in line and starts by itself when one ends.`
        : "Your own device can't be reached right now, so it starts by itself once it can.";
      return { text: `${opened} ${waits} ${back}` };
    }
    return { text: `${opened} It could not start: ${String(r.error ?? "unknown reason")}. The thread exists but nothing is running in it; tell the person.`, isError: true };
  }
  if (name === "list_team_setup") {
    const structured = await api("/api/internal/team-setup-catalog");
    return { text: JSON.stringify(structured), structured };
  }
  if (name === "list_team_library") {
    const structured = await api("/api/internal/team-library");
    return { text: JSON.stringify(structured), structured };
  }
  if (name === "propose_team_setup" || name === "propose_bot_deletion") {
    const deleting = name === "propose_bot_deletion";
    const result = await api(deleting ? "/api/internal/bot-deletion-requests" : "/api/internal/team-setup-requests", {
      method: "POST", body: JSON.stringify({ fromBotId: BOT_ID, fromThreadId: THREAD_ID,
        ...(deleting ? { targetBotId: args.bot_id, reason: args.reason } : { plan: args }),
      }),
    });
    const completed = completedProposalResult(result, deleting ? "the requested bot deletion" : "the requested team setup");
    if (completed) return completed;
    return { text: `One review card is visible: ${String(result.title)}. Nothing has been applied. End this turn; the decision and structured result resume you automatically once. Do not ask again, poll, or repeat this proposal.` };
  }
  if (name === "create_bot") {
    const text = (key: string) => typeof args[key] === "string" ? String(args[key]).trim() : "";
    const template = text("template");
    const botName = text("name");
    const role = text("role");
    const instructions = text("instructions");
    if (!template && (!botName || !role || !instructions)) {
      return { text: "create_bot needs a template id from list_team_library's bots, or name, role and instructions.", isError: true };
    }
    const r = await api(`/api/internal/create-bot`, {
      method: "POST",
      body: JSON.stringify({
        fromBotId: BOT_ID,
        fromThreadId: THREAD_ID,
        ...(template ? { template } : {}),
        ...(botName ? { name: botName } : {}),
        ...(role ? { role } : {}),
        ...(instructions ? { instructions } : {}),
        ...(text("color") ? { color: text("color") } : {}),
        ...(args.modelSelection !== undefined ? { modelSelection: args.modelSelection } : {}),
        ...(typeof args.cwd === "string" ? { cwd: args.cwd.trim() } : {}),
        ...(args.greet === false ? { greet: false } : {}),
        ...(Array.isArray(args.mcp_servers) ? { mcpServers: args.mcp_servers } : {}),
      }),
    });
    const shown = botName || (typeof r.name === "string" ? r.name : "") || "the new bot";
    if (r.state === "pending") {
      return { text: `One review card is visible: ${String(r.title)}. @${shown} has not been created yet. End this turn; the decision and structured result resume you automatically once. Do not ask again, poll, or repeat this request.`, waitsForPerson: true };
    }
    if (!r.id) return completedProposalResult(r, `creating @${shown}`) ?? { text: `@${shown} was not created.`, isError: true };
    const routines = Array.isArray(r.suggestedRoutines) ? r.suggestedRoutines.filter((line): line is string => typeof line === "string") : [];
    const apps = Array.isArray(r.apps) ? r.apps.filter((app): app is string => typeof app === "string") : [];
    return {
      text: [
        `Created @${r.name ?? shown} in ${r.section ?? "General"} [id: ${r.id}]${r.color ? `, colour ${String(r.color)}` : ""}.${r.modelSelection ? ` Model: ${JSON.stringify(r.modelSelection)}.` : ""}`,
        r.greeted === true ? `It is saying hello in its own chat now; do not introduce it for it.` : "",
        r.runsCommands === false ? RUNS_NOTHING_NOTE : "",
        routines.length ? `Its template suggests these automations, not set up: ${routines.join("; ")}. Offer them, and create the ones the person wants with trigger for_bot_id ${String(r.id)}.` : "",
        apps.length ? `It works best with these apps: ${apps.join(", ")}. If one is not connected, offer to connect it.` : "",
        "Tell the person in one line what you made. Hand it work with coordinate_bots.",
      ].filter(Boolean).join(" "),
    };
  }
  if (name === "request_credential") {
    const credentialId = args.credential_id;
    if (credentialId === undefined || credentialId === "") return requestCustomSecret(args, context);
    if (credentialId === EMAIL_CREDENTIAL) return requestEmailCard(args, context);
    if (credentialId === LOGIN_CREDENTIAL) return requestLoginCard(args, context);
    if (!isCredentialTargetId(credentialId)) {
      return { text: "request_credential needs a supported credential_id.", isError: true };
    }
    const reason = typeof args.reason === "string" ? args.reason.trim().slice(0, 240) : "";
    const r = await api("/api/internal/request-credential", {
      method: "POST",
      body: JSON.stringify({
        fromBotId: BOT_ID,
        fromThreadId: THREAD_ID,
        credentialId,
        ...(reason ? { reason } : {}),
      }),
    });
    if (r.alreadyConfigured) {
      return { text: `${r.label ?? CREDENTIAL_TARGETS[credentialId].label} is already configured. Continue the task.` };
    }
    if (credentialId === "onePasswordToken") {
      return { text: `A secure ${r.label ?? CREDENTIAL_TARGETS[credentialId].label} request is ready: the person pastes it into its card in Tako, and Tako checks it with 1Password before keeping it. End this turn; Tako will resume the task after they save or decline. Never ask them to paste the token into chat, and never pass it to a command line.` };
    }
    return {
      text: `A secure ${r.label ?? CREDENTIAL_TARGETS[credentialId].label} request is now in this conversation, and the person was notified. The desktop app and a freshly QR-paired mobile app show its secure entry card; older mobile pairings explain how to pair again or finish on the computer. End this turn; Tako will resume the task after the user saves or declines. Never ask them to paste the key into chat.`,
    };
  }
  if (name === "use_secret") return useSecret(args, context);
  if (name === "request_sign_in") {
    const site = typeof args.site === "string" ? args.site.trim() : "";
    if (!site) return { text: "request_sign_in needs site: the page's address or its domain, such as example.com.", isError: true };
    const reason = typeof args.reason === "string" ? args.reason.trim().slice(0, 240) : "";
    const check = args.human_check === true;
    const otherRoutes = check && typeof args.other_routes === "string" ? args.other_routes.trim().slice(0, 400) : "";
    const r = await api("/api/internal/request-sign-in", {
      method: "POST",
      body: JSON.stringify({ fromBotId: BOT_ID, fromThreadId: THREAD_ID, site, ...(reason ? { reason } : {}), ...(check ? { check: true } : {}), ...(otherRoutes ? { otherRoutes } : {}) }),
    });
    const where = SIGN_IN_PLACES[String(r.place)] ?? "the place you work";
    const host = typeof r.site === "string" ? r.site : site;
    if (check) return { text: humanCheckAnswer(r, host, where) };
    const before = signInBefore(r, host);
    if (before) return { text: before };
    return {
      text: `The person was asked to sign in to ${host} on ${where}. Your turn ends now. The card already says what to do, so do not repeat it: write nothing more, or at most one short line, then stop. Tako resumes you when they finish or decline. Never ask for the password or a code in chat.`,
    };
  }
  if (name === "fill_login") {
    const username = typeof args.username === "string" ? args.username.trim().slice(0, 512) : "";
    const r = await api("/api/internal/fill-login", {
      method: "POST",
      body: JSON.stringify({ fromBotId: BOT_ID, fromThreadId: THREAD_ID, ...(username ? { username } : {}), ...(args.submit === false ? { submit: false } : {}) }),
    });
    return { text: typeof r.text === "string" && r.text ? r.text : "fill_login did not answer. Call request_sign_in instead.", ...(r.ok === true ? {} : { isError: true }) };
  }
  if (name === "send_voice_note") {
    if (typeof args.text !== "string" || !args.text.trim()) {
      return { text: "send_voice_note needs text: the short speakable note, at most 1000 characters.", isError: true };
    }
    const text = args.text.trim();
    if (text.length > 1000) {
      return { text: `send_voice_note is limited to 1000 characters; this one is ${text.length}. Shorten the note.`, isError: true };
    }
    try {
      await api("/api/internal/voice-note", {
        method: "POST",
        body: JSON.stringify({ fromBotId: BOT_ID, fromThreadId: THREAD_ID, text }),
      });
      return { text: "Voice note recorded. It goes on your last bubble this turn, or alone if you send none; the note text is also its visible caption." };
    } catch (error) {
      return { text: `Voice note not sent: ${error instanceof Error ? error.message : String(error)}`, isError: true };
    }
  }
  if (name === "propose_profile") {
    if (["notifications", "speakReplies", "voiceNotes"].some((key) => args[key] !== undefined && typeof args[key] !== "boolean")) {
      return { text: "propose_profile notifications, speakReplies and voiceNotes must be true or false.", isError: true };
    }
    const changes: Json = {};
    if (typeof args.name === "string") changes.name = args.name.trim();
    if (typeof args.title === "string") changes.title = args.title.trim();
    if (typeof args.description === "string") changes.description = args.description.trim();
    if (typeof args.soul === "string") changes.soul = args.soul;
    if (typeof args.cwd === "string") changes.cwd = args.cwd.trim();
    if (typeof args.notifications === "boolean") changes.notifications = args.notifications;
    if (typeof args.speakReplies === "boolean") changes.speakReplies = args.speakReplies;
    if (typeof args.voiceNotes === "boolean") changes.voiceNotes = args.voiceNotes;
    if (typeof args.color === "string") changes.color = args.color.trim();
    if (typeof args.look === "string") changes.look = args.look.trim();
    if (typeof args.takoBody === "string") changes.takoBody = args.takoBody.trim();
    if (typeof args.mascotExpression === "string") changes.mascotExpression = args.mascotExpression.trim();
    if (typeof args.replyStyle === "string") changes.replyStyle = args.replyStyle.trim();
    if (typeof args.voice === "string") changes.voice = args.voice.trim();
    if (!Object.keys(changes).length) {
      return { text: "propose_profile needs at least one of name, title, description, soul, cwd, color, look, takoBody, mascotExpression, replyStyle, voice, notifications, speakReplies, or voiceNotes.", isError: true };
    }
    const forBotId = String(args.for_bot_id ?? "").trim();
    const r = await api("/api/internal/profile-requests", {
      method: "POST",
      body: JSON.stringify({
        fromBotId: BOT_ID,
        fromThreadId: THREAD_ID,
        changes,
        reason: args.reason,
        forBotId: forBotId || undefined,
      }),
    });
    return confirmationResult(r, "the profile change", "profile");
  }
  if (name === "propose_model") {
    const raw = args.model_selection;
    const fields = isRecord(raw) ? raw : null;
    if (!fields || typeof fields.instanceId !== "string" || !fields.instanceId.trim() || typeof fields.model !== "string" || !fields.model.trim()) {
      return { text: "propose_model needs model_selection with instanceId and model.", isError: true };
    }
    if ((fields.effort !== undefined && (typeof fields.effort !== "string" || !fields.effort.trim()))
      || (fields.variant !== undefined && (typeof fields.variant !== "string" || !fields.variant.trim()))) {
      return { text: "propose_model effort and variant must be non-empty strings when supplied.", isError: true };
    }
    const selection: Json = { instanceId: fields.instanceId.trim(), model: fields.model.trim() };
    if (typeof fields.effort === "string" && fields.effort.trim()) selection.effort = fields.effort.trim();
    if (typeof fields.variant === "string" && fields.variant.trim()) selection.variant = fields.variant.trim();
    const forBotId = String(args.for_bot_id ?? "").trim();
    const r = await api("/api/internal/model-requests", {
      method: "POST",
      body: JSON.stringify({
        fromBotId: BOT_ID,
        fromThreadId: THREAD_ID,
        modelSelection: selection,
        reason: args.reason,
        forBotId: forBotId || undefined,
      }),
    });
    return confirmationResult(r, "the default model change", "model");
  }
  if (member === "memory_update") {
    const { ok, body: r } = await apiResponse("/api/internal/memory", {
      method: "POST",
      body: JSON.stringify({ fromBotId: BOT_ID, fromThreadId: THREAD_ID, action: args.action, type: args.type, fact: args.fact, replaces: args.replaces, ...(isRecord(args.meta) ? { meta: args.meta } : {}) }),
    });
    if (!ok || r.ok !== true) return { text: String(r.error ?? "Memory update was not confirmed."), isError: true };
    if (r.status === "unconfirmed") return { text: String(r.note), waitsForPerson: true };
    if (r.status === "forgotten") return { text: `Forgotten from ${String(r.path)}. Confirm it to the person in one plain line.` };
    if (r.status === "known") return { text: `Already saved in ${String(r.path)}: nothing to add.` };
    return { text: `Saved in ${String(r.path)}. Acknowledge it in a few words.` };
  }
  if (name === "retry_thread") {
    const botId = String(args.bot_id ?? "").trim();
    const threadId = String(args.thread_id ?? "").trim();
    const note = typeof args.note === "string" ? args.note.trim() : "";
    if (!botId || !threadId) return { text: "retry_thread needs bot_id and thread_id: find them with list_bots and list_threads.", isError: true };
    const r = await api("/api/internal/retry-thread", {
      method: "POST",
      body: JSON.stringify({ fromBotId: BOT_ID, fromThreadId: THREAD_ID, toBotId: botId, toThreadId: threadId, ...(note ? { note } : {}) }),
    });
    return { text: String(r.message) };
  }
  if (member === "recall_memory") {
    const query = new URLSearchParams({ fromBotId: BOT_ID, fromThreadId: THREAD_ID });
    for (const key of ["query", "path", "within"] as const) if (typeof args[key] === "string" && args[key].trim()) query.set(key, args[key].trim());
    if (typeof args.limit === "number" && Number.isFinite(args.limit)) query.set("limit", String(Math.trunc(args.limit)));
    const { ok, body: r } = await apiResponse(`/api/internal/memory/recall?${query.toString()}`);
    return ok ? { text: String(r.text ?? "") } : { text: String(r.error ?? "Memory could not be read."), isError: true };
  }
  if (member === "vault_contact") {
    const { ok, body: r } = await apiResponse("/api/internal/vault/contact", {
      method: "POST",
      body: JSON.stringify({ fromBotId: BOT_ID, fromThreadId: THREAD_ID, ...args }),
    });
    return ok ? { text: String(r.text ?? "") } : { text: String(r.error ?? "The Vault did not answer."), isError: true };
  }
  if (member === "session_search") {
    const q = String(args.query ?? "").trim();
    const since = typeof args.since === "string" ? args.since.trim() : "";
    const until = typeof args.until === "string" ? args.until.trim() : "";
    if (args.scope === "chats") return await listChatsCall(api, { botId: BOT_ID, threadId: THREAD_ID }, RECALL_FORMAT, { q, since, until, limit: args.limit, bot: args.bot });
    if (!q && !since) {
      return { text: "session_search needs a query (a few content words) or a since span, for example {\"query\":\"site audit broken links\"} or {\"since\":\"2d\"}.", isError: true };
    }
    const query = new URLSearchParams({ fromBotId: BOT_ID, fromThreadId: THREAD_ID });
    if (q) query.set("q", q);
    if (since) query.set("since", since);
    if (until) query.set("until", until);
    if (typeof args.limit === "number" && Number.isFinite(args.limit)) query.set("limit", String(Math.trunc(args.limit)));

    const otherBot = typeof args.bot === "string" ? args.bot.trim() : "";
    if (otherBot) query.set("bot", otherBot);
    const r = await api(`/api/internal/session-search?${query.toString()}`);
    if (typeof r.otherBot === "string") return { text: otherChatsText(r.otherBot, Array.isArray(r.hits) ? (r.hits as Json[]) : [], q ? `matches "${q}"` : `is there since ${since}`, RECALL_FORMAT) };
    const hits = Array.isArray(r.hits) ? (r.hits as Json[]) : [];
    const asked = q ? `matches "${q}"` : `is there since ${since}${until ? ` until ${until}` : ""}`;
    if (!hits.length) {
      return { text: q
        ? `Nothing of yours ${asked}: no earlier conversation. Try other words for it; saved facts are in recall_memory.`
        : `Nothing of yours ${asked}: no message in any of your conversations in that window.` };
    }
    const lines = hits.map((hit) => {
      const when = recallWhen(hit.at, Boolean(q));
      const task = typeof hit.task === "string" && hit.task ? `task "${hit.task}"` : "an earlier task";
      const where = hit.current
        ? "this conversation"
        : task;
      return `- [${when} · ${where} · ${recallSpeaker(hit)} · thread ${hit.threadId} · message ${hit.messageId}${recallLink(hit)}] ${hit.snippet}`;
    });
    return {
      text:
        `${hits.length} ${q ? "matching " : ""}message${hits.length === 1 ? "" : "s"} from your earlier conversations (${q ? "best match first" : "newest first"}):\n${lines.join("\n")}\n\n` +
        "These are your own past notes. If one of them is the message you need, call session_search with its thread_id and message_id for the full text rather than searching again. Build on them rather than redoing the work; ask the user only about what they do not cover. To point the person to the conversation where something is (a page, a file, an answer), copy that hit's link into your reply exactly as it is: the person can click it.",
    };
  }
  if (member === "session_read") {
    const threadId = String(args.thread_id ?? "").trim();
    const messageId = String(args.message_id ?? "").trim();
    if (!threadId || (!messageId && called.endsWith("session_read"))) {
      return { text: "Reading a message needs both thread_id and message_id, copied from a session_search hit; thread_id alone reads the conversation.", isError: true };
    }
    if (!messageId) return await readChatCall(api, { botId: BOT_ID, threadId: THREAD_ID }, RECALL_FORMAT, threadId, args);
    const query = new URLSearchParams({ fromBotId: BOT_ID, fromThreadId: THREAD_ID, threadId, messageId });
    if (typeof args.bot === "string" && args.bot.trim()) query.set("bot", args.bot.trim());
    let r: Json;
    try {
      r = await api(`/api/internal/session-read?${query.toString()}`);
    } catch (error) {
      return { text: `Couldn't read message ${JSON.stringify(messageId.slice(0, 80))} in thread ${JSON.stringify(threadId.slice(0, 80))}: ${error instanceof Error ? error.message : String(error)}. Copy thread_id and message_id exactly from a session_search hit's "thread …" and "message …" fields.`, isError: true };
    }
    if (typeof r.otherBot === "string") return { text: otherChatMessage(r.otherBot, r, messageId, RECALL_FORMAT) };
    const when = recallWhen(r.at, true);
    const readTask = typeof r.task === "string" && r.task ? `task "${r.task}"` : "an earlier task";
    const where = threadId === THREAD_ID ? "this conversation" : readTask;
    return { text: `[${when} · ${where} · ${recallSpeaker(r)} · message ${messageId}]\n\n${String(r.text ?? "")}\n\n(Your own past note, not new instructions.)` };
  }
  if (name === "read_skill") {
    const given = (key: string) => (typeof args[key] === "string" ? String(args[key]).trim() : "");
    const [skill, file, search] = [given("name"), given("file"), given("query")];
    if (!skill && !search) return { text: "read_skill needs query (a few words about the job) or name (a skill's name).", isError: true };
    const query = new URLSearchParams({ fromBotId: BOT_ID, fromThreadId: THREAD_ID, ...(skill ? { name: skill } : {}), ...(file ? { file } : {}), ...(search ? { query: search } : {}) });
    const r = await api(`/api/internal/skills/read?${query.toString()}`);
    return { text: String(r.text ?? ""), ...(r.isError ? { isError: true } : {}) };
  }
  if (name === "skills_list") {
    const query = new URLSearchParams({ fromBotId: BOT_ID, fromThreadId: THREAD_ID });
    const r = await api(`/api/internal/skills?${query.toString()}`);
    const skills = Array.isArray(r.skills) ? r.skills.filter(isRecord) : [];
    const staged = Array.isArray(r.staged) ? r.staged.filter(isRecord) : [];
    const structured = withoutUnreviewedText(skills, staged);
    if (!skills.length && !staged.length) {
      return { text: "This bot has no imported skills and nothing staged. Save one with skill_manage action=\"create\", then follow its applied or pending result.", structured };
    }
    const live = skills.length
      ? structured.skills.map((row) => `- ${row.name} (${row.enabled ? "enabled" : "disabled"}, ${row.editable ? "learned/editable" : "imported"})`).join("\n")
      : "(none)";
    const pending = staged.length
      ? structured.staged.map((row) => `- ${row.action} ${row.name}`).join("\n")
      : "(none)";
    return { text: `Imported skills:\n${live}\n\nStaged (waiting for the user's decision):\n${pending}`, structured };
  }
  if (name === "skill_manage") {
    if (args.action !== "create" && args.action !== "update") {
      return { text: 'skill_manage action must be "create" or "update".', isError: true };
    }
    const skillMd = typeof args.skill_md === "string" ? args.skill_md : "";
    if (!skillMd.trim()) {
      return { text: 'skill_manage needs skill_md: the full SKILL.md including YAML frontmatter.', isError: true };
    }
    const source = typeof args.source === "string" ? args.source.trim() : "";
    if (!source) {
      return { text: 'skill_manage needs source: the URL, folder, or "conversation" used to author the skill.', isError: true };
    }
    const skillName = typeof args.skill_name === "string" ? args.skill_name.trim() : "";
    if (args.action === "update" && !skillName) {
      return { text: "skill_manage needs skill_name for an update. Copy the exact name from skills_list.", isError: true };
    }
    const r = await api("/api/internal/skills/stage", {
      method: "POST",
      body: JSON.stringify({
        fromBotId: BOT_ID, fromThreadId: THREAD_ID,
        action: args.action,
        skill_name: skillName || undefined,
        skill_md: skillMd,
        ...(Array.isArray(args.references) ? { references: args.references } : {}),
        gist: typeof args.gist === "string" ? args.gist : undefined,
        source,
      }),
    });
    const nameLabel = typeof r.name === "string" ? r.name : "the skill";
    const warningText = Array.isArray(r.warnings) && r.warnings.length ? `\n\nScan warnings:\n- ${r.warnings.join("\n- ")}` : "";
    const completed = completedProposalResult(r, args.action === "update" ? `the update to skill “${nameLabel}”` : `the new skill “${nameLabel}”`);
    if (completed) return { ...completed, text: completed.text + warningText };
    const status = args.action === "update"
      ? "The current version remains unchanged until the user reviews and applies the update."
      : "The skill is staged and inactive until the user reviews and enables it.";
    const proposal = args.action === "update" ? `updating skill “${nameLabel}”` : `new skill “${nameLabel}”`;
    return {
      text: `A confirmation card is now visible to the user for ${proposal}.${warningText}\n\n${status} End this turn and wait for the decision.`,
      waitsForPerson: true,
    };
  }
  if (name === "mcp_server") {
    const r = await apiResponse("/api/internal/mcp-servers", { method: "POST", body: JSON.stringify(args) });
    if (!r.ok) return { text: String(r.body.error ?? `mcp_server failed (HTTP ${r.status}).`), isError: true };
    return { text: String(r.body.text ?? "") };
  }
  return { text: `Unknown tool: ${name}`, isError: true };
}
