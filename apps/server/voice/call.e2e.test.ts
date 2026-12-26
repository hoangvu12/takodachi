// POSIX-gated: the fakes are shebang scripts.
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import type { CallFrame, CallStart, CallTurn } from "../../../packages/shared/voice-call.ts";
import type { LiveCallState, LiveClient } from "../../../packages/shared/wire.ts";
import { removeTempDir, waitForExit } from "../testing/cleanup.ts";
import { freePortBlock } from "../testing/ports.ts";
import { openSse } from "../testing/sse.ts";
import { STAND_IN_KEYS, type StandIn } from "./stand-in/call.ts";
import { startDeepgramStandIn, type DeepgramStandInCall } from "./stand-in/deepgram.ts";

const SERVER_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const FAKE_CLAUDE = join(SERVER_DIR, "testing", "fake-claude-cli.ts");
const FAKE_ACP = join(SERVER_DIR, "testing", "fake-acp-cli.ts");
const FAKE_CODEX = join(SERVER_DIR, "testing", "fake-codex-app-server.ts");
const REFUSED_KEY = "stand-in-refused-key";
const LONG_ANSWER = "The Falcon weighs nine hundred and eighty grams and costs one thousand four hundred dollars at two of the shops that I looked at today. The Heron weighs a little more than that and lasts for nineteen hours on one charge according to every review. The Wren is the cheapest one.";
const SHORT_ANSWER = "The Falcon is the lightest and the Wren the cheapest.";
const ALOUD_ANSWER = "The Falcon is the lighter one by far.";
const BACKGROUND_ANSWER = "The comparison is back and the Falcon wins.";
const posixOnly = describe.skipIf(process.platform === "win32");

type Card = { requestId?: string; answered?: string; answeredText?: string; answeredBy?: unknown };
type Line = { id: string; role: string; kind: string; text?: string; via?: string; callId?: string; steered?: boolean; replyToId?: string; card?: Card; call?: Record<string, unknown> };
type Bot = { id: string; threadId: string; name: string };

posixOnly("a call through a voice service", () => {
  let child: ChildProcess;
  let home = "";
  let base = "";
  let output = "";
  let service: StandIn<DeepgramStandInCall>;
  let release = "";
  let prompts = "";
  let refuseSteer = "";
  let toolCalls = "";
  let trace = "";

  const request = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(`${base}${path}`, {
      method, headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json().catch(() => null) as any };
  };
  const post = (path: string, body: unknown, headers?: Record<string, string>) => request("POST", path, body, headers);
  const get = async (path: string) => (await request("GET", path)).body;
  const createBot = async (instanceId = "claude", model = "claude-fake"): Promise<Bot> => {
    const { bot } = (await post("/api/bots", {})).body as { bot: Bot };
    expect((await request("PATCH", `/api/bots/${bot.id}`, { modelSelection: { instanceId, model }, approvalMode: "ask" })).status).toBe(200);
    return bot;
  };
  const lines = async (threadId: string): Promise<Line[]> => (await get(`/api/threads/${threadId}/messages`)).messages;
  const words = async (threadId: string, callId: string): Promise<CallTurn[]> =>
    (await request("GET", `/api/voice/call/${callId}/words?threadId=${threadId}`, undefined, { origin: base, "sec-fetch-site": "same-origin" })).body.turns;
  const isBusy = async (botId: string): Promise<boolean> => (await get("/api/bots")).bots.find((bot: { id: string; busy?: boolean }) => bot.id === botId)?.busy === true;
  const stop = async (botId: string) => {
    await expect.poll(async () => {
      if (await isBusy(botId)) await post(`/api/bots/${botId}/interrupt`, {});
      return isBusy(botId);
    }, { timeout: 20_000, interval: 500 }).toBe(false);
  };

  const joinSound = async (callId: string, { origin, session }: { origin: string; session?: string } = { origin: base }) => {
    const frames: CallFrame[] = [];
    let soundBytes = 0, playsUntil = 0, playing: Array<{ id: string; from: number }> = [];
    const tellHeard = (heard: typeof playing) => {
      playing = playing.filter((turn) => !heard.includes(turn));
      for (const { id, from } of heard) socket.send(JSON.stringify({ type: "heard", turn: id, ms: Math.max(0, Date.now() - from) }));
    };
    const socket = new WebSocket(`${base.replace("http", "ws")}/api/voice/call/${callId}/sound${session ? `?access_token=${session}` : ""}`, { origin });
    socket.on("message", (data, binary) => {
      if (binary) {
        const { length } = data as Buffer;
        soundBytes += length;
        playsUntil = Math.max(playsUntil, Date.now()) + length / 2 / 24;
        return;
      }
      const frame = JSON.parse(String(data)) as CallFrame;
      frames.push(frame);
      if (frame.type === "voice") playing.push({ id: frame.turn, from: Math.max(playsUntil, Date.now()) });
      if (frame.type === "voice-end") setTimeout(() => tellHeard(playing.filter(({ id }) => id === frame.turn)), playsUntil - Date.now());
      if (frame.type === "stop") {
        tellHeard(playing);
        playsUntil = 0;
      }
    });
    await new Promise<void>((resolve, reject) => { socket.once("open", resolve).once("error", reject); });
    const of = <T extends CallFrame["type"]>(type: T) => frames.filter((frame): frame is Extract<CallFrame, { type: T }> => frame.type === type);
    const hearsToTheEnd = async (part: string) => {
      await expect.poll(() => of("words").some(({ who, text, final }) => who === "bot" && final && text.includes(part)), { timeout: 20_000 }).toBe(true);
      await expect.poll(() => Date.now() > playsUntil + 500, { timeout: 10_000 }).toBe(true);
    };
    return { socket, of, hearsToTheEnd, soundBytes: () => soundBytes };
  };
  const startCall = async (bot: Bot, client: LiveClient = "desktop", headers?: Record<string, string>, from?: { origin: string; session: string }) => {
    const opening = service.nextCall();
    const started = await post("/api/voice/call/start", { botId: bot.id, threadId: bot.threadId, client }, headers);
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const line = await opening;
    const { call, sound } = started.body as Extract<CallStart, { call: LiveCallState }>;
    return { call, sound, line, page: await joinSound(call.callId, from), hangUp: () => post("/api/voice/call/end", { callId: call.callId }) };
  };
  const current = async () => (await get("/api/voice/call")).call as LiveCallState | null;

  beforeAll(async () => {
    for (const fake of [FAKE_CLAUDE, FAKE_ACP, FAKE_CODEX]) chmodSync(fake, 0o755);
    service = await startDeepgramStandIn();
    home = mkdtempSync(join(tmpdir(), "tako-call-"));
    release = join(home, "work.done");
    prompts = join(home, "prompts");
    refuseSteer = join(home, "refuse-steer");
    toolCalls = join(home, "tool-calls.json");
    trace = join(home, "trace.log");
    mkdirSync(prompts);
    mkdirSync(join(home, ".tako"));
    const routes = join(home, "text-routes.json");
    writeFileSync(routes, JSON.stringify({ "in the language the requests are written in.": "Bảng cửu chương sáu", [LONG_ANSWER]: SHORT_ANSWER }));
    const markers = join(home, "marker-replies.json");
    writeFileSync(markers, JSON.stringify({ "finished [thread id": BACKGROUND_ANSWER, "finished job ": BACKGROUND_ANSWER, "[Tako app: the voice call": "You asked me to look at a page, and I am on it.", "Weigh the laptops": `aloud: ${ALOUD_ANSWER}`, "WEIGH-THEM": "The Falcon is the lightest.", "compare the three laptops": "I have someone on it." }));
    const claude = { driver: "claudeAgent", config: { cli: FAKE_CLAUDE, permissionMode: "bypassPermissions" } };
    writeFileSync(join(home, ".tako", "config.json"), JSON.stringify({
      tts: { deepgramKey: STAND_IN_KEYS.good },
      features: { llmThreadTitles: false },
      instances: {
        claude: { ...claude, environment: { FAKE_CLAUDE_REPLIES: JSON.stringify(["Six times seven is 42."]), FAKE_CLAUDE_TEXT_ROUTES: routes, FAKE_CLAUDE_DUMP_DIR: prompts } },
        works: { ...claude, environment: {
          FAKE_CLAUDE_REPLIES: JSON.stringify([LONG_ANSWER]), FAKE_CLAUDE_TEXT_ROUTES: routes, FAKE_CLAUDE_RELEASE: release,
          FAKE_CLAUDE_TOOL_CALLS: JSON.stringify([{ name: "Bash", input: { command: "compare" }, hold: true }]),
        } },
        hands: { ...claude, environment: { FAKE_CLAUDE_MARKER_REPLIES: markers, FAKE_CLAUDE_TOOL_CALLS_FILE: toolCalls, FAKE_CLAUDE_REPLIES: JSON.stringify([BACKGROUND_ANSWER]) } },
        hangs: { driver: "grokAgent", environment: { FAKE_ACP_MODE: "hang" }, config: { cli: FAKE_ACP, fullAuto: true } },
        parked: { driver: "codex", environment: { FAKE_CODEX_MODE: "question", FAKE_CODEX_ASK_HOLD: "1", FAKE_CODEX_STEER_ERROR_FILE: refuseSteer }, config: { cli: FAKE_CODEX } },
        asks: { driver: "grokAgent", environment: { FAKE_ACP_MODE: "permission" }, config: { cli: FAKE_ACP, fullAuto: false } },
        questions: { driver: "grokAgent", environment: { FAKE_ACP_MODE: "question" }, config: { cli: FAKE_ACP, fullAuto: false } },
      },
    }));
    const port = await freePortBlock([0, 1]);
    base = `http://127.0.0.1:${port}`;
    child = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
      cwd: join(SERVER_DIR, "..", ".."),
      env: {
        TAKO_DISABLE_MODEL_CATALOG_FETCH: "1",
        ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
        HOME: home, USERPROFILE: home,
        TAKO_PORT: String(port), TAKO_WEBHOOK_PORT: String(port + 1),
        ...service.env, TAKO_VOICE_TRACE: trace, TAKO_DEV_TRUST_LOCAL_BROWSER: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout!.on("data", (chunk) => (output += chunk));
    child.stderr!.on("data", (chunk) => (output += chunk));
    const deadline = Date.now() + 90_000;
    for (;;) {
      const up = await fetch(`${base}/api/health`).then((response) => response.ok, () => false);
      if (up) break;
      if (Date.now() > deadline || child.exitCode !== null) throw new Error(`the server never came up. output:\n${output}`);
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }, 120_000);

  afterAll(async () => {
    if (child) await waitForExit(child, { signal: "SIGTERM" });
    await service?.stop();
    if (home) await removeTempDir(home);
  });

  beforeEach(() => rmSync(release, { force: true }));
  afterEach(async () => {
    const left = await current();
    if (left) await post("/api/voice/call/end", { callId: left.callId });
    writeFileSync(release, "");
    for (const { id, busy } of (await get("/api/bots")).bots as Array<{ id: string; busy?: boolean }>) if (busy) await post(`/api/bots/${id}/interrupt`, {});
  });

  it("hands a job over, goes on talking, and says the short version of the result when it comes", async () => {
    const bot = await createBot("works");
    const { call, sound, line, page, hangUp } = await startCall(bot);
    expect(call).toMatchObject({ botId: bot.id, threadId: bot.threadId, client: "desktop", service: "deepgram" });
    expect(sound).toEqual({ kind: "relay", outputRate: 24_000 });
    expect(line.settings!.agent.think.prompt).toContain(`You are ${bot.name}`);
    page.socket.send(Buffer.alloc(3_200));
    await line.until(() => line.microphoneBytes === 3_200);

    line.person("com pair the tree lab tops", { delegate: "Compare the Falcon, the Heron and the Wren." });
    const taken = await line.until(() => line.said("FunctionCallResponse")[0]);
    expect(taken).toMatchObject({ id: "fc_1", name: "delegate" });
    await expect.poll(() => isBusy(bot.id), { timeout: 20_000 }).toBe(true);
    const asked = (await lines(bot.threadId)).find((message) => message.role === "user")!;
    expect(asked).toMatchObject({ text: "Compare the Falcon, the Heron and the Wren.", via: "call", callId: call.callId });

    line.person("while you do that, tell me a joke", { say: "Why did the laptop cross the road?" });
    await page.hearsToTheEnd("Why did the laptop cross the road?");
    expect(page.soundBytes()).toBeGreaterThan(24_000);
    expect(line.said("InjectAgentMessage").filter(({ message }) => message === SHORT_ANSWER)).toEqual([]);
    expect(await isBusy(bot.id)).toBe(true);

    writeFileSync(release, "");
    await line.asksToSay(SHORT_ANSWER);
    expect((await lines(bot.threadId)).map(({ text }) => text)).toContain(LONG_ANSWER);
    expect(JSON.stringify(line.received)).not.toContain(LONG_ANSWER);
    expect(await hangUp()).toMatchObject({ status: 200, body: { call: { status: "ended", endReason: "hung-up" } } });
  }, 60_000);

  it("on Automatic goes by the languages of the chat, not by one short word heard in another, and still follows a real change", async () => {
    const bot = await createBot();
    for (const text of ["bạn kiểm tra lịch của mình ngày mai nhé", "please check what the weather is", "cảm ơn, còn cuối tuần thì sao?"]) {
      expect((await post(`/api/bots/${bot.id}/messages`, { text })).status).toBe(202);
      await expect.poll(() => isBusy(bot.id), { timeout: 20_000 }).toBe(false);
    }
    const { line, page } = await startCall(bot);
    const { listen, speak } = line.settings!.agent;
    expect(listen.provider.language_hints?.slice(0, 2)).toEqual(["vi", "en"]);
    expect(speak.provider.model).toMatch(/-vi$/);

    line.hearsLanguage = "gu";
    line.person("હેલો", { say: "Chào bạn." });
    await page.hearsToTheEnd("Chào bạn.");
    expect(line.said("UpdateSpeak")).toEqual([]);

    line.hearsLanguage = "fr";
    line.person("Est-ce qu'on peut parler français maintenant ?", { say: "Bien sûr." });
    await page.hearsToTheEnd("Bien sûr.");
    expect(line.said("UpdateSpeak").map((message) => message.speak.provider.model)).toEqual([expect.stringMatching(/-fr$/)]);
  }, 90_000);

  it("says what comes back from a background thread of the bot, long after the turn that was asked for ended", async () => {
    const bot = await createBot();
    const { body: hook } = await post("/api/webhooks", { name: "Laptop watch", prompt: "", botId: bot.id, delivery: "post" });
    const { line } = await startCall(bot);
    const landed = await fetch(hook.credential.url, {
      method: "POST", headers: { authorization: `Bearer ${hook.credential.secret}`, "content-type": "application/json" },
      body: JSON.stringify({ text: "The comparison is ready." }),
    });
    expect(landed.status).toBe(202);
    await line.asksToSay("The comparison is ready.");
  }, 60_000);

  it.each([
    ["a thread it opened on itself", () => ({ name: "start_thread", input: { title: "Laptops", message: "WEIGH-THEM" } })],
    ["another bot", (other: Bot) => ({ name: "coordinate_bots", input: { title: "Laptops", bot_ids: [other.id], message: "WEIGH-THEM" } })],
  ])("says the result of what the bot handed to %s, after having said that it did", async (_whom, tool) => {
    const bot = await createBot("hands"), other = await createBot("hands");
    writeFileSync(toolCalls, JSON.stringify([{ server: "agents", ...tool(other), for: "compare the three laptops" }]));
    const { line } = await startCall(bot);
    line.person("compare the three laptops", { delegate: "compare the three laptops" });
    await line.asksToSay("I have someone on it.");
    await line.asksToSay(BACKGROUND_ANSWER);
  }, 60_000);

  it("approves a request by voice, and the card says it was decided on the call", async () => {
    const bot = await createBot("asks", "fake-model");
    const { line, page } = await startCall(bot);
    line.person("run the check", { delegate: "Run the check" });
    await page.hearsToTheEnd("Yes or no?");
    line.person("yes", { delegate: "Yes" });
    const approved = async () => (await lines(bot.threadId)).find((message) => message.card?.requestId && message.card.answered === "allow")?.card;
    await expect.poll(approved, { timeout: 20_000 }).toMatchObject({ answeredBy: { kind: "loopback", via: "call" } });
    const { requestId } = (await approved())!;
    const decision = async () => (await get("/api/decisions")).decisions.find((row: { requestId?: string; decision: string }) => row.requestId === requestId && row.decision === "user-approved");
    await expect.poll(decision, { timeout: 10_000 }).toMatchObject({ via: "call" });
  }, 60_000);

  it("answers a bot's question by voice, says when an answer could not be used, and takes the next one", async () => {
    const bot = await createBot("questions", "fake-model");
    const { call, line, page } = await startCall(bot);
    line.person("ask me which color", { delegate: "Ask which color" });
    await page.hearsToTheEnd("Which color");
    const question = (await lines(bot.threadId)).find((message) => message.card?.requestId)!;
    const card = async () => (await lines(bot.threadId)).find((message) => message.id === question.id)?.card;

    line.person("Purple", { delegate: "Purple" });
    await page.hearsToTheEnd("I couldn't save your answer.");
    expect(await card()).not.toHaveProperty("answeredText");
    await expect.poll(() => isBusy(bot.id), { timeout: 5_000 }).toBe(false);

    line.person("Blue", { delegate: "Blue" });
    await expect.poll(card, { timeout: 10_000 }).toMatchObject({ answered: "answer", answeredText: "Blue", answeredBy: { kind: "loopback", via: "call" } });
    expect((await lines(bot.threadId)).find((message) => message.role === "user" && message.replyToId === question.id)).toMatchObject({ via: "call", callId: call.callId });
    expect(output).not.toContain("Blue");
  }, 60_000);

  it("keeps both sides' words on this computer, away from the bot and the log, and drops them with the chat", async () => {
    const bot = await createBot();
    const events = await openSse(`${base}/api/events`);
    const { call, line, page, hangUp } = await startCall(bot);
    line.person("good morning", { say: "Good morning, zebra lover." });
    await page.hearsToTheEnd("zebra");
    line.person("what is six times seven", { delegate: "Six times seven" });
    await page.hearsToTheEnd("42");
    line.person("thanks, giraffe", { say: "You are welcome, walrus." });
    await page.hearsToTheEnd("walrus");
    await hangUp();
    expect((await request("GET", `/api/voice/call/${call.callId}/words?threadId=${bot.threadId}`)).status, "a bot's own shell asks like this").toBe(403);
    const kept = await words(bot.threadId, call.callId);
    expect(kept.map(({ who, text }) => `${who}: ${text}`)).toEqual([
      "person: good morning", "bot: Good morning, zebra lover.", "person: what is six times seven",
      "bot: I'm on it.", "bot: Six times seven is 42.", "person: thanks, giraffe", "bot: You are welcome, walrus.",
    ]);
    const row = await events.until((frame) => frame.kind === "message" && frame.threadId === bot.threadId && frame.message?.kind === "call");
    events.close();
    expect(row.message).toMatchObject({ role: "bot", call: { callId: call.callId, botId: bot.id, client: "desktop", endReason: "hung-up" } });
    expect(JSON.stringify(events.frames)).not.toMatch(/zebra|walrus|giraffe/);

    expect((await post(`/api/bots/${bot.id}/messages`, { text: "and eight times seven?" })).status).toBe(202);
    const seenByEngine = () => readdirSync(prompts).filter((name) => name.endsWith(".json")).map((name) => readFileSync(join(prompts, name), "utf8")).join("\n");
    await expect.poll(seenByEngine, { timeout: 20_000 }).toContain("and eight times seven?");
    expect(seenByEngine()).not.toMatch(/zebra|walrus|giraffe/);
    expect(output).not.toMatch(/zebra|walrus|giraffe|six times seven/i);
    await stop(bot.id);

    const next = await startCall(bot);
    expect(JSON.stringify(next.line.settings!.agent.context.messages)).toContain("Six times seven is 42.");
    expect(JSON.stringify(next.line.settings!.agent.context.messages)).not.toContain("Call with");
    await next.hangUp();

    expect(existsSync(join(home, ".tako", "call-words", bot.threadId))).toBe(true);
    expect((await request("DELETE", `/api/bots/${bot.id}`)).status).toBeLessThan(300);
    await expect.poll(() => existsSync(join(home, ".tako", "call-words", bot.threadId)), { timeout: 10_000 }).toBe(false);
  }, 90_000);

  it("keeps only what was heard when the person talks over the voice", async () => {
    const bot = await createBot();
    const { call, line, page, hangUp } = await startCall(bot);
    const story = "one two three four five six seven eight nine ten";
    line.person("tell me a story", { say: story, seconds: 4 });
    await expect.poll(page.soundBytes, { timeout: 5_000 }).toBe(4 * 24_000 * 2);
    line.person("stop");
    await expect.poll(() => page.of("stop").length, { timeout: 2_000 }).toBe(1);
    const kept = async () => (await words(bot.threadId, call.callId)).find(({ who }) => who === "bot")?.text;
    await expect.poll(kept, { timeout: 5_000 }).toMatch(/^one\b/);
    expect(story.startsWith((await kept())!)).toBe(true);
    expect((await kept())!.length).toBeLessThan(story.length);
    await hangUp();
  }, 40_000);

  it("keeps nothing of a result that still waited behind the voice the person talked over", async () => {
    const { call, line, page, hangUp } = await startCall(await createBot());
    line.say("one two three four five six seven eight nine ten", 8);
    line.say("The result is in.");
    await expect.poll(() => page.of("voice-end").length, { timeout: 5_000 }).toBe(2);
    line.person("stop");
    await expect.poll(() => page.of("stop").length, { timeout: 2_000 }).toBe(1);
    await hangUp();
    const said = (await words(call.threadId, call.callId)).filter(({ who }) => who === "bot").map(({ text }) => text);
    expect(said).toEqual([expect.stringMatching(/^one two(?!.* ten)/)]);
  }, 30_000);

  it.each([[401, "key"], [402, "allowance"]] as const)("with a saved key the service answers with %i, says the trouble is %s, and leaves the line free and no row", async (status, trouble) => {
    const bot = await createBot();
    service.answerGoodKeyWith(status);
    try {
      expect(await post("/api/voice/call/start", { botId: bot.id, client: "desktop" })).toMatchObject({ status: 502, body: { trouble, service: "deepgram" } });
      expect(await current()).toBeNull();
      expect((await lines(bot.threadId)).filter(({ kind }) => kind === "call")).toEqual([]);
    } finally {
      service.answerGoodKeyWith(null);
    }
  }, 30_000);

  it("says nothing is set up before a key is saved", async () => {
    const bot = await createBot();
    const saveKey = async (deepgramKey: string) => expect((await request("PUT", "/api/config", { tts: { deepgramKey } })).status).toBe(200);
    await saveKey("");
    try {
      expect(await post("/api/voice/call/start", { botId: bot.id, client: "desktop" })).toMatchObject({ status: 409, body: { trouble: "nothing-set-up" } });
    } finally {
      await saveKey(STAND_IN_KEYS.good);
    }
  }, 30_000);

  it("gives a call's sound to no other website open in a browser here", async () => {
    const { call } = await startCall(await createBot());
    const other = new WebSocket(`${base.replace("http", "ws")}/api/voice/call/${call.callId}/sound`, { origin: "https://elsewhere.example" });
    await expect(new Promise((resolve, reject) => { other.once("open", resolve).once("error", reject); })).rejects.toThrow(/40[13]/);
  });

  it("lets the phone app's page hear and be heard with its own session, and no page without one", async () => {
    const { payload } = (await post("/api/mobile/pairing", { companion: [{ url: "http://192.168.1.4:8810", kind: "lan", priority: 30 }] })).body;
    const phone = (await post("/api/mobile/redeem", { secret: payload.grant.secret, attemptId: "call-e2e-0001", device: { name: "A phone", platform: "ios" } })).body as { token: string };
    const app = { origin: "capacitor://localhost" };
    const { call, line, page } = await startCall(await createBot(), "ios", { ...app, authorization: `Bearer ${phone.token}` }, { ...app, session: phone.token });
    line.say("Hello from the call.");
    await page.hearsToTheEnd("Hello from the call.");
    page.socket.send(Buffer.alloc(320));
    await line.until(() => line.microphoneBytes === 320);
    const stranger = new WebSocket(`${base.replace("http", "ws")}/api/voice/call/${call.callId}/sound`, app);
    await expect(new Promise((resolve, reject) => { stranger.once("open", resolve).once("error", reject); })).rejects.toThrow(/40[13]/);
    expect(output).not.toContain(phone.token);
  }, 30_000);

  it("when the service breaks during a call, the page hears why and the chat keeps the call's row", async () => {
    const bot = await createBot();
    const { call, line, page } = await startCall(bot);
    line.giveUp();
    await expect.poll(() => page.of("ended"), { timeout: 5_000 }).toEqual([{ type: "ended", trouble: "service" }]);
    expect(await current()).toBeNull();
    await expect.poll(async () => (await lines(bot.threadId)).find(({ kind }) => kind === "call")?.call, { timeout: 5_000 }).toMatchObject({ callId: call.callId, endReason: "error" });
  }, 30_000);

  it("when the line drops during a call, the page hears why, the call is held, and going on with it leaves one row in the chat", async () => {
    const bot = await createBot();
    const { call, line, page, hangUp } = await startCall(bot);
    line.drop();
    await expect.poll(() => page.of("ended"), { timeout: 5_000 }).toEqual([{ type: "ended", trouble: "network" }]);
    expect(await current()).toMatchObject({ callId: call.callId, status: "live", paused: true });
    expect((await lines(bot.threadId)).filter(({ kind }) => kind === "call")).toEqual([]);
    const again = await post("/api/voice/call/start", { botId: bot.id, threadId: bot.threadId, client: "desktop", callId: call.callId });
    expect(again.body).toMatchObject({ call: { callId: call.callId, status: "live" } });
    expect((await current())?.paused).toBeUndefined();
    await hangUp();
    await expect.poll(async () => (await lines(bot.threadId)).filter(({ kind }) => kind === "call").map((row) => row.call?.callId), { timeout: 5_000 }).toEqual([call.callId]);
  }, 30_000);

  it("tells the page its line is alive as soon as it joins", async () => {
    const { page, hangUp } = await startCall(await createBot());
    const answered = once(page.socket, "pong");
    page.socket.ping();
    await answered;
    expect(page.of("alive")).toContainEqual({ type: "alive" });
    await hangUp();
  }, 30_000);

  it("tells a working key from a refused and an empty one, saved or pasted", async () => {
    const check = async (key?: string) => (await post("/api/voice/services/deepgram/check", key ? { key } : {})).body;
    expect(await check()).toEqual({ ok: true });
    expect(await check(REFUSED_KEY)).toMatchObject({ ok: false, reason: "refused" });
    expect(await check(STAND_IN_KEYS.empty)).toMatchObject({ ok: false, reason: "allowance" });
    expect((await post("/api/voice/services/nobody/check", {})).status).toBe(404);
  });

  it("lists its services with what they can do, and saves the choice", async () => {
    const { services } = await get("/api/voice/services");
    expect(services).toEqual(expect.arrayContaining([expect.objectContaining({ id: "deepgram" })]));
    const { voices } = await get("/api/voice/services/deepgram/voices");
    expect(voices.length).toBeGreaterThan(10);
    expect((await request("PATCH", "/api/voice/settings", { callService: "deepgram", language: "de" })).body.voice).toMatchObject({ callService: "deepgram", language: "de" });
    expect((await get("/api/config")).voice).toMatchObject({ callService: "deepgram", language: "de" });
    const bot = await createBot();
    const german = await startCall(bot);
    expect(german.line.settings!.agent.speak.provider.model).toMatch(/-de$/);
    await german.hangUp();
    expect((await request("PATCH", "/api/voice/settings", { language: "auto" })).status).toBe(200);
  }, 30_000);

  it("lets the running call follow a new voice and speed picked for its bot", async () => {
    const bot = await createBot();
    const { line, hangUp } = await startCall(bot);
    const { voices } = await get("/api/voice/services/deepgram/voices") as { voices: Array<{ id: string; languages: string[] }> };
    const picked = voices.filter(({ languages }) => languages.includes("en")).at(-1)!.id;
    expect((await request("PATCH", `/api/bots/${bot.id}`, { voices: { deepgram: picked }, voiceSpeed: "1.25" })).status).toBe(200);
    await line.until(() => line.said("UpdateSpeak").find(({ speak }) => speak.provider.model === picked && speak.provider.speed === 1.25));
    await hangUp();
  }, 30_000);

  it("gives a typed link to the bot and to the voice, and a job from the voice on top of it", async () => {
    const link = "https://example.com/spring?ref=a_b&size=2%20px#top";
    const bot = await createBot();
    const { line, page } = await startCall(bot);
    line.person("I will give you this link, can you check how it looks", { say: "Sure, send it over." });
    await page.hearsToTheEnd("send it over");
    const typed = await post(`/api/bots/${bot.id}/messages`, { text: link, sendId: "typed-on-a-call-1" });
    expect(typed.body).toMatchObject({ ok: true, message: { role: "user", text: link } });
    await line.asksToSay(link);
    await line.asksToSay("Six times seven is 42.");
    line.handsOver(`Say how the page at ${link} looks.`);
    await expect.poll(async () => (await lines(bot.threadId)).filter(({ role }) => role === "user").map(({ text, via }) => [text, via]), { timeout: 20_000 })
      .toEqual([[link, undefined], [`Say how the page at ${link} looks.`, "call"]]);
    expect((await get(`/api/search?q=${encodeURIComponent("Say how the page")}`)).hits).toEqual([]);
  }, 60_000);

  it("gives the bot a job handed over right before the hang-up, and the note about the end after it", async () => {
    const bot = await createBot("hands");
    const { line, hangUp } = await startCall(bot);
    line.person("which one is lighter", { delegate: "Weigh the laptops" });
    await line.until(() => line.said("FunctionCallResponse")[0]);
    await hangUp();
    await expect.poll(async () => (await lines(bot.threadId)).filter(({ role, kind }) => kind === "text" && role !== "system").slice(1).map(({ text }) => text), { timeout: 20_000 })
      .toEqual(["Weigh the laptops", ALOUD_ANSWER, "You asked me to look at a page, and I am on it."]);
  }, 60_000);

  it("says on the call what the bot sends there and keeps it out of the unread chat, then wakes the bot when the call ends", async () => {
    const bot = await createBot("hands");
    const { call, line, hangUp } = await startCall(bot);
    line.person("which one is lighter", { delegate: "Weigh the laptops" });
    await line.asksToSay(ALOUD_ANSWER);
    expect((await lines(bot.threadId)).filter(({ role, text }) => role === "bot" && text === ALOUD_ANSWER)).toEqual([expect.objectContaining({ via: "call", callId: call.callId })]);
    await expect.poll(() => isBusy(bot.id), { timeout: 20_000 }).toBe(false);
    await hangUp();
    await expect.poll(async () => (await lines(bot.threadId)).filter(({ role, kind, via }) => role === "bot" && kind === "text" && !via).map(({ text }) => text), { timeout: 20_000 })
      .toContain("You asked me to look at a page, and I am on it.");
    expect((await lines(bot.threadId)).filter(({ role }) => role === "user").map(({ text }) => text)).toEqual(["Weigh the laptops"]);
  }, 60_000);

  it("holds one call at a time and says which", async () => {
    const bot = await createBot();
    const { call, hangUp } = await startCall(bot, "web");
    const second = await post("/api/voice/call/start", { botId: bot.id, client: "ios" });
    expect(second).toMatchObject({ status: 409, body: { trouble: "busy", activeCall: { callId: call.callId, client: "web" } } });
    expect(await hangUp()).toMatchObject({ status: 200, body: { call: { callId: call.callId, status: "ended" } } });
  }, 30_000);

  it("ends a phone's call, and refuses it another, once the companion says it was unpaired", async () => {
    const bot = await createBot();
    const phone = { "x-tako-companion": "1", "x-tako-companion-device": "phone-e2e" };
    const { call, line } = await startCall(bot, "ios", phone);
    expect(await post("/api/voice/device-revoked", {}, { ...phone, "x-tako-companion-device": "phone-other" })).toEqual({ status: 200, body: { call: null } });
    expect(await post("/api/voice/device-revoked", {}, phone)).toMatchObject({ status: 200, body: { call: { callId: call.callId } } });
    await line.until(() => line.closed, 5_000).catch(() => expect(line.closed).toBe(true));
    expect((await post("/api/voice/call/start", { botId: bot.id, client: "ios" }, phone)).status).toBe(401);
  }, 40_000);

  it("shows a spoken request at once while the bot works on something it cannot be steered in", async () => {
    const bot = await createBot("hangs", "fake-model");
    expect((await post(`/api/bots/${bot.id}/messages`, { text: "first" })).status).toBe(202);
    await expect.poll(() => isBusy(bot.id), { timeout: 20_000 }).toBe(true);
    const { call, line, hangUp } = await startCall(bot);
    line.person("spell the word banana", { delegate: "Spell banana." });
    const shown = async () => (await lines(bot.threadId)).find(({ text }) => text === "Spell banana.");
    await expect.poll(shown, { timeout: 20_000 }).toMatchObject({ role: "user", via: "call", callId: call.callId, steered: true });
    await stop(bot.id);
    await line.asksToSay("The result is in the chat.");
    expect(output).not.toMatch(/banana/i);
    await hangUp();
  }, 60_000);

  it("keeps the call's id on a spoken request the engine refuses to take into its turn", async () => {
    writeFileSync(refuseSteer, "refuse until this test ends");
    const { instances } = await get("/api/instances") as { instances: Array<{ instanceId: string; models: { default: string } }> };
    const bot = await createBot("parked", instances.find(({ instanceId }) => instanceId === "parked")!.models.default);
    expect((await post(`/api/bots/${bot.id}/messages`, { text: "first" })).status).toBe(202);
    await expect.poll(async () => (await lines(bot.threadId)).some(({ card }) => card?.requestId), { timeout: 20_000 }).toBe(true);
    const { call, line, hangUp } = await startCall(bot);
    line.person("steer these queued words", { delegate: "Queued words." });
    await expect.poll(async () => (await lines(bot.threadId)).find(({ text }) => text === "Queued words."), { timeout: 20_000 })
      .toMatchObject({ steered: true, via: "call", callId: call.callId });
    rmSync(refuseSteer);
    await stop(bot.id);
    await hangUp();
  }, 60_000);

  it("names a finished call from what was asked on it when generated titles are on", async () => {
    const titles = async (on: boolean) => expect((await request("PATCH", "/api/config", { features: { llmThreadTitles: on } })).status).toBe(200);
    const askAndHangUp = async () => {
      const bot = await createBot();
      const { call, line, hangUp } = await startCall(bot);
      line.person("sáu lần bảy là mấy", { delegate: "Sáu nhân bảy là bao nhiêu?" });
      await line.asksToSay("42");
      await hangUp();
      return async () => (await lines(bot.threadId)).find((message) => message.call?.callId === call.callId)?.call?.title;
    };
    const untitled = await askAndHangUp();
    await titles(true);
    try {
      const titled = await askAndHangUp();
      await expect.poll(titled, { timeout: 15_000 }).toBe("Bảng cửu chương sáu");
      expect(await untitled()).toBeUndefined();
    } finally {
      await titles(false);
    }
  }, 90_000);

  it("leaves none of a call's words behind when its chat is deleted during it", async () => {
    const bot = await createBot();
    const { line, page } = await startCall(bot);
    line.person("good morning", { say: "Good morning to you." });
    await page.hearsToTheEnd("Good morning to you.");
    const folder = join(home, ".tako", "call-words", bot.threadId);
    expect(existsSync(folder)).toBe(true);
    expect((await request("DELETE", `/api/bots/${bot.id}`)).status).toBeLessThan(300);
    await expect.poll(current, { timeout: 5_000 }).toBeNull();
    expect(existsSync(folder)).toBe(false);
  }, 40_000);

  it("ends, with no row and no error, when the bot is deleted during it", async () => {
    const bot = await createBot();
    const events = await openSse(`${base}/api/events`);
    const { call } = await startCall(bot);
    expect((await request("DELETE", `/api/bots/${bot.id}`)).status).toBeLessThan(300);
    const ended = await events.until((frame) => frame.kind === "live.call" && frame.call?.callId === call.callId && frame.call?.status === "ended", 20_000);
    expect(ended.call.endReason).toBe("deleted");
    expect(events.frames.some((frame) => frame.kind === "message" && frame.message?.kind === "call")).toBe(false);
    expect(await current()).toBeNull();
    events.close();
  }, 40_000);

  it("lets no key and nothing that was said into the log, the list of messages or an answer", async () => {
    const { line, hangUp } = await startCall(await createBot());
    line.person("what is six times seven", { delegate: "Six times seven" });
    await line.asksToSay("42");
    await hangUp();
    await post("/api/voice/services/deepgram/check", { key: REFUSED_KEY });
    const traced = readFileSync(trace, "utf8");
    expect(traced).toMatch(/\+\d+ ms in FunctionCallRequest/);
    expect(output).toMatch(/\[call\] ended bot=\S+ service=deepgram client=desktop seconds=\d+ .*end=hung-up/);
    const answers = JSON.stringify([await get("/api/config"), await get("/api/voice/services"), await get("/api/voice/call")]);
    for (const key of [STAND_IN_KEYS.good, REFUSED_KEY]) for (const said of [output, traced, answers]) expect(said).not.toContain(key);
    for (const said of [output, traced]) expect(said).not.toMatch(/times seven/i);
  }, 40_000);

  it("tells a service that cannot be reached from a refused key", async () => {
    const bot = await createBot();
    await service.stop();
    expect(await post("/api/voice/call/start", { botId: bot.id, client: "desktop" })).toMatchObject({ status: 502, body: { trouble: "network", service: "deepgram" } });
    expect((await post("/api/voice/services/deepgram/check", {})).body).toEqual({ ok: false, reason: "unreachable" });
  }, 40_000);
});
