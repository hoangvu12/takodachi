import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { VOICE_LANGUAGE_CODES } from "../../../packages/shared/voice-chat.ts";
import { VOICE_SERVICE_IDS, type VoiceServiceId } from "../../../packages/shared/voice-services.ts";
import type { VoiceConfig } from "./config.ts";
import type { CallService, OpenCall, ServiceEvent } from "./contract.ts";
import { agentInUse, createElevenLabsAgents, type AgentInUse } from "./elevenlabs-agents.ts";
import { baseLanguage, ELEVENLABS_LANGUAGES, FLUX_LANGUAGES, GEMINI_LANGUAGES, XAI_LANGUAGES } from "./languages.ts";
import { createCallServices } from "./registry.ts";
import { STAND_IN_KEYS, type Message, type StandIn } from "./stand-in/call.ts";
import { startDeepgramStandIn } from "./stand-in/deepgram.ts";
import { addOwnAgent, startElevenLabsStandIn } from "./stand-in/elevenlabs.ts";
import { startGeminiStandIn } from "./stand-in/gemini.ts";
import { startOpenAiStandIn } from "./stand-in/openai.ts";
import { SETTINGS_SENT } from "./stand-in/settings-sent.ts";
import { startXaiStandIn } from "./stand-in/xai.ts";
import type { TypedInChat } from "./typed-in-chat.ts";

const OFFER = "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=mid:0\r\na=setup:actpass\r\n";
const typed = (text: string): TypedInChat => ({ text, pictures: [] });
const SPOKEN = new Set<ServiceEvent["type"]>(["person-words", "voice-words"]);

const stops: Array<() => Promise<unknown> | void> = [];
afterEach(async () => { for (const stop of stops.splice(0).reverse()) await stop(); });

const using = async <One extends StandIn>(starting: Promise<One>): Promise<One> => {
  const standIn = await starting;
  stops.push(() => standIn.stop());
  return standIn;
};
const serviceAt = (id: VoiceServiceId, standIn: StandIn, agent: AgentInUse | null = null, trace?: string): CallService =>
  createCallServices({ elevenLabsAgent: () => agent, env: { ...standIn.env, ...(trace ? { TAKO_VOICE_TRACE: trace } : {}) } }).find((one) => one.id === id)!;

async function elevenLabsWithItsAgent() {
  const standIn = await using(startElevenLabsStandIn());
  let made: VoiceConfig = {};
  await createElevenLabsAgents({
    apiUrl: standIn.env.TAKO_ELEVENLABS_CALLS_API!, key: () => STAND_IN_KEYS.good, saved: () => ({}),
    save: async (patch) => { made = patch; },
  }).use({ whose: "tako" });
  return { standIn, service: serviceAt("elevenlabs", standIn, agentInUse(made)) };
}

const kits: Record<VoiceServiceId, () => Promise<{ standIn: StandIn; service: CallService }>> = {
  deepgram: async () => { const standIn = await using(startDeepgramStandIn()); return { standIn, service: serviceAt("deepgram", standIn) }; },
  gemini: async () => { const standIn = await using(startGeminiStandIn()); return { standIn, service: serviceAt("gemini", standIn) }; },
  elevenlabs: elevenLabsWithItsAgent,
  openai: async () => { const standIn = await using(startOpenAiStandIn()); return { standIn, service: serviceAt("openai", standIn) }; },
  xai: async () => { const standIn = await using(startXaiStandIn()); return { standIn, service: serviceAt("xai", standIn) }; },
};

const LANGUAGE_SENT: Record<VoiceServiceId, { published: readonly string[]; refused: readonly string[]; in(received: Message): string | undefined }> = {
  deepgram: { published: FLUX_LANGUAGES, refused: ["ar-EG", "ar-SA", "ar-AE", "th"], in: ({ agent }) => agent.listen.provider.model === "flux-general-en" ? "en" : agent.listen.provider.language_hints?.[0] },
  gemini: { published: GEMINI_LANGUAGES, refused: [], in: ({ setup }) => setup.generationConfig.speechConfig.languageCode },
  elevenlabs: { published: ELEVENLABS_LANGUAGES, refused: [], in: ({ conversation_config_override: { agent } }) => agent.language },
  openai: { published: [], refused: [], in: () => undefined },
  xai: { published: XAI_LANGUAGES, refused: [], in: ({ session }) => session.audio.input.transcription.language_hint },
};

const CHATTER: Record<VoiceServiceId, Message> = {
  deepgram: { type: "LatencyReport" },
  gemini: { usageMetadata: { totalTokenCount: 1 } },
  elevenlabs: { type: "vad_score", vad_score_event: { vad_score: 0.02 } },
  openai: { type: "session.usage.updated" },
  xai: { type: "ping" },
};

const asked = (service: CallService, more: Partial<OpenCall> = {}): OpenCall => ({
  key: STAND_IN_KEYS.good, voice: "", speed: service.speeds({ language: "auto", voice: "" }).kind === "words" ? "normal" : 1, language: "auto", likely: [],
  instructions: "You are Ada.", history: [{ who: "person", text: "Check the release notes" }, { who: "bot", text: "Done: two fixes." }],
  picks: {}, pause: "normal", words: [],
  ...(service.sound === "direct" ? { offer: OFFER } : {}), ...more,
});

async function call<Call extends StandIn["calls"][number]>({ standIn, service }: { standIn: StandIn<Call>; service: CallService }, more: Partial<OpenCall> = {}) {
  const events: ServiceEvent[] = [];
  const opening = standIn.nextCall();
  const line = await service.open(asked(service, more), (event) => events.push(event), AbortSignal.timeout(20_000));
  stops.push(() => line.close());
  const remote = await opening;
  const of = <T extends ServiceEvent["type"]>(type: T) => events.filter((event): event is Extract<ServiceEvent, { type: T }> => event.type === type);
  const sees = <T>(look: () => T) => expect.poll(look, { timeout: 15_000, interval: 20 });
  const talk = () => events.flatMap((event) => SPOKEN.has(event.type) && "final" in event && event.final ? [`${event.type === "person-words" ? "person" : "voice"}: ${event.text}`] : []);
  return { line, remote, events, of, sees, talk };
}

describe.each(Object.entries(kits) as Array<[VoiceServiceId, (typeof kits)[VoiceServiceId]]>)("a call through %s", (id, kit) => {
  it("knows the bot and the chat so far, and carries both sides' words and sound", async () => {
    const { standIn, service } = await kit();
    const { line, remote, of, sees, talk } = await call({ standIn, service });
    expect(remote.openingInstructions).toContain("You are Ada.");
    expect(remote.openingInstructions).toContain("Done: two fixes.");
    remote.person("good morning", { say: "Good morning to you. How are you?" });
    await sees(talk).toEqual(["person: good morning", "voice: Good morning to you. How are you?"]);
    const [{ turnId } = { turnId: "" }] = of("voice-stopped");
    expect(of("voice-words").every((event) => event.turnId === turnId)).toBe(true);
    if (service.sound === "direct") return expect(line.answer).toContain("v=0");
    expect(of("sound").every((event) => event.turnId === turnId)).toBe(true);
    expect(of("sound").reduce((bytes, { pcm }) => bytes + pcm.length, 0)).toBeGreaterThan(service.outputRate * 2);
    line.sound(new Uint8Array(3_200));
    await remote.until(() => remote.microphoneBytes >= 3_200);
  });

  it("stops the voice when the person talks over it", async () => {
    const { standIn, service } = await kit();
    const { remote, events, of, sees, talk } = await call({ standIn, service });
    remote.say("Once upon a time there was a sea. It was deep.", 20);
    await sees(() => of("voice-words").length).toBeGreaterThan(0);
    const { turnId } = of("voice-words")[0]!;
    remote.startTalking();
    remote.finishTalking("stop", { say: "All right." });
    await sees(talk).toContain("voice: All right.");
    expect(of("person-started")).not.toEqual([]);
    const cut = events.findIndex(({ type }) => type === "person-started"), said = events.findIndex((event) => event.type === "person-words" && event.final);
    expect(events.slice(cut, said).filter(({ type }) => type === "sound")).toEqual([]);
    if (service.sound === "relay") expect(of("cut-off")).toEqual([{ type: "cut-off", turnId }]);
    expect(talk()).toContain("person: stop");
  });

  it("keeps one turn whole through repeated starts, words in pieces and constant chatter, and cuts nothing that had ended", async () => {
    const { standIn, service } = await kit();
    const { remote, of, sees, talk } = await call({ standIn, service });
    remote.keepSending(CHATTER[id], 20);
    remote.startTalking();
    remote.startTalking();
    remote.finishTalking("good morning", { say: "Good morning to you. How are you? It is sunny." });
    await sees(talk).toEqual(["person: good morning", "voice: Good morning to you. How are you? It is sunny."]);
    if (id !== "deepgram") expect(of("person-started").length).toBe(1);
    await sees(() => of("voice-stopped").length).toBe(1);
    remote.startTalking();
    remote.finishTalking("thank you", { say: "Any time." });
    await sees(talk).toEqual(["person: good morning", "voice: Good morning to you. How are you? It is sunny.", "person: thank you", "voice: Any time."]);
    expect(of("cut-off")).toEqual([]);
  });

  it("hands a job over after the words that asked for it, and goes on talking", async () => {
    const { standIn, service } = await kit();
    const { line, remote, events, of, sees, talk } = await call({ standIn, service });
    remote.person("compare the three laptops", { delegate: "Compare three laptops" });
    await sees(() => of("job")).toEqual([{ type: "job", jobId: "fc_1", ...(service.sound === "direct" ? {} : { writtenTask: "Compare three laptops" }) }]);
    line.took("fc_1");
    await sees(talk).toEqual(["person: compare the three laptops", "voice: I'm on it."]);
    if (service.sound === "relay") {
      expect(remote.jobsTaken).toEqual(["fc_1"]);
      expect(events.findIndex((event) => event.type === "person-words" && event.final)).toBeLessThan(events.findIndex(({ type }) => type === "job"));
    }
    remote.person("tell me a joke meanwhile", { say: "Why did the laptop cross the road?" });
    await sees(talk).toContain("voice: Why did the laptop cross the road?");
  });

  it("tells the voice that a job was too long, and never that it is under way", async () => {
    const { standIn, service } = await kit();
    if (service.sound === "direct") return;
    const { line, remote, of, sees } = await call({ standIn, service });
    remote.person("compare the three laptops", { delegate: "Compare three laptops" });
    await sees(() => of("job")).toHaveLength(1);
    line.refuseTooLong("fc_1");
    await sees(() => remote.jobsTaken).toEqual(["fc_1"]);
    const answers = JSON.stringify(remote.received);
    expect(answers).toContain("Nothing was started");
    expect(answers).not.toContain("It is under way.");
  });

  it("says a result once the voice has finished, and cuts nothing for it", async () => {
    const { standIn, service } = await kit();
    const { line, remote, of, sees, talk } = await call({ standIn, service });
    remote.person("compare the three laptops", { delegate: "Compare three laptops" });
    await sees(() => of("job").length).toBe(1);
    line.took("fc_1");
    await sees(talk).toContain("voice: I'm on it.");
    remote.person("tell me a story", { say: "Once there was a sea. It was deep.", seconds: 2 });
    await sees(() => remote.talking).toBe(true);
    line.say({ jobId: "fc_1", kind: "result", full: "The Falcon is the lightest of the three.", gist: "The Falcon is the lightest.", when: "at-a-pause" });
    // GPT-Live does not say where one of its turns ends and the next begins.
    await sees(() => talk().join(" / ").replaceAll("deep. / voice: ", "deep. ")).toBe(
      `person: compare the three laptops / voice: I'm on it. / person: tell me a story / voice: Once there was a sea. It was deep. ${service.saysResults === "exact" ? "The Falcon is the lightest." : "Here is what came back."}`,
    );
    expect(of("cut-off")).toEqual([]);
    expect(remote.askedToSay).toEqual([expect.stringContaining(service.saysResults === "exact" ? "The Falcon is the lightest." : "The Falcon is the lightest of the three.")]);
  }, 20_000);

  it("answers what the person typed once the voice has finished, and never takes it for words they said", async () => {
    const { standIn, service } = await kit();
    const { line, remote, of, sees, talk } = await call({ standIn, service });
    remote.person("I will give you a link", { say: "Go ahead, I am waiting for it.", seconds: 1 });
    await sees(() => of("voice-words").length).toBeGreaterThan(0);
    line.typedInChat(typed("https://example.com/a?b=1&c=%20d"));
    await sees(() => talk().join(" / ").replaceAll("it. / voice: ", "it. ")).toBe("person: I will give you a link / voice: Go ahead, I am waiting for it. Here is what came back.");
    expect(remote.askedToSay).toEqual([expect.stringContaining("https://example.com/a?b=1&c=%20d")]);
    expect(of("cut-off")).toEqual([]);
  });

  it("takes a quiet note without a word about it", async () => {
    const { standIn, service } = await kit();
    const { line, remote, sees, talk } = await call({ standIn, service });
    line.note("The bot is reading the reviews now.");
    await remote.until(() => remote.toldQuietly.some((note) => note.includes("reading the reviews")));
    remote.person("are you there", { say: "Yes." });
    await sees(talk).toEqual(["person: are you there", "voice: Yes."]);
    expect(remote.askedToSay).toEqual([]);
  });

  it.each([["refused", "a-wrong-key"], ["allowance", STAND_IN_KEYS.empty]] as const)("tells a key that is %s", async (why, key) => {
    const { service } = await kit();
    await expect(service.open(asked(service, { key }), () => {}, AbortSignal.timeout(20_000))).rejects.toMatchObject({ name: "CallRefused", why });
  });

  it("tells a key that works from one that does not", async () => {
    const { service } = await kit();
    expect(await service.checkKey(STAND_IN_KEYS.good, AbortSignal.timeout(5_000))).toEqual({ ok: true });
    expect(await service.checkKey("a-wrong-key", AbortSignal.timeout(5_000))).toMatchObject({ ok: false, reason: "refused" });
  });

  it.each([["the line drops", "network", "drop"], ["the service gives up", "service", "giveUp"]] as const)("ends when %s, and takes everything after it quietly", async (_what, why, how) => {
    const { standIn, service } = await kit();
    const { line, remote, of, sees, events } = await call({ standIn, service });
    remote[how]();
    await sees(() => of("closed")).toEqual([expect.objectContaining({ why })]);
    line.sound(new Uint8Array(320));
    line.say({ kind: "line", full: "Hello.", gist: "Hello.", when: "at-a-pause" });
    line.typedInChat(typed("Anyone?"));
    line.note("Nothing.");
    line.took("fc_1");
    line.close();
    expect(events.at(-1)!.type).toBe("closed");
  });

  it("ends when it is hung up, without a reason", async () => {
    const { standIn, service } = await kit();
    const { line, of, sees } = await call({ standIn, service });
    line.close();
    await sees(() => of("closed")).toEqual([expect.objectContaining({ why: "done" })]);
    expect(of("closed")[0]).not.toHaveProperty("detail");
  });

  it.runIf(id !== "openai")("passes on that the person asked to hang up", async () => {
    const { standIn, service } = await kit();
    const { remote, of, sees } = await call({ standIn, service });
    remote.person("bye now", "hang-up");
    await sees(() => of("hang-up-asked").length).toBe(1);
  });

  it("tells a service that can't be reached", async () => {
    const { standIn, service } = await kit();
    await standIn.stop();
    await expect(service.open(asked(service), () => {}, AbortSignal.timeout(20_000))).rejects.toMatchObject({ why: "network" });
    expect(await service.checkKey(STAND_IN_KEYS.good, AbortSignal.timeout(5_000))).toEqual({ ok: false, reason: "unreachable" });
  });
});

describe("the language of a call", () => {
  it.each(VOICE_SERVICE_IDS)("goes to %s as its own list writes it, or is refused where it has no voice, for every language Tako offers", async (id) => {
    const { standIn, service } = await kits[id](), { published, refused, in: sentIn } = LANGUAGE_SENT[id];
    const wrong: string[] = [];
    for (const language of VOICE_LANGUAGE_CODES.filter((one) => !refused.includes(one))) {
      const { remote, line } = await call({ standIn, service }, { language });
      const sent = sentIn(remote.received[0]!), base = baseLanguage(language);
      const listed = published.some((code) => baseLanguage(code) === base);
      if (language === "auto" || !listed ? sent !== undefined : !sent || !published.includes(sent) || baseLanguage(sent) !== base) wrong.push(`${language} went as ${sent}`);
      line.close();
    }
    expect(wrong).toEqual([]);
    const held = standIn.calls.length;
    for (const language of refused) await expect(service.open(asked(service, { language }), () => {}, AbortSignal.timeout(5_000))).rejects.toMatchObject({ name: "CallRefused", language });
    expect(standIn.calls.length).toBe(held);
  }, 30_000);

  it.each([["gemini", "pt-PT", "pt-PT"], ["gemini", "zh-CN", "zh-Hans"], ["deepgram", "zh-CN", "zh-CN"], ["xai", "zh-CN", "zh"], ["xai", "es-MX", "es-MX"], ["xai", "ca", undefined], ["elevenlabs", "pt-BR", "pt"]] as const)("reaches %s chosen as %s in the form %s", async (id, language, form) => {
    const { remote } = await call(await kits[id](), { language });
    expect(LANGUAGE_SENT[id].in(remote.received[0]!)).toBe(form);
  });

  it("has Deepgram speak Chinese with a Chinese voice", async () => {
    const standIn = await using(startDeepgramStandIn());
    const { remote } = await call({ standIn, service: serviceAt("deepgram", standIn) }, { language: "zh-CN" });
    expect(remote.settings!.agent.speak.provider.model).toMatch(/^flux-\w+-zh$/);
  });

  it.each(["ca", "de"])("has Tako's ElevenLabs agent hold a call in %s, asked in words to speak faster", async (language) => {
    const { standIn, service } = await elevenLabsWithItsAgent();
    expect(service.speeds({ language, voice: "" })).toEqual({ kind: "words" });
    const { remote, of, sees, talk } = await call({ standIn, service }, { language, speed: "faster" });
    remote.person("hello", { say: "Hello there." });
    await sees(talk).toEqual(["person: hello", "voice: Hello there."]);
    expect(of("closed")).toEqual([]);
    expect(remote.openingInstructions).toContain("Speak fast.");
  });

  it("brings the job tool of Tako's ElevenLabs agent up to date at the start of a call, and leaves an own agent's alone", async () => {
    const { standIn, service } = await elevenLabsWithItsAgent();
    const own = addOwnAgent(standIn.account, "Reception");
    const tools = () => [...standIn.account.tools].filter(([, tool]) => tool.tool_config.name === "delegate").map(([id, tool]) => [id, tool.tool_config.description]);
    const ownTool = "own_tool_3", { [ownTool]: _none, ...asMade } = Object.fromEntries(tools());
    for (const [id] of tools()) standIn.account.tools.get(id)!.tool_config.description = "as it was";
    await call({ standIn, service });
    await call({ standIn, service: serviceAt("elevenlabs", standIn, { whose: "own", id: own, setsSpeed: true }) });
    expect(Object.fromEntries(tools())).toEqual({ ...asMade, [ownTool]: "as it was" });
  });

  it.each([["pt-PT", "pt-br"], ["de", "de"], ["en", "en"]])("goes to an own ElevenLabs agent as its owner set it up: %s as %s", async (language, form) => {
    const standIn = await using(startElevenLabsStandIn());
    const service = serviceAt("elevenlabs", standIn, { whose: "own", id: addOwnAgent(standIn.account, "Reception"), setsSpeed: true });
    const { remote } = await call({ standIn, service }, { language });
    expect(remote.opening!.conversation_config_override.agent.language).toBe(form);
  });

  it.each([["the agent lacks it", "ca", undefined], ["calls may not switch to it", "de", "language"]] as const)("is named as the reason when an own ElevenLabs agent can't take the call: %s", async (_why, language, closed) => {
    const standIn = await using(startElevenLabsStandIn());
    const service = serviceAt("elevenlabs", standIn, { whose: "own", id: addOwnAgent(standIn.account, "Reception", closed), setsSpeed: true });
    await expect(service.open(asked(service, { language }), () => {}, AbortSignal.timeout(20_000))).rejects.toMatchObject({ name: "CallRefused", language });
    expect(standIn.calls).toEqual([]);
  });
});

describe("a call on Automatic", () => {
  const VOICE_OF = (message: Message) => message.speak.provider.model as string;

  async function onDeepgram(likely: readonly string[]) {
    const standIn = await using(startDeepgramStandIn());
    const { remote, sees, talk } = await call({ standIn, service: serviceAt("deepgram", standIn) }, { likely });
    const hears = async (language: string, words: string) => {
      remote.hearsLanguage = language;
      remote.person(words, { say: "Mm." });
      await sees(() => talk().slice(-2)).toEqual([`person: ${words}`, "voice: Mm."]);
    };
    return { settings: remote.settings!.agent as Message, hears, voices: () => remote.said("UpdateSpeak").map(VOICE_OF), listens: () => remote.said("UpdateListen").map(({ listen }) => listen.provider) };
  }

  it("has Deepgram listen for the likely languages it knows and start with a voice of the likeliest", async () => {
    const { settings } = await onDeepgram(["vi", "en-US", "is", "zh-TW"]);
    expect(settings.listen.provider).toMatchObject({ model: "flux-general-multi-v1.5", language_hints: ["vi", "en", "zh-CN"] });
    expect(VOICE_OF(settings)).toMatch(/^flux-\w+-vi$/);
  });

  it("keeps Deepgram's voice through short words heard in a language that is not likely, and changes at once between the likely ones", async () => {
    const { hears, voices, listens } = await onDeepgram(["vi", "en-US"]);
    await hears("gu", "હેલો");
    await hears("gu", "હેલો");
    expect(voices()).toEqual([]);
    await hears("en", "hello");
    expect(voices()).toEqual([expect.stringMatching(/-en$/)]);
    expect(listens()).toEqual([]);
  });

  it.each([["one whole sentence", ["Bonjour, est-ce que tu peux m'aider ?"]], ["short turns in a row", ["Oui, bonjour", "Tu vas bien ?"]]])("follows a person on Deepgram who changes to a language that was not likely: %s", async (_how, turns) => {
    const { hears, voices, listens } = await onDeepgram(["vi", "en-US"]);
    for (const words of turns) await hears("fr", words);
    expect(voices()).toEqual([expect.stringMatching(/-fr$/)]);
    expect(listens()).toEqual([{ type: "deepgram", version: "v2", model: "flux-general-multi-v1.5", language_hints: ["fr", "vi", "en"] }]);
  });

  it.each(VOICE_SERVICE_IDS)("tells the voice of %s which languages are likely, and nothing of them once a language is chosen", async (id) => {
    const kit = await kits[id](), told = async (language: string) => (await call(kit, { language, likely: ["vi", "en-US"] })).remote.openingInstructions;
    expect(await told("auto")).toContain("the likeliest first: Vietnamese, English.");
    expect(await told("de")).not.toContain("Vietnamese");
  });

  it("starts Tako's ElevenLabs agent in the likeliest language it speaks, and an own agent as its owner set it up", async () => {
    const { standIn, service } = await elevenLabsWithItsAgent(), likely = ["is", "vi", "en"];
    expect(LANGUAGE_SENT.elevenlabs.in((await call({ standIn, service }, { likely })).remote.received[0]!)).toBe("vi");
    const own = serviceAt("elevenlabs", standIn, { whose: "own", id: addOwnAgent(standIn.account, "Reception"), setsSpeed: true });
    expect(LANGUAGE_SENT.elevenlabs.in((await call({ standIn, service: own }, { likely: ["de"] })).remote.received[0]!)).toBeUndefined();
  });
});

const WORDS = ["Nguyễn", "Tako"];

describe("the settings of a call", () => {
  it.each<[VoiceServiceId, Record<"asBefore" | "patient" | "eager", Record<string, unknown>>, string, string]>([
    ["deepgram", { asBefore: { model: "claude-haiku-5-5" }, patient: { pause: [0.9, 8_000], words: WORDS }, eager: { pause: [0.65, 3_000] } }, "nvidia/nemotron-3.5-lightning-30b-a3b", "nvidia/nemotron-3.5-lightning-30b-a3b"],
    ["gemini", { asBefore: { model: "models/gemini-live-1" }, patient: { pause: ["END_SENSITIVITY_LOW", 1_200], words: WORDS }, eager: { pause: ["END_SENSITIVITY_HIGH", 500] } }, "gemini-4-live", "models/gemini-4-live"],
    ["elevenlabs", { asBefore: { model: "glm-52", voiceModel: "eleven_v4_turbo", pause: "normal", words: [] }, patient: { voiceModel: "eleven_v4_turbo", pause: "patient", words: WORDS }, eager: { pause: "eager" } }, "claude-sonnet-5-5", "claude-sonnet-5-5"],
    ["openai", { asBefore: { model: "gpt-live-1.2" }, patient: { pause: "low" }, eager: { pause: "high" } }, "gpt-live-1.1", "gpt-live-1.1"],
    ["xai", { asBefore: { model: "grok-voice-latest" }, patient: { words: WORDS }, eager: {} }, "grok-voice-3.0", "grok-voice-3.0"],
  ])("reach %s as its own, and change nothing while none is chosen", async (id, { asBefore, patient, eager }, model, modelSent) => {
    const { standIn, service } = await kits[id](), sent = async (more: Partial<OpenCall>) => SETTINGS_SENT[id]((await call({ standIn, service }, more)).remote, standIn);
    expect(await sent({})).toEqual({ pause: undefined, words: undefined, ...asBefore });
    expect(await sent({ pause: "patient", words: WORDS, picks: { answering: model } })).toEqual({ pause: undefined, words: undefined, ...patient, model: modelSent });
    expect(await sent({ pause: "eager" })).toMatchObject({ ...eager, model: asBefore.model });
    expect(service.acts({})).toEqual({ pause: patient.pause !== undefined, words: patient.words !== undefined });
  });

  it.each(VOICE_SERVICE_IDS)("start %s with the recommended model once the picked one is no longer in its list", async (id) => {
    const { standIn, service } = await kits[id](), answering = service.models.answering!;
    await answering.read(STAND_IN_KEYS.good, AbortSignal.timeout(5_000));
    const { remote } = await call({ standIn, service }, { picks: { answering: "a-model-of-last-year" } });
    expect(String(SETTINGS_SENT[id](remote, standIn).model)).toContain(answering.recommended.id);
  });

  it.each([["deepgram", "gpt-6-luna"], ["gemini", "gemini-4-live"], ["elevenlabs", "claude-sonnet-5-5"]] as const)("start %s with the picked model while its list of models never comes", async (id, model) => {
    const { standIn, service } = await kits[id]();
    standIn.neverAnswersPath = /\/(models|list)$/;
    const { remote } = await call({ standIn, service }, { picks: { answering: model } });
    expect(String(SETTINGS_SENT[id](remote, standIn).model)).toContain(model);
  });

  it("go by the list that was read beside the call before", async () => {
    const { standIn, service } = await kits.deepgram(), start = () => call({ standIn, service }, { picks: { answering: "a-model-of-last-year" } });
    await expect(start()).rejects.toMatchObject({ model: { id: "a-model-of-last-year" } });
    await vi.waitFor(async () => expect(SETTINGS_SENT.deepgram((await start()).remote, standIn).model).toBe("claude-haiku-5-5"), 5_000);
  });

  it("never start a model that failed Tako's own calls, also before any list was read", async () => {
    const { standIn, service } = await kits.deepgram();
    const { remote } = await call({ standIn, service }, { picks: { answering: "gpt-5.4" } });
    expect(SETTINGS_SENT.deepgram(remote, standIn).model).toBe("claude-haiku-5-5");
  });

  it.each([
    ["deepgram", "gpt-6-luna", "GPT-6 Luna"], ["gemini", "gemini-4-live", "Gemini 4 Live"], ["elevenlabs", "claude-sonnet-5-5", "Claude Sonnet 5.5"],
    ["openai", "gpt-live-1.1", "GPT-Live 1.1"], ["xai", "grok-voice-3.0", "Grok Voice 3.0"],
  ] as const)("name the model when %s lists it and still refuses it", async (id, model, name) => {
    const { standIn, service } = await kits[id]();
    standIn.listedButRefused.add(model);
    await service.models.answering!.read(STAND_IN_KEYS.good, AbortSignal.timeout(5_000));
    await expect(service.open(asked(service, { picks: { answering: model } }), () => {}, AbortSignal.timeout(20_000))).rejects.toMatchObject({ why: "service", model: { service: id, use: "answering", id: model, name } });
  });

  it("let every model Deepgram offers hand work to the bot, also one that reasons unless told not to", async () => {
    const { standIn, service } = await kits.deepgram(), offered = await service.models.answering!.read(STAND_IN_KEYS.good, AbortSignal.timeout(5_000));
    expect(offered.map(({ id }) => id)).toContain("gpt-6-luna");
    for (const { id } of offered) {
      const { remote, of, sees } = await call({ standIn, service }, { picks: { answering: id } });
      remote.person("compare the three laptops", { delegate: "Compare three laptops" });
      await sees(() => [id, ...of("job"), ...of("closed")]).toEqual([id, { type: "job", jobId: "fc_1", writtenTask: "Compare three laptops" }]);
    }
  });

  it("name the voice model when ElevenLabs closes the call for it, just after it began", async () => {
    const { standIn, service } = await elevenLabsWithItsAgent();
    standIn.listedButRefused.add("eleven_v3_conversational");
    const { of, sees } = await call({ standIn, service }, { picks: { voice: "eleven_v3_conversational" } });
    await sees(() => of("closed")).toEqual([expect.objectContaining({ why: "service", refusedModel: { service: "elevenlabs", use: "voice", id: "eleven_v3_conversational", name: "Eleven v3 Conversational" } })]);
  });

  it("keep all else about Tako's ElevenLabs agent, and never touch an agent of the person's own", async () => {
    const { standIn, service } = await elevenLabsWithItsAgent(), made = structuredClone([...standIn.account.agents.values()][0]!);
    await call({ standIn, service }, { picks: { voice: "eleven_v3_conversational" } });
    made.conversation_config.tts.model_id = "eleven_v3_conversational";
    expect([...standIn.account.agents.values()]).toEqual([made]);

    const own = addOwnAgent(standIn.account, "Reception"), before = structuredClone(standIn.account), theirs = serviceAt("elevenlabs", standIn, { whose: "own", id: own, setsSpeed: true });
    await call({ standIn, service: theirs }, { picks: { answering: "gpt-5.5" }, pause: "eager", words: WORDS });
    expect(standIn.account).toEqual(before);
    expect(theirs.acts({})).toEqual({ pause: false, words: false });
  });

  it("ask a Gemini model that is not known to take words for none", async () => {
    const { standIn, service } = await kits.gemini(), picks = { answering: "gemini-9-live-new" };
    const { remote } = await call({ standIn, service }, { picks, words: WORDS });
    const [{ setup }] = remote.received as [Message];
    expect([setup.model, setup.inputAudioTranscription]).toEqual(["models/gemini-9-live-new", {}]);
    expect(service.acts(picks)).toEqual({ pause: true, words: false });
  });

  it("send Grok no more words than it takes", async () => {
    const { standIn, service } = await kits.xai(), words = Array.from({ length: 120 }, (_, at) => `word ${at}`);
    const { remote } = await call({ standIn, service }, { words });
    expect(SETTINGS_SENT.xai(remote, standIn).words).toEqual(words.slice(0, 100));
  });
});

describe("what one service does on its own", () => {
  it("Gemini's end of a turn that was cut is not taken for the person's", async () => {
    const standIn = await using(startGeminiStandIn());
    const { remote, events, of, sees } = await call({ standIn, service: serviceAt("gemini", standIn) });
    remote.say("Once upon a time there was a sea.", 20);
    await sees(() => of("sound").length).toBeGreaterThan(0);
    remote.person("stop");
    await sees(() => of("person-stopped").length).toBe(1);
    expect(events.filter(({ type }) => type !== "sound" && type !== "voice-words").map(({ type }) => type)).toEqual(["open", "person-started", "cut-off", "person-words", "person-stopped"]);
  });

  it("Grok forgets what the person did not hear, and takes a new voice and speed in the call", async () => {
    const standIn = await using(startXaiStandIn());
    const { line, remote, of, sees } = await call({ standIn, service: serviceAt("xai", standIn) }, { voice: "leo", speed: 1.2 });
    expect(remote.session).toMatchObject({ voice: "leo", audio: { output: { speed: 1.2 } } });
    remote.say("Once upon a time there was a sea.", 20);
    await sees(() => of("sound").length).toBeGreaterThan(2);
    remote.startTalking();
    await sees(() => of("cut-off").length).toBe(1);
    line.heard(of("cut-off")[0]!.turnId, 200.4);
    expect(await remote.until(() => remote.said("conversation.item.truncate")[0])).toMatchObject({ item_id: "voice_1", audio_end_ms: 200 });
    expect(line.change({ voice: "eve", speed: 0.8 })).toBe("now");
    await remote.until(() => remote.session.voice === "eve" && remote.session.audio.output.speed === 0.8);
  });

  it("OpenAI's page may only hang up over its own channel, and gets no key", async () => {
    const standIn = await using(startOpenAiStandIn());
    const { line, remote } = await call({ standIn, service: serviceAt("openai", standIn) }, { voice: "cedar" });
    expect(remote.session.body).toMatchObject({ session: { audio: { output: { voice: "cedar" } }, delegation: { type: "client" }, client: { data_channel: { allowed_client_events: ["session.close"] } } } });
    expect(line.answer).not.toContain(STAND_IN_KEYS.good);
  });

  it.each([["as it is said", 0], ["before the voice's own words come", 900]])("OpenAI marks what was heard while the voice spoke, %s, and not what follows", async (_when, aheadMs) => {
    const standIn = await using(startOpenAiStandIn());
    const { remote, of, sees } = await call({ standIn, service: serviceAt("openai", standIn) });
    const marked = () => of("person-words").filter(({ final }) => !final).at(-1);
    remote.person("may it run");
    await sees(marked).toMatchObject({ text: "may it run", overVoice: false });
    remote.say("Yes, it may run now. That is all fine with me.");
    await sees(() => of("voice-words").at(-1)?.text).toContain("may");
    remote.echo("yes", aheadMs);
    await sees(marked).toMatchObject({ text: "yes", overVoice: true });
    await sees(() => remote.talking).toBe(false);
    remote.person("yes");
    await sees(marked).toMatchObject({ text: "yes", overVoice: false });
  });

  it.each([["speed"], ["language"]] as const)("ElevenLabs asks an own agent for nothing its owner keeps closed: %s", async (closed) => {
    const standIn = await using(startElevenLabsStandIn());
    const id = addOwnAgent(standIn.account, "Reception", closed);
    standIn.account.agents.get(id)!.conversation_config.agent.language = "de";
    const service = serviceAt("elevenlabs", standIn, { whose: "own", id, setsSpeed: closed !== "speed" });
    const { remote, sees, talk } = await call({ standIn, service }, { voice: "rachel", speed: 1.1, language: "de" });
    const { agent, tts } = remote.opening!.conversation_config_override;
    expect([agent.language, tts]).toEqual(closed === "speed" ? ["de", { voice_id: "rachel" }] : [undefined, { voice_id: "rachel", speed: 1.1 }]);
    remote.person("hello", { say: "Hello there." });
    await sees(talk).toEqual(["person: hello", "voice: Hello there."]);
  });

  it.each([
    ["no credits are left", "allowance", { credits: { character_count: 64_469, character_limit: 64_469 } }],
    ["credits remain", "service", { agentsAvailable: false }],
    ["the key may not read the credits", "service", { agentsAvailable: false, credits: "key-may-not-read-them" }],
  ] as const)("when ElevenLabs does not connect the agent and %s, the call is refused with %s", async (_when, why, account) => {
    const { standIn, service } = await elevenLabsWithItsAgent();
    Object.assign(standIn.account, account);
    await expect(service.open(asked(service), () => {}, AbortSignal.timeout(20_000))).rejects.toMatchObject({ name: "CallRefused", why });
  });

  it("ElevenLabs gives each voice the sample it publishes, and a voice without one none", async () => {
    const { service } = await elevenLabsWithItsAgent();
    expect(await service.voices(STAND_IN_KEYS.good, AbortSignal.timeout(5_000))).toEqual([
      { id: "rachel", name: "Rachel", sampleUrl: "https://storage.googleapis.com/eleven-public-prod/rachel.mp3" },
      { id: "adam", name: "Adam" },
    ]);
  });

  it("ElevenLabs starts no call through an own agent that lost the tool for jobs", async () => {
    const standIn = await using(startElevenLabsStandIn());
    const service = serviceAt("elevenlabs", standIn, { whose: "own", id: addOwnAgent(standIn.account, "Reception", "job-tool"), setsSpeed: true });
    await expect(service.open(asked(service), () => {}, AbortSignal.timeout(20_000))).rejects.toMatchObject({ why: "service" });
    expect(standIn.calls).toEqual([]);
  });
});
