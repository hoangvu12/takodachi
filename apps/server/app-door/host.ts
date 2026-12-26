import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, parse } from "node:path";

import type { AppAccounts } from "../app-accounts/contract.ts";
import type { AppActions, AppFile } from "../app-actions/contract.ts";
import { forgetAccount, keepDefaultAccount, readAccountChoices } from "../connector-account-choice.ts";
import { savedFilesDir } from "../conversation-folders.ts";
import type { DecisionRow } from "../decision-log.ts";
import { emailAttachments } from "../email/attachments.ts";
import { APP_TOOLS_SESSION_KEY_ENV, harnessMcpTokenEnv } from "../harness-mcp-token.ts";
import { HomeOffline } from "../home/vault.ts";
import type { Notification } from "../notify.ts";
import type { OutboundHold } from "../outbound-hold.ts";
import type { OutboundRequestService } from "../outbound-requests.ts";
import { AGENTS_NODE_FLAG, SPAWNED_PROXIES } from "../proxy-paths.ts";
import type { createReadAndDraft } from "../read-and-draft.ts";
import type { Store } from "../store.ts";
import { createChangeCard } from "./change-card.ts";
import { createConnectCards } from "./connect-cards.ts";
import { accountsAway, createAppDoor, type DoorBot, type DoorTurn } from "./door.ts";
import type { PlainNames } from "./plain-tools.ts";
import { createAppTools, type AppToolResult } from "./tools.ts";

export interface AppsHostDeps {
  dataDir: string;
  harnessUrl: string;
  actions: AppActions;
  accounts: AppAccounts;
  store: Store;
  hold: OutboundHold;
  requests: OutboundRequestService;
  holdMs: number;
  notify(notification: Notification | null): void;
  decide(row: Omit<DecisionRow, "at">): void;
  bot(id: string, threadId?: string): DoorBot | null | undefined;
  fullAccess(botId: string, threadId: string): boolean;
  testRun(threadId: string): boolean;
  unattended: Pick<ReturnType<typeof createReadAndDraft>, "confines" | "refusesAppCall" | "claimDraft" | "refusesConnecting">;
  attachableFolders(botId: string, threadId: string): string[];
  language(threadId: string): string | undefined;
  waitingThreads(): Iterable<string>;
  resume(threadId: string, resumeKey: string): unknown;
}

function keepFiles(folder: string, files: readonly AppFile[]): string[] {
  if (files.length) mkdirSync(folder, { recursive: true, mode: 0o700 });
  return files.map(({ name, bytes }) => {
    const { name: stem, ext } = parse(name.replace(/[^\p{L}\p{N} ._()-]+/gu, "_").replace(/^\.+/, "").slice(-120) || "file");
    let path = join(folder, `${stem}${ext}`);
    for (let copy = 2; existsSync(path); copy++) path = join(folder, `${stem} (${copy})${ext}`);
    writeFileSync(path, bytes, { mode: 0o600, flag: "wx" });
    return path;
  });
}

export function createAppsHost(deps: AppsHostDeps) {
  const { actions, accounts, store, dataDir, decide } = deps;
  const door = createAppDoor({
    actions, accounts, bot: deps.bot, choices: () => readAccountChoices(dataDir), fullAccess: deps.fullAccess, testRun: deps.testRun, unattended: deps.unattended,
    hold: deps.hold, askForChange: createChangeCard({ store, requests: deps.requests, holdMs: deps.holdMs, language: deps.language, notify: deps.notify, decide }), decide,
    files: {
      read(botId, threadId, paths) {
        const found = emailAttachments(paths, [...deps.attachableFolders(botId, threadId), savedFilesDir(dataDir, botId, threadId)]);
        if (!found.ok) return found.error;
        return { attachments: found.files, files: found.files.map((file, index) => ({ ref: paths[index]!, name: file.filename, bytes: readFileSync(file.path) })) };
      },
    },
  });
  const cards = createConnectCards({ store, accounts: () => accounts.list(), language: deps.language, waitingThreads: deps.waitingThreads, resumeIfAllConnected: deps.resume });
  const tools = createAppTools({ door, actions, accounts, cards, bot: deps.bot, unattended: deps.unattended, decide,
    keep: (botId, threadId, files) => keepFiles(savedFilesDir(dataDir, botId, threadId), files) });

  const connectedApps = async (): Promise<string[]> => [...new Set((await accounts.list()).filter((account) => !account.needsReconnect).map((account) => account.app))];

  accounts.onChange(({ kind, app, account }) => {
    if (kind === "needs-reconnect") return;
    if (kind === "disconnected") forgetAccount(account, dataDir);
    void (async () => {
      keepDefaultAccount(app, await accounts.list(), dataDir);
      if (kind === "connected") await cards.connected(app);
    })().catch((error: unknown) => { if (!(error instanceof HomeOffline)) console.warn(`[apps] ${(error as Error).message}`); });
  });

  return {
    runApproved: door.runApproved,
    runRead: door.runRead,
    readChosen: door.readChosen,
    runEvent: door.runEvent,
    eventChoices: door.eventChoices,
    appName: (id: string): string => door.listingOf(id)?.label ?? id,
    mayRead: door.mayRead,
    withAccountNow: door.withAccountNow,
    connectedApps,
    markCardsConnected: cards.connected,
    available: () => actions.apps().length > 0,
    async mount({ token, bot, names }: { token: string; bot: DoorBot; names: PlainNames }): Promise<{ command: string; args: string[]; env: Record<string, string> }> {
      const listed = (await tools.plain(bot, names)).map((tool) => tool.name).join(",");
      return { command: process.execPath, args: [SPAWNED_PROXIES.harnessMcp, "connectors"],
        env: { ...AGENTS_NODE_FLAG, [harnessMcpTokenEnv("connectors")]: token, TAKO_HARNESS_URL: deps.harnessUrl, ...(listed ? { [APP_TOOLS_SESSION_KEY_ENV]: listed } : {}) } };
    },
    async handle(body: unknown, turn: DoorTurn, names: PlainNames): Promise<{ tools: unknown[] } | AppToolResult> {
      const { method, params } = (body ?? {}) as { method?: unknown; params?: { name?: unknown; arguments?: unknown } };
      if (method === "tools/list") {
        const bot = deps.bot(turn.botId, turn.threadId);
        return { tools: bot && bot.composio !== false ? await tools.list(bot, names) : [] };
      }
      if (method !== "tools/call") throw Object.assign(new Error("unsupported apps method"), { status: 400 });
      try {
        return await tools.call(turn, String(params?.name ?? ""), params?.arguments);
      } catch (error) {
        const away = accountsAway(error);
        if (!away) throw error;
        return { content: [{ type: "text", text: away }], isError: true };
      }
    },
  };
}

