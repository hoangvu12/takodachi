import { offeredApps, REPLACED_BY_EMAIL, type AppEventWay, type AppListing, type ConnectedAccount } from "../../../packages/shared/connected-apps.ts";
import { isRecord } from "../../../packages/shared/json.ts";
import type { AppAccounts } from "../app-accounts/contract.ts";
import type { AppActions, AppFile } from "../app-actions/contract.ts";
import type { DecisionRow } from "../decision-log.ts";
import { READ_AND_DRAFT_REFUSAL } from "../read-and-draft.ts";
import { recordsText } from "../records-block.ts";
import { needsNoAccount, USE_EMAIL } from "./account.ts";
import type { ConnectCards, ConnectRequest } from "./connect-cards.ts";
import { filePaths, type AppDoor, type AppRequest, type DoorBot, type DoorTurn } from "./door.ts";
import { ACCOUNT, plainToolEntries, plainToolRequest, type PlainNames } from "./plain-tools.ts";
import { appRefusal } from "./rules.ts";

export interface AppToolsDeps {
  door: AppDoor;
  actions: Pick<AppActions, "apps" | "actions" | "events" | "find" | "findEvents" | "describe" | "describeEvent">;
  accounts: Pick<AppAccounts, "list">;
  cards: Pick<ConnectCards, "show">;
  bot(id: string, threadId?: string): DoorBot | null | undefined;
  unattended: { confines(threadId: string): boolean; refusesConnecting(bot: DoorBot, threadId: string): boolean };
  decide(row: Omit<DecisionRow, "at">): void;
  keep(botId: string, threadId: string, files: AppFile[]): string[];
}

export type AppToolResult = { content: { type: "text"; text: string }[]; isError?: true; structuredContent?: { data: unknown } };

type Args = Record<string, unknown>;
const word = (value: unknown): string => typeof value === "string" ? value.trim() : "";
const oneLine = (text: string): string => text.replace(/\s+/g, " ");
function inWholeWords(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  return `${/\s/.test(text.charAt(max)) ? cut : cut.replace(/\s+\S*$/, "")}…`;
}
const said = (text: string): AppToolResult => ({ content: [{ type: "text", text }] });
const refused = (text: string): AppToolResult => ({ content: [{ type: "text", text }], isError: true });

const TOLD: Record<AppEventWay, string> = {
  check: "Tako asks the app every minute",
  push: "the app only calls an address: needs a script beside it",
  "by-hand": "only at an address set in the app: use when=webhook",
  owner: "not possible here",
};

const FOUND_MAX = 20, NAME_MAX = 64, REASON_MAX = 120, CARDS_MAX = 12, ACCOUNTS_WAIT_MS = 3_000;
const APP = { type: "string", description: "The app's id, as find_app_actions gives it." };
const ACTION = { type: "string", description: "The action's exact name." };
const INPUT = { type: "object", description: "The action's own fields.", additionalProperties: true };
const entry = (name: string, description: string, properties: Args, required: string[], readOnlyHint: boolean) =>
  ({ name, description, inputSchema: { type: "object", properties, required, additionalProperties: false }, annotations: { readOnlyHint } });

export const APP_TOOLS = [
  entry("find_app_actions", "Find what you can do in the person's apps (mail, calendars, chat, documents, CRMs and hundreds more), connected or not. Answers with each action's app, name, what it does and whether it reads, writes or deletes.",
    { query: { type: "string", description: "What you want to do, with the app's name if you know it." }, app: APP, events: { type: "boolean", description: "True finds what can start an automation (trigger when=app_event) instead: a new email, a pull request, a payment." } }, ["query"], true),
  entry("read_app_action", "Read the input an action takes, before you run it, or an event's settings. With field, list what that field can be set to in the person's account.",
    { app: APP, action: ACTION, event: { type: "string", description: "Instead of action: an event's exact name." }, field: { type: "string" }, search: { type: "string", description: "Narrows the field's choices." }, account: ACCOUNT, input: { ...INPUT, description: "Fields already set, when the choices depend on them." } }, ["app"], true),
  entry("run_app_action", 'Run one action. For a file field give {"$file": "<path of one of your files>"}. Tako asks the person first where that is needed, so just make the call.',
    { app: APP, action: ACTION, account: ACCOUNT, input: INPUT }, ["app", "action", "input"], false),
  entry("connect_apps", "Show the person a card to connect apps you need. Your work goes on by itself once they did. To add another account of a connected app, give it a name. Give each a reason: one short line the card shows under the app, in the person's language, such as \"So I can watch for the invoice.\"",
    { apps: { type: "array", minItems: 1, maxItems: CARDS_MAX, items: { type: "object", properties: { app: APP, name: { type: "string", maxLength: NAME_MAX }, reason: { type: "string" } }, required: ["app"], additionalProperties: false } } }, ["apps"], false),
];

const BAD_INPUT = "Nothing ran: input is not a valid JSON object. Give it again as an object with the action's fields.";

export function createAppTools(deps: AppToolsDeps) {
  const { door, actions } = deps;
  let known: ConnectedAccount[] = [];
  const connected = async (): Promise<ConnectedAccount[]> => {
    const reading = deps.accounts.list().then((list) => { known = list; }, () => {});
    await Promise.race([reading, new Promise<void>((resolve) => { setTimeout(resolve, ACCOUNTS_WAIT_MS).unref?.(); })]);
    return known;
  };

  async function plain(bot: DoorBot, names: PlainNames) {
    const apps = new Set((await connected()).map((account) => account.app));
    return plainToolEntries(names, (id, name) => {
      const app = apps.has(id) ? door.listingOf(id) : undefined, action = app && door.actionOf(id, name);
      return Boolean(app && action && door.open(bot, app)(action));
    });
  }

  const list = async (bot: DoorBot, names: PlainNames) => [...APP_TOOLS, ...await plain(bot, names)];

  async function find(bot: DoorBot, args: Args): Promise<AppToolResult> {
    const query = word(args.query), only = word(args.app);
    const app = only ? door.listingOf(only) : undefined;
    if (only && !app) return refused(`Tako has no app "${only}".`);
    const closed = app && appRefusal(bot, app);
    if (closed) return refused(closed.text);
    const accounts = await connected(), offered = offeredApps(actions.apps(), accounts);
    if (app && !offered.some((one) => one.id === app.id)) return refused(USE_EMAIL);
    const open = new Map(offered.filter((one) => !appRefusal(bot, one)).map((one) => [one.id, door.open(bot, one)]));
    const have = new Set([...accounts.map((account) => account.app), ...offered.filter(needsNoAccount).map((one) => one.id)]);
    if (args.events === true) return findEvents(query, app ? [app.id] : [...open.keys()], have);
    const found = actions.find(query, app ? [app.id] : [...open.keys()]).filter((one) => open.get(one.app)?.(one.action))
      .toSorted((a, b) => Number(have.has(b.app)) - Number(have.has(a.app))).slice(0, FOUND_MAX)
      .map(({ app: id, action }) => ({ app: id, action: action.name, about: action.about || action.label, effect: action.raw ? "depends on the call" : action.effect, connected: have.has(id) }));
    return said(found.length ? JSON.stringify(found) : `Nothing found for "${query}". Try other words, or do it on the app's website.`);
  }

  function findEvents(query: string, apps: string[], have: ReadonlySet<string>): AppToolResult {
    const found = actions.findEvents(query, apps).toSorted((a, b) => Number(have.has(b.app)) - Number(have.has(a.app))).slice(0, FOUND_MAX)
      .map(({ app, event }) => ({ app, event: event.name, about: event.about || event.label, told: TOLD[event.way], connected: have.has(app) }));
    return said(found.length ? JSON.stringify(found) : `No event found for "${query}". Try other words, or use a schedule with a check.`);
  }

  async function readEvent(turn: DoorTurn, bot: DoorBot, args: Args): Promise<AppToolResult> {
    const id = word(args.app), name = word(args.event), field = word(args.field);
    const app = door.listingOf(id), event = app && actions.events(id).find((one) => one.name === name);
    if (!event) return refused(`Tako has no event "${name}" in "${id}". Look for it with find_app_actions and events true; names are exact.`);
    const closed = appRefusal(bot, app);
    if (closed) return refused(closed.text);
    try {
      if (!field) return said(JSON.stringify({ app: id, event: name, about: event.about || event.label, told: TOLD[event.way], input: await actions.describeEvent(id, name) }));
      if (deps.unattended.confines(turn.threadId)) return refused("This bot may not look that up.");
      const request = requestOf(args);
      if (!request) return refused(BAD_INPUT);
      const { account, input } = request;
      return said(recordsText(app.label, JSON.stringify(await door.eventChoices(bot.id, { app: id, name, account, input }, field, word(args.search) || undefined))));
    } catch (error) {
      return refused(`${app.label}'s events couldn't be read: ${(error as Error).message}`);
    }
  }

  async function read(turn: DoorTurn, bot: DoorBot, args: Args): Promise<AppToolResult> {
    if (word(args.event)) return readEvent(turn, bot, args);
    const id = word(args.app), name = word(args.action), field = word(args.field);
    const app = door.listingOf(id), action = door.actionOf(id, name);
    if (!app || !action) return refused(`Tako has no action "${name}" in "${id}". Look for it with find_app_actions; names are exact.`);
    if (!door.open(bot, app)(action)) return refused(appRefusal(bot, app)?.text ?? `${bot.name} may not use "${action.label}" in ${app.label}. The person can allow it in the bot's Access settings.`);
    if (REPLACED_BY_EMAIL.has(id) && !(await connected()).some((account) => account.app === id)) return refused(USE_EMAIL);
    if (field) {
      const request = requestOf(args);
      if (!request) return refused(BAD_INPUT);
      const choices = await door.choices(turn, request, field, word(args.search) || undefined);
      return typeof choices === "string" ? refused(choices) : said(recordsText(app.label, JSON.stringify(choices)));
    }
    try {
      return said(JSON.stringify({ app: id, action: name, about: action.about || action.label, effect: action.raw ? "depends on the method" : action.effect, input: await actions.describe(id, name) }));
    } catch (error) {
      return refused(`${app.label}'s actions couldn't be read: ${(error as Error).message}`);
    }
  }

  function requestOf(args: Args): AppRequest | null {
    let input = args.input === undefined ? {} : args.input;
    if (typeof input === "string") try { input = JSON.parse(input); } catch { return null; }
    if (!isRecord(input)) return null;
    return { app: word(args.app), action: word(args.action), ...(word(args.account) ? { account: word(args.account) } : {}), input };
  }

  async function run(turn: DoorTurn, request: AppRequest): Promise<AppToolResult> {
    const answer = await door.run(turn, request);
    if (answer.ok) {
      const kept = new Map(deps.keep(turn.botId, turn.threadId, answer.files).map((path, index) => [answer.files[index]!.ref, path]));
      const files = filePaths(answer.output).flatMap((ref) => kept.get(ref) ?? []);
      const output = typeof answer.output === "string" ? answer.output : JSON.stringify(answer.output ?? null);
      const shown = [...kept].reduce((text, [ref, path]) => text.replaceAll(JSON.stringify(ref), JSON.stringify(path)), output);
      const records = recordsText(door.listingOf(request.app)?.label ?? request.app, shown);
      return { ...said(files.length ? `${records}\nFiles you can open: ${files.join(", ")}` : records), ...(turn.script ? { structuredContent: { data: typeof answer.output === "string" ? shown : JSON.parse(shown) } } : {}) };
    }
    if (answer.waits) return said(answer.text);
    if (!answer.reconnect || !answer.app) return refused(answer.text);
    const note = `Tako app note: ${answer.text}`;
    if (REPLACED_BY_EMAIL.has(answer.app.id)) return refused(`${note} ${USE_EMAIL}`);
    if (deps.unattended.confines(turn.threadId)) return refused(`${note} Say so in your answer; the person reconnects it.`);
    deps.cards.show(turn.threadId, [{ app: answer.app, account: answer.reconnect.account }]);
    return refused(`${note} The person now has a card to reconnect it. Finish what doesn't need it, then end your turn: the work goes on by itself once they reconnected.`);
  }

  async function connect(turn: DoorTurn, bot: DoorBot, args: Args): Promise<AppToolResult> {
    if (deps.unattended.refusesConnecting(bot, turn.threadId)) return refused(READ_AND_DRAFT_REFUSAL);
    const asked = (Array.isArray(args.apps) ? args.apps : []).map((item) => isRecord(item) ? { id: word(item.app), name: word(item.name), reason: inWholeWords(oneLine(word(item.reason)), REASON_MAX) } : { id: word(item), name: "", reason: "" });
    if (!asked.length || asked.length > CARDS_MAX) return refused(`Give apps: one to ${CARDS_MAX} of {"app": "<id>"}.`);
    let accounts: ConnectedAccount[] | undefined;
    const requests: ConnectRequest[] = [], already: AppListing[] = [], ready: AppListing[] = [];
    for (const { id, name, reason } of asked) {
      const app = door.listingOf(id);
      if (!app) return refused(`Tako has no app "${id}". Look for its id with find_app_actions.`);
      const closed = appRefusal(bot, app);
      if (closed) {
        deps.decide({ threadId: turn.threadId, botId: bot.id, botName: bot.name, tool: "connect_apps", summary: id, decision: "auto-denied", source: "connector-scope", rule: closed.rule });
        return refused(closed.text);
      }
      if (needsNoAccount(app)) { ready.push(app); continue; }
      if (name.length > NAME_MAX) return refused(`An account's name has at most ${NAME_MAX} characters.`);
      accounts ??= await deps.accounts.list();
      const own = accounts.filter((account) => account.app === id);
      if (!name && own.some((account) => !account.needsReconnect)) already.push(app);
      else if (REPLACED_BY_EMAIL.has(id)) return refused(USE_EMAIL);
      else if (name) requests.push({ app, name, ...(reason ? { reason } : {}) });
      else requests.push({ app, ...(own[0] ? { account: own[0] } : {}), ...(reason ? { reason } : {}) });
    }
    if (!turn.active()) return refused("The turn that asked for this has ended.");
    if (requests.length) deps.cards.show(turn.threadId, requests);
    return said([
      ready.length ? `Ready to use without connecting: ${ready.map((app) => app.label).join(", ")}.` : "",
      already.length ? `Already connected: ${already.map((app) => app.label).join(", ")}.` : "",
      requests.length ? `The person now has a card for ${requests.map(({ app, name }) => name ? `${app.label} (${name})` : app.label).join(", ")}. End your turn: the work goes on by itself once they connected.` : "",
    ].filter(Boolean).join(" "));
  }

  return {
    plain,
    list,
    async call(turn: DoorTurn, name: string, given: unknown): Promise<AppToolResult> {
      const bot = deps.bot(turn.botId, turn.threadId);
      if (!bot || bot.composio === false) return refused("Connected apps are off for this bot.");
      const args = isRecord(given) ? given : {};
      const plain = plainToolRequest(name, args);
      if (plain) return run(turn, plain);
      if (name === "find_app_actions") return find(bot, args);
      if (name === "read_app_action") return read(turn, bot, args);
      if (name === "run_app_action") {
        const request = requestOf(args);
        return request ? run(turn, request) : refused(BAD_INPUT);
      }
      if (name === "connect_apps") return connect(turn, bot, args);
      return refused(`There is no tool "${name}". Use ${APP_TOOLS.map((tool) => tool.name).join(", ")}.`);
    },
  };
}
