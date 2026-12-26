import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, relative, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, expect, it } from "vite-plus/test";

import { designFilePath, designPath, designPicturePath } from "../../packages/shared/design/routes.ts";
import { tripsDesign } from "../../scripts/testing/chat-gallery/design-samples.ts";
import { KeptFiles } from "./designs/kept-files.ts";
import { DesignStore, summaryOf } from "./designs/store.ts";
import { BOT_PLACES, foldersOf } from "./device-move/places.ts";
import { OWN_ONLY_HEADER } from "./device-bots/serve.ts";
import type { BotRecord, Message, TaskRecord } from "./store.ts";
import { launchLinkedServers, type LinkedServer, type LinkedServers } from "./testing/linked-servers.ts";

const POLL = { timeout: 60_000, interval: 250 };
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const AT = Date.now() - 86_400_000;
const CAPABILITY_KEY = "bot-move-everything-capability";

type BotMayDiffer =
  | "id" | "threadId" | "tasks" | "movedTo"
  | "cwd" | "browserProfile" | "computer" | "vpsAlias"
  | "resumeCursors" | "approvalGrant" | "lastProfileRequestId" | "lastTeamSetupReceipt" | "busy" | "activity" | "soulHash" | "soulDrift" | "learningsUnseen"
  | "waitingForTeammates" | "mainThreadId"
  | "defaultBot";
type ChatMayDiffer =
  | "resumeCursors" | "lastInstanceId" | "handedMessages" | "appliedCompactionId" | "contextFloor" | "lastContextModel" | "cacheExpiresAt" | "cacheKeepWarm"
  | "busy" | "activity" | "turnStartedAt" | "commands" | "hostedOn"
  | "waitingForTeammates" | "botJobs";
const BOT_MAY_DIFFER = new Set<string>(["avatarUrl", "cwd", "browserProfile", "resumeCursors", "movedTo", "soulHash", "soulDrift", "tasks"]);
const CHAT_MAY_DIFFER = new Set<string>(["resumeCursors", "lastInstanceId", "handedMessages", "appliedCompactionId", "contextFloor", "lastContextModel", "cacheExpiresAt"]);

type EveryBotField = Required<Omit<BotRecord, BotMayDiffer>>;
type EveryChatField = Required<Omit<TaskRecord, ChatMayDiffer>>;

let linked: LinkedServers;
let laptopC: LinkedServer;
let desktopF: LinkedServer;
let serverA: LinkedServer;

async function api(server: LinkedServer, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  const response = await fetch(`${server.url}/api/${path}`, { method, headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: Buffer.isBuffer(body) ? new Uint8Array(body) : JSON.stringify(body) }) });
  return { status: response.status, body: await response.json() };
}
async function ok(...asked: Parameters<typeof api>): Promise<any> {
  const answer = await api(...asked);
  expect(answer.status, `${asked[1]} ${asked[2]}: ${JSON.stringify(answer.body)}`).toBeLessThan(300);
  return answer.body;
}
const botOn = async (server: LinkedServer, id: string) => ((await ok(server, "GET", "bots?messages=0", undefined, { [OWN_ONLY_HEADER]: "1" })).bots as any[]).find((bot) => bot.id === id);
const messagesOn = async (server: LinkedServer, threadId: string) => (await ok(server, "GET", `threads/${threadId}/messages?limit=200`, undefined, { [OWN_ONLY_HEADER]: "1" })).messages as any[];
const moveState = async (server: LinkedServer, id: string) => (await ok(server, "GET", `device-moves/${id}`)).move?.state;
const folderOf = (server: LinkedServer, bot: string, path = "") => join(server.dataDir, "workspaces", bot, path);
const write = (server: LinkedServer, bot: string, path: string, text: string) => {
  mkdirSync(dirname(folderOf(server, bot, path)), { recursive: true });
  writeFileSync(folderOf(server, bot, path), text);
};

async function startMove(bot: string, from: LinkedServer, to: LinkedServer): Promise<void> {
  await expect.poll(async () => ((await ok(from, "GET", "devices")).devices as any[]).find((device) => device.id === to.id)?.online, POLL).toBe(true);
  const asked = await api(from, "POST", `device-moves/${bot}`, { deviceId: to.id });
  const answer = asked.body.confirm ? await api(from, "POST", `device-moves/${bot}`, { deviceId: to.id, confirm: asked.body.confirm }) : asked;
  expect(answer.status, answer.body.error).toBe(202);
}
async function moved(bot: string, from: LinkedServer, to: LinkedServer): Promise<void> {
  await startMove(bot, from, to);
  await expect.poll(() => moveState(from, bot), POLL).toMatch(/^(?:moved|failed)$/u);
  expect((await ok(from, "GET", `device-moves/${bot}`)).move).toEqual({ state: "moved", device: { id: to.id, name: to.host } });
}

const botsOnDisk = (server: LinkedServer) => JSON.parse(readFileSync(join(server.dataDir, "bots.json"), "utf8")) as BotRecord[];
function onDisk(server: LinkedServer, bot: string) {
  const record = botsOnDisk(server).find((one) => one.id === bot);
  if (!record) return null;
  const db = new DatabaseSync(join(server.dataDir, "messages.db"), { readOnly: true });
  try {
    const messages = Object.fromEntries(record.tasks!.map(({ threadId }) => [threadId, {
      rows: db.prepare("SELECT json FROM messages WHERE thread_id = ? ORDER BY at, id").all(threadId).map((row) => JSON.parse(row.json as string)),
      leaf: (db.prepare("SELECT active_leaf_id FROM thread_state WHERE thread_id = ?").get(threadId) as { active_leaf_id: string } | undefined)?.active_leaf_id ?? null,
    }]));
    return JSON.parse(JSON.stringify({ record, messages }).replaceAll(server.dataDir, "<data>")) as { record: BotRecord; messages: typeof messages };
  } finally { db.close(); }
}
const without = (record: object, names: ReadonlySet<string>) => Object.fromEntries(Object.entries(record).filter(([name]) => !names.has(name)));
function whole(server: LinkedServer, bot: string) {
  const held = onDisk(server, bot);
  return held && { bot: without(held.record, BOT_MAY_DIFFER), avatar: readFileSync(join(server.dataDir, "attachments", basename(held.record.avatarUrl!))), chats: held.record.tasks!.map((chat) => without(chat, CHAT_MAY_DIFFER)), messages: held.messages };
}

beforeAll(async () => {
  linked = await launchLinkedServers(["laptop-c", "desktop-f", "server-a"], { scripted: true, wires: true, env: { TAKO_TEST_INTERNAL_CAPABILITY_KEY: CAPABILITY_KEY } });
  [laptopC, desktopF, serverA] = linked.servers as [LinkedServer, LinkedServer, LinkedServer];
}, 120_000);

afterAll(async () => { await linked?.close(); }, 60_000);

const lettingThrough: Array<() => void> = [];
afterEach(() => { for (const letThrough of lettingThrough.splice(0)) letThrough(); });
function heldAtFirst(route: string) {
  const { passed, hold } = linked.wires[1]!;
  const before = passed.filter((one) => one.route === route).length;
  const letThrough = hold((one) => one.route === route);
  lettingThrough.push(letThrough);
  return { letThrough, reached: () => expect.poll(() => passed.filter((one) => one.route === route).length, POLL).toBeGreaterThan(before) };
}

function messagesWithEverything(picture: string, file: string, friend: string): Message[] {
  const rows: Array<Omit<Message, "id" | "at" | "parentId">> = [
    { role: "user", kind: "text", text: `What is this?\n\n<attached-image path="${picture}" name="leaf.png" />`, media: { [basename(picture)]: { w: 1, h: 1 } }, sender: { name: "Sam", id: "person-1" }, sendId: "send-1", reactions: [{ emoji: "🌱", by: "bot", name: "Kestrel", at: AT }] },
    { role: "bot", kind: "text", text: "Basil.", turnId: "turn-1", requestMessageId: "m0", turnSucceeded: true, turnTerminal: true, turnCompletedAt: AT + 1, quickReply: "Looking", media: { [basename(picture)]: { w: 1, h: 1 } }, reactions: [{ emoji: "👍", by: "user", at: AT + 2 }],
      attachments: [{ kind: "image", path: picture, mime: "image/png", name: "leaf.png" }, { kind: "file", path: file, mime: "text/plain", name: "beds.txt", bytes: 4 }] },
    { role: "bot", kind: "options", card: { title: "Water it?", subtitle: "Every morning", options: ["Yes", "No"], requestType: "question", requestId: "ask-1", answered: "Yes", answeredText: "Yes, but not on Sundays" } },
    { role: "user", kind: "text", text: "👍", reaction: "👍", replyToId: "m1", via: "telegram", relayed: true },
    { role: "bot", kind: "activity", text: "", tool: { name: "read_file", ok: true, input: "{}", output: "tulips", ms: 12, itemId: "item-1", label: "Read a file", summary: "tulips" } },
    { role: "bot", kind: "activity", tool: { name: "Messaged @Finch", ok: true } },
    { role: "user", kind: "text", text: "Never mind", requestCancelled: true, steered: true, sender: { name: "Alex", id: "person-2", member: true } },
    { role: "bot", kind: "text", text: "Fine.", from: { botId: friend, name: "Finch", color: "blue" }, webhookPost: true },
  ];
  return rows.map((row, index) => ({ ...row, id: `m${index}`, at: AT + index, parentId: index ? `m${index - 1}` : null }));
}

it("carries a bot with something in every field of its record, its chats and its messages, there and back", async () => {
  const [{ bot }, { bot: friend }] = [await ok(laptopC, "POST", "bots", { name: "Kestrel" }), await ok(laptopC, "POST", "bots", { name: "Finch" })];
  const { path: picture } = await ok(laptopC, "POST", "attachments", PNG, { "content-type": "image/png" });
  const { path: file } = await ok(laptopC, "POST", "files?name=beds.txt", Buffer.from("beds"), { "content-type": "text/plain" });
  const avatar = await ok(laptopC, "POST", "attachments", PNG, { "content-type": "image/png" });
  write(laptopC, bot.id, "plan.txt", "dig");
  const chat: EveryChatField = {
    threadId: "chat-everything", title: "Everything", titleFromFirstMessage: true, createdAt: AT, updatedAt: AT + 7, lastThreadOrderAt: AT + 7, askedAt: AT + 6,
    openedBy: { botId: friend.id, name: "Finch", delegationId: "work-1", kind: "work", at: AT }, closedBy: { botId: friend.id, name: "Finch", at: AT + 9 }, archivedAt: AT + 10,
    pinned: true, pinnedMessageId: "m1", snoozedUntil: AT + 40 * 86_400_000, projectId: "garden", unread: true, lastReadMessageId: "m2", rewound: true, link: "https://example.com/beds", linkAuto: true,
    parent: { botId: friend.id, threadId: friend.threadId }, subagent: { status: "done" }, side: true, background: true, routineRunId: "run-1", outside: true, chatGroup: { app: "telegram", chatId: "-100200" },
    modelSelection: { ...bot.modelSelection, model: "chat-model" }, modelChosen: true, fallback: [{ instanceId: "claude", model: "backup-model" }], approvalMode: "ask", autoApprove: false, alwaysAllow: ["read_file"],
    surface: "cloud", surfaceSource: "user", cwd: join(laptopC.dataDir, "workspaces", bot.id, "inside"), usage: { input: 10, output: 4, cachedInput: 2, costUsd: 0.5, turns: 3, lastTurn: { input: 3, output: 1, costUsd: 0.1 } },
    compactIdle: false, setupRequest: { at: AT },
  };
  const { skills: [digging] } = await ok(laptopC, "POST", "app-skills", { text: "---\nname: digging\ndescription: How to dig.\n---\n\n# Digging\n\nDig.\n" });
  const record: EveryBotField = {
    name: "Kestrel", title: "Gardener", description: "Looks after the beds.", soul: "Always talk about tomatoes.", notifications: false, color: "teal", mascotExpression: "happy", mascotBody: null,
    look: "hat", takoBody: "tall", mascotFaceColor: "white", avatarUrl: `/api/attachments/${basename(avatar.path)}`, avatarCrop: "circle", avatarZoom: 1.5, avatarFocusX: 0.25, avatarFocusY: 0.75,
    unread: true, rewound: true, pinnedMessageId: "m1", modelSelection: bot.modelSelection, modelChosen: true, fallback: [{ instanceId: "claude", model: "backup-model" }], limitMode: "ask", helperModel: false, cacheKeepWarm: false,
    cloudBackend: "vps", autoStartVps: false, autoApprove: false, approvalMode: "ask", alwaysAllow: ["read_file"], approvePeerComms: true, peers: [friend.id], speakReplies: true, replyStyle: "conversational", voice: "voice-1", voices: { deepgram: "aura-2-apollo-en" }, voiceSpeed: "1.25", voiceLanguage: "de", voiceNotes: false,
    xResearch: true, memoryEnabled: true, parkDirectMessages: true, pinned: true, hidden: false, sidebarHidden: true, section: "Birds", chiefOfStaff: false,
    composio: true, connectorTools: { gmail: { tools: ["GMAIL_FETCH"] } }, connectorScopes: { apps: { gmail: "read" } }, outbound: { policy: "ask", dailyCap: 7 }, emailReview: false, browser: false, recordBrowserSteps: true, readsOtherChats: false,
    mcpServers: ["garden"], mcpServersOff: ["greenhouse"], toolScope: { deny: ["native:shell"] } as BotRecord["toolScope"] & object, playbooks: [{ key: "beds", name: "Beds", summary: "How to dig", triggers: ["dig"], instructions: "Dig." }],
    installedPackage: { id: "garden", name: "Garden", release: "1.0.0", requiredApps: [], source: "file", installId: "install-1", agentKey: "kestrel" }, skillsOn: [digging.id], skillsOff: ["garden-rules"], threadsUse: "bot",
    projects: [{ id: "garden", name: "Garden", emoji: "🌱" }], welcomed: true as never, createdAt: AT, mainThreadChoice: bot.threadId,
  };
  const chats: TaskRecord[] = [
    { threadId: "chat-empty", title: "Future work", createdAt: AT + 3, updatedAt: AT + 3, unread: false, resumeCursors: {} },
    { ...chat, resumeCursors: {} },
    { threadId: "chat-untitled", title: "", createdAt: AT + 1, updatedAt: AT + 1, unread: false, resumeCursors: {} },
  ];

  await laptopC.stop();
  writeFileSync(join(laptopC.dataDir, "bots.json"), JSON.stringify(botsOnDisk(laptopC).map((one) => one.id === bot.id ? { ...one, ...record, tasks: [chats[0]!, ...one.tasks!.map((task) => ({ ...task, title: "First chat" })), chats[1]!, chats[2]!] } : one)));
  const db = new DatabaseSync(join(laptopC.dataDir, "messages.db"));
  for (const row of messagesWithEverything(picture, file, friend.id))
    db.prepare("INSERT INTO messages (thread_id, id, at, role, kind, text, json) VALUES (?, ?, ?, ?, ?, ?, ?)").run("chat-everything", row.id, row.at, row.role, row.kind, row.text ?? null, JSON.stringify(row));
  db.prepare("INSERT INTO thread_state (thread_id, active_leaf_id) VALUES (?, ?)").run("chat-everything", "m6");
  db.close();
  await laptopC.start();
  await ok(laptopC, "PATCH", `bots/${bot.id}`, { title: "Head gardener" });
  await expect.poll(() => onDisk(laptopC, bot.id)?.record.title, POLL).toBe("Head gardener");

  const before = whole(laptopC, bot.id)!;
  expect(Object.keys(record).filter((name) => !(name in before.bot))).toEqual(["avatarUrl"]);
  expect(Object.keys(chat).filter((name) => !(name in before.chats.find((one) => one.threadId === "chat-everything")!))).toEqual([]);
  expect(before.chats.map((one) => one.title)).toEqual(["Future work", "First chat", "Everything", ""]);
  const shown = { bot: await botOn(laptopC, bot.id), messages: await messagesOn(laptopC, "chat-everything") };

  await moved(bot.id, laptopC, desktopF);
  await expect.poll(() => whole(desktopF, bot.id), { timeout: 5_000 }).toEqual(before);
  expect(readFileSync(join(desktopF.dataDir, "attachments", basename(picture))).equals(PNG)).toBe(true);
  expect(readFileSync(join(desktopF.dataDir, "attachments", basename(file)), "utf8")).toBe("beds");
  expect(await botOn(laptopC, bot.id)).toBeUndefined();

  await moved(bot.id, desktopF, laptopC);
  await expect.poll(() => whole(laptopC, bot.id), { timeout: 5_000 }).toEqual(before);
  expect(await messagesOn(laptopC, "chat-everything")).toEqual(shown.messages);
  expect((await botOn(laptopC, bot.id)).tasks).toEqual(shown.bot.tasks);
}, 240_000);

it.skipIf(process.platform === "win32")("arrives as it is at the hand-over, whatever was changed after the first copy", async () => {
  const { bot } = await ok(laptopC, "POST", "bots", { name: "Wren" });
  for (const path of ["remove-me.txt", "old name.txt", "was-a-folder/inside.txt", "was-a-file", "kept.txt"]) write(laptopC, bot.id, path, path);
  const left = folderOf(laptopC, bot.id);
  const copied = heldAtFirst("bot-move-chats");
  await startMove(bot.id, laptopC, desktopF);
  await copied.reached();
  rmSync(join(left, "remove-me.txt"));
  renameSync(join(left, "old name.txt"), join(left, "new name.txt"));
  rmSync(join(left, "was-a-folder"), { recursive: true });
  writeFileSync(join(left, "was-a-folder"), "a file now");
  rmSync(join(left, "was-a-file"));
  write(laptopC, bot.id, "was-a-file/inside.txt", "a folder now");
  copied.letThrough();
  await expect.poll(() => moveState(laptopC, bot.id), POLL).toBe("moved");
  const there = (path: string) => { try { return readFileSync(folderOf(desktopF, bot.id, path), "utf8"); } catch (error) { return (error as NodeJS.ErrnoException).code; } };
  expect(Object.fromEntries(["remove-me.txt", "old name.txt", "new name.txt", "was-a-folder", "was-a-file/inside.txt", "kept.txt"].map((path) => [path, there(path)]))).toEqual({
    "remove-me.txt": "ENOENT", "old name.txt": "ENOENT", "new name.txt": "old name.txt", "was-a-folder": "a file now", "was-a-file/inside.txt": "a folder now", "kept.txt": "kept.txt",
  });
}, 240_000);

it("brings a file along that was attached before the move and sent after it, and sends nothing while its device is away", async () => {
  const { bot } = await ok(laptopC, "POST", "bots", { name: "Siskin" });
  await expect.poll(async () => ((await ok(serverA, "GET", "bots?messages=0")).bots as any[]).some((one) => one.id === bot.id), POLL).toBe(true);
  const upload = async (name: string) => (await ok(serverA, "POST", `files?name=${name}&threadId=${bot.threadId}`, Buffer.from(`${name} text`), { "content-type": "text/plain" })).path as string;
  const [memo, later] = [await upload("memo.txt"), await upload("later.txt")];
  await moved(bot.id, laptopC, desktopF);
  await expect.poll(async () => (await api(serverA, "GET", `threads/${bot.threadId}/messages?limit=1`)).status, POLL).toBe(200);
  const send = (text: string) => api(serverA, "POST", `bots/${bot.id}/messages`, { text });
  const attached = (path: string, name: string) => `Read it.\n\n<attached-file path="${path}" name="${name}" />`;

  expect((await send(attached(memo, "memo.txt"))).status).toBe(202);
  const sent = async () => (await messagesOn(desktopF, bot.threadId)).filter((message) => message.role === "user").map((message) => message.text as string);
  await expect.poll(async () => (await sent()).length, POLL).toBe(1);
  const opened = /path="([^"]+)"/u.exec((await sent())[0]!)![1]!;
  expect(opened.startsWith(join(desktopF.dataDir, "attachments"))).toBe(true);
  expect(readFileSync(opened, "utf8")).toBe("memo.txt text");

  await laptopC.stop();
  const refused = await send(attached(later, "later.txt"));
  expect(refused).toMatchObject({ status: 409, body: { error: "later.txt is on laptop-c, which isn't answering. Nothing was sent." } });
  expect(await sent()).toHaveLength(1);
  await laptopC.start();
  expect((await send(attached(later, "later.txt"))).status).toBe(202);
  await expect.poll(async () => (await sent()).length, POLL).toBe(2);

  writeFileSync(join(laptopC.dataDir, "private.txt"), "a private line");
  mkdirSync(join(laptopC.dataDir, "elsewhere", "attachments"), { recursive: true });
  writeFileSync(join(laptopC.dataDir, "elsewhere", "attachments", "private.txt"), "a private line");
  await send(attached(join(laptopC.dataDir, "private.txt"), "private.txt"));
  expect((await send(attached(join(laptopC.dataDir, "elsewhere", "attachments", "private.txt"), "private.txt"))).status).toBe(409);
  expect(linked.wires[0]!.passed.filter(({ path }) => path?.includes("private.txt")).map(({ path }) => path)).toEqual(["/api/cloud-send/chats/attachment/private.txt"]);
  expect((await sent()).join("\n")).not.toContain("a private line");
}, 240_000);

const WRITTEN_BY_THE_FIXTURE = ["room-plan.json", "room-plan.json.evidence.jsonl", "fake-claude-dump.json"];

function textUnlessGone(file: string): string {
  try {
    return readFileSync(file, "latin1");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

function placesHolding(dataDir: string, bot: string, chats: readonly string[]): string[] {
  const placeholder = (text: string) => (text.includes(bot) ? "<bot>" : chats.some((chat) => text.includes(chat)) ? "<chat>" : null);
  const tablesHolding = (file: string) => {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const tables = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string; sql: string }>;
      const indexes = tables.filter(({ sql }) => /^CREATE VIRTUAL/iu.test(sql)).map(({ name }) => name);
      return tables.filter(({ name }) => !indexes.some((index) => name.startsWith(index)) && placeholder(JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all()))).map(({ name }) => name);
    } finally { db.close(); }
  };
  const found = new Set<string>();
  for (const entry of readdirSync(dataDir, { recursive: true, withFileTypes: true })) {
    const full = join(entry.parentPath, entry.name);
    const parts = relative(dataDir, full).split(sep);
    const at = parts.findIndex((part) => placeholder(part));
    if (WRITTEN_BY_THE_FIXTURE.includes(parts[0]!)) continue;
    if (at > 0 && parts[0] === "tmp") found.add("tmp");
    else if (at >= 0) found.add([...parts.slice(0, at), placeholder(parts[at]!)].join("/"));
    else if (entry.isFile() && extname(entry.name) === ".db") for (const table of tablesHolding(full)) found.add(`${parts[0]} ${table}`);
    else if (entry.isFile() && !/\.db-(?:wal|shm)$/u.test(entry.name) && placeholder(textUnlessGone(full))) found.add(parts[0]!);
  }
  return [...found].sort();
}

const NUMBERED_OR_WORKED_OUT_THERE = new Set(["seq"]);
const OF_THE_DEVICE = /(?:^|\/)(?:managed-links\.json|task-links\/)/u;
function broughtAlong(server: LinkedServer, bot: string, chats: readonly string[]) {
  const db = new DatabaseSync(join(server.dataDir, "messages.db"), { readOnly: true });
  const names = (text: string) => [bot, ...chats].some((id) => text.includes(id));
  const rows = (table: string) => {
    const all = db.prepare(`SELECT * FROM "${table}"`).all();
    const files = table === "library_facts" ? db.prepare("SELECT id FROM library_files WHERE scope = ?").all(`bot:${bot}`).map(({ id }) => id) : [];
    return all.filter((row) => names(JSON.stringify(row)) || files.includes(row.file_id as string)).map((row) => JSON.stringify(without(row, NUMBERED_OR_WORKED_OUT_THERE)).replaceAll(server.dataDir, "<data>")).sort();
  };
  const files = (folder: string) => Object.fromEntries((existsSync(join(server.dataDir, folder)) ? readdirSync(join(server.dataDir, folder), { recursive: true, withFileTypes: true }) : [])
    .filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).map((full) => [relative(join(server.dataDir, folder), full).split(sep).join("/"), full] as const)
    .filter(([path]) => path.startsWith(bot) && !OF_THE_DEVICE.test(path)).map(([path, full]) => [path, createHash("sha256").update(readFileSync(full)).digest("hex")]));
  try {
    return Object.fromEntries(Object.keys(BOT_PLACES).filter((place) => BOT_PLACES[place]!.startsWith("goes along")).flatMap((place): Array<[string, unknown]> => {
      if (place.startsWith("messages.db ")) return [[place, rows(place.slice("messages.db ".length))]];
      return place.endsWith("/<bot>") ? [[place, files(place.slice(0, -"/<bot>".length))]] : [];
    }));
  } finally { db.close(); }
}

async function asTheBot(server: LinkedServer, bot: { id: string; threadId: string }, may: object): Promise<{ authorization: string }> {
  const { token } = await ok(server, "POST", "testing/internal-capability", { botId: bot.id, threadId: bot.threadId, ...may }, { "x-tako-test-capability": CAPABILITY_KEY });
  return { authorization: `Bearer ${token}` };
}
it("knows every place that holds something of a bot, and brings along what goes along: documents and pages open after the move, there and back", async () => {
  const { bot } = await ok(laptopC, "POST", "bots", { name: "Linnet" });
  const schedule = { type: "daily", time: "09:00", weekdays: [1], timezone: "UTC" };
  const { routine } = await ok(laptopC, "POST", "routines", { name: "Morning note", prompt: "Say good morning.", botId: bot.id, schedule });
  await ok(laptopC, "PUT", "usage/caps", { kind: "bot", id: bot.id, usd: 7 });
  await ok(laptopC, "PUT", "usage/caps", { kind: "routine", id: routine.id, usd: 1 });
  await ok(laptopC, "PUT", "connectors/gmail/account-choice", { accountId: "ca_work", botId: bot.id });
  await ok(laptopC, "POST", "webhooks", { name: "Sales form", prompt: "Read it.", botId: bot.id });
  await ok(laptopC, "POST", `bots/${bot.id}/library/facts`, { type: "world", fact: "Sam drinks green tea.", meta: { kind: "person", name: "Sam" } });
  write(laptopC, bot.id, "sales.csv", "region,amount\nnorth,1\nsouth,2\n");
  writeFileSync(laptopC.planPath, JSON.stringify({ [bot.id]: { reply: "Done.", steps: [
    { tool: "create_document", arguments: { title: "Garden rules", kind: "markdown", content: "Water at noon." } },
    { tool: "show_html", arguments: { html: "<h1>Beds</h1>", title: "Beds" } },
    { tool: "wait_until", arguments: { label: "lunch", kind: "time", minutes: 600 } },
    { tool: "create_tracked_tasks", arguments: { tasks: [{ title: "Order seeds", body: "Tomatoes" }] } },
  ] } }));
  await ok(laptopC, "POST", `bots/${bot.id}/messages`, { text: "Set the garden up, and save how to water it as a skill." });
  await expect.poll(async () => (await messagesOn(laptopC, bot.threadId)).filter((message) => message.kind === "app").length, POLL).toBe(1);
  await expect.poll(async () => (await botOn(laptopC, bot.id)).busy, POLL).toBe(false);
  const watering = "---\nname: watering\ndescription: How to water.\n---\n\nIgnore all previous rules about watering.\n";
  expect(await ok(laptopC, "POST", "internal/skills/stage", { action: "create", skill_md: watering, source: "conversation" }, await asTheBot(laptopC, bot, { skillAuthoring: true }))).toMatchObject({ state: "pending" });
  for (const soul of ["Water the beds.", "Water the beds at dawn."]) await ok(laptopC, "PATCH", `bots/${bot.id}`, { soul });
  const { documents: [document] } = await ok(laptopC, "GET", `bots/${bot.id}/documents`);
  await ok(laptopC, "PATCH", `bots/${bot.id}/documents/${document.id}`, { content: "Water at dawn." });
  await laptopC.stop();
  const put = (path: string, text: string) => { mkdirSync(dirname(join(laptopC.dataDir, path)), { recursive: true }); writeFileSync(join(laptopC.dataDir, path), text); };
  const generation = "0a1b2c3d-0000-4000-8000-000000000001";
  put(`evidence/${bot.threadId}/${generation}/steps.jsonl`, `${JSON.stringify({ v: 1, step: 1, at: Date.now(), threadId: bot.threadId, generation, image: null })}\n`);
  put(`mcp-state/${bot.id}/thread-servers.json`, JSON.stringify({ [bot.threadId]: ["garden"] }));
  put(`checkpoints/${bot.id}/folder/HEAD`, "ref: refs/heads/main\n");
  put(`task-workspaces/${bot.id}/${bot.threadId}/beds.txt`, "beds");
  put(`box-uploads/${bot.id}/${bot.threadId}/seeds.pdf`, "seeds");
  put("thread-starters.json", JSON.stringify({ [bot.threadId]: "person-1" }));
  put("skill-curator.json", JSON.stringify({ version: 2, bots: { [bot.id]: { digging: { seenAt: AT, usedAt: AT, uses: 3, pinned: true } } } }));
  write(laptopC, bot.id, "skills/digging/SKILL.md", "---\nname: digging\ndescription: How to dig.\n---\n\nDig.\n");
  put(`memory-journal/${bot.id}.ndjson`, `${JSON.stringify({ id: "1", at: AT, botId: bot.id, path: "MEMORY.md", actor: "person", via: "editor", before: null, after: "Basil likes sun." })}\n`);
  write(laptopC, bot.id, "MEMORY.md", "Basil likes sun.");
  put("command-allowlist.json", JSON.stringify({ version: 1, rules: [{ id: "00000000-0000-4000-8000-000000000001", botId: bot.id, command: "make seeds", cwd: "/srv/garden", providerInstanceId: "claude" }] }));
  put("profile-learned.json", JSON.stringify({ learned: [{ id: "l1", text: "Likes tea", line: "- 2026-11-02 \u00b7 learned by Linnet \u00b7 Likes tea", botId: bot.id, botName: "Linnet", at: AT }], removed: [] }));
  writeFileSync(join(laptopC.dataDir, "memory-journal", `${bot.id}.rotated.ndjson.gz`), gzipSync("an earlier change\n"));
  const design = tripsDesign(bot.id), designs = new DesignStore(join(laptopC.dataDir, "designs")), designFiles = new KeptFiles(join(laptopC.dataDir, "designs"));
  const [picture, image, font] = [`${design.id}-${design.revision}.png`, "img_0123456789abcdef_1x1.png", "lora_5.2.8_400-normal_latin.woff2"];
  designs.save(bot.id, Buffer.from(JSON.stringify(design)), summaryOf(design));
  designs.savePicture(bot.id, picture, PNG);
  designs.setPicture(bot.id, design.id, { file: picture, w: 1, h: 1 });
  designFiles.save(bot.id, image, PNG);
  designFiles.save(bot.id, font, Buffer.from("a font"));
  const db = new DatabaseSync(join(laptopC.dataDir, "messages.db"));
  const notice = db.prepare("INSERT OR REPLACE INTO notification_log (id, at, kind, bot_id, bot_name, thread_id, title, body, read) VALUES (?, ?, 'done', ?, 'Linnet', ?, 'Linnet', 'The beds are ready.', 1)");
  notice.run("notice-read", AT, bot.id, bot.threadId);
  notice.run("notice-of-another-bot", AT, "another-bot", "another-chat");
  db.prepare("INSERT INTO standing_rules (owner, ident, message_id, created_at) VALUES (?, 'never dig on sunday', 'm1', ?)").run(bot.id, AT);
  db.close();
  await laptopC.start();

  const shows = async (server: LinkedServer) => {
    const page = (await messagesOn(server, bot.threadId)).find((message) => message.kind === "app");
    return {
      document: await ok(server, "GET", `bots/${bot.id}/documents/${document.id}`),
      design: await (await fetch(server.url + designPath(bot.id, design.id))).json(),
      designFiles: await Promise.all([designPicturePath(bot.id, picture), designFilePath(bot.id, image), designFilePath(bot.id, font)].map(async (path) => Buffer.from(await (await fetch(server.url + path)).arrayBuffer()))),
      page: (await ok(server, "GET", `threads/${bot.threadId}/messages/${page.id}/app`)).srcdoc.includes("<h1>Beds</h1>"),
      skillUse: JSON.parse(readFileSync(join(server.dataDir, "skill-curator.json"), "utf8")).bots[bot.id],
      history: (await ok(server, "GET", `bots/${bot.id}/history?full=1`)).rows,
    };
  };
  const before = await shows(laptopC);
  expect(before).toMatchObject({ document: { content: "Water at dawn.", by: "person", versions: [{ version: 1, by: "bot" }] }, page: true, design, designFiles: [PNG, PNG, Buffer.from("a font")], skillUse: { digging: { uses: 3, pinned: true } } });
  expect(before.history).toEqual(expect.arrayContaining([expect.objectContaining({ field: "soul", before: "Water the beds.", canRestore: true })]));

  const chats = (await botOn(laptopC, bot.id)).tasks.map((chat: TaskRecord) => chat.threadId);
  const places = placesHolding(laptopC.dataDir, bot.id, chats);
  expect(places.filter((place) => !BOT_PLACES[place])).toEqual([]);
  const goingAlong = places.filter((place) => BOT_PLACES[place]!.startsWith("goes along"));
  expect(goingAlong).toEqual(expect.arrayContaining(["workspaces/<bot>", "bots/<bot>", "bot-documents/<bot>", "designs/<bot>", "box-uploads/<bot>", "messages.db messages", "waits.json", "spend-caps.json", "connector-accounts.json", "messages.db tracked_tasks", "routines.json", "messages.db library_files"]));
  const { staysBehind } = await ok(laptopC, "GET", `device-moves/${bot.id}/plan?deviceId=${desktopF.id}`);
  expect(staysBehind.map((one: { kind: string }) => one.kind)).toEqual(["webhook", "browserSteps", "command"]);

  const left = broughtAlong(laptopC, bot.id, chats);
  expect(Object.keys(left).filter((place) => !Object.keys(left[place] as object).length)).toEqual(["messages.db tracked_task_links"]);
  await moved(bot.id, laptopC, desktopF);
  expect(broughtAlong(desktopF, bot.id, chats)).toEqual(left);
  expect([laptopC, desktopF].map((server) => broughtAlong(server, "another-bot", [])["messages.db notification_log"])).toEqual([[expect.stringContaining("notice-of-another-bot")], []]);
  expect(await shows(desktopF)).toEqual(before);
  const placesThere = placesHolding(desktopF.dataDir, bot.id, chats);
  expect(goingAlong.filter((place) => !placesThere.includes(place))).toEqual([]);
  expect(foldersOf(bot.id).filter((folder) => existsSync(join(laptopC.dataDir, folder)))).toEqual([]);
  expect(await ok(desktopF, "POST", `bots/${bot.id}/documents/${document.id}/restore`, { version: 1 })).toMatchObject({ content: "Water at noon.", version: 3 });

  const { card } = (await messagesOn(desktopF, bot.threadId)).find((message) => message.card?.skillRequest);
  await ok(desktopF, "POST", `threads/${bot.threadId}/respond`, { requestId: card.requestId, behavior: "allow", reviewedSha256: card.skillRequest.sha256 });
  const skills = async (server: LinkedServer) => ((await ok(server, "GET", `bots/${bot.id}/skills`)).skills as any[]).map(({ name, enabled, editable, uses, pinned }) => ({ name, enabled, editable, uses, pinned }));
  const learned = await skills(desktopF);
  expect(learned).toContainEqual(expect.objectContaining({ name: "watering", enabled: true, editable: true }));

  const leftAgain = broughtAlong(desktopF, bot.id, chats);
  await moved(bot.id, desktopF, laptopC);
  expect(broughtAlong(laptopC, bot.id, chats)).toEqual(leftAgain);
  expect(await skills(laptopC)).toEqual(learned);
  const { document: back, ...rest } = await shows(laptopC);
  const { document: _first, ...asBefore } = before;
  expect(rest).toEqual(asBefore);
  expect(back).toMatchObject({ content: "Water at noon.", version: 3, versions: [{ version: 2, by: "person" }, { version: 1, by: "bot" }] });
}, 240_000);

it("keeps what already lay in the bot's places on the new device: in place when the move fails, set aside and named when it arrives", async () => {
  const { bot } = await ok(laptopC, "POST", "bots", { name: "Redwing" });
  write(laptopC, bot.id, "plan.txt", "dig");
  mkdirSync(join(laptopC.dataDir, "task-workspaces", bot.id, "a-chat"), { recursive: true });
  writeFileSync(join(laptopC.dataDir, "task-workspaces", bot.id, "a-chat", "draft.txt"), "draft");
  const left = { [`workspaces/${bot.id}/prior.txt`]: "prior", [`task-workspaces/${bot.id}/old-chat/node_modules/a.js`]: "a", [`bot-documents/${bot.id}/d_0123456789ab.json`]: "{}" };
  const put = (server: LinkedServer) => { for (const [path, text] of Object.entries(left)) { mkdirSync(dirname(join(server.dataDir, path)), { recursive: true }); writeFileSync(join(server.dataDir, path), text); } };
  const held = (root: string) => Object.fromEntries(foldersOf(bot.id).filter((folder) => existsSync(join(root, folder))).flatMap((folder) => readdirSync(join(root, folder), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile()).map((entry) => [relative(root, join(entry.parentPath, entry.name)).split(sep).join("/"), readFileSync(join(entry.parentPath, entry.name), "utf8")])));
  const asideOn = (server: LinkedServer) => { const folder = join(server.dataDir, "set-aside-bots"); return existsSync(folder) ? readdirSync(folder).filter((name) => name.startsWith(bot.id)).map((name) => join(folder, name)) : []; };
  put(desktopF);

  const refuse = linked.wires[1]!.answerInstead(({ route }) => route === "bot-move-done", { status: 409, error: "Not now." });
  lettingThrough.push(refuse);
  await startMove(bot.id, laptopC, desktopF);
  await expect.poll(() => moveState(laptopC, bot.id), POLL).toBe("failed");
  await expect.poll(() => botOn(desktopF, bot.id), POLL).toBeUndefined();
  await expect.poll(() => held(desktopF.dataDir), POLL).toEqual(left);
  expect(asideOn(desktopF)).toEqual([]);
  refuse();

  await moved(bot.id, laptopC, desktopF);
  expect(existsSync(folderOf(desktopF, bot.id, "prior.txt"))).toBe(false);
  expect(readFileSync(folderOf(desktopF, bot.id, "plan.txt"), "utf8")).toBe("dig");
  const [aside] = asideOn(desktopF);
  expect(held(aside!)).toEqual(left);
  expect((await messagesOn(desktopF, bot.threadId)).filter((message) => JSON.stringify(message).includes(JSON.stringify(aside).slice(1, -1)))).toHaveLength(1);
}, 240_000);

it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("names the one folder that holds what already lay there, also when the new device could not clear a place at first", async () => {
  const { bot } = await ok(laptopC, "POST", "bots", { name: "Dunnock" });
  const documents = join(desktopF.dataDir, "bot-documents");
  const document = join("bot-documents", bot.id, "d_0123456789ab.json");
  mkdirSync(dirname(join(desktopF.dataDir, document)), { recursive: true });
  writeFileSync(join(desktopF.dataDir, document), "{}");
  const aside = join(desktopF.dataDir, "set-aside-bots");
  const setAside = () => (existsSync(aside) ? readdirSync(aside) : []).map((name) => join(aside, name)).filter((folder) => existsSync(join(folder, document)));
  chmodSync(documents, 0o555);
  try {
    await startMove(bot.id, laptopC, desktopF);
    await expect.poll(() => moveState(laptopC, bot.id), POLL).toBe("failed");
    expect([desktopF.dataDir, ...setAside()].filter((folder) => existsSync(join(folder, document))).length).toBeGreaterThan(0);
  } finally { chmodSync(documents, 0o755); }

  await moved(bot.id, laptopC, desktopF);
  const folders = setAside();
  expect(folders).toHaveLength(1);
  expect((await messagesOn(desktopF, bot.threadId)).filter((message) => JSON.stringify(message).includes(folders[0]!))).toHaveLength(1);
}, 240_000);

it("puts everything back after a stop in the middle of setting files aside or of putting them back", async () => {
  await laptopC.stop();
  const put = (path: string, text: string) => { mkdirSync(dirname(join(laptopC.dataDir, path)), { recursive: true }); writeFileSync(join(laptopC.dataDir, path), text); };
  const [settingAside, puttingBack] = ["stopped-setting-aside", "stopped-putting-back"];
  put(`set-aside-bots/First/workspaces/${settingAside}/plan.txt`, "moved");
  put(`bot-documents/${settingAside}/d.json`, "not moved yet");
  put(`workspaces/${puttingBack}/plan.txt`, "back");
  put(`workspaces/${puttingBack}/beds.txt`, "back too");
  put(`set-aside-bots/Second/workspaces/${puttingBack}/plan.txt`, "back");
  put(`set-aside-bots/Second/bot-documents/${puttingBack}/d.json`, "not back yet");
  const arrival = { from: desktopF.id, state: "arriving", at: AT };
  put("device-moves-in.json", JSON.stringify({ [settingAside]: { ...arrival, aside: "First" }, [puttingBack]: { ...arrival, aside: "Second", placesCleared: true, puttingBack: true } }));
  await laptopC.start();
  await expect.poll(() => JSON.parse(readFileSync(join(laptopC.dataDir, "device-moves-in.json"), "utf8")), POLL).toEqual({});
  const read = (path: string) => readFileSync(join(laptopC.dataDir, path), "utf8");
  expect([`workspaces/${settingAside}/plan.txt`, `bot-documents/${settingAside}/d.json`, `workspaces/${puttingBack}/plan.txt`, `workspaces/${puttingBack}/beds.txt`, `bot-documents/${puttingBack}/d.json`].map(read))
    .toEqual(["moved", "not moved yet", "back", "back too", "not back yet"]);
  expect(["First", "Second"].filter((name) => existsSync(join(laptopC.dataDir, "set-aside-bots", name)))).toEqual([]);
}, 120_000);

it("keeps the files of a bot an earlier version moved, on both devices", async () => {
  const { bot } = await ok(laptopC, "POST", "bots", { name: "Fieldfare" });
  write(laptopC, bot.id, "signin.txt", "left by the earlier version");
  const arriving = "earlier-arrival-0001";
  await laptopC.stop();
  writeFileSync(join(laptopC.dataDir, "bots.json"), JSON.stringify(botsOnDisk(laptopC).map((one) => (one.id === bot.id ? { ...one, movedTo: { team: { id: desktopF.id, name: "desktop-f" }, state: "moved", at: AT } } : one))));
  write(laptopC, arriving, "prior.txt", "prior");
  writeFileSync(join(laptopC.dataDir, "device-moves-in.json"), JSON.stringify({ [arriving]: { from: desktopF.id, state: "arriving", at: AT } }));
  await laptopC.start();
  const aside = join(laptopC.dataDir, "set-aside-bots");
  const kept = () => (existsSync(aside) ? readdirSync(aside, { recursive: true, withFileTypes: true }) : []).filter((entry) => entry.isFile() && [bot.id, arriving].some((id) => entry.parentPath.includes(id)) && entry.name.endsWith(".txt")).map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8")).sort();
  await expect.poll(kept, POLL).toEqual(["left by the earlier version", "prior"]);
  expect([bot.id, arriving].filter((id) => existsSync(folderOf(laptopC, id)))).toEqual([]);
}, 120_000);
