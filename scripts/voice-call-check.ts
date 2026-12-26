#!/usr/bin/env -S node --experimental-strip-types
import { execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";

import { KOKORO_RATE, LocalVoiceEngine } from "../apps/server/local-voice/engine.ts";
import { ModelStore } from "../apps/server/local-voice/models.ts";
import { encodeWav } from "../apps/server/local-voice/wav.ts";
import { findChrome, launchPipeChrome } from "../apps/server/testing/chrome-pipe.ts";
import { removeTempDir, waitForExit } from "../apps/server/testing/cleanup.ts";
import { freePortBlock } from "../apps/server/testing/ports.ts";
import { AGENT_NAME } from "../apps/server/voice/elevenlabs-agents.ts";
import { createResampler } from "../apps/server/voice/resample.ts";
import { MIC_RATE, STAND_IN_KEYS, VOICE_RATE, type Reaction, type ScriptedTurn, type StandIn } from "../apps/server/voice/stand-in/call.ts";
import { startDeepgramStandIn } from "../apps/server/voice/stand-in/deepgram.ts";
import { startElevenLabsStandIn } from "../apps/server/voice/stand-in/elevenlabs.ts";
import { startGeminiStandIn } from "../apps/server/voice/stand-in/gemini.ts";
import { SETTINGS_SENT } from "../apps/server/voice/stand-in/settings-sent.ts";
import type { ElevenLabsAgent, ElevenLabsAgentState, ModelUse, RefusedModel, VoiceModels, VoiceServiceId, VoiceServiceStatus } from "../packages/shared/voice-services.ts";
import { verificationServerArgs, verificationServerEnvironment } from "./control-tako.ts";
import { probeModel } from "./testing/voice-model-probe.ts";
import { callTap, type CallMark, type TurnSound, type VoiceSound } from "./testing/voice-call-tap.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const { values: opts } = parseArgs({ options: { service: { type: "string", default: "deepgram" }, real: { type: "boolean", default: false }, recording: { type: "string" }, "natural-voice": { type: "string" }, ui: { type: "string" }, chrome: { type: "string" },
  "answering-model": { type: "string" }, "voice-model": { type: "string" }, pause: { type: "string" }, words: { type: "string" }, refused: { type: "boolean", default: false }, probe: { type: "boolean", default: false } } });
const picks = Object.entries({ answering: opts["answering-model"], voice: opts["voice-model"] }).filter((pick): pick is [ModelUse, string] => pick[1] !== undefined);
const words = opts.words?.split(",").map((word) => word.trim()).filter(Boolean);
if (opts.probe && (picks.length || opts.refused)) throw new Error("--probe takes its models from the service's list");
if (opts.refused && !picks.length) throw new Error("--refused needs --answering-model or --voice-model");

const SERVICES: Partial<Record<VoiceServiceId, { keySetting: string; startStandIn(script: readonly ScriptedTurn[]): Promise<StandIn> }>> = {
  deepgram: { keySetting: "TAKO_DEEPGRAM_API_KEY", startStandIn: startDeepgramStandIn },
  gemini: { keySetting: "TAKO_GEMINI_API_KEY", startStandIn: startGeminiStandIn },
  elevenlabs: { keySetting: "TAKO_TTS_KEY", startStandIn: startElevenLabsStandIn },
};

const LINES: Array<{ at: number; words: string; reaction: Reaction }> = [
  { at: 3, words: "Hi, can you hear me?", reaction: { say: "Yes, I can hear you." } },
  { at: 9, words: "Find three laptops under one kilo and write me a short comparison.", reaction: { delegate: "Find three laptops under one kilo and compare them" } },
  { at: 19, words: "What's eighteen percent of two hundred and forty?", reaction: { say: "Forty-three point two.", seconds: 4.1 } },
  { at: 27, words: "Tell me a long story about the sea.", reaction: { say: "Once upon a time there was a sea.", seconds: 25 } },
];
const PROBE_LINE = LINES[1]!;
const TALK_OVER = { words: "Okay, that's enough, thank you.", reaction: { say: "All right." } };
const COMPARISON = "The Falcon weighs nine hundred and eighty grams and costs one thousand four hundred dollars at two of the shops that I looked at today. The Heron weighs a little more than that and lasts for nineteen hours on one charge according to every review. The Wren is the cheapest one.";
const SHORT_COMPARISON = "The Falcon is the lightest and the Wren the cheapest.";
const ANSWER_WAIT_S = 15, TALK_OVER_AFTER_S = 2, PAUSE_BEFORE_RESULT_S = 5, RESULT_S = 10;
const MAX_SILENCE_MS = 200, MAX_HEARD_ERROR_MS = 100, METER_ERROR_MS = 20, TIME_TO_NOTICE_MS = 1_000;

const key = opts.real ? process.env.TAKO_VOICE_REAL_KEY : STAND_IN_KEYS.good;
delete process.env.TAKO_VOICE_REAL_KEY;
if (!key) throw new Error("--real needs a key in TAKO_VOICE_REAL_KEY");
const serviceId = opts.service as VoiceServiceId, service = SERVICES[serviceId];
if (!service) throw new Error(`--service takes ${Object.keys(SERVICES).join(", ")}`);
if (!opts.real) process.env.TAKO_TEST_SERVER_ENTRY = join(ROOT, "scripts/testing/server-on-this-computer-only.ts");
const chromePath = opts.chrome ?? findChrome();
if (!chromePath && !opts.probe) throw new Error("no Chrome found: pass --chrome PATH");

const printed: string[] = [];
for (const stream of [process.stdout, process.stderr]) {
  const write = stream.write;
  stream.write = function (this: typeof stream, ...args: unknown[]) {
    printed.push(String(args[0]));
    return Reflect.apply(write, this, args);
  } as typeof write;
}

function pcmOf(wav: Buffer): { rate: number; samples: Buffer } {
  const data = wav.indexOf("data");
  return { rate: wav.readUInt32LE(24), samples: wav.subarray(data + 8) };
}

type PersonVoice = (words: string) => Promise<Buffer>;

const robotVoice: PersonVoice = async (words) => execFileSync("espeak-ng", ["-v", "en-us", "-s", "150", "--stdout", words], { maxBuffer: 1 << 26 });

async function naturalVoice(modelsDir: string): Promise<PersonVoice> {
  const models = new ModelStore({ dir: modelsDir });
  await models.ensure();
  const engine = new LocalVoiceEngine(models);
  return async (words) => Buffer.from(encodeWav(await engine.speak(words, "am_michael", 1), KOKORO_RATE));
}

async function spokenWav(voice: PersonVoice, lines: ReadonlyArray<{ at: number; words: string }>): Promise<Buffer> {
  const spoken: Array<{ at: number; rate: number; samples: Buffer }> = [];
  for (const { at, words } of lines) spoken.push({ at, ...pcmOf(await voice(words)) });
  const { rate } = spoken[0]!, last = spoken.at(-1)!;
  const wav = Buffer.alloc(44 + last.at * rate * 2 + last.samples.length);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  for (const { at, samples } of spoken) samples.copy(wav, 44 + at * rate * 2);
  return wav;
}

function secondsOf(wav: Buffer): number {
  return pcmOf(wav).samples.length / wav.readUInt32LE(28);
}

async function buildPage(outDir: string): Promise<string> {
  const { build } = await import("vite");
  await build({ configFile: join(ROOT, "vite.config.ts"), logLevel: "error", mode: "production", build: { outDir, emptyOutDir: true, reportCompressedSize: false, chunkSizeWarningLimit: 100_000 } });
  return outDir;
}

const work = mkdtempSync(join(tmpdir(), "tako-voice-call-"));
const cleanups: Array<() => Promise<unknown>> = [];
const recording = opts.recording ?? join(work, "person.wav");
const release = join(work, "job.done"), trace = join(work, "service.log"), serverLog = join(work, "server.log"), dataDir = join(work, "data");

async function startServer(staticDir: string, addresses: NodeJS.ProcessEnv): Promise<string> {
  const routes = join(work, "text-routes.json");
  writeFileSync(routes, JSON.stringify({ [COMPARISON]: SHORT_COMPARISON }));
  mkdirSync(join(dataDir, "tmp"), { recursive: true });
  writeFileSync(join(dataDir, "config.json"), JSON.stringify({
    features: { smartSetupChoices: false, llmThreadTitles: false }, language: "en",
    instances: { claude: {
      driver: "claudeAgent", config: { cli: join(ROOT, "apps/server/testing/fake-claude-cli.ts"), permissionMode: "bypassPermissions" },
      environment: {
        FAKE_CLAUDE_REPLIES: JSON.stringify([COMPARISON]), FAKE_CLAUDE_TEXT_ROUTES: routes, FAKE_CLAUDE_RELEASE: release,
        FAKE_CLAUDE_TOOL_CALLS: JSON.stringify([{ name: "Bash", input: { command: "compare" }, hold: true }]),
      },
    } },
  }));
  const port = await freePortBlock([0, 1]), url = `http://127.0.0.1:${port}`;
  const env = {
    ...verificationServerEnvironment(process.env, dataDir, port), ...addresses,
    TAKO_STATIC_DIR: staticDir, TAKO_NO_TEST_BOTS: "1", TAKO_VOICE_TRACE: trace, [service!.keySetting]: key,
  };
  const log = openSync(serverLog, "a", 0o600);
  const child = spawn(process.execPath, verificationServerArgs(env), { cwd: ROOT, env, stdio: ["ignore", log, log] });
  closeSync(log);
  cleanups.unshift(() => waitForExit(child, { signal: "SIGTERM" }));
  for (const deadline = Date.now() + 60_000; ; await sleep(100)) {
    if (await fetch(`${url}/api/health`).then(({ ok }) => ok, () => false)) return url;
    if (child.exitCode !== null || Date.now() > deadline) throw new Error(`the server did not start:\n${readFileSync(serverLog, "utf8").slice(-2_000)}`);
  }
}

async function askServer<Answer>(url: string, method: string, path: string, body?: object): Promise<Answer> {
  const response = await fetch(`${url}/api/voice/${path}`, { method, ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) });
  if (!response.ok) throw new Error(`the server answered ${response.status} to ${method} ${path}: ${(await response.text()).slice(0, 300)}`);
  return await response.json() as Answer;
}

async function takoAgentsListed(url: string): Promise<string[]> {
  const { agents, trouble } = await askServer<{ agents?: ElevenLabsAgent[]; trouble?: string }>(url, "GET", "elevenlabs/agents");
  if (!agents) throw new Error(`ElevenLabs did not list the account's agents: ${trouble}`);
  return agents.filter(({ name }) => name === AGENT_NAME).map(({ id }) => id);
}

async function turnElevenLabsCallsOn(url: string): Promise<void> {
  if ((await takoAgentsListed(url)).length) throw new Error("this ElevenLabs account already has an agent named Tako, so nothing was made and no call was held");
  let made: string | undefined;
  cleanups.unshift(async () => {
    const removed = await askServer<ElevenLabsAgentState>(url, "DELETE", "elevenlabs/tako-agent").then(({ refused }) => refused?.reason, String);
    let listed = [""];
    for (let look = 0; listed.length && look < 5; look += 1) {
      if (look) await sleep(2_000);
      listed = await takoAgentsListed(url).catch((error: unknown) => [String(error)]);
    }
    if (removed || listed.length) throw new Error(`NOT EVERYTHING WAS REMOVED FROM THE ELEVENLABS ACCOUNT (${removed ?? "still listed"}). Remove by hand the agent ${[made, ...listed].filter(Boolean).join(", ")} and its tools delegate and end_call`);
    if (made) console.log(`${new Date().toISOString()} agent removed ${made}`);
  });
  const { agent, refused } = await askServer<ElevenLabsAgentState>(url, "PUT", "elevenlabs/agent", { whose: "tako" });
  if (!agent) throw new Error(`ElevenLabs made no agent: ${refused?.reason}`);
  made = agent.id;
  console.log(`${new Date().toISOString()} agent made ${made}`);
}

interface Expected { models: Partial<Record<ModelUse, string>>; pause: boolean; words: readonly string[] }

async function chooseSettings(url: string): Promise<Expected> {
  const patch = { ...(picks.length ? { models: { [serviceId]: Object.fromEntries(picks) } } : {}), ...(opts.pause ? { pause: opts.pause } : {}), ...(words ? { words } : {}) };
  if (Object.keys(patch).length) await askServer(url, "PATCH", "settings", patch);
  const expected: Expected = { models: {}, pause: false, words: [] };
  for (const [use, id] of picks) {
    const list = await askServer<VoiceModels>(url, "GET", `services/${serviceId}/models/${use}`);
    if (!("models" in list)) throw new Error(`the ${use} model is set in the agent`);
    expected.models[use] = list.inUse;
    console.log(`${use} model: picked ${id}, the call asks for ${list.inUse}${list.dropped ? " (the picked one is not in the service's list)" : ""}${list.trouble ? ` (the service's list could not be read: ${list.trouble})` : ""}`);
    if (list.dropped) console.log(`its list: ${list.models.map((model) => model.id).join(", ")}`);
  }
  const { acts } = (await askServer<{ services: VoiceServiceStatus[] }>(url, "GET", "services")).services.find(({ id }) => id === serviceId)!;
  if (opts.pause) console.log(`pause: ${opts.pause}${acts.pause ? "" : " (no effect here)"}`);
  if (words) console.log(`words: ${words.length}${acts.wordsInCalls ? "" : " (no effect here)"}`);
  return { ...expected, pause: acts.pause && opts.pause !== undefined && opts.pause !== "normal", words: acts.wordsInCalls ? words ?? [] : [] };
}

function settingsArrived(standIn: StandIn, expected: Expected): Array<[string, Outcome]> {
  const call = standIn.calls.at(-1);
  if (!call) return [["the service was sent the settings: it got no call", "FAIL"]];
  const { model, voiceModel, pause, words: sent } = SETTINGS_SENT[serviceId](call, standIn);
  const answering = String(model).replace("models/", "");
  return [
    ...(expected.models.answering ? [[`the service was asked for the answering model ${answering}`, outcome(answering === expected.models.answering)] as [string, Outcome]] : []),
    ...(expected.models.voice ? [[`the service was asked for the voice model ${voiceModel}`, outcome(voiceModel === expected.models.voice)] as [string, Outcome]] : []),
    ...(expected.pause ? [[`the service was sent the pause ${JSON.stringify(pause)}`, outcome(pause !== undefined && pause !== "normal")] as [string, Outcome]] : []),
    ...(expected.words.length ? [[`the service was sent the words ${JSON.stringify(sent)}`, outcome(isDeepStrictEqual(sent, expected.words))] as [string, Outcome]] : []),
  ];
}

function timesKeyWasWritten(): number {
  const files = readdirSync(work, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  return [printed.join(""), ...files.map(({ parentPath, name }) => readFileSync(join(parentPath, name), "latin1"))].reduce((times, text) => times + text.split(key!).length - 1, 0);
}

const PRESET = { "tako-analytics-opt-out": "1", "tako-email-gate": "skipped", "tako-simple-mode-prompt": "1", "grok-move-2026-11": "1", "tako-advanced-mode": "0" };

const TROUBLE = 'document.querySelector("[data-call-trouble]")';

interface ChatMessage { kind: string; role: string; at: number; via?: string; call?: unknown }

async function holdCall(url: string, talkOver: Buffer): Promise<{ marks: CallMark[]; sound: VoiceSound; talkOverAt: number | null; answerDueAt: number; chat: ChatMessage[] }> {
  const chrome = await launchPipeChrome(chromePath!, [
    "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${recording}%noloop`,
    "--autoplay-policy=no-user-gesture-required", "--window-size=1280,800",
  ]);
  cleanups.unshift(() => chrome.close());
  const page = await chrome.page();
  await page.beforeLoad(`for (const [name, value] of Object.entries(${JSON.stringify(PRESET)})) localStorage.setItem(name, value); ${callTap}`);
  await page.navigate(url);
  const shows = async (look: string, seconds: number): Promise<boolean> => {
    for (const deadline = Date.now() + seconds * 1000; Date.now() < deadline; await sleep(100)) if (await page.evaluate<boolean>(`Boolean(${look})`).catch(() => false)) return true;
    return false;
  };
  const until = async (what: string, look: string, seconds: number) => {
    if (!await shows(look, seconds)) throw new Error(`the page never showed ${what}; it shows: ${(await page.evaluate<string>("document.body.innerText")).slice(0, 500)}`);
  };
  const button = (name: string) => `[...document.querySelectorAll("button")].find((button) => button.getAttribute("aria-label")?.startsWith(${JSON.stringify(name)}))`;
  await until("a call button", button("Call "), 30);
  await page.evaluate(`${button("Call ")}.click()`);
  await until("an open microphone or a trouble", `callMarks.some(({ what }) => what === "microphone-open") || ${TROUBLE}`, 20);
  const fails = await shows(TROUBLE, secondsOf(readFileSync(recording)));
  let talkOverAt: number | null = null;
  if (!fails && await shows(`callMarks.some(({ what, at }) => what === "voice" && at > callMarks.findLast(({ what, loud }) => what === "person" && loud).at)`, ANSWER_WAIT_S)) {
    await sleep(TALK_OVER_AFTER_S * 1000);
    talkOverAt = Date.now();
    await page.evaluate(`sayIntoMicrophone(${JSON.stringify(talkOver.toString("base64"))})`);
    await sleep(secondsOf(talkOver) * 1000);
  }
  if (!fails) await sleep(PAUSE_BEFORE_RESULT_S * 1000);
  const answerDueAt = Date.now();
  writeFileSync(release, "");
  if (!fails) await sleep(RESULT_S * 1000);
  const trouble = await page.evaluate<{ kind: string; text: string } | null>(`${TROUBLE} && { kind: ${TROUBLE}.dataset.callTrouble, text: ${TROUBLE}.innerText.replace(/\\s+/g, " ") }`);
  if (trouble) console.log(`the page shows trouble: ${trouble.kind}: ${trouble.text}`);
  else await page.evaluate(`${button("Hang up")}.click()`);
  await sleep(1_500);
  const { bots: [bot] } = await (await fetch(`${url}/api/bots?messages=0`)).json() as { bots: Array<{ threadId: string }> };
  const { messages } = await (await fetch(`${url}/api/threads/${bot!.threadId}/messages`)).json() as { messages: ChatMessage[] };
  return { marks: await page.evaluate<CallMark[]>("callMarks"), sound: await page.evaluate<VoiceSound>("voiceSound"), talkOverAt, answerDueAt, chat: messages };
}

function describe(mark: CallMark): string {
  switch (mark.what) {
    case "microphone-open": return "microphone open";
    case "not-started": return `server: no call: ${JSON.stringify(mark.refusal)}`;
    case "person": return `microphone ${mark.loud ? "loud" : "quiet"}`;
    case "voice": return `voice audible for ${Math.round(mark.until - mark.at)} ms`;
    case "heard": return `told the server ${mark.ms} ms of ${mark.turn} were heard`;
    case "frame": return `server: ${[mark.type, mark.turn, mark.who, mark.final && "final", mark.who === "person" && JSON.stringify(mark.text), mark.speaking !== undefined && (mark.speaking ? "started" : "stopped"), mark.trouble, mark.refusedModel && JSON.stringify(mark.refusedModel)].filter(Boolean).join(" ")}`;
  }
}

function fromFirstToLastSound({ audibleSamples }: TurnSound, playedMs: number): number {
  const end = playedMs / 1000 * VOICE_RATE, played = audibleSamples.filter(({ from }) => from < end), last = played.at(-1);
  return last ? Math.round((Math.min(last.until, end) - played[0]!.from) / VOICE_RATE * 1000) : 0;
}

function heardTurns(marks: CallMark[], sound: VoiceSound) {
  return marks.flatMap((heard) => {
    if (heard.what !== "heard") return [];
    const frame = (type: string) => marks.find((mark) => mark.what === "frame" && mark.type === type && mark.turn === heard.turn);
    const began = frame("voice")!, stop = frame("stop");
    const audible = marks.filter((mark) => mark.what === "voice").filter((mark) => mark.at >= began.at && mark.at < heard.at);
    if (!audible.length) return [];
    const { until } = audible.at(-1)!;
    const person = stop && marks.findLast((mark) => mark.what === "person" && mark.loud && mark.at <= stop.at);
    const measured = Math.round(until - audible[0]!.at), turn = sound[heard.turn]!, span = (playedMs: number) => fromFirstToLastSound(turn, playedMs);
    return [{
      told: heard.ms, audibleInTold: span(heard.ms), measured,
      right: heard.ms <= Math.ceil(turn.samples / VOICE_RATE * 1000) && measured >= span(heard.ms - MAX_HEARD_ERROR_MS) - METER_ERROR_MS && measured <= span(heard.ms + MAX_HEARD_ERROR_MS) + METER_ERROR_MS,
      stoppedAfterItsEnd: Boolean(stop && stop.at > heard.at),
      ...(stop && person ? { cut: { afterPerson: Math.round(until - person.at), afterStop: Math.round(until - stop.at) } } : {}),
    }];
  });
}

function answeredWhileWorking(marks: CallMark[], workFrom: number, workUntil: number): boolean {
  const spoke = marks.find((mark) => mark.what === "person" && mark.loud && mark.at > workFrom);
  return Boolean(spoke && marks.some((mark) => mark.what === "voice" && mark.at > spoke.at && mark.at < workUntil));
}

type Outcome = "ok" | "FAIL" | "not tried";
const outcome = (ok: boolean): Outcome => ok ? "ok" : "FAIL";

function modelRefused(marks: CallMark[]): RefusedModel | undefined {
  return marks.map((mark) => mark.what === "not-started" ? mark.refusal.refusedModel : mark.what === "frame" ? mark.refusedModel : undefined).find(Boolean);
}

function talkedOver(marks: CallMark[], talkOverAt: number | null): [string, Outcome] {
  const what = "the voice was talked over";
  if (talkOverAt === null) return [`${what}: no voice answered the last line`, "FAIL"];
  const person = marks.find((mark) => mark.what === "person" && mark.loud && mark.at >= talkOverAt);
  if (!person) return [`${what}: the microphone carried no line`, "FAIL"];
  const voice = marks.findLast((mark) => mark.what === "frame" && mark.type === "voice" && mark.at < person.at) as Extract<CallMark, { what: "frame" }>;
  const stop = marks.find((mark) => mark.what === "frame" && mark.type === "stop" && mark.turn === voice.turn);
  if (stop) return [what, stop.at >= person.at ? "ok" : "FAIL"];
  const ended = marks.find((mark) => mark.what === "heard" && mark.turn === voice.turn);
  if (ended && ended.at < person.at + TIME_TO_NOTICE_MS) return [`${what}: it ended by itself ${ended.at < person.at ? "before the person began" : `${Math.round(ended.at - person.at)} ms after the person began`}`, "not tried"];
  return [what, "FAIL"];
}

async function everyModelWorks(url: string, person: PersonVoice, standIn: StandIn | null): Promise<boolean> {
  const list = await askServer<VoiceModels>(url, "GET", `services/${serviceId}/models/answering`);
  if (!("models" in list) || list.trouble) throw new Error(`${serviceId} gave no list of its models`);
  const refusing = standIn && list.models.at(-1)!.id;
  if (refusing) standIn.listedButRefused.add(refusing);
  const { rate, samples } = pcmOf(await person(PROBE_LINE.words)), line = createResampler(rate, MIC_RATE)(samples);
  let asExpected = true;
  for (const { id } of list.models) {
    const { outcome: came, detail } = await probeModel({ url, service: serviceId, model: id, line, trace });
    console.log(`${came.padEnd(12)} ${id}  ${detail}`);
    asExpected &&= came === (id === refusing ? "refused" : "worked");
  }
  if (refusing) console.log(`The stand-in was told to refuse ${refusing}, and nothing else`);
  return asExpected;
}

async function callWorks(url: string, standIn: StandIn | null, talkOver: Buffer, expected: Expected): Promise<boolean> {
  const { marks, sound, talkOverAt, answerDueAt, chat } = await holdCall(url, talkOver);
  marks.sort((a, b) => a.at - b.at);
  const opened = (marks.find(({ what }) => what === "microphone-open") ?? marks[0])!.at;
  console.log("\nThe page, from the microphone opening");
  for (const mark of marks) console.log(`+${Math.round(mark.at - opened)} ms ${describe(mark)}`);

  const heard = heardTurns(marks, sound);
  const refused = modelRefused(marks);
  if (refused) console.log(`\n${serviceId} refused the ${refused.use} model ${refused.id} (${refused.name})`);
  const checks: Array<[string, Outcome]> = opts.refused ? [
    ["the call was refused and the picked model named", outcome(picks.some(([use, id]) => refused?.use === use && refused.id === id))],
  ] : [
    ...(standIn ? settingsArrived(standIn, expected) : []),
    ["the task reached the bot", outcome(chat.some(({ via }) => via === "call"))],
    ["the bot's answer is in the chat", outcome(chat.some(({ role, kind }) => role === "bot" && kind === "text"))],
    ["the call left its line in the chat", outcome(chat.some(({ call }) => call))],
    ["the voice answered the person while the bot worked", outcome(answeredWhileWorking(marks, chat.find(({ via }) => via === "call")?.at ?? Infinity, answerDueAt))],
    talkedOver(marks, talkOverAt),
    ["no voice was stopped after its end", outcome(!heard.some(({ stoppedAfterItsEnd }) => stoppedAfterItsEnd))],
    ...heard.flatMap(({ cut, told, audibleInTold, measured, right }): Array<[string, Outcome]> => [
      ...(cut ? [[`silent ${cut.afterPerson} ms after the person began, ${cut.afterStop} ms after the server said stop`, outcome(cut.afterStop <= MAX_SILENCE_MS)] as [string, Outcome]] : []),
      [`${told} ms told as heard, ${audibleInTold} ms of them from the first to the last sound, ${measured} ms audible`, outcome(right)],
    ]),
  ];
  console.log("\nChecks");
  for (const [what, result] of checks) console.log(`${result.padEnd(4)} ${what}`);
  if (!opts.refused) console.log(`Every check of the sound applies to ${opts.service}: each is taken at the page, after the service's own messages.`);
  return !checks.some(([, result]) => result === "FAIL");
}

let failed = false;
try {
  const voice = opts["natural-voice"] ? await naturalVoice(opts["natural-voice"]) : robotVoice;
  if (!opts.recording && !opts.probe) writeFileSync(recording, await spokenWav(voice, LINES));
  const talkOver = await spokenWav(voice, [{ at: 0, words: TALK_OVER.words }]);
  const page = opts.ui ?? (opts.probe ? join(work, "no-page") : await buildPage(join(work, "ui")));
  const standIn = opts.real ? null : await service.startStandIn(opts.probe ? [PROBE_LINE] : [...LINES, TALK_OVER]);
  if (standIn) cleanups.unshift(() => standIn.stop());
  if (opts.refused) for (const [, id] of picks) standIn?.listedButRefused.add(id);
  const url = await startServer(page, standIn?.env ?? {});
  if (opts.service === "elevenlabs") await turnElevenLabsCallsOn(url);
  const expected = await chooseSettings(url);
  failed = !await (opts.probe ? everyModelWorks(url, voice, standIn) : callWorks(url, standIn, talkOver, expected));
} catch (error) {
  console.error(String(error));
  failed = true;
}
if (existsSync(trace) && !opts.probe) console.log(`\nThe service's messages\n${readFileSync(trace, "utf8")}`);
for (const cleanup of cleanups) {
  await cleanup().catch((error: unknown) => {
    console.error(String(error));
    failed = true;
  });
}
const calls = existsSync(serverLog) ? [...readFileSync(serverLog, "utf8").matchAll(/\[call\] ended .* seconds=(\d+)/g)].map(([, seconds]) => Number(seconds)) : [];
console.log(calls.length ? `Calls: ${calls.length}, connected for ${calls.reduce((sum, seconds) => sum + seconds, 0)} s` : "The server recorded no call");
const keyWritten = timesKeyWasWritten();
console.log(`The key's text is in the printout and the files of this run ${keyWritten} times`);
await removeTempDir(work);
if (keyWritten) failed = true;
process.exit(failed ? 1 : 0);
