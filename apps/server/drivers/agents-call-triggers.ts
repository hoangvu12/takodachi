import { isRecord } from "../../../packages/shared/json.ts";
import { normalizeCronSchedule } from "../../../packages/shared/routine-schedule.ts";
import { MAX_CATCH_UP_MINUTES } from "../../../packages/shared/routines.ts";
import { plainTimeZone } from "../../../packages/shared/plain-time-zone.ts";
import { plainWhen } from "../plain-time.ts";
import { redactSecretsInText } from "../redact.ts";

import type { ToolCallContext, ToolCallResult } from "./agents-call.ts";
import { WEEKDAYS } from "./agents-catalog.ts";
import type { Json } from "./agents-client.ts";
import { withRepeatHint } from "./repeat-hint.ts";

export const TRIGGER_TOOL_NAMES: ReadonlySet<string> = new Set(["trigger_info", "trigger", "delete_trigger"]);

const LIST_ROUTE = "/api/internal/triggers";
const JOB_LIST_ROUTE = "/api/internal/jobs";
const EVERY_WAIT_ROUTE = "/api/internal/waits/all";
const USAGE_ROUTE = "/api/internal/trigger-usage";
const REQUEST_ROUTE = "/api/internal/trigger-requests";
const SCHEDULE_ONLY = ["schedule", "timeout_minutes", "timeoutMinutes", "clear_timeout", "catch_up_minutes", "catchUpMinutes", "clear_catch_up", "continuity", "overlap", "run_on_startup", "runOnStartup", "watch", "check", "clear_check", "read_from", "after", "hand_to", "clear_chain"] as const;

const SHORT_WEEKDAYS = {
  mon: "monday",
  tue: "tuesday",
  tues: "tuesday",
  wed: "wednesday",
  thu: "thursday",
  thur: "thursday",
  thurs: "thursday",
  fri: "friday",
  sat: "saturday",
  sun: "sunday",
} as const satisfies Record<string, (typeof WEEKDAYS)[number]>;

function fullWeekdays(days: readonly unknown[]): string[] | { error: string } {
  const full = new Set<string>();
  for (const day of days) {
    const lower = String(day).trim().toLowerCase();
    const name = Object.hasOwn(SHORT_WEEKDAYS, lower) ? SHORT_WEEKDAYS[lower as keyof typeof SHORT_WEEKDAYS] : lower;
    if (!(WEEKDAYS as readonly string[]).includes(name)) return { error: `Unsupported weekday "${String(day)}". Use full names: ${WEEKDAYS.join(", ")}.` };
    full.add(name);
  }
  return [...full];
}

const SUPPORTED_SCHEDULES =
  'Supported schedules: {"type":"once","at":"2026-09-01T09:00:00+05:30"} (future RFC3339 with explicit offset), ' +
  '{"type":"weekly","time":"09:00","weekdays":["monday","friday"]}, {"type":"daily","time":"09:00"}, ' +
  '{"type":"interval","every_minutes":15,"weekdays":["monday","friday"],"window_start":"09:00","window_end":"17:00"}, ' +
  'or {"type":"cron","expression":"0 9 1 * *","timeZone":"Asia/Kolkata"} (monthly at 09:00 on day 1; five fields and an explicit IANA timezone).';

interface NormalizedSchedule {
  schedule?: Json;
  error?: string;
}

/** Models stringify nested objects, say "daily" or shorten weekday names; each has one obvious meaning. */
function normalizeScheduleInput(args: Json): NormalizedSchedule {
  let raw = args.schedule;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return { error: `The schedule must be a JSON object, not text. ${SUPPORTED_SCHEDULES}` };
    }
  }
  if (!isRecord(raw)) return { error: `The schedule must be a JSON object. ${SUPPORTED_SCHEDULES}` };
  const type = typeof raw.type === "string" ? raw.type.trim().toLowerCase() : "";
  const fields = type === "once"
    ? ["type", "at", "timeZone"]
    : type === "weekly" || type === "daily"
      ? ["type", "time", "weekdays", "timeZone"]
      : type === "interval"
        ? ["type", "every_minutes", "everyMinutes", "starts_at", "anchorAt", "weekdays", "every_day", "window_start", "window_end", "window", "all_day", "ends_at", "endsAt", "never_ends"]
        : type === "cron"
          ? ["type", "expression", "timeZone"]
          : type === "limit_reset"
            ? ["type", "engine", "repeat"]
            : null;
  // Providers may send unused optional fields as null; any other unknown field refuses the call.
  const unsupported = fields && Object.keys(raw).find((key) => raw[key] != null && !fields.includes(key));
  if (unsupported) {
    return { error: `Unsupported ${type} schedule field "${unsupported}". Weekly and daily times use the computer's timezone from trigger_info unless timeZone names another. ${SUPPORTED_SCHEDULES}` };
  }
  if (type === "cron") {
    try {
      return { schedule: { ...normalizeCronSchedule({ type, expression: raw.expression, timeZone: raw.timeZone }) } };
    } catch (error) {
      return { error: `${error instanceof Error ? error.message : "Invalid cron schedule"}. ${SUPPORTED_SCHEDULES}` };
    }
  }
  if (type === "limit_reset") return limitResetSchedule(raw.engine, raw.repeat);
  if (type === "once") {
    if (typeof raw.at !== "string" || !raw.at.trim()) {
      return { error: `A once schedule needs "at": a future RFC3339 date-time with an explicit offset, for example 2026-09-01T09:00:00+05:30.` };
    }
    return { schedule: { type: "once", at: raw.at.trim() } };
  }
  if (type === "weekly" || type === "daily") {
    const time = typeof raw.time === "string" ? raw.time.trim() : "";
    if (!time) return { error: `A ${type} schedule needs "time" in 24-hour HH:MM, for example 09:00.` };
    let weekdays: string[];
    if (type === "daily") {
      weekdays = Array.isArray(raw.weekdays) && raw.weekdays.length ? raw.weekdays : [...WEEKDAYS];
    } else {
      if (!Array.isArray(raw.weekdays) || raw.weekdays.length === 0) {
        return { error: `A weekly schedule needs "weekdays", for example ["monday","friday"], or use {"type":"daily"} to run every day.` };
      }
      weekdays = raw.weekdays;
    }
    const normalized = fullWeekdays(weekdays);
    if (!Array.isArray(normalized)) return normalized;
    if (raw.timeZone == null) return { schedule: { type: "weekly", time, weekdays: normalized } };
    if (typeof raw.timeZone !== "string" || !raw.timeZone.trim()) return { error: '"timeZone" must be an IANA timezone such as Europe/London.' };
    return { schedule: { type: "weekly", time, weekdays: normalized, timeZone: raw.timeZone.trim() } };
  }
  if (type === "interval") {
    for (const flag of ["every_day", "all_day", "never_ends"]) {
      if (raw[flag] != null && typeof raw[flag] !== "boolean") {
        return { error: `"${flag}" must be true or false.` };
      }
    }
    if (raw.window != null && (!isRecord(raw.window)
      || Object.keys(raw.window).some((key) => key !== "start" && key !== "end")
      || [raw.window.start, raw.window.end].some((time) => time !== null && typeof time !== "string"))) {
      return { error: '"window" must contain "start" and "end" in HH:MM, for example {"start":"09:00","end":"17:00"}.' };
    }
    const rawMinutes = raw.every_minutes ?? raw.everyMinutes;
    const everyMinutes = Number(rawMinutes);
    if (!Number.isInteger(everyMinutes) || everyMinutes < 5 || everyMinutes > 1_440) {
      return { error: 'An interval schedule needs "every_minutes": a whole number from 5 to 1440.' };
    }
    const rawStart = raw.starts_at ?? raw.anchorAt;
    if (rawStart != null && (typeof rawStart !== "string" || !rawStart.trim())) {
      return { error: '"starts_at" must be an RFC3339 date-time with an explicit timezone offset.' };
    }
    if (raw.every_day === true && Array.isArray(raw.weekdays) && raw.weekdays.length > 0) {
      return { error: 'Choose interval "weekdays" or "every_day", not both.' };
    }
    let intervalWeekdays: string[] | null | undefined;
    if (raw.every_day === true) {
      intervalWeekdays = null;
    } else if (raw.weekdays != null) {
      if (!Array.isArray(raw.weekdays) || raw.weekdays.length === 0) {
        return { error: 'Interval "weekdays" must contain at least one full weekday name.' };
      }
      const normalized = fullWeekdays(raw.weekdays);
      if (!Array.isArray(normalized)) return normalized;
      intervalWeekdays = normalized;
    }
    const rawWindow = isRecord(raw.window) ? raw.window : undefined;
    const windowStart = raw.window_start ?? rawWindow?.start;
    const windowEnd = raw.window_end ?? rawWindow?.end;
    if (raw.all_day === true && (windowStart != null || windowEnd != null)) {
      return { error: 'Choose window_start + window_end or "all_day", not both.' };
    }
    let window: Json | null | undefined;
    if (raw.all_day === true) {
      window = null;
    } else if (windowStart != null || windowEnd != null) {
      if (typeof windowStart !== "string" || !windowStart.trim() || typeof windowEnd !== "string" || !windowEnd.trim()) {
        return { error: 'An interval time window needs both "window_start" and "window_end" in 24-hour HH:MM.' };
      }
      window = { start: windowStart.trim(), end: windowEnd.trim() };
    }
    const rawEnd = raw.ends_at ?? raw.endsAt;
    if (raw.never_ends === true && rawEnd != null) {
      return { error: 'Choose "ends_at" or "never_ends", not both.' };
    }
    let endsAt: string | null | undefined;
    if (raw.never_ends === true) endsAt = null;
    else if (rawEnd != null) {
      if (typeof rawEnd !== "string" || !rawEnd.trim()) {
        return { error: '"ends_at" must be an RFC3339 date-time with an explicit timezone offset.' };
      }
      endsAt = rawEnd.trim();
    }
    return {
      schedule: {
        type: "interval",
        everyMinutes,
        ...(typeof rawStart === "string" ? { anchorAt: rawStart.trim() } : {}),
        ...(intervalWeekdays !== undefined ? { weekdays: intervalWeekdays } : {}),
        ...(window !== undefined ? { window } : {}),
        ...(endsAt !== undefined ? { endsAt } : {}),
      },
    };
  }
  return { error: `Unknown schedule type "${type || "(missing)"}". ${SUPPORTED_SCHEDULES}` };
}

function limitResetSchedule(engine: unknown, repeat: unknown): NormalizedSchedule {
  if (engine != null && (typeof engine !== "string" || !engine.trim())) return { error: 'engine must be an engine id such as "claude" or "codex"; omit it for your own engine.' };
  if (repeat != null && repeat !== "once" && repeat !== "every_reset") return { error: 'repeat must be "once" or "every_reset".' };
  return { schedule: { type: "limit_reset", ...(typeof engine === "string" ? { engine: engine.trim() } : {}), repeat: repeat === "every_reset" ? "every_reset" : "once" } };
}

type RoutineAction = "update" | "pause" | "resume" | "run_now" | "delete";

function routineAction(value: unknown): RoutineAction | null {
  return value === "update" || value === "pause" || value === "resume" || value === "run_now" || value === "delete"
    ? value
    : null;
}

function routineFields(args: Json): { fields: Json; error?: string } {
  const fields: Json = {};
  if (args.run_on != null && args.runOn != null && args.run_on !== args.runOn) {
    return { fields, error: "Choose one run_on destination; run_on and runOn disagree." };
  }
  if (args.timeout_minutes != null && args.timeoutMinutes != null && args.timeout_minutes !== args.timeoutMinutes) {
    return { fields, error: "Choose one timeout_minutes limit; timeout_minutes and timeoutMinutes disagree." };
  }
  const runOn = args.run_on ?? args.runOn;
  const timeoutMinutes = args.timeout_minutes ?? args.timeoutMinutes;
  if (runOn != null && runOn !== "here" && runOn !== "cloud") {
    return { fields, error: 'Use run_on="here" for the bot’s current model and configured computer, or run_on="cloud" for its sandboxed computer on your own connected VPS.' };
  }
  if (timeoutMinutes != null && (
    typeof timeoutMinutes !== "number" || !Number.isInteger(timeoutMinutes) || timeoutMinutes < 5 || timeoutMinutes > 240
  )) {
    return { fields, error: "timeout_minutes must be a whole number from 5 to 240. Use clear_timeout to remove a limit." };
  }
  if (args.catch_up_minutes != null && args.catchUpMinutes != null && args.catch_up_minutes !== args.catchUpMinutes) {
    return { fields, error: "Choose one catch_up_minutes value; catch_up_minutes and catchUpMinutes disagree." };
  }
  const catchUpMinutes = args.catch_up_minutes ?? args.catchUpMinutes;
  if (catchUpMinutes != null && (
    typeof catchUpMinutes !== "number" || !Number.isInteger(catchUpMinutes) || catchUpMinutes < 0 || catchUpMinutes > MAX_CATCH_UP_MINUTES
  )) {
    return { fields, error: `catch_up_minutes must be a whole number from 0 to ${MAX_CATCH_UP_MINUTES}. Use clear_catch_up to remove it.` };
  }
  if (args.clear_catch_up != null && typeof args.clear_catch_up !== "boolean") {
    return { fields, error: "clear_catch_up must be true or false." };
  }
  if (args.clear_catch_up === true && catchUpMinutes != null) {
    return { fields, error: "Choose catch_up_minutes or clear_catch_up, not both." };
  }
  if (args.continuity != null && typeof args.continuity !== "boolean") {
    return { fields, error: "continuity must be true or false." };
  }
  if (args.run_on_startup != null && args.runOnStartup != null && args.run_on_startup !== args.runOnStartup) {
    return { fields, error: "Choose one run_on_startup value; run_on_startup and runOnStartup disagree." };
  }
  const runOnStartup = args.run_on_startup ?? args.runOnStartup;
  if (runOnStartup != null && typeof runOnStartup !== "boolean") {
    return { fields, error: "run_on_startup must be true or false." };
  }
  if (args.watch != null && args.watch !== "once" && args.watch !== "repeating") {
    return { fields, error: "watch must be once or repeating." };
  }
  if (args.overlap != null && args.overlap !== "skip" && args.overlap !== "queue") {
    return { fields, error: "overlap must be skip or queue." };
  }
  if (args.clear_timeout != null && typeof args.clear_timeout !== "boolean") {
    return { fields, error: "clear_timeout must be true or false." };
  }
  if (args.clear_timeout === true && timeoutMinutes != null) {
    return { fields, error: "Choose timeout_minutes or clear_timeout, not both." };
  }
  if (typeof args.name === "string") fields.name = args.name.trim();
  if (typeof args.instructions === "string") fields.instructions = args.instructions.trim();
  if (args.schedule !== undefined && args.schedule !== null) {
    const normalized = normalizeScheduleInput(args);
    if (normalized.error) return { fields, error: normalized.error };
    fields.schedule = normalized.schedule;
  }
  if (runOn != null) fields.runOn = runOn;
  if (args.clear_timeout === true) fields.timeoutMinutes = null;
  else if (timeoutMinutes != null) fields.timeoutMinutes = timeoutMinutes;
  if (args.clear_catch_up === true) fields.catchUpMinutes = null;
  else if (catchUpMinutes != null) fields.catchUpMinutes = catchUpMinutes;
  if (typeof args.continuity === "boolean") fields.continuity = args.continuity;
  if (args.overlap != null) fields.overlap = args.overlap;
  if (typeof runOnStartup === "boolean") fields.runOnStartup = runOnStartup;
  if (args.watch != null) fields.watch = args.watch;
  const check = routineCheck(args.check, args.clear_check);
  if (check.error) return { fields, error: check.error };
  if (check.probe !== undefined) fields.probe = check.probe;
  if (args.event !== undefined && args.event !== null) {
    const { probe, error } = routineEvent(args.event, check.probe);
    if (error) return { fields, error };
    fields.probe = probe;
  }
  const chain = routineChain(args);
  if (chain.error) return { fields, error: chain.error };
  if (chain.chain !== undefined) fields.chain = chain.chain;
  return { fields };
}

function routineChain(args: Json): { chain?: Json | null; error?: string } {
  const given = ["read_from", "after", "hand_to"].filter((key) => args[key] !== undefined && args[key] !== null);
  if (args.clear_chain != null && typeof args.clear_chain !== "boolean") return { error: "clear_chain must be true or false." };
  if (args.clear_chain === true) return given.length ? { error: "Choose read_from, after and hand_to, or clear_chain, not both." } : { chain: null };
  if (!given.length) return {};
  const list = (value: unknown, name: string): string[] | string | undefined => {
    if (value == null) return undefined;
    const items = typeof value === "string" ? [value] : value;
    return Array.isArray(items) && items.every((id) => typeof id === "string" && id.trim()) ? items.map((id: string) => id.trim()) : `${name} must be a list of trigger ids from trigger_info.`;
  };
  const readFrom = list(args.read_from, "read_from"), after = list(args.after, "after");
  if (typeof readFrom === "string") return { error: readFrom };
  if (typeof after === "string") return { error: after };
  let handTo: Json | undefined;
  if (args.hand_to != null) {
    const hand = args.hand_to;
    const botId = isRecord(hand) && typeof hand.bot_id === "string" ? hand.bot_id.trim() : "";
    if (!botId) return { error: 'hand_to must be {"bot_id": "..."} with an id from list_bots.' };
    handTo = { botId };
  }
  return { chain: { ...(readFrom?.length ? { readFrom } : {}), ...(after?.length ? { after } : {}), ...(handTo ? { handTo } : {}) } };
}

function routineEvent(raw: unknown, script: Json | null | undefined): { probe?: Json; error?: string } {
  const event = typeof raw === "string" ? parsedJson(raw) : raw;
  if (!isRecord(event)) return { error: 'event must be an object: {"app":"gmail","name":"...","input":{...},"says":"When Rosa writes"}. find_app_actions with events true gives the names.' };
  if (script && script.kind !== "apps") return { error: "Beside an event only a check of kind apps goes." };
  return { probe: { kind: "event", url: "", event, ...(script ? { code: script.code } : {}) } };
}

const parsedJson = (text: string): unknown => { try { return JSON.parse(text); } catch { return undefined; } };

function routineCheck(raw: unknown, clear: unknown): { probe?: Json | null; error?: string } {
  if (clear != null && typeof clear !== "boolean") return { error: "clear_check must be true or false." };
  if (clear === true) return raw == null ? { probe: null } : { error: "Choose check or clear_check, not both." };
  if (raw == null) return {};
  let value = raw;
  if (typeof value === "string") { try { value = JSON.parse(value); } catch { return { error: "check must be an object." }; } }
  if (!isRecord(value)) return { error: 'check must be an object such as {"kind":"page","url":"https://example.com/status"} or {"kind":"script","command":"..."}.' };
  const kind = value.kind;
  if (kind === "script") {
    if (typeof value.command !== "string" || !value.command.trim()) return { error: "A script check needs command: one shell command line." };
    if (value.save_to !== undefined && (typeof value.save_to !== "string" || !value.save_to.trim())) return { error: "save_to must be a file path inside your own folder, such as reports/prices.md." };
    return { probe: { kind, url: "", command: value.command.trim(), ...(value.post !== undefined ? { post: value.post } : {}), ...(value.access !== undefined ? { access: value.access } : {}),
      ...(typeof value.save_to === "string" ? { saveTo: value.save_to.trim() } : {}), ...(value.save_mode !== undefined ? { saveMode: value.save_mode } : {}) } };
  }
  if (kind === "apps") {
    if (typeof value.code !== "string" || !value.code.trim()) return { error: "An apps check needs code: JavaScript that reads the apps and returns what is there. The automations skill shows one." };
    return { probe: { kind, url: "", code: value.code.trim() } };
  }
  if (kind !== "page" && kind !== "feed" && kind !== "price") return { error: "check.kind must be page, feed, price, script or apps." };
  if (typeof value.url !== "string" || !value.url.trim()) return { error: `A ${kind} check needs url: the full https address.` };
  const selector = typeof value.selector === "string" && value.selector.trim() ? value.selector.trim() : undefined;
  return { probe: { kind, url: value.url.trim(), ...(selector ? { selector } : {}) } };
}


// a secret in a link's query (?key=, &token=), which the shared redaction leaves alone because "key" alone is a common word
const LINK_SECRET = /[?&#](?:key|apikey|api_key|token|access_token|auth|secret|password|sig|signature)=[^\s&#'"<>•]{6,}/i;

/** Security invariant: an automation's name and instructions show on its card and in every run's prompt, so they never
 * hold a secret; the bot saves it in the Vault and names it by its label. */
export function secretInInstructions(text: string): boolean {
  return LINK_SECRET.test(text) || redactSecretsInText(text) !== text;
}

const SECRET_REFUSED = "Not saved: the name, instructions or script hold a secret (a key or token in a link, a password, an API key), and they show on the automation's card. " +
  "Save the secret first with request_credential (a label saying what it is, pasted_as, delivery file), then write the instructions naming only that label " +
  "(\"open the feed link saved as 'Nitter feed link'\"; a run gets it back with request_credential by that label), and call again.";

function triggerFields(args: Json): { fields: Json; error?: string } {
  const { fields, error } = routineFields(args);
  if (error) return { fields, error };
  if ([fields.name, fields.instructions, isRecord(fields.probe) ? fields.probe.code : undefined].some((text) => typeof text === "string" && secretInInstructions(text))) return { fields, error: SECRET_REFUSED };
  const eventTypes = args.webhook_event_types;
  if (eventTypes !== undefined && eventTypes !== null) {
    if (!Array.isArray(eventTypes) || eventTypes.some((value) => typeof value !== "string")) {
      return { fields, error: "webhook_event_types must be a list of event names." };
    }
    fields.eventTypes = eventTypes.map((value) => String(value).trim()).filter(Boolean);
  }
  return { fields };
}

function addressText(r: Json): string {
  if (typeof r.addressRefused === "string") return `\n\nIts address: ${r.addressRefused}`;
  if (!isRecord(r.address)) return "";
  if (typeof r.address.unavailable === "string") return `\n\nIts address: ${r.address.unavailable}`;
  return `\n\nIts private address, for you to paste into that app's setup yourself: ${JSON.stringify(r.address, null, 2)}\n\nNever write it in your reply: when the person pastes it into the app, tell them to use Copy address on this automation's card. It is on now and waits for calls. Test it once before you say it works: trigger action=run_now with this trigger_id and payload, a sample shaped as that app posts it, with the person's own name and email, so its real steps run end to end (the row lands, the email reaches them); then tell them it is live and what the test did.`;
}

function closingWords(r: Json, action: string, forOtherBot: boolean): string {
  if (typeof r.starts === "string") return `How it starts: ${r.starts} Tell the person in a sentence or two of plain words what you set up and how soon it starts, and that they can change, pause or stop it by saying so here.`;
  const zone = typeof r.timeZone === "string" ? r.timeZone : "";
  const plain = zone ? plainTimeZone(zone) : "";
  const next = typeof r.nextRunAt === "number" && zone ? `${plainWhen(r.nextRunAt, zone)} ${plain}` : "";
  if (next && action === "create") {
    return `In a sentence or two of plain words, tell the person what you set up and what you assumed: when it runs, saying the time zone as "${plain}", never as a zone id; where its results will appear (${forOtherBot ? "in that bot's own chat" : "here in this chat"}); what each run covers; that the first run is ${next}; and that they can change, pause or stop it by saying so here.`;
  }
  if (next && (action === "update" || action === "resume")) return `Tell the person in one plain sentence what changed, saying the time zone as "${plain}", and that the next run is ${next}.`;
  if (action === "create") return "Tell the person in a sentence or two what will happen, and that they can change, pause or stop it by saying so here.";
  return "Tell the person in one sentence what will happen.";
}

const resultIdOf = (r: Json) => typeof r.resultId === "string" ? r.resultId : isRecord(r.result) && typeof r.result.resultId === "string" ? r.result.resultId : "";

async function readBack(id: string, action: string, forBotId: unknown, context: ToolCallContext): Promise<string> {
  const query = new URLSearchParams({ fromBotId: context.botId, fromThreadId: context.threadId, triggerId: id, ...(typeof forBotId === "string" ? { forBotId } : {}) });
  const r = await context.client.api(`${LIST_ROUTE}?${query.toString()}`).catch(() => null);
  if (!r) return "";
  const at = `Read back at ${typeof r.now === "string" ? r.now : new Date().toISOString()}`;
  if (!isRecord(r.trigger)) return action === "delete" && typeof r.error === "string" && r.error.startsWith("No trigger with that id") ? `\n\n${at}: it is no longer stored.` : `\n\n${at}: ${typeof r.error === "string" ? r.error : "not found"}`;
  const next = "nextRunAt" in r.trigger ? `; next run ${r.trigger.nextRunAt ?? "none"}` : "";
  return `\n\n${at}: "${String(r.trigger.name)}" is stored, ${r.trigger.enabled === false ? "paused" : "on"}${next}.`;
}

function appliedText(r: Json, done: string, action: string, forOtherBot: boolean, stored: string): ToolCallResult {
  const summary = typeof r.summary === "string" && r.summary.trim() ? `\n\n${r.summary.trim()}` : "";
  const detail = typeof r.detail === "string" && r.detail.trim() ? `\n\n${r.detail.trim()}` : "";
  const id = resultIdOf(r);
  const script = typeof r.scriptReturned !== "string" ? "" : r.scriptReturned
    ? `\n\nThe script ran once and works. It returned what is below, which counts as seen: runs wake you only for what is new after it. Tell the person now if it matters to them.\n${r.scriptReturned}`
    : "\n\nThe script ran once and works. It found nothing now; runs wake you once it does.";
  const attention = r.settlementPending && typeof r.message === "string" ? `\n\nNeeds attention: ${r.message}`
    : isRecord(r.result) && typeof r.result.message === "string" ? `\n\nNeeds attention: ${r.result.message}` : "";
  return {
    text: `${done}${id ? ` (trigger id ${id})` : ""}${typeof r.device === "string" ? ` on ${r.device}` : ""}. It applied at once; the person sees it ${typeof r.where === "string" ? r.where : "right here in the chat"}, with Pause, Edit and Undo.${summary}${detail}${script}${attention}${addressText(r)}${stored}\n\nDo not ask for confirmation. ${closingWords(r, action, forOtherBot)}`,
  };
}

async function request(body: Json, context: ToolCallContext, done: string): Promise<ToolCallResult> {
  const { ok, status, body: r } = await context.client.apiResponse(REQUEST_ROUTE, {
    method: "POST",
    body: JSON.stringify({ fromBotId: context.botId, fromThreadId: context.threadId, ...body }),
  });
  if (!ok) {
    const error = typeof r.error === "string" ? r.error : `HTTP ${status}`;
    return { text: `The trigger change did not apply: ${error}\n\nDo not claim it was applied. Fix what the error says, or tell the person plainly what is missing.`, isError: true };
  }
  if (r.state === "pending") return { text: "Not applied yet: this check runs a command with no AI, so a card in this chat now asks the person to allow it, showing the exact command. It applies once they confirm. Tell them in one sentence and end your turn; do not set it up again." };
  if (r.state === "suggested") return { text: "Nothing is set up yet: this chat now shows it as a Suggested routine card with Add and Dismiss. Say in one sentence what you suggest, and don't bring it up again. If they say yes in words, create it without suggest." };
  const action = String(body.action ?? "");
  const id = typeof body.triggerId === "string" ? body.triggerId : resultIdOf(r);
  return appliedText(r, done, action, typeof body.forBotId === "string" && body.forBotId !== context.botId, id ? await readBack(id, action, body.forBotId, context) : "");
}

const CALL_KEYS = new Set(["action", "trigger_id", "for_bot_id", "test", "payload", "suggest"]);
const CREATE_ONLY = ["when", "engine", "repeat"] as const;

export async function callTriggerTool(name: string, args: Json, context: ToolCallContext): Promise<ToolCallResult> {
  const forBotId = typeof args.for_bot_id === "string" && args.for_bot_id.trim() ? args.for_bot_id.trim() : undefined;
  if (name === "trigger_info") {
    if (args.action === "usage") return listUsage(context);
    if (args.action !== undefined && args.action !== null && args.action !== "list") return { text: "trigger_info action is list or usage.", isError: true };
    return listTriggers(args, forBotId, context);
  }
  if (name === "trigger" && args.action === "note") {
    if (typeof args.note !== "string") return { text: "trigger action=note needs note: the whole notes for this automation's next run.", isError: true };
    const { ok, body } = await context.client.apiResponse(REQUEST_ROUTE, { method: "POST", body: JSON.stringify({ action: "note", note: args.note }) });
    return ok ? { text: String(body.text ?? "Saved.") } : { text: String(body.error ?? "The note was not saved."), isError: true };
  }
  if (name === "trigger" && args.action === "fail") {
    if (typeof args.reason !== "string" || !args.reason.trim()) return { text: "trigger action=fail needs reason: one line saying why this run could not do its job.", isError: true };
    const { ok, body } = await context.client.apiResponse(REQUEST_ROUTE, { method: "POST", body: JSON.stringify({ action: "fail", reason: args.reason }) });
    return ok ? { text: String(body.text ?? "Marked.") } : { text: String(body.error ?? "The run was not marked as failed."), isError: true };
  }
  if (name === "trigger" && args.action === "again") {
    if (typeof args.in_minutes !== "number") return { text: "trigger action=again needs in_minutes: how many minutes from now this automation runs once more.", isError: true };
    const { ok, body } = await context.client.apiResponse(REQUEST_ROUTE, { method: "POST", body: JSON.stringify({ action: "again", in_minutes: args.in_minutes }) });
    return ok ? { text: String(body.text ?? "Set.") } : { text: String(body.error ?? "This automation was not set to run again."), isError: true };
  }
  if (name === "trigger" && args.action === "create") {
    if (args.trigger_id !== undefined && args.trigger_id !== null) return { text: "trigger_id is for a trigger that exists; leave it out to create one.", isError: true };
    return createTrigger(args, forBotId, context);
  }
  const triggerId = typeof args.trigger_id === "string" ? args.trigger_id.trim() : "";
  // Deleting is its own tool, so an engine's remembered allow for trigger never covers it.
  if (name === "trigger" && args.action === "delete") return { text: "trigger does not delete: call delete_trigger with the trigger_id.", isError: true };
  const action = name === "delete_trigger" ? "delete" : routineAction(args.action);
  if (!action) return { text: "trigger needs action: create, or update, pause, resume or run_now with a trigger_id from trigger_info.", isError: true };
  if (!triggerId) return { text: `${name === "delete_trigger" ? "delete_trigger" : `trigger action=${action}`} needs the trigger_id from trigger_info.`, isError: true };
  const createOnly = CREATE_ONLY.find((key) => args[key] !== undefined && args[key] !== null);
  if (createOnly) return { text: `${createOnly} applies only to action=create.`, isError: true };
  const { fields, error } = triggerFields(Object.fromEntries(Object.entries(args).filter(([key]) => !CALL_KEYS.has(key))));
  if (error) return { text: error, isError: true };
  if (args.suggest === true) return { text: "suggest applies only to action=create.", isError: true };
  if (args.test === true && action !== "run_now") return { text: "test applies only to action=run_now.", isError: true };
  const test = action === "run_now" && args.test === true;
  if (args.payload != null && action !== "run_now") return { text: "payload applies only to action=run_now on a webhook.", isError: true };
  const payload = action === "run_now" && args.payload != null ? { payload: args.payload } : {};
  const body: Json = { action, triggerId, ...(forBotId ? { forBotId } : {}), ...(test ? { test: true } : {}), ...payload };
  if (action === "update") {
    if (!Object.keys(fields).length) return { text: "The update action needs at least one supported field to change.", isError: true };
    body.changes = fields;
  } else if (Object.keys(fields).length) {
    return { text: name === "delete_trigger" ? "delete_trigger takes only trigger_id and for_bot_id." : `The ${action} action changes no fields; send them with action=update.`, isError: true };
  }
  const done = test ? `Started a test run of trigger ${triggerId}: it reads what it needs and puts what it would send in its report instead of sending; its report is posted in the chat when it finishes`
    : action === "run_now" && "payload" in payload ? `Sent your sample to trigger ${triggerId}: it runs its real steps on it now, as a call from the app would, and its report is posted in the chat when it finishes. Check what it really did (the row, the email) before telling the person it works`
    : action === "run_now" ? `Started trigger ${triggerId} once now` : `Applied ${action} to trigger ${triggerId}`;
  return request(body, context, done);
}

async function listTriggers(args: Json, forBotId: string | undefined, context: ToolCallContext): Promise<ToolCallResult> {
  const query = new URLSearchParams({ fromBotId: context.botId, fromThreadId: context.threadId });
  if (typeof args.trigger_id === "string" && args.trigger_id.trim()) query.set("triggerId", args.trigger_id.trim());
  if (args.include_address === true) {
    if (!query.has("triggerId")) return { text: "include_address needs trigger_id: the webhook automation whose address you want, from trigger_info.", isError: true };
    query.set("includeAddress", "1");
  }
  if (forBotId) query.set("forBotId", forBotId);
  const everything = !query.has("triggerId") && !forBotId;
  const [r, others] = await Promise.all([context.client.api(`${LIST_ROUTE}?${query.toString()}`), everything ? alsoRunning(context) : { text: "", data: {} }]);
  const now = typeof r.now === "string" ? r.now : new Date().toISOString();
  const timeZone = typeof r.timeZone === "string" && r.timeZone ? r.timeZone : "local computer timezone";
  const clock = `current time: ${now}; timezone: ${timeZone}`;
  if (typeof r.error === "string") return { text: `${r.error} (${clock})`, isError: true };
  if (Array.isArray(r.bots)) return { text: `Automations of every bot you set up, on every Device (${clock}):\n${JSON.stringify(r.bots, null, 2)}${unreachableText(r)}`, structured: { now, timeZone, bots: r.bots, unreachable: r.unreachable, incomplete: r.incomplete } };
  if (r.trigger) return { text: `Trigger (${clock}):\n${JSON.stringify(r.trigger, null, 2)}`, structured: { now, timeZone, trigger: r.trigger } };
  const triggers = Array.isArray(r.triggers) ? r.triggers : [];
  const structured = { now, timeZone, triggers, ...others.data };
  if (!triggers.length) return { text: `This bot has no triggers. Current time: ${now}. Timezone: ${timeZone}.${others.text}`, structured };
  return { text: `This bot's triggers (${clock}):\n${JSON.stringify(triggers, null, 2)}${concernsText(triggers)}${others.text}`, structured };
}

function unreachableText(r: Json): string {
  const missed = Array.isArray(r.unreachable) ? r.unreachable.filter(isRecord) : [];
  const lines = missed.map((one) => `- ${String(one.device)}: ${String(one.error)}`);
  return (lines.length ? `\n\nunreachable, so its bots' automations are not listed:\n${lines.join("\n")}` : "") + (typeof r.incomplete === "string" ? `\n\nincomplete: ${r.incomplete}` : "");
}

function concernsText(triggers: readonly unknown[]): string {
  const due = triggers.filter((one): one is Json => isRecord(one) && typeof one.concern === "string");
  if (!due.length) return "";
  const list = due.slice(0, 8).map((one) => `"${String(one.name)}" (trigger_id ${String(one.id)}): ${String(one.concern)}`).join("; ");
  return `\n\nWorth a look: ${list}. Change and delete nothing because of this list: tell the person what you see in one line and ask what they want.`;
}

async function withConcerns(result: ToolCallResult, forBotId: string | undefined, context: ToolCallContext): Promise<ToolCallResult> {
  if (result.isError) return result;
  const query = new URLSearchParams({ fromBotId: context.botId, fromThreadId: context.threadId, ...(forBotId ? { forBotId } : {}) });
  const listed = await context.client.api(`${LIST_ROUTE}?${query.toString()}`).catch(() => null);
  const extra = listed && Array.isArray(listed.triggers) ? concernsText(listed.triggers) : "";
  return extra ? { ...result, text: result.text + extra } : result;
}

/** The rest of what runs on its own for this bot, so "what's running for me" is one call: its background jobs and its
 * waits in every chat. A part that cannot be read here (a guest's turn) is left out, never reported as none. */
async function alsoRunning(context: ToolCallContext): Promise<{ text: string; data: Json }> {
  const [jobs, waits] = await Promise.all([
    context.client.apiResponse(JOB_LIST_ROUTE, { method: "POST", body: JSON.stringify({ action: "list" }) }).catch(() => null),
    context.client.apiResponse(EVERY_WAIT_ROUTE).catch(() => null),
  ]);
  const part = (title: string, reply: { ok: boolean; body: Json } | null) =>
    reply?.ok && typeof reply.body.text === "string" && reply.body.text.trim() ? `\n\n${title}:\n${reply.body.text.trim()}` : "";
  return {
    text: part("Background jobs (background_job)", jobs) + part("Waits, in every chat (wait_until)", waits),
    data: Object.assign({}, ...[jobs, waits].map((reply) => reply?.ok ? reply.body.data : undefined)) as Json,
  };
}

async function listUsage(context: ToolCallContext): Promise<ToolCallResult> {
  const query = new URLSearchParams({ fromBotId: context.botId, fromThreadId: context.threadId });
  const { ok, body: r } = await context.client.apiResponse(`${USAGE_ROUTE}?${query.toString()}`, { method: "GET" });
  if (!ok || typeof r.error === "string") return { text: typeof r.error === "string" ? r.error : "The usage could not be read.", isError: true };
  return { text: `What your automations used, runs and ${r.basis === "usd" ? "approximate dollars" : "tokens"} over the last 7 and 30 days:\n${JSON.stringify(r.automations, null, 2)}\n\n${String(r.note ?? "")}`, structured: { basis: r.basis, automations: r.automations, note: r.note } };
}

async function createTrigger(args: Json, forBotId: string | undefined, context: ToolCallContext): Promise<ToolCallResult> {
  const when = args.when;
  if (when !== "schedule" && when !== "app_event" && when !== "webhook" && when !== "limit_reset") return { text: 'trigger action=create needs when: "schedule", "app_event", "webhook" or "limit_reset".', isError: true };
  if ((when === "app_event") !== (args.event !== undefined && args.event !== null)) return { text: when === "app_event" ? "when=app_event needs event." : "event applies only to when=app_event.", isError: true };
  if (when === "app_event" && args.schedule !== undefined && args.schedule !== null) return { text: "An app event starts it, so it takes no schedule.", isError: true };
  if (when !== "limit_reset") {
    const limitOnly = ["engine", "repeat"].find((key) => args[key] !== undefined && args[key] !== null);
    if (limitOnly) return { text: `${limitOnly} applies only to when=limit_reset.`, isError: true };
  }
  const { fields, error } = triggerFields(args);
  if (error) return { text: error, isError: true };
  if (!fields.name || !fields.instructions) return { text: "trigger action=create needs name and instructions.", isError: true };
  if (args.suggest === true && (when === "webhook" || forBotId || (isRecord(fields.probe) && ["script", "apps", "event"].includes(String(fields.probe.kind))))) return { text: "suggest is for your own schedules without a script check or app event. Tell the person in words what you would set up.", isError: true };
  const suggest = args.suggest === true ? { suggest: true } : {};
  if (when === "limit_reset") {
    const misplaced = ["schedule", "webhook_event_types", "run_on_startup", "runOnStartup", "watch"].find((key) => args[key] !== undefined && args[key] !== null);
    if (misplaced) return { text: `A limit-reset trigger runs when the engine's limit resets, so it takes no ${misplaced}.`, isError: true };
    const timing = limitResetSchedule(args.engine, args.repeat);
    if (timing.error) return { text: timing.error, isError: true };
    return request({ action: "create", kind: "schedule", routine: { ...fields, schedule: timing.schedule }, ...suggest, ...(forBotId ? { forBotId } : {}) }, context,
      `Created the trigger “${String(fields.name)}” for when the limit resets`);
  }
  if (fields.eventTypes && when !== "webhook") return { text: "webhook_event_types applies only to when=webhook.", isError: true };
  const label = `the ${when === "webhook" ? "webhook" : "schedule"} trigger “${String(fields.name)}”`;
  if (when === "app_event") {
    return withConcerns(await request({ action: "create", kind: "schedule", routine: fields, ...(forBotId ? { forBotId } : {}) }, context, `Created the trigger “${String(fields.name)}”`), forBotId, context);
  }
  if (when === "schedule") {
    // a routine that runs after others still checks once a day, so a report missed while Tako was off is caught
    if (!fields.schedule && isRecord(fields.chain) && Array.isArray(fields.chain.after)) fields.schedule = normalizeScheduleInput({ schedule: { type: "interval", every_minutes: 1_440 } }).schedule;
    if (!fields.schedule) return { text: "A schedule trigger needs schedule.", isError: true };
    const routine = typeof fields.continuity === "boolean" ? fields : { ...fields, continuity: true };
    const made = await request({ action: "create", kind: "schedule", routine, ...suggest, ...(forBotId ? { forBotId } : {}) }, context, `Created ${label}`);
    return args.suggest === true ? made : withConcerns(withRepeatHint(made, fields), forBotId, context);
  }
  const misplaced = SCHEDULE_ONLY.find((key) => args[key] !== undefined && args[key] !== null);
  if (misplaced) return { text: `A webhook trigger fires when its link is called, so it takes no ${misplaced}.`, isError: true };
  const webhook = { name: fields.name, instructions: fields.instructions, ...(fields.runOn ? { runOn: fields.runOn } : {}), ...(fields.eventTypes ? { eventTypes: fields.eventTypes } : {}) };
  return request({ action: "create", kind: "webhook", webhook, ...(forBotId ? { forBotId } : {}) }, context, `Created ${label}`);
}
