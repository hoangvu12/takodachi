import { existsSync } from "node:fs";
import { join } from "node:path";

type Where =
  | "goes along as it is" | "goes along as single files" | "goes along with its chats" | "goes along in the parcel" | "goes along by cloud send" | "own step" | "worked out again"
  | "named beforehand"
  | "stays: only the app uses it" | "stays: what happened on this device" | "stays: the person's own" | "stays: every device shares it";

export const BOT_PLACES: Readonly<Record<string, Where>> = {
  "workspaces/<bot>": "goes along as it is",
  "task-workspaces/<bot>": "goes along as it is",
  "bots/<bot>": "goes along as it is",
  "bot-documents/<bot>": "goes along as it is",
  "box-uploads/<bot>": "goes along as it is",
  "skill-state/<bot>": "goes along as it is",
  "mcp-state/<bot>": "goes along as it is",
  "designs/<bot>": "goes along as it is",
  "memory-journal/<bot>": "goes along as single files",

  "messages.db messages": "goes along with its chats",
  "messages.db thread_state": "goes along with its chats",
  "app-docs": "goes along with its chats",
  attachments: "goes along with its chats",

  "bots.json": "own step",
  "auto-computers.json": "own step",
  "moved-out.json": "own step",
  "device-moves-in.json": "own step",
  "device-moves-out.json": "own step",
  "deleted-bots.json": "own step",
  "set-aside-bots": "own step",

  "connector-accounts.json": "goes along in the parcel",
  "thread-computers.json": "goes along in the parcel",
  "spend-caps.json": "goes along in the parcel",
  "routine-pauses.json": "goes along in the parcel",
  "waits.json": "goes along in the parcel",
  "limit-held-turns.json": "goes along in the parcel",
  "skill-curator.json": "goes along in the parcel",
  "messages.db standing_rules": "goes along in the parcel",
  "messages.db library_files": "goes along in the parcel",
  "messages.db library_facts": "goes along in the parcel",
  "messages.db library_scopes": "goes along in the parcel",
  "messages.db library_ledger": "goes along in the parcel",
  "messages.db notification_log": "goes along in the parcel",
  "messages.db tracked_tasks": "goes along in the parcel",
  "messages.db tracked_task_counters": "goes along in the parcel",
  "messages.db tracked_task_revisions": "goes along in the parcel",
  "messages.db tracked_task_links": "goes along in the parcel",
  "messages.db tracked_task_messages": "goes along in the parcel",

  "routines.json": "goes along by cloud send",

  "messages.db memory_files": "worked out again",

  "webhooks.json": "named beforehand",
  "jobs.json": "named beforehand",
  "command-allowlist.json": "named beforehand",
  "config.json": "named beforehand",
  "evidence/<chat>": "named beforehand",
  "agent-browser-profiles": "named beforehand",
  browser: "named beforehand",
  "vm-homes/<bot>": "named beforehand",

  "checkpoints/<bot>": "stays: only the app uses it",
  "thread-starters.json": "stays: only the app uses it",
  "delegations.json": "stays: only the app uses it",
  "delegation-receipts.json": "stays: only the app uses it",
  "runtime.db assignments": "stays: only the app uses it",
  "runtime.db assignment_events": "stays: only the app uses it",
  "runtime.db inbox": "stays: only the app uses it",
  "messages.db chat_followups": "stays: only the app uses it",
  "messages.db command_receipts": "stays: only the app uses it",
  "messages.db thread_results": "stays: only the app uses it",
  "messages.db phone_shown": "stays: only the app uses it",
  "messages.db phone_held": "stays: only the app uses it",
  "events/<chat>": "stays: only the app uses it",
  "native/<chat>": "stays: only the app uses it",
  "bots.json.last-good": "stays: only the app uses it",
  logs: "stays: only the app uses it",
  tmp: "stays: only the app uses it",
  "prompt-split": "stays: only the app uses it",
  "codex-instructions": "stays: only the app uses it",
  "claude-cost-history.json": "stays: only the app uses it",
  "limit-notices.json": "stays: only the app uses it",
  "outbound-counts.json": "stays: only the app uses it",
  "email-cards.json": "stays: only the app uses it",
  "script-lists.json": "stays: only the app uses it",
  "owner-routines.json": "stays: only the app uses it",
  "routine-probes.json": "stays: only the app uses it",
  "browser-uploads": "stays: only the app uses it",
  "remote-threads.json": "stays: only the app uses it",
  "index.json": "stays: only the app uses it",

  usage: "stays: what happened on this device",
  decisions: "stays: what happened on this device",
  "job-logs": "stays: what happened on this device",
  ".backups": "stays: what happened on this device",
  "memory-backups": "stays: what happened on this device",

  "profile-learned.json": "stays: the person's own",
  "bot-order.json": "stays: every device shares it",
  "saved-secrets.json": "stays: every device shares it",
  "logins.json": "stays: every device shares it",
};

const AS_THEY_ARE = Object.keys(BOT_PLACES).filter((place) => BOT_PLACES[place] === "goes along as it is");
const OF_ITS_CHATS: ReadonlySet<string> = new Set(["task-workspaces/<bot>", "box-uploads/<bot>"]);
const placesOf = (bot: string, places: readonly string[]) => places.map((place) => place.replace("<bot>", bot));

export const foldersOf = (bot: string): string[] => placesOf(bot, AS_THEY_ARE);
export const foldersBesideChats = (bot: string): string[] => placesOf(bot, AS_THEY_ARE.filter((place) => !OF_ITS_CHATS.has(place)));
export const singleFilesOf = (bot: string): string[] => [`memory-journal/${bot}.ndjson`, `memory-journal/${bot}.rotated.ndjson.gz`];
export const PAGES_FOLDER = "app-docs";
export const documentsFolder = (bot: string): string => `bot-documents/${bot}`;
export const designsFolder = (bot: string): string => `designs/${bot}`;

export const hasRecordedSteps = (dataDir: string, threadId: string): boolean => existsSync(join(dataDir, "evidence", threadId));
