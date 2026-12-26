import { appSlug, changesApp, onlyGets, sendsWithApp, type AppCall } from "../../../packages/shared/app-calls.ts";
import { appMailOf } from "../../../packages/shared/app-mail.ts";
import type { AppActionListing, AppListing, ConnectedAccount } from "../../../packages/shared/connected-apps.ts";
import { ERROR_DUMP_REFUSAL, sendsErrorDump } from "../../../packages/shared/failed-turn.ts";
import type { ConnectorCall, SendResult } from "../../../packages/shared/outbound.ts";
import { AppConnectError } from "../app-accounts/connect-error.ts";
import type { AppAccounts } from "../app-accounts/contract.ts";
import { AppAccountError } from "../app-accounts/errors.ts";
import type { AppAccess, AppActions, AppEventResult, AppEventRun, AppFile, AppRunResult } from "../app-actions/contract.ts";
import type { AccountChoices } from "../connector-account-choice.ts";
import type { DecisionRow } from "../decision-log.ts";
import { appMailDetails } from "../email/app-mail.ts";
import type { Attachment } from "../email/attachments.ts";
import { draftDetour, reserveGmailDraft } from "../gmail-draft-policy.ts";
import { HomeOffline } from "../home/vault.ts";
import { DRY_RUN_REFUSAL } from "../host/routine-guard.ts";
import { QUEUED, type OutboundHold, type OutboundHoldBot } from "../outbound-hold.ts";
import { READ_AND_DRAFT_REFUSAL } from "../read-and-draft.ts";
import { redactSecretsInText } from "../redact.ts";
import { needsNoAccount, pickAccount } from "./account.ts";
import type { AskForChange } from "./change-card.ts";
import { isRecord } from "../../../packages/shared/json.ts";
import type { ScriptRun } from "../script-run.ts";
import { appCallRefusal, appEventRefusal, type AppBot, type AppRefusal } from "./rules.ts";

export type DoorBot = AppBot & OutboundHoldBot;

export interface DoorTurn {
  botId: string;
  threadId: string;
  active(): boolean;
  drafts: Set<string>;
  script?: Pick<ScriptRun, "askOnce" | "heldForTheEnd">;
}

export interface AppRequest {
  app: string;
  action: string;
  account?: string;
  input?: Record<string, unknown>;
}

export interface AppDoorDeps {
  actions: AppActions;
  accounts: AppAccounts;
  bot(id: string, threadId?: string): DoorBot | null | undefined;
  choices(): AccountChoices;
  fullAccess(botId: string, threadId: string): boolean;
  testRun(threadId: string): boolean;
  unattended: { refusesAppCall(bot: DoorBot, threadId: string, call: AppCall): boolean; claimDraft(threadId: string, call: AppCall): boolean; confines(threadId: string): boolean };
  hold: Pick<OutboundHold, "hold" | "reserve" | "showSendResult">;
  askForChange: AskForChange;
  decide(row: Omit<DecisionRow, "at">): void;
  files: {
    read(botId: string, threadId: string, paths: string[]): { files: AppFile[]; attachments: Attachment[] } | string;
  };
}

export type DoorAnswer =
  | { ok: true; call: AppCall; output: unknown; files: AppFile[] }
  | { ok: false; text: string; waits?: true; app?: AppListing; reconnect?: { account?: ConnectedAccount } };

export interface AppRead {
  botId: string;
  app: string;
  account: string;
  action: string;
  input?: unknown;
  get?: string;
  signal?: AbortSignal;
}

export interface EventAsk {
  app: string;
  name: string;
  account?: string;
  input?: Record<string, unknown>;
}

export type EventRead = Extract<AppEventResult, { ok: true }> & { account: string };

export type AppMailOutcome =
  | { outcome: "sent"; messageId?: string; refused?: string[] }
  | { outcome: "failed"; reason: string }
  | { outcome: "unknown"; reason: string }
  | { outcome: "changed"; what: string };

class Refused extends Error {}
class Changed extends Error {}

export class AppReadError extends Error {
  readonly why: "refused" | "home-offline" | "signed-out" | "failed";
  readonly status?: number;
  constructor(why: AppReadError["why"], message: string, status?: number) {
    super(message);
    this.why = why;
    this.status = status;
    this.name = "AppReadError";
  }
}

export function filePaths(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(filePaths);
  if (!isRecord(value)) return [];
  return typeof value.$file === "string" ? [value.$file] : Object.values(value).flatMap(filePaths);
}

export function accountsAway(error: unknown): string | null {
  if (error instanceof HomeOffline) return "Not done: the person's home device is offline, and connected apps work again once it's back.";
  return error instanceof AppConnectError ? `Not done: ${error.message}` : null;
}

function unsent(call: AppCall, { why, status }: Extract<AppRunResult, { ok: false }>): "failed" | "unknown" {
  if (why === "not-started" || (why === "wrong-input" && status === undefined)) return "failed";
  const mail = appMailOf(call);
  const turnedDown = status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 409;
  return turnedDown && (!mail || mail.certain) ? "failed" : "unknown";
}

export function createAppDoor(deps: AppDoorDeps) {
  const { actions, accounts } = deps;
  const listingOf = (id: string): AppListing | undefined => actions.apps().find((app) => app.id === id);
  const actionOf = (app: string, name: string): AppActionListing | undefined => actions.actions(app).find((action) => action.name === name);

  function callOf(app: AppListing, action: AppActionListing, input: Record<string, unknown>, account?: ConnectedAccount): AppCall {
    return {
      slug: appSlug(app.id, action.name), arguments: input,
      app: {
        id: app.id, action: action.name, label: action.label, effect: action.effect, ...(action.raw ? { raw: true as const } : {}),
        account: account?.id ?? "", connectedAt: account?.connectedAt ?? 0, ...(account?.identity ? { from: account.identity } : {}), version: actions.version(app.id) ?? "",
      },
    };
  }

  const accessOf = (app: string, account: string, options?: { refused: AppAccess }): ReturnType<AppAccounts["access"]> =>
    account ? accounts.access(app, account, options) : Promise.resolve({ access: {}, connectedAt: 0 });

  const limitOn = (bot: DoorBot, call: AppCall, app: AppListing): AppRefusal | null => appCallRefusal(bot, call, { ...app, actions: actions.actions(app.id) });

  function standing(botId: string, threadId: string | undefined, call: AppCall): { bot: DoorBot; app: AppListing } | AppRefusal {
    const bot = deps.bot(botId, threadId);
    if (!bot) return { rule: "no-bot", text: "This bot no longer exists." };
    const app = listingOf(call.app.id);
    const action = actionOf(call.app.id, call.app.action);
    if (!app || !action) return { rule: "unknown-action", text: "Tako has no such action any more." };
    if (action.effect !== call.app.effect || action.raw !== call.app.raw) return { rule: "changed-action", text: `"${action.label}" works differently since this was asked. Ask again.` };
    return limitOn(bot, call, app) ?? { bot, app };
  }

  async function start({ botId, threadId }: { botId: string; threadId?: string }, call: AppCall, files: AppFile[], recheck?: () => void, { get, signal }: Pick<AppRead, "get" | "signal"> = {}): Promise<AppRunResult & { reconnect?: true }> {
    const { id: app, action, account, connectedAt, version } = call.app;
    const work = get === undefined ? { action, input: (call.arguments ?? {}) as Record<string, unknown> } : getting(app, get);
    const attempt = async (refused?: AppAccess) => {
      const { access, connectedAt: since } = await accessOf(app, account, refused && { refused });
      if (since !== connectedAt) throw new Changed("another sign-in took this account's place");
      let stopped: Error | undefined, begun = false;
      const beforeStart = () => {
        try {
          const now = standing(botId, threadId, call);
          if ("rule" in now) throw new Refused(now.text);
          if (actions.version(app) !== version) throw new Changed(`${now.app.label} was updated since this was asked`);
          recheck?.();
          begun = true;
        } catch (error) {
          stopped = error instanceof Changed ? error : new Refused((error as Error).message);
          throw stopped;
        }
      };
      const result = await actions.run({ app, ...work, access, files, signal, beforeStart })
        .catch((error: unknown): AppRunResult => ({ ok: false, why: begun ? "unknown" : "not-started", message: (error as Error).message }));
      if (stopped) throw stopped;
      return { access, result };
    };
    const turnedDown = ({ result }: { result: AppRunResult }) => !result.ok && result.why === "signed-out";
    let last = await attempt();
    if (!account) return last.result;
    if (turnedDown(last) && !changesApp(call)) last = await attempt(last.access);
    if (!turnedDown(last)) return last.result;
    try {
      await accounts.access(app, account, { refused: last.access });
      return last.result;
    } catch (error) {
      return { ...last.result, ...(error instanceof AppAccountError ? { reconnect: true as const } : {}) };
    }
  }

  async function accountFor(bot: DoorBot, app: AppListing, wanted?: string): Promise<{ account?: ConnectedAccount } | Extract<DoorAnswer, { ok: false }>> {
    if (needsNoAccount(app)) return {};
    const picked = pickAccount({ app, wanted, botId: bot.id, accounts: await accounts.list(), choices: deps.choices() });
    if (!picked.ok) return { ok: false, text: picked.text, app };
    if (picked.account.needsReconnect) return signedOut(app, picked.account);
    return { account: picked.account };
  }

  const signedOut = (app: AppListing, account?: ConnectedAccount): Extract<DoorAnswer, { ok: false }> =>
    ({ ok: false, app, reconnect: account ? { account } : {}, text: `${app.id} is signed out (its sign-in expired or was revoked), so this did not run.` });

  async function approval(turn: DoorTurn, bot: DoorBot, app: AppListing, call: AppCall, attachments: Attachment[]): Promise<{ held?: { approved: boolean; full: boolean; card?: string }; text?: string; waits?: true }> {
    const full = deps.fullAccess(turn.botId, turn.threadId);
    if (sendsWithApp(call)) {
      const answer = await deps.hold.hold({ bot, threadId: turn.threadId, tool: call.slug, calls: [call], opaque: call.app.raw === true, fullAccess: full, active: turn.active, attachments, ...(turn.script ? { holdForScriptEnd: (held) => { turn.script!.heldForTheEnd.push(held); } } : {}), emailDetails: () => appMailDetails({ runRead }, turn.botId, call, attachments) });
      if (!answer.ok) return { text: answer.text, ...(answer.waits ? { waits: answer.waits } : {}) };
      const held = { approved: answer.approved, full, ...(answer.approvedCardId ? { card: answer.approvedCardId } : {}) };
      return { held };
    }
    const answeredByFence = deps.unattended.confines(turn.threadId);
    if (answeredByFence || !changesApp(call) || (full && (!call.app.raw || onlyGets(call)))) return {};
    if (turn.script && call.app.effect === "delete") {
      turn.script.heldForTheEnd.push({ kind: "change", title: `${call.app.label} in ${app.label}`, text: redactSecretsInText(JSON.stringify(call.arguments ?? {}, null, 1)), call, files: attachments });
      return { text: QUEUED, waits: true };
    }
    const repeats = !call.app.raw;
    const askOnCard = () => deps.askForChange({ bot, threadId: turn.threadId, call, app, active: turn.active, ...(turn.script && repeats ? { forScript: true as const } : {}) });
    const refused = await (turn.script ? turn.script.askOnce(repeats ? `${call.slug} ${call.app.account}` : undefined, askOnCard, (answer) => answer !== null) : askOnCard());
    return refused ? { text: refused } : {};
  }

  async function run(turn: DoorTurn, request: AppRequest): Promise<DoorAnswer> {
    const bot = deps.bot(turn.botId, turn.threadId);
    if (!bot) return { ok: false, text: "This bot no longer exists." };
    const app = listingOf(request.app), action = actionOf(request.app, request.action);
    const slug = appSlug(request.app, request.action);
    const log = (decision: "auto-approved" | "auto-denied", rule: string) =>
      deps.decide({ threadId: turn.threadId, botId: bot.id, botName: bot.name, tool: slug, decision, source: "connector-scope", rule });
    const refuse = (rule: string, text: string): DoorAnswer => { log("auto-denied", rule); return { ok: false, text }; };
    if (!app) return refuse("unknown-app", `Tako has no app "${request.app}". Look for it with find_app_actions.`);
    if (!action) return refuse("unknown-action", `${app.label} has no action "${request.action}". Look for it with find_app_actions; names are exact.`);
    const input = request.input ?? {};
    const asked = callOf(app, action, input);
    const refused = limitOn(bot, asked, app);
    if (refused) return refuse(refused.rule, refused.text);
    const detour = draftDetour(asked);
    if (detour) return { ok: false, text: detour };
    if (deps.unattended.refusesAppCall(bot, turn.threadId, asked)) return { ok: false, text: READ_AND_DRAFT_REFUSAL };
    if (changesApp(asked) && deps.testRun(turn.threadId)) return refuse("test-run", DRY_RUN_REFUSAL);
    if (sendsWithApp(asked) && sendsErrorDump([asked])) return refuse("error-dump", ERROR_DUMP_REFUSAL);
    let account: ConnectedAccount | undefined, card: string | undefined;
    const showOnCard = (result: SendResult) => deps.hold.showSendResult(turn.threadId, card, result);
    try {
      const found = await accountFor(bot, app, request.account);
      if ("ok" in found) return found;
      ({ account } = found);
      const call = callOf(app, action, input, account);
      const read = deps.files.read(bot.id, turn.threadId, filePaths(input));
      if (typeof read === "string") return { ok: false, text: read };
      log("auto-approved", bot.connectorTools ? `connectorTools.${app.id}` : bot.connectorScopes ? `scope:${app.id}` : "apps");
      const { held, text, waits } = await approval(turn, bot, app, call, read.attachments);
      if (text) return { ok: false, text, ...(waits ? { waits } : {}) };
      card = held?.card;
      const result = await start(turn, call, read.files, () => {
        if (!turn.active()) throw new Error("the turn that asked for this has ended.");
        const repeated = reserveGmailDraft(call, turn.drafts);
        if (repeated) throw new Error(repeated);
        if (!deps.unattended.claimDraft(turn.threadId, call)) throw new Error(READ_AND_DRAFT_REFUSAL);
        if (held) {
          deps.hold.reserve({ bot: deps.bot(turn.botId, turn.threadId)!, threadId: turn.threadId, tool: slug, calls: [call], opaque: action.raw === true, approved: held.approved,
            fullAccess: held.full && deps.fullAccess(turn.botId, turn.threadId) });
        }
      });
      showOnCard({ state: result.ok ? "sent" : unsent(call, result) });
      if (result.ok) return { ok: true, call, output: result.output, files: result.files };
      return result.reconnect ? signedOut(app, account) : failed(app, call, result);
    } catch (error) {
      showOnCard({ state: "failed" });
      if (error instanceof AppAccountError) return signedOut(app, account);
      if (error instanceof Changed) return { ok: false, text: `Not done: ${error.message}. Make the call again.` };
      if (error instanceof Refused) return { ok: false, text: `Not done: ${error.message}` };
      const away = accountsAway(error);
      if (away) return { ok: false, text: away };
      throw error;
    }
  }

  function failed(app: AppListing, call: AppCall, { why, message, status }: Extract<AppRunResult, { ok: false }>): DoorAnswer {
    const said = `${app.label} said: ${message}${status ? ` (HTTP ${status})` : ""}`;
    if (!call.app.account && (why === "signed-out" || why === "not-allowed")) return { ok: false, text: `${said}\nTako uses ${app.label} without a sign-in, so the same call fails again.` };
    if (why === "signed-out") {
      return { ok: false, text: `${said}\nThe sign-in was renewed. ${changesApp(call) ? "Check whether the change happened before making the call again." : "Make the call again."}` };
    }
    const next: Record<Exclude<typeof why, "signed-out">, string> = {
      "not-allowed": "The connected account isn't allowed to do this, so the same call fails again.",
      "wrong-input": `${status === undefined ? "Nothing was done. " : changesApp(call) ? "Part of it may have happened, so check in the app first. " : ""}read_app_action shows the input "${call.app.action}" takes.`,
      "too-many-requests": "The app is limiting requests. Wait a little before one more try.",
      "not-started": "Nothing was done.",
      unknown: changesApp(call) ? "It may or may not have happened. Check in the app before trying again." : "",
    };
    return { ok: false, text: `${said}\n${next[why]}`.trim() };
  }

  async function runApproved({ botId, threadId, call, files }: { botId: string; threadId: string; call: ConnectorCall; files: { name: string; bytes: Uint8Array }[] }): Promise<AppMailOutcome> {
    const target = call.app;
    if (!target) return { outcome: "failed", reason: "This isn't a call to a connected app." };
    const appCall: AppCall = { ...call, app: target };
    let started = false;
    try {
      const refs = filePaths(call.arguments);
      if (refs.length !== files.length) return { outcome: "failed", reason: "The files aren't the ones this was written with." };
      const result = await start({ botId, threadId }, appCall, files.map((file, index) => ({ ref: refs[index]!, ...file })), () => { started = true; });
      if (result.ok) {
        const sent = isRecord(result.output) && isRecord(result.output.data) ? result.output.data : result.output;
        const id = isRecord(sent) ? sent.id ?? sent.messageId : undefined;
        return { outcome: "sent", ...(typeof id === "string" ? { messageId: id } : {}) };
      }
      return { outcome: unsent(appCall, result), reason: result.message };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      if (error instanceof Changed) return { outcome: "changed", what: reason };
      return { outcome: started ? "unknown" : "failed", reason };
    } finally {
      deps.decide({ threadId, botId, tool: call.slug, decision: started ? "auto-approved" : "auto-denied", source: "outbound", rule: "approved-on-card" });
    }
  }

  function getting(app: string, path: string): { action: string; input: Record<string, unknown> } {
    const raw = actions.actions(app).find((action) => action.raw);
    if (!raw) throw new Refused("This app can't be read by path.");
    return { action: raw.name, input: { method: "GET", path } };
  }

  async function withAccountNow({ app: target, arguments: input }: ConnectorCall): Promise<AppCall | null> {
    const app = target && listingOf(target.id), action = target && actionOf(target.id, target.action);
    const account = (await accounts.list()).find((one) => one.id === target?.account && one.app === app?.id);
    return app && action && account ? callOf(app, action, isRecord(input) ? input : {}, account) : null;
  }

  async function runRead({ botId, app: appId, account: accountId, action: name, input, get, signal }: AppRead): Promise<unknown> {
    const app = listingOf(appId), action = actionOf(appId, name);
    if (!app || !action || action.effect !== "read" || action.raw) throw new AppReadError("refused", "Only an app's own reading actions run here.");
    try {
      const account = (await accounts.list()).find((one) => one.id === accountId && one.app === appId);
      if (!account || account.needsReconnect) throw new AppAccountError(account ? "needs-reconnect" : "gone");
      const result = await start({ botId }, callOf(app, action, isRecord(input) ? input : {}, account), [], undefined, { get, signal });
      if (result.ok) return result.output;
      throw new AppReadError(result.why === "signed-out" ? "signed-out" : "failed", result.message, result.status);
    } catch (error) {
      throw eventFailure(error);
    }
  }

  async function readChosen(botId: string, { app: appId, action, input }: Omit<AppRequest, "account">, signal: AbortSignal): Promise<unknown> {
    const bot = deps.bot(botId), app = listingOf(appId);
    if (!bot || !app) throw new AppReadError("refused", bot ? `Tako has no app "${appId}".` : "This bot no longer exists.");
    const found = await accountFor(bot, app);
    if ("ok" in found) throw new AppReadError(found.reconnect ? "signed-out" : "refused", found.text);
    if (!found.account) throw new AppReadError("refused", `${app.label} has no account, so no script reads it.`);
    return runRead({ botId, app: appId, account: found.account.id, action, input, signal });
  }

  async function eventAccount(botId: string, { app: appId, account: wanted }: EventAsk, signsUp: boolean): Promise<{ app: AppListing; account: string }> {
    const bot = deps.bot(botId), app = listingOf(appId);
    if (!bot || !app) throw new AppReadError("refused", bot ? `Tako has no app "${appId}".` : "This bot no longer exists.");
    const refused = appEventRefusal(bot, app, signsUp);
    if (refused) throw new AppReadError("refused", refused.text);
    const found = await accountFor(bot, app, wanted);
    if ("ok" in found) throw new AppReadError(found.reconnect ? "signed-out" : "refused", found.text);
    return { app, account: found.account?.id ?? "" };
  }

  function eventFailure(error: unknown): AppReadError {
    if (error instanceof AppReadError) return error;
    const why = error instanceof AppAccountError ? "signed-out" : error instanceof HomeOffline ? "home-offline" : error instanceof Refused || error instanceof Changed ? "refused" : "failed";
    return new AppReadError(why, error instanceof Error ? error.message : String(error));
  }

  async function runEvent(botId: string, ask: EventAsk, step: Pick<AppEventRun, "step" | "memory" | "address" | "sent">, signal?: AbortSignal): Promise<EventRead> {
    try {
      const signsUp = step.address !== undefined && step.step === "start";
      const { app, account } = await eventAccount(botId, ask, signsUp);
      const attempt = async (refused?: AppAccess) => {
        const { access } = await accessOf(app.id, account, refused && { refused });
        return { access, result: await actions.runEvent({ app: app.id, event: ask.name, input: ask.input ?? {}, access, ...step, signal }) };
      };
      let { access, result } = await attempt();
      if (account && !result.ok && result.why === "signed-out") ({ access, result } = await attempt(access));
      if (result.ok) return { ...result, account };
      throw new AppReadError(result.why === "signed-out" ? "signed-out" : "failed", result.message, result.status);
    } catch (error) {
      throw eventFailure(error);
    }
  }

  async function eventChoices(botId: string, ask: EventAsk, field: string, search?: string): Promise<{ label: string; value: unknown }[]> {
    try {
      const { app, account } = await eventAccount(botId, ask, false);
      const { access } = await accessOf(app.id, account);
      return await actions.choices({ app: app.id, action: ask.name, of: "event", access, input: ask.input ?? {}, field, ...(search ? { search } : {}) });
    } catch (error) {
      throw eventFailure(error);
    }
  }

  async function choices(turn: DoorTurn, request: AppRequest, field: string, search?: string): Promise<{ label: string; value: unknown }[] | string> {
    const bot = deps.bot(turn.botId, turn.threadId), app = listingOf(request.app), action = actionOf(request.app, request.action);
    if (!bot || !app || !action || action.raw || !open(bot, app)(action) || deps.unattended.confines(turn.threadId)) return "This bot may not look that up.";
    try {
      const found = await accountFor(bot, app, request.account);
      if ("ok" in found) return found.text;
      const { access } = await accessOf(app.id, found.account?.id ?? "");
      return await actions.choices({ app: app.id, action: action.name, access, input: request.input ?? {}, field, ...(search ? { search } : {}),
        beforeStart: () => { if (!turn.active()) throw new Refused("the turn that asked for this has ended."); } });
    } catch (error) {
      return accountsAway(error) ?? `${app.label} did not answer: ${(error as Error).message}`;
    }
  }

  function open(bot: DoorBot, app: AppListing): (action: AppActionListing) => boolean {
    return (action) => limitOn(bot, callOf(app, action, action.raw ? { method: "GET", path: "/" } : {}), app) === null;
  }

  function mayRead(botId: string, appId: string, actionName: string): boolean {
    const bot = deps.bot(botId), app = listingOf(appId), action = actionOf(appId, actionName);
    return Boolean(bot && app && action?.effect === "read" && open(bot, app)(action));
  }

  return { run, runApproved, runRead, readChosen, runEvent, eventChoices, mayRead, withAccountNow, choices, open, listingOf, actionOf };
}

export type AppDoor = ReturnType<typeof createAppDoor>;
