import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import { z } from "zod";

import { TAKO_ACTION_CARD } from "../../../packages/shared/ask-first.ts";
import { liveCardKind } from "../../../packages/shared/live-approval.ts";
import { normalizeReaction, reactionAnswer } from "../../../packages/shared/reactions.ts";
import type { DeviceMovePlan } from "../../../packages/shared/device-move.ts";
import type { OptionCardData, WireBot, WireMessage } from "../../../packages/shared/wire.ts";
import { SETTINGS_ALLOW_KEY, type SettingChange, type SettingsChange } from "../../../packages/shared/settings-change.ts";
import { describeAction, routeCall, searchActions } from "../action-catalog/call.ts";
import { findAction } from "../action-catalog/index.ts";
import type { RouteAnswer, RouteCall } from "../answer-as.ts";
import { doneInWords, findPlaces } from "../app-places.ts";
import { allowsMoreComputers } from "../../../packages/shared/computers.ts";
import { NOT_ALLOWED, type AskFirstOutcome, type AskFirstRequest } from "../ask-first.ts";
import { oneLine } from "./text-clip.ts";
import { TAKO_ACTION_PATH } from "../drivers/agents-manage-tool.ts";
import { staysBehindText } from "../device-move/stays-behind.ts";
import { PASS } from "../routes/table.ts";
import { conversationLanguage } from "../server-lines.ts";
import { finishingAfterTheirAnswerLast, allowMoreComputers, groupedByPlace, changesWhatTheBotMayDo, isAlreadySo, putBackRows, same, settingsInWords, type SettingsCards, type SettingStep } from "./settings-card.ts";
import { allowedByPerson, type RequestAuth } from "../request-auth.ts";

const MAX_ANSWER = 12_000;
const HIDDEN_FIELDS: ReadonlySet<string> = new Set(["secret", "base64", "pairingLink"]);

export type NamedKind = "bot" | "conversation" | "computer" | "device" | "engine account" | "fact";
const NAMED_BY_SEGMENT: Readonly<Record<string, NamedKind>> = {
  bots: "bot", "bot-moves": "bot", "device-moves": "bot", threads: "conversation", tasks: "conversation",
  computers: "computer", devices: "device", instances: "engine account", "bot-files": "bot", facts: "fact",
};

const NAMED_BY_FIELD: Readonly<Record<string, NamedKind>> = { home: "device", deviceId: "device", conversation: "conversation" };
const IN_THE_ASKING_CHAT: ReadonlySet<string> = new Set(["backup.make"]);
const MAKES_BOTS: ReadonlySet<string> = new Set(["bot.create", "bot.create-on-device", "team.import-library", "team.import-file", "team.import-project"]);
const PLAN_SHOWN_FIRST: Readonly<Record<string, string>> = { "device-move.start": "device-move.plan", "home.set": "home.plan" };

const PUTS_A_BOT_ON_A_DEVICE: Readonly<Record<string, { bot?: string; device: string }>> = {
  "device-thread.start": { bot: "id", device: "device" }, "device-move.start": { bot: "botId", device: "deviceId" }, "bot.create-on-device": { device: "onDevice" },
};

const callSchema = z.strictObject({ action: z.string().min(1).max(80), input: z.record(z.string(), z.unknown()).default({}), device: z.string().min(1).max(128).optional() });
const bodySchema = z.union([
  z.strictObject({ search: z.string().min(1).max(200) }),
  callSchema,
  z.strictObject({ changes: z.array(callSchema).min(1).max(20) }),
]);
const CHANGED_WHILE_ASKING = "It was changed while the card waited for an answer, so it was left as it is now.";
const HELD_FOR_THE_END = "Queued, not done yet: it can't be undone, so the person sees it on one card when the script finishes.";
const OWN_PERMISSION = "A bot never switches on \"Always allow settings\" itself: change a setting, and the person can press it on that card.";
const FACT_CHARS = 120;
const ANSWERS_A_CARD = "A 👍 or 👎 on a card is the person's answer to it, never a bot's.";

export interface HeldAction { kind: "action"; action: string; input: Record<string, unknown>; device?: string; title: string; text: string; staysBehind: string }

interface PreparedCall extends SettingStep { staysBehind: DeviceMovePlan["staysBehind"]; confirm?: string; title: string }
type Prepared = PreparedCall | { status: number; error: string };

export interface ActionDecision { threadId: string; botId: string; botName: string; tool: string; summary: string; asked?: Exclude<AskFirstOutcome, "deny"> }

export interface TakoActionsDeps {
  refusal(botId: string, threadId: string, writesInstructions: boolean, actsAsPerson: boolean): string | null;
  actingAs(threadId: string, generation: string): { auth: RequestAuth; person: boolean } | { refused: string };
  device(nameOrId: string): { id: string; name: string } | undefined;
  nameOf(kind: NamedKind, id: string): string | undefined;
  answer(auth: RequestAuth, call: RouteCall): Promise<RouteAnswer>;
  decided(row: ActionDecision): void;
  card(threadId: string, requestId: string): OptionCardData | undefined;
  computerSetting(botId: string, threadId: string): string | undefined;
  computerRefusal(botId: string, threadId: string, deviceId: string): string | null;
  settings: Pick<SettingsCards, "rowsOf" | "rowsAsSavedNow">;
  continueWithComputers(turn: { threadId: string; generation: string }): boolean;
  showChangedSettings(bot: { id: string; name: string }, threadId: string, cardRequestId: string, change: SettingsChange): void;
}

export interface TakoActionsContext {
  method: string;
  path: string;
  res: ServerResponse;
  json: (res: ServerResponse, status: number, body: unknown) => void;
  bot: { id: string; name: string };
  threadId: string;
  generation: string;
  readBody: () => Promise<unknown>;
  ask: (request: AskFirstRequest) => Promise<AskFirstOutcome>;
  holdForScriptEnd?: (request: AskFirstRequest, call: HeldAction) => boolean;
  withStoredAvatar: (auth: RequestAuth, input: Record<string, unknown>) => Promise<Record<string, unknown>>;
}

const shown = (name: string, value: unknown) => `${name}: ${HIDDEN_FIELDS.has(name) ? "(hidden)" : JSON.stringify(value).slice(0, 300)}`;
const kindsByParam = (path: string) => new Map([...path.matchAll(/\/([\w-]+)\/:(\w+)/g)].flatMap(([, segment, param]) => NAMED_BY_SEGMENT[segment!] ? [[param!, NAMED_BY_SEGMENT[segment!]!] as const] : []));
const answerText = (answer: RouteAnswer) => (typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body)).slice(0, MAX_ANSWER);
const errorOf = (answer: RouteAnswer) => {
  const error = (answer.body as { error?: unknown } | null)?.error;
  return typeof error === "string" && error.trim() ? error.slice(0, 300) : `It answered ${answer.status}.`;
};

const readerOf = ({ threadId, bot }: Pick<TakoActionsContext, "threadId" | "bot">) => ({ language: conversationLanguage(threadId), botName: bot.name });

export function createTakoActions(deps: TakoActionsDeps) {
  async function prepare(ctx: Pick<TakoActionsContext, "bot" | "threadId" | "withStoredAvatar">, call: z.output<typeof callSchema>, auth: RequestAuth, refusal: (writesInstructions: boolean) => string | null): Promise<Prepared> {
    const action = findAction(call.action);
    if (!action) return { status: 404, error: `No Action "${call.action}": search for its id first.` };
    if (action.personOnly) return { status: 403, error: `${action.title} is the person's to do, never a bot's. Tell them it is in ${doneInWords(action.personOnly.doneIn, readerOf(ctx))}.` };
    const input = action.input.safeParse(call.input);
    if (!input.success) return { status: 400, error: `${action.id} input: ${z.prettifyError(input.error).slice(0, 600)}` };
    if (JSON.stringify(input.data).includes(SETTINGS_ALLOW_KEY)) return { status: 403, error: OWN_PERMISSION };
    const device = call.device === undefined ? undefined : deps.device(call.device);
    if (call.device !== undefined && !device) return { status: 404, error: `No device "${call.device}": list them with the device.list Action.` };
    const refused = refusal(action.writesInstructions(input.data));
    if (refused) return { status: 403, error: refused };
    const put = PUTS_A_BOT_ON_A_DEVICE[action.id], onto = put ? deps.device(String(input.data[put.device])) : MAKES_BOTS.has(action.id) ? device : undefined;
    const keptOff = onto && deps.computerRefusal(put?.bot ? String(input.data[put.bot]) : ctx.bot.id, String(input.data.threadId ?? ctx.threadId), onto.id);
    if (keptOff) return { status: 403, error: keptOff };
    if (action.id === "bot.set-avatar") {
      try {
        input.data = await ctx.withStoredAvatar(auth, input.data);
      } catch (error) {
        const { status = 500, message } = error as Error & { status?: number };
        return { status, error: `${action.id}: ${message}` };
      }
    }
    if (action.id === "msg.react" && reactionAnswer(normalizeReaction(input.data.emoji)) && await mayBeCard(auth, input.data, device?.id)) return { status: 403, error: ANSWERS_A_CARD };
    const planAction = findAction(PLAN_SHOWN_FIRST[action.id] ?? "");
    const plan = planAction ? await deps.answer(auth, routeCall(planAction, input.data, device?.id)) : null;
    if (plan && plan.status !== 200) return { status: plan.status, error: `${action.title}: ${errorOf(plan)}` };
    const { staysBehind, confirm } = (plan?.body ?? { staysBehind: [] }) as Partial<DeviceMovePlan> & Pick<DeviceMovePlan, "staysBehind">;
    return { action, input: { ...input.data, ...(IN_THE_ASKING_CHAT.has(action.id) ? { botId: ctx.bot.id, threadId: ctx.threadId } : {}) }, title: action.title, staysBehind, ...(confirm ? { confirm } : {}), ...(device ? { device } : {}) };
  }

  async function mayBeCard(auth: RequestAuth, { id, messageId }: Record<string, unknown>, device?: string): Promise<boolean> {
    const { body } = await deps.answer(auth, routeCall(findAction("thread.messages")!, { id, around: messageId, limit: 1 }, device));
    const target = (body as { messages?: WireMessage[] } | null)?.messages?.find((message) => message.id === messageId);
    return !target || liveCardKind(target.card) !== null;
  }

  const run = (auth: RequestAuth, { action, input, device, confirm }: PreparedCall) => deps.answer(auth, routeCall(action, { ...input, ...(confirm ? { confirm } : {}) }, device?.id));
  const went = (answer: RouteAnswer) => answer.status >= 200 && answer.status < 300;
  const leftBehind = (calls: readonly PreparedCall[]) => calls.flatMap(({ staysBehind }) => (staysBehind.length ? [`Does not move along:\n${staysBehindText(staysBehind)}`] : [])).join("\n");

  function changeInWords({ action, input, device, staysBehind }: PreparedCall, factText = false): string {
    const kinds = kindsByParam(action.path);
    const line = (name: string, value: unknown) => {
      const kind = kinds.get(name) ?? NAMED_BY_FIELD[name];
      if (kind === "fact" && factText) {
        const fact = deps.nameOf(kind, String(value));
        return fact ? [`fact: ${oneLine(fact, FACT_CHARS)}`] : [];
      }
      const named = kind && kind !== "fact" && typeof value === "string" ? deps.nameOf(kind, value) : undefined;
      return [named ? `${kind}: ${named}` : shown(name, value)];
    };
    return [...Object.entries(input).flatMap(([name, value]) => line(name, value)), ...(device ? [`on: ${device.name}`] : []), ...(staysBehind.length ? [`does not move along:\n${staysBehindText(staysBehind)}`] : [])].join("\n");
  }

  const logDone = ({ bot, threadId }: Pick<TakoActionsContext, "bot" | "threadId">, { title }: PreparedCall, change: string, asked: ActionDecision["asked"]) =>
    deps.decided({ threadId, botId: bot.id, botName: bot.name, tool: "tako_action", summary: `${title}: ${change.replace(/\n/g, "; ")}`, asked });

  async function withinMakersComputers({ bot: { id }, threadId }: TakoActionsContext, { action, input, device }: PreparedCall, auth: RequestAuth, answer: RouteAnswer): Promise<RouteAnswer> {
    if (!MAKES_BOTS.has(action.id) || answer.status !== 201) return answer;
    const computer = deps.computerSetting(id, threadId), at = device?.id ?? (typeof input.onDevice === "string" ? input.onDevice : undefined);
    const { bot, bots = bot ? [bot] : [] } = answer.body as { bot?: WireBot; bots?: WireBot[] };
    for (const made of bots.filter((made) => allowsMoreComputers(computer, made.computer))) {
      const limitTo = (setting?: string) => deps.answer(auth, routeCall(findAction("bot.set-computer")!, { id: made.id, computer: setting }, at));
      const knownThere = went(await limitTo(computer));
      const limited = knownThere ? undefined : await limitTo("off");
      if (limited && !went(limited)) return limited;
      made.computer = knownThere ? computer : "off";
    }
    return answer;
  }

  async function runOne(ctx: TakoActionsContext, call: PreparedCall, auth: RequestAuth) {
    const { action, input, staysBehind } = call;
    const undone = action.id === "thread.undo" ? deps.card(String(input.id), String(input.requestId)) : undefined;
    const unseen = action.id === "thread.undo" && !undone && call.device !== undefined;
    const putBack = putBackRows(undone?.settingsChange?.rows ?? []), widens = allowMoreComputers(putBack);
    const change = undone ? `${undone.title}\n${undone.subtitle}` : changeInWords(call);
    const askEachTime = staysBehind.length > 0 || action.asksEvenWithFullAccess || unseen || widens;
    const request: AskFirstRequest = {
      tool: TAKO_ACTION_CARD, kind: action.kind, subject: action.title, change: undone ? change : changeInWords(call, true),
      ...(askEachTime ? { evenWithFullAccess: true } : { oncePerScript: action.id }),
      ...(widens ? { settingsChange: { rows: putBack, byBotId: ctx.bot.id } } : {}),
    };
    const asksFirst = action.asksFirst(input), leftThere = staysBehindText(staysBehind);
    if (asksFirst && (action.cannotUndo || leftThere) && ctx.holdForScriptEnd?.(request, { kind: "action", action: action.id, input, ...(call.device ? { device: call.device.id } : {}), title: action.title, text: request.change, staysBehind: leftThere })) {
      return ctx.json(ctx.res, 200, { text: HELD_FOR_THE_END, data: { queued: true } });
    }
    const asked = asksFirst ? await ctx.ask(request) : undefined;
    if (asked === "deny") return ctx.json(ctx.res, 403, { error: NOT_ALLOWED });
    const answer = await withinMakersComputers(ctx, call, auth, await run(widens && asked === "allow" ? allowedByPerson(auth) : auth, call));
    if (!went(answer)) return ctx.json(ctx.res, answer.status, { error: `${action.title}: ${errorOf(answer)}` });
    if (action.method !== "GET") logDone(ctx, call, change, asked);
    return ctx.json(ctx.res, 200, { text: `${action.title}: done.${action.done ? ` ${action.done}` : ""}\n${answerText(answer)}`, data: answer.body });
  }

  async function changeSettings(ctx: TakoActionsContext, calls: readonly PreparedCall[], perCall: SettingChange[][], auth: RequestAuth) {
    const requestId = randomUUID(), leavesBehind = leftBehind(calls);
    const extraFor = (made: readonly PreparedCall[]) => ({ byBotId: ctx.bot.id, ...(leavesBehind ? { leavesBehind } : {}), ...(made.some(({ input }) => input.applyToAllThreads === true) ? { cannotUndo: true as const } : {}) });
    const wanted: SettingsChange = { rows: groupedByPlace(perCall.flat()), ...extraFor(calls) };
    if (wanted.rows.every(isAlreadySo)) return ctx.json(ctx.res, 200, { text: `Nothing to change:\n${settingsInWords(wanted, undefined).subtitle}` });
    const words = settingsInWords(wanted, conversationLanguage(ctx.threadId));
    const widens = changesWhatTheBotMayDo(wanted.rows);
    const firstToAsk = calls.find(({ action, input }) => action.asksFirst(input));
    const asked = widens || firstToAsk ? await ctx.ask({
      tool: TAKO_ACTION_CARD, kind: firstToAsk?.action.kind ?? "access-setting", subject: words.title, change: words.subtitle, requestId, settingsChange: wanted,
      ...(leavesBehind ? {} : { oncePerScript: JSON.stringify([[...new Set(wanted.rows.map(({ setting }) => setting))].sort(), widens, allowMoreComputers(wanted.rows)]) }),
      ...(leavesBehind || allowMoreComputers(wanted.rows) ? { evenWithFullAccess: true } : widens ? {} : { allowKey: SETTINGS_ALLOW_KEY }),
    }) : undefined;
    if (asked === "deny") return ctx.json(ctx.res, 403, { error: NOT_ALLOWED });
    const afterTheirAnswer = asked === "allow" ? await deps.settings.rowsOf(calls, auth) : perCall;
    const leftAlone = (index: number): RouteAnswer | undefined => {
      if ("unread" in afterTheirAnswer) return { status: afterTheirAnswer.unread.status, body: afterTheirAnswer.unread };
      const changed = Array.isArray(afterTheirAnswer) && afterTheirAnswer[index]!.some((row, at) => !same(row.from, perCall[index]![at]!.from));
      return changed ? { status: 409, body: { error: CHANGED_WHILE_ASKING } } : undefined;
    };
    const inThisChat: RequestAuth = auth.kind === "loopback" ? { ...auth, askedInThread: ctx.threadId } : auth, by = asked === "allow" ? allowedByPerson(inThisChat) : inThisChat;
    const outcomes = new Map<PreparedCall, SettingChange[]>(), made: PreparedCall[] = [], notes: string[] = [];
    let refused: { status: number; error: string } | undefined;
    const inOrder = finishingAfterTheirAnswerLast(calls.map((call, index) => ({ call, rows: perCall[index]!, refusal: leftAlone(index) })), ({ rows }) => rows[0]!);
    for (const { call, rows: own, refusal } of inOrder) {
      const answer = refusal ?? await run(by, call);
      if (went(answer)) made.push(call);
      if (went(answer) && call.action.done) notes.push(call.action.done);
      if (went(answer)) logDone(ctx, call, changeInWords(call), asked);
      else refused ??= { status: answer.status, error: `${call.title}: ${errorOf(answer)}` };
      outcomes.set(call, own.map((row) => (went(answer) ? row : { ...row, failure: errorOf(answer) })));
    }
    const change: SettingsChange = { rows: groupedByPlace(await deps.settings.rowsAsSavedNow(calls.flatMap((call) => outcomes.get(call)!), auth)), ...extraFor(made), applied: true };
    if (asked !== undefined || change.rows.some((row) => !row.failure)) deps.showChangedSettings(ctx.bot, ctx.threadId, requestId, change);
    if (refused && change.rows.every((row) => row.failure)) return ctx.json(ctx.res, refused.status, { error: refused.error });
    if (change.rows.some((row) => row.setting === "bot.computer" && row.owner?.id === ctx.bot.id && row.from === "off" && row.to !== "off" && !row.failure)) {
      notes.push(deps.continueWithComputers(ctx) ? "You may use computers now. End this turn now: Tako goes on with the request in a new turn that has the computer tools." : "You have the computer tools from your next turn on.");
    }
    const { title, subtitle } = settingsInWords(change, undefined);
    return ctx.json(ctx.res, 200, { text: [`${title}:\n${subtitle}`, ...notes, "The person sees this on a card in the chat, so don't list it again."].join("\n") });
  }

  return {
    async internal(ctx: TakoActionsContext): Promise<typeof PASS | void> {
      if (ctx.path !== TAKO_ACTION_PATH) return PASS;
      if (ctx.method !== "POST") return ctx.json(ctx.res, 405, { error: "method not allowed" });
      const parsed = bodySchema.safeParse(await ctx.readBody());
      if (!parsed.success) return ctx.json(ctx.res, 400, { error: "tako_action takes search (words), or action (an id from search) with input and optionally device, or changes (a list of those) for several settings at once." });
      const body = parsed.data;
      const reader = readerOf(ctx);
      if ("search" in body) {
        const found = [...searchActions(body.search, reader.language).map(({ action, choices }) => describeAction(action, reader, choices)), ...findPlaces(body.search, reader)];
        return ctx.json(ctx.res, 200, { text: found.length ? found.join("\n") : `Nothing matches "${body.search}". Try other words, or search "places" for every place in the app.` });
      }
      const acting = deps.actingAs(ctx.threadId, ctx.generation);
      if ("refused" in acting) return ctx.json(ctx.res, 403, { error: acting.refused });
      const calls: PreparedCall[] = [];
      for (const call of "changes" in body ? body.changes : [body]) {
        const prepared = await prepare(ctx, call, acting.auth, (writesInstructions) => deps.refusal(ctx.bot.id, ctx.threadId, writesInstructions, acting.person));
        if ("error" in prepared) return ctx.json(ctx.res, prepared.status, { error: prepared.error });
        calls.push(prepared);
      }
      const rows = await deps.settings.rowsOf(calls, acting.auth);
      if (Array.isArray(rows)) return changeSettings(ctx, calls, rows, acting.auth);
      if ("unread" in rows) return ctx.json(ctx.res, rows.unread.status, { error: `${calls[0]!.title}: ${rows.unread.error} Nothing was changed.` });
      if (calls.length > 1) return ctx.json(ctx.res, 400, { error: `${rows.notASetting.action.id} is not a setting, so it can't share a card: call it on its own. Nothing was changed.` });
      return runOne(ctx, calls[0]!, acting.auth);
    },

    async runHeld(auth: RequestAuth, by: Pick<TakoActionsContext, "bot" | "threadId">, held: HeldAction): Promise<{ state: "done" } | { state: "failed"; error: string }> {
      const call = await prepare({ ...by, withStoredAvatar: async (_auth, input) => input }, { action: held.action, input: held.input, device: held.device }, auth, () => null);
      if ("error" in call) return { state: "failed", error: call.error };
      if (staysBehindText(call.staysBehind) !== held.staysBehind) return { state: "failed", error: CHANGED_WHILE_ASKING };
      const answer = await run(auth, call);
      if (!went(answer)) return { state: "failed", error: errorOf(answer) };
      logDone(by, call, held.text, "allow");
      return { state: "done" };
    },
  };
}
