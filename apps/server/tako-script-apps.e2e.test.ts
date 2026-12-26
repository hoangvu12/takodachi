import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it } from "vite-plus/test";

import { runControlTako } from "../../scripts/control-tako.ts";
import { removeTempDir } from "./testing/cleanup.ts";
import { fakeAgentBrowser } from "./testing/fake-agent-browser.ts";
import { startFakeApps, type FakeApps } from "./testing/fake-apps.ts";
import { launchRestartableServer, type RestartableServer } from "./testing/restartable-server.ts";

type Bot = { id: string; threadId: string };
interface Card { requestId: string; title: string; subtitle: string; tool?: string; answered?: string; revision?: number; email?: unknown; forScript?: true; scriptList?: { items: Array<{ title: string; text: string; state?: string }> } }

const root = mkdtempSync(join(tmpdir(), "tako-script-apps-"));
const calls = join(root, "calls.json"), results = join(root, "results.jsonl");
let apps: FakeApps, browser: Awaited<ReturnType<typeof fakeAgentBrowser>>, server: RestartableServer;

beforeAll(async () => {
  apps = await startFakeApps();
  browser = await fakeAgentBrowser("https://accounts.example.com/login");
  server = await launchRestartableServer({ env: { TAKO_APP_CATALOG_DIR: apps.catalogDir, ...browser.env }, instances: {
    claude: { driver: "claudeAgent", displayName: "Fixture Claude", config: { cli: join(import.meta.dirname, "testing", "fake-claude-cli.ts") },
      environment: { FAKE_CLAUDE_TOOL_CALLS_FILE: calls, FAKE_CLAUDE_TOOL_RESULTS: results } },
  } });
  for (const app of ["gmail", "googlecalendar", "slack"]) await api(`/api/connectors/apps/${app}/key`, { body: { values: apps.key } }, 201);
}, 120_000);

afterAll(async () => {
  await server?.close();
  await browser?.close();
  await apps?.close();
  await removeTempDir(root);
}, 60_000);

beforeEach(() => { apps.calls.length = 0; });

async function api<T = any>(path: string, init: { method?: string; body?: unknown } = {}, expected = 200): Promise<T> {
  const response = await fetch(`${server.url}${path}`, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: { "content-type": "application/json", origin: server.url, "sec-fetch-site": "same-origin" },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const body = await response.json().catch(() => null);
  expect(response.status, `${path}: ${JSON.stringify(body)}`).toBe(expected);
  return body as T;
}

async function create(name: string, settings: Record<string, unknown> = {}): Promise<Bot> {
  const { bot } = await api("/api/bots", { body: { name, modelSelection: { instanceId: "claude", model: "claude-sonnet-5" } } }, 201);
  await api(`/api/bots/${bot.id}`, { method: "PATCH", body: { approvalMode: "ask", composio: true, browserProfile: "guest", ...settings } });
  return { id: bot.id, threadId: bot.threadId };
}

async function script(bot: Bot, code: string): Promise<{ ok: boolean; text: string }> {
  writeFileSync(calls, JSON.stringify([{ server: "agents", name: "run_tako_script", input: { script: code } }]));
  rmSync(results, { force: true });
  await runControlTako(["send", "--bot", bot.id, "--task", bot.threadId, "--text", "Run it.", "--url", server.url]);
  await expect.poll(() => existsSync(results), { timeout: 40_000 }).toBe(true);
  writeFileSync(calls, "[]");
  const { ok, content } = JSON.parse(readFileSync(results, "utf8")) as { ok: boolean; content: Array<{ text: string }> | string };
  return { ok, text: typeof content === "string" ? content : content.map((part) => part.text).join("\n") };
}

const cards = async (bot: Bot): Promise<Card[]> =>
  (await api<{ messages: Array<{ card?: Card }> }>(`/api/threads/${bot.threadId}/messages?limit=100`)).messages.flatMap(({ card }) => card ? [card] : []);
const answer = (bot: Bot, { requestId, revision }: Card, behavior: "allow" | "deny") => api(`/api/threads/${bot.threadId}/respond`, { body: { requestId, behavior, ...(revision ? { revision } : {}) } });
const ran = () => apps.calls.map(({ app, action, input }) => [app, action, input]);

const letter = (to: string) => ({ receiver: [to], subject: "Friday", body: `Dear ${to.split("@")[0]}`, body_type: "plain_text" });
const runs = (app: string, action: string, input: unknown) => `await tako("run_app_action", ${JSON.stringify({ app, action, input })})`;

it("reads an app's own data, changes it after one yes, and sends and deletes only after the yes on the list", async () => {
  apps.answer = ({ action }) => action === "slack_list_channels" ? [{ id: "C1", name: "general" }] : { ok: true };
  const ada = await create("Ada");
  const running = script(ada, `
    const [channel] = ${runs("slack", "slack_list_channels", {})};
    for (const title of ["Mon", "Tue"]) await tako("run_app_action", { app: "googlecalendar", action: "google_calendar_create_event", input: { title } });
    return [channel.name, ${runs("gmail", "gmail_send_email", letter("bo@example.test"))}, ${runs("gmail", "gmail_send_email", letter("cy@example.test"))}, ${runs("slack", "slack_delete_message", { ts: "17" })}];`);
  await expect.poll(async () => (await cards(ada)).length, { timeout: 40_000 }).toBe(1);
  const [change] = await cards(ada);
  expect(change).toMatchObject({ forScript: true, subtitle: expect.stringContaining('"Mon"') });
  await answer(ada, change!, "allow");
  const { ok, text } = await running;
  expect(ok, text).toBe(true);
  expect(text).toContain('Returned: ["general",{"queued":true},{"queued":true},{"queued":true}]');
  expect(ran()).toEqual([["slack", "slack_list_channels", {}], ["googlecalendar", "google_calendar_create_event", { title: "Mon" }], ["googlecalendar", "google_calendar_create_event", { title: "Tue" }]]);

  const [, list, ...more] = await cards(ada);
  expect(more).toEqual([]);
  expect(list!.scriptList!.items).toEqual([
    { title: "Send an email from Gmail", text: expect.stringMatching(/To bo@example\.test\nSubject Friday\n\nDear bo/) },
    { title: "Send an email from Gmail", text: expect.stringMatching(/To cy@example\.test\nSubject Friday\n\nDear cy/) },
    { title: "Delete Message in Slack", text: expect.stringContaining('"ts": "17"') },
  ]);
  apps.calls.length = 0;
  await answer(ada, list!, "allow");
  await expect.poll(async () => (await cards(ada))[1]!.scriptList!.items.map(({ state }) => state), { timeout: 30_000 }).toEqual(["done", "done", "done"]);
  expect(ran()).toEqual([["gmail", "gmail_send_email", letter("bo@example.test")], ["gmail", "gmail_send_email", letter("cy@example.test")], ["slack", "slack_delete_message", { ts: "17" }]]);
}, 120_000);

it("puts a script's only email on the usual card, where the person can still change it", async () => {
  const eli = await create("Eli");
  const { ok, text } = await script(eli, `return ${runs("gmail", "gmail_send_email", letter("bo@example.test"))};`);
  expect(ok, text).toBe(true);
  const [card, ...more] = await cards(eli);
  expect(more).toEqual([]);
  expect(card).toMatchObject({ title: "Send this email?", email: { to: ["bo@example.test"], subject: "Friday" } });
  expect(ran()).toEqual([]);
}, 90_000);

it("sends messages at once where the bot has full access", async () => {
  const fay = await create("Fay", { approvalMode: "full" });
  const { ok, text } = await script(fay, `for (const words of ["one", "two"]) await tako("run_app_action", { app: "slack", action: "slack_post_message", input: { channel: "C1", text: words } });`);
  expect(ok, text).toBe(true);
  expect(ran()).toEqual([["slack", "slack_post_message", { channel: "C1", text: "one" }], ["slack", "slack_post_message", { channel: "C1", text: "two" }]]);
  expect(await cards(fay)).toEqual([]);
}, 90_000);

it("changes nothing in an app the bot may only read", async () => {
  const gus = await create("Gus", { connectorScopes: { apps: { googlecalendar: "read" } } });
  const { ok, text } = await script(gus, `${runs("googlecalendar", "google_calendar_create_event", { title: "Mon" })};`);
  expect(ok).toBe(false);
  expect(text).toContain("only read in Google Calendar");
  expect(ran()).toEqual([]);
}, 90_000);

it.skipIf(process.platform === "win32")("works in the bot's browser", async () => {
  await api("/api/config", { method: "PATCH", body: { features: { browser: true } } });
  const ida = await create("Ida");
  const { ok, text } = await script(ida, `
    await tako("agent_browser_eval", { script: "document.querySelector('#email').value = 'ida'" });
    return await tako("agent_browser_get_url");`);
  expect(ok, text).toBe(true);
  expect(text).toContain("https://accounts.example.com/login");
  expect(browser.page.field("#email").value).toBe("ida");
}, 90_000);
