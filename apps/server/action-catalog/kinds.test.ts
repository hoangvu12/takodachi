import { describe, expect, it } from "vite-plus/test";

import { ACTION_KINDS } from "../../../packages/shared/action-kinds.ts";
import type { AppCall } from "../../../packages/shared/app-calls.ts";
import type { AppActionListing } from "../../../packages/shared/connected-apps.ts";
import { APP_TOOL_KINDS, appActionKind, BOT_TOOL_KINDS, BROWSER_TOOL_KINDS, CARD_KINDS, cardKind, COMPUTER_COMMAND_KINDS, EMAIL_TOOL_KINDS, EVENT_KINDS, MESSAGE_KINDS, toolKind } from "../../../packages/shared/kinds-of.ts";
import { SCREEN_TOUCHING_TOOLS } from "../../../packages/shared/tool-surface.ts";
import type { OptionCardData } from "../../../packages/shared/wire.ts";
import { builtInCatalog } from "../app-actions/catalog.ts";
import { APP_TOOLS } from "../app-door/tools.ts";
import { withTakoTools } from "../browser/offered-tools.ts";
import { DESKTOP_COMMANDS } from "../computers/device-control/desktop-tools.ts";
import { availableTools } from "../drivers/agents-catalog.ts";
import { ACTION_CATALOG } from "./index.ts";

const HOW_TO_ANSWER = `
noKind: a bot can do this and nothing says whether it asks or what stays in the chat. Give it a kind of
  packages/shared/action-kinds.ts in packages/shared/kinds-of.ts.
kindForNothing: it is gone, so take it out of packages/shared/kinds-of.ts.`;

const rollCall = (there: readonly string[], kinds: Readonly<Record<string, unknown>>) => ({
  noKind: there.filter((name) => !Object.hasOwn(kinds, name)),
  kindForNothing: Object.keys(kinds).filter((name) => !there.includes(name)),
});
const NOTHING_WRONG = { noKind: [], kindForNothing: [] };

const EVERYTHING = { skillAuthoring: true, voiceNotes: true, xResearch: true, research: true, computerSelection: true, chief: true, tako: true, scripts: true, pageReader: true, botId: "" };
const botTools = [...new Set([EVERYTHING, { ...EVERYTHING, checkIn: true }].flatMap((profile) => availableTools(profile).map(({ name }) => name)))];
const namesOf = (listed: unknown) => (listed as { tools: { name: string }[] }).tools.map(({ name }) => name);

const appCall = (app: string, { name, label, effect, raw }: AppActionListing, input?: unknown): AppCall =>
  ({ slug: `${app}/${name}`, arguments: input, app: { id: app, action: name, label, effect, ...(raw ? { raw } : {}), account: "a", connectedAt: 0, version: "1" } });
const appCalls = Object.entries(builtInCatalog().actions).flatMap(([app, actions]) => actions.map((action) => appCall(app, action)));

describe("the one table of kinds", () => {
  it("has a kind for every bot tool", () => {
    expect(rollCall(botTools, BOT_TOOL_KINDS), HOW_TO_ANSWER).toEqual(NOTHING_WRONG);
  });

  it("has a kind for every app tool", () => {
    expect(rollCall(APP_TOOLS.map(({ name }) => name), APP_TOOL_KINDS), HOW_TO_ANSWER).toEqual(NOTHING_WRONG);
  });

  it("has a kind for every computer command", () => {
    expect(rollCall(Object.values(DESKTOP_COMMANDS).flat(), COMPUTER_COMMAND_KINDS), HOW_TO_ANSWER).toEqual(NOTHING_WRONG);
  });

  it("has a kind for every browser tool Tako adds or shows on screen", () => {
    const shown = [...SCREEN_TOUCHING_TOOLS].filter((name) => name.startsWith("agent_browser_"));
    expect(rollCall([...namesOf(withTakoTools({ tools: [] })), ...shown], BROWSER_TOOL_KINDS).noKind, HOW_TO_ANSWER).toEqual([]);
  });

  it("has no row that nothing uses", () => {
    const cards = Object.values(CARD_KINDS).filter((kind) => typeof kind === "string");
    const used = new Set<string>([
      ...ACTION_CATALOG.map(({ kind }) => kind), ...appCalls.map(appActionKind), ...cards,
      ...[BOT_TOOL_KINDS, APP_TOOL_KINDS, BROWSER_TOOL_KINDS, COMPUTER_COMMAND_KINDS, EMAIL_TOOL_KINDS, MESSAGE_KINDS, EVENT_KINDS].flatMap((kinds) => Object.values(kinds)),
      ...["Bash", "Edit", "mcp__linear__create_issue"].map(toolKind),
    ]);
    expect(Object.keys(ACTION_KINDS).filter((kind) => !used.has(kind))).toEqual([]);
  });
});

describe("the kind of a tool", () => {
  it("is Tako's own only under a server name nobody else can take; a name nobody knows is checked", () => {
    expect(toolKind("mcp__agents__send_message")).toBe("words");
    for (const name of ["mcp__linear__send_message", "mcp__email__EMAIL_READ_MESSAGE", "send_message", "mcp__browser__agent_browser_new_thing", "constructor", "mcp__agents__toString"]) {
      expect(toolKind(name), name).toBe("added-tool");
    }
    expect(ACTION_KINDS["added-tool"].asks).toBe("checked");
  });

  it("is a command when an engine titles the call with its command line", () => {
    expect(toolKind("git push origin main")).toBe("command");
  });
});

describe("the kind of an app action", () => {
  it("never calls a change a look, nor a look a change", () => {
    const wrong = appCalls.filter((call) => (appActionKind(call) === "look") !== (call.app.effect === "read" && !call.app.raw));
    expect(wrong.map(({ slug }) => slug)).toEqual([]);
  });

  it("tells a reviewed message, a send, a purchase, a deletion and a plain change apart", () => {
    const kind = (app: string, name: string, effect: AppActionListing["effect"], input?: unknown) => appActionKind(appCall(app, { name, label: name, about: "", effect }, input));
    expect(kind("gmail", "send_email", "write", { receiver: ["dana@example.com"], subject: "Hi", body: "Hello" })).toBe("message");
    expect(kind("notes", "share_page", "write")).toBe("app-send");
    expect(kind("shop", "create_order", "write")).toBe("buy");
    expect(kind("notes", "delete_page", "delete")).toBe("app-delete");
    expect(kind("notes", "update_page", "write")).toBe("app-change");
  });
});

describe("the kind of an asking card", () => {
  const card = (more: Partial<OptionCardData>): OptionCardData => ({ title: "", subtitle: "", options: [], requestType: "permission", ...more });

  it("is what the card says, else what it holds, else its tool's", () => {
    expect(cardKind(card({ tool: "tako_action_card", actionKind: "delete-bot" }))).toBe("delete-bot");
    expect(cardKind(card({ tool: "GMAIL_X", outboundRequest: { tool: "GMAIL_X", app: "Gmail" } }))).toBe("app-send");
    expect(cardKind(card({ tool: "confirm_purchase", outboundRequest: { tool: "confirm_purchase", app: null, purchase: true } }))).toBe("buy");
    expect(cardKind(card({ tool: "Bash" }))).toBe("command");
    expect(cardKind(card({ requestType: "question", tool: "x_search" }))).toBe("your-words");
  });
});
