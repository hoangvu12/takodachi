import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";

import { json, readBody } from "../harness/http.ts";
import type { RequestAuth } from "../request-auth.ts";
import { PASS } from "./table.ts";
import { createTakoScriptRoute } from "./tako-script.ts";

const ROUTINES = Array.from({ length: 42 }, (_, index) => ({ id: `r${index}`, name: `Routine ${index}`, enabled: index % 7 !== 0 }));
const FACTS = `${"The tide table is on the harbour wall. ".repeat(1_000)}Last fact.`;
let server: Server;
let base: string;
let live: boolean;
let statusShown: string;

beforeEach(async () => {
  live = true;
  statusShown = "";
  server = createServer(async (req, res) => {
    const url = new URL(req.url!, base);
    if (url.pathname === "/api/internal/triggers") return json(res, 200, { triggers: ROUTINES });
    if (url.pathname === "/api/internal/memory/recall") return json(res, 200, { text: FACTS });
    if (url.pathname === "/api/internal/engine-limits") return json(res, 200, { text: "{}" });
    if (url.pathname === "/api/internal/tool-timing") {
      live = false;
      return json(res, 200, { ok: true });
    }
    const route = createTakoScriptRoute({ turn: { env: { TAKO_HARNESS_URL: base, TAKO_COMMS_TOKEN: "turn", TAKO_BOT_ID: "b", TAKO_THREAD_ID: "t" } }, botName: "Atlas", showList: () => "", showStatus: (status) => { statusShown = status; }, live: () => live, readBody: () => readBody(req) });
    if (await route({ req, res, url, path: url.pathname, method: req.method!, auth: {} as RequestAuth, json, readBody }) === PASS) json(res, 404, { error: "no such endpoint" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));

async function run(script: string): Promise<string> {
  const answer = await fetch(`${base}/api/internal/tako-script`, { method: "POST", body: JSON.stringify({ script }) });
  return ((await answer.json()) as { content: Array<{ text: string }> }).content[0]!.text;
}

it("gives a script the whole of an answer too long for the model", async () => {
  expect(await run(`const text = await tako("recall_memory", { query: "tide" }); return [text.length, text.slice(-10)];`))
    .toContain(`Returned: [${FACTS.length},"Last fact."]`);
});

it("gives a script a bot's automations as data", async () => {
  expect(await run(`
    const { triggers } = await tako("trigger_info");
    return [triggers.length, triggers.filter((routine) => routine.enabled).length, triggers.at(-1).name];`)).toContain('Returned: [42,36,"Routine 41"]');
});

it("ends a script at its next call once the turn is over", async () => {
  expect(await run(`for (;;) { try { await tako("usage_limits"); } catch {} }`))
    .toBe("The turn ended, so the script was stopped.\nSteps:\n1. tako usage_limits: done\n2. tako usage_limits: refused");
});

it("shows the status line a script sets", async () => {
  await run(`await tako("set_status", { status: "counting boats" });`);
  expect(statusShown).toBe("counting boats");
});
