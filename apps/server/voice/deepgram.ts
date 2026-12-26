import { WebSocket, type RawData } from "ws";

import { CallRefused, ModelRefused, type CallLine, type CallService, type CloseReason, type ListedModel, type OpenCall, type PauseStep, type ServiceEvent, type Speed, type Voice } from "./contract.ts";
import { companyOf, DEEPGRAM_ANSWERS_WITH, deepgramAnswering, reasoningFor } from "./deepgram-models.ts";
import { DEEPGRAM_VOICES } from "./deepgram-voices.ts";
import { DELEGATE, END_CALL, ENDING, HOW_TO_DELEGATE, RECEIPT, TOO_LONG, requestIn, typedOf, isOurOwnMessageEchoed } from "./job-tools.ts";
import { baseLanguage, codeForCall, FLUX_LANGUAGES, languageBrief, publishedCode, publishedCodes } from "./languages.ts";
import { modelToUse } from "./models.ts";
import { askWithKey, closeSocket, jsonIn, openSocket, traceSince, withoutSecrets } from "./service-socket.ts";
import { wordsIn, wordsWithin } from "./words.ts";

const AGENT_URL = "wss://agent.deepgram.com/v1/agent/converse";
const API_URL = "https://api.deepgram.com/v1";
const INPUT_RATE = 16_000;
const OUTPUT_RATE = 24_000;
const KEEP_ALIVE_MS = 5_000;
const SAY_AGAIN_MS = 700;
const REFUSAL_WINDOW_MS = 1_500;
const WORDS_TO_BELIEVE_A_NEW_LANGUAGE = 4;
const GENUINE_KEY_WITHOUT_RIGHTS = 403;
/** Deepgram cuts a prompt, notes included, at 25,000 characters. */
const PROMPT_CHARS = 24_000;
/** developers.deepgram.com/docs/flux/configuration, read 2026-12-26: a threshold of 0.5 to 1.0, and at most 0.5 to 60 seconds of silence. A call without either uses 0.8 and 5 seconds. */
const PAUSES: Readonly<Record<PauseStep, object>> = {
  patient: { eot_threshold: 0.9, eot_timeout_ms: 8_000 },
  normal: {},
  eager: { eot_threshold: 0.65, eot_timeout_ms: 3_000 },
};
/** 100 terms and 500 tokens (developers.deepgram.com/docs/keyterm, read 2026-12-26); a token is at least two characters of a name in most languages. */
export const KEYTERM_LIMIT = { most: 100, chars: 1_000 };

export interface DeepgramOptions {
  agentUrl?: string;
  apiUrl?: string;
  /** One line per message with its time and kind; never words, sound or the key. */
  trace?(line: string): void;
}

type ServerMessage = {
  type?: string;
  role?: string;
  content?: string;
  code?: string;
  description?: string;
  languages?: string[];
  functions?: Array<{ id?: string; name?: string; arguments?: string; client_side?: boolean }>;
};

const SPOKEN = Object.keys(DEEPGRAM_VOICES);

const VOICES: readonly Voice[] = Object.entries(DEEPGRAM_VOICES).flatMap(([language, list]) => list.split(";").map((entry) => {
  const [name, line] = entry.split("|") as [string, string];
  return { id: `flux-${name.toLowerCase()}-${language}`, name, line, languages: [language] };
}));

function voiceFor(voice: string, language: string): Voice {
  const chosen = VOICES.find((one) => one.id === voice);
  const wanted = language === "auto" ? chosen?.languages![0] ?? "en" : publishedCode(SPOKEN, language) ?? "en";
  return chosen && chosen.languages![0] === wanted ? chosen : VOICES.find((one) => one.languages![0] === wanted)!;
}

function speedsOf(language: string): { min: number; max: number; step: number } {
  return language === "en" ? { min: 0.5, max: 1.5, step: 0.05 } : { min: 0.85, max: 1.15, step: 0.05 };
}

function speakWith(voice: Voice, speed: Speed) {
  const { min, max } = speedsOf(voice.languages![0]!);
  const rate = Math.min(max, Math.max(min, typeof speed === "number" ? speed : { slower: 0.85, normal: 1, faster: 1.15 }[speed]));
  return { provider: { type: "deepgram", version: "v2", model: voice.id, speed: Math.round(rate * 20) / 20 } };
}

const listeningFor = (languages: readonly string[]) => {
  const hints = publishedCodes(FLUX_LANGUAGES, languages);
  return { type: "deepgram", version: "v2", model: "flux-general-multi-v1.5", ...(hints.length ? { language_hints: hints } : {}) };
};

const promptFor = (input: OpenCall): string => [input.instructions, HOW_TO_DELEGATE, ...languageBrief(input)].join("\n");

function settingsFor(input: OpenCall, voice: Voice, model: ListedModel) {
  const words = wordsWithin(input.words, KEYTERM_LIMIT);
  return {
    type: "Settings",
    mip_opt_out: true,
    audio: {
      input: { encoding: "linear16", sample_rate: INPUT_RATE },
      output: { encoding: "linear16", sample_rate: OUTPUT_RATE, container: "none" },
    },
    agent: {
      ...(input.history.length ? { context: { messages: input.history.map(({ who, text }) => ({ type: "History", role: who === "person" ? "user" : "assistant", content: text })) } } : {}),
      listen: { provider: {
        ...(input.language === "en" ? { type: "deepgram", version: "v2", model: "flux-general-en" } : listeningFor(input.language === "auto" ? input.likely : [input.language])),
        ...PAUSES[input.pause],
        ...(words.length ? { keyterms: words } : {}),
      } },
      think: { provider: { type: companyOf(model.id), model: model.id, ...reasoningFor(model.id) }, prompt: promptFor(input), functions: [DELEGATE, END_CALL].map((one) => ({ ...one, defer_until_eot: true })) },
      speak: speakWith(voice, input.speed),
    },
  };
}

const refusedBy = (status: number | undefined): Exclude<CloseReason, "done"> =>
  status === 401 || status === 403 ? "refused" : status === 402 ? "allowance" : "service";

/** developers.deepgram.com/docs/voice-agent-errors, read 2026-12-26: no code of its own for a model. */
const mayBeAboutTheModel = (code: string | undefined, model: ListedModel): boolean =>
  code === "FAILED_TO_THINK" || (code === "INVALID_SETTINGS" && model.id !== DEEPGRAM_ANSWERS_WITH.id);

const refusalIn = (code: string | undefined, model: ListedModel): CallRefused => mayBeAboutTheModel(code, model)
  ? new ModelRefused("deepgram", "answering", model)
  : new CallRefused(code === "MAXIMUM_SESSION_LENGTH_REACHED" ? "expired" : code === "CLIENT_MESSAGE_TIMEOUT" ? "network" : "service", String(code ?? "error").replace(/\W/g, "").slice(0, 60));

const logged = ({ type, role, code, description }: ServerMessage): string => ["in", type, role, code, description && withoutSecrets(description)].filter(Boolean).join(" ");

type SpokenLater = { type: "InjectAgentMessage"; behavior: "interrupt" | "queue"; message: string } | { type: "InjectUserMessage"; content: string };

class DeepgramLine implements CallLine {
  private readonly ws: WebSocket;
  private readonly input: OpenCall;
  private readonly model: ListedModel;
  private readonly on: (event: ServiceEvent) => void;
  private readonly trace: (line: string) => void;
  private voice: Voice;
  private expected: readonly string[];
  private unexpected = { language: "", words: 0 };
  private speed: Speed;
  private readonly keepAlive: ReturnType<typeof setInterval>;
  private lastSentAt = Date.now();
  private turns = 0;
  private turn: { id: string; text: string; bytes: number } | null = null;
  private readonly jobs = new Map<string, string>();
  private readonly toSay: SpokenLater[] = [];
  private saying: SpokenLater | null = null;
  private sayTimer: ReturnType<typeof setTimeout> | null = null;
  private promptChars: number;
  private failure: CallRefused | null = null;
  private closing = false;
  private over = false;

  constructor(ws: WebSocket, input: OpenCall, { voice, model }: { voice: Voice; model: ListedModel }, on: (event: ServiceEvent) => void, trace: (line: string) => void) {
    this.ws = ws;
    this.input = input;
    this.model = model;
    this.voice = voice;
    this.expected = input.likely;
    this.speed = input.speed;
    this.on = on;
    this.trace = trace;
    this.promptChars = promptFor(input).length;
    this.keepAlive = setInterval(() => {
      if (Date.now() - this.lastSentAt >= KEEP_ALIVE_MS) this.send({ type: "KeepAlive" });
    }, KEEP_ALIVE_MS / 2);
    this.keepAlive.unref();
  }

  sound(pcm: Uint8Array): void {
    if (this.over || this.ws.readyState !== WebSocket.OPEN) return;
    this.lastSentAt = Date.now();
    this.ws.send(pcm, { binary: true });
  }

  took(jobId: string): void {
    this.settle(jobId, RECEIPT);
  }

  refuseTooLong(jobId: string): void {
    this.settle(jobId, TOO_LONG);
  }

  say(update: { gist: string; when: "at-a-pause" | "now" }): void {
    this.toSay.push({ type: "InjectAgentMessage", behavior: update.when === "now" ? "interrupt" : "queue", message: update.gist });
    this.sayNext();
  }

  typedInChat(text: string): void {
    this.toSay.push({ type: "InjectUserMessage", content: typedOf(text) });
    this.sayNext();
  }

  note(text: string): void {
    this.promptChars += text.length;
    if (this.promptChars < PROMPT_CHARS) this.send({ type: "UpdatePrompt", prompt: text });
  }

  heard(): void {}

  change(patch: { voice?: string; speed?: Speed; language?: string }): "now" | "next-call" {
    this.speed = patch.speed ?? this.speed;
    this.voice = voiceFor(patch.voice ?? this.voice.id, patch.language ?? "auto");
    this.send({ type: "UpdateSpeak", speak: speakWith(this.voice, this.speed) });
    return patch.language === undefined ? "now" : "next-call";
  }

  close(): void {
    if (this.closing || this.over) return;
    this.closing = true;
    closeSocket(this.ws);
  }

  ended(): void {
    if (this.over) return;
    this.over = true;
    clearInterval(this.keepAlive);
    if (this.sayTimer) clearTimeout(this.sayTimer);
    this.on({
      type: "closed", why: this.closing ? "done" : this.failure?.why ?? "network",
      ...(this.failure ? { detail: this.failure.message } : {}),
      ...(!this.closing && this.failure instanceof ModelRefused ? { refusedModel: this.failure.model } : {}),
    });
  }

  receive(data: RawData, binary: boolean): void {
    if (binary) return this.receiveSound(data as Buffer);
    const message = jsonIn<ServerMessage>(data);
    if (!message) return;
    if (message.type !== "LatencyReport") this.trace(logged(message));
    switch (message.type) {
      case "UserStartedSpeaking": {
        const cut = this.turn;
        this.turn = null;
        this.on({ type: "person-started" });
        if (cut) this.on({ type: "cut-off", turnId: cut.id });
        return;
      }
      case "ConversationText": return this.receiveWords(message);
      case "AgentAudioDone": return this.endTurn();
      case "FunctionCallRequest": return this.receiveCalls(message);
      case "FunctionCallCancelled":
        for (const { id } of message.functions ?? []) if (id && this.jobs.delete(id)) this.on({ type: "job-dropped", jobId: id });
        return;
      case "InjectionRefused": return this.sayAgain();
      case "Warning":
        if (message.code?.startsWith("INJECT_AGENT_MESSAGE_DURING_")) this.sayAgain();
        return;
      case "Error":
        this.failure = refusalIn(message.code, this.model);
        this.ws.close();
        return;
    }
  }

  private receiveSound(pcm: Buffer): void {
    const turn = this.openTurn();
    if (!turn.bytes) this.trace("in sound");
    turn.bytes += pcm.length;
    this.on({ type: "sound", turnId: turn.id, pcm });
  }

  private receiveWords({ role, content, languages }: ServerMessage): void {
    const text = content?.trim();
    if (!text) return;
    if (role === "user") {
      if (isOurOwnMessageEchoed(text)) return this.sayTaken();
      this.on({ type: "person-stopped" });
      this.on({ type: "person-words", turnId: `person-${++this.turns}`, text, final: true });
      if (this.input.language === "auto" && languages?.[0]) this.followLanguage(languages[0], text);
      return;
    }
    this.sayTaken();
    const turn = this.openTurn();
    turn.text = turn.text ? `${turn.text} ${text}` : text;
    this.on({ type: "voice-words", turnId: turn.id, text: turn.text, final: false });
  }

  private followLanguage(heard: string, text: string): void {
    const language = baseLanguage(heard);
    if (!this.believes(language, text)) return;
    if (!this.expects(language)) {
      this.expected = [heard, ...this.expected];
      this.send({ type: "UpdateListen", listen: { provider: listeningFor(this.expected) } });
    }
    if (!Object.hasOwn(DEEPGRAM_VOICES, language) || language === this.voice.languages![0]) return;
    this.voice = voiceFor(this.input.voice, heard);
    this.send({ type: "UpdateSpeak", speak: speakWith(this.voice, this.speed) });
  }

  private expects(language: string): boolean {
    return this.expected.some((one) => baseLanguage(one) === language);
  }

  private believes(language: string, text: string): boolean {
    const before = this.unexpected.language === language ? this.unexpected.words : 0;
    this.unexpected = { language, words: before + wordsIn(text).length };
    return this.expects(language) || this.unexpected.words >= WORDS_TO_BELIEVE_A_NEW_LANGUAGE;
  }

  private openTurn(): { id: string; text: string; bytes: number } {
    this.turn ??= { id: `voice-${++this.turns}`, text: "", bytes: 0 };
    return this.turn;
  }

  private endTurn(): void {
    const turn = this.turn;
    this.turn = null;
    if (!turn) return;
    this.trace(`in sound ended after ${(turn.bytes / 2 / OUTPUT_RATE).toFixed(1)} s`);
    if (turn.text) this.on({ type: "voice-words", turnId: turn.id, text: turn.text, final: true });
    this.on({ type: "voice-stopped", turnId: turn.id });
  }

  private receiveCalls({ functions }: ServerMessage): void {
    for (const { id, name, arguments: args, client_side } of functions ?? []) {
      if (!id || !name || client_side === false) continue;
      this.jobs.set(id, name);
      if (name === END_CALL.name) {
        this.settle(id, ENDING);
        this.on({ type: "hang-up-asked" });
      } else {
        const request = requestIn(args);
        this.on({ type: "job", jobId: id, ...(request ? { writtenTask: request } : {}) });
      }
    }
  }

  private settle(id: string, content: string): void {
    const name = this.jobs.get(id);
    if (!name) return;
    this.jobs.delete(id);
    this.send({ type: "FunctionCallResponse", id, name, content });
  }

  private sayNext(): void {
    if (this.saying || this.over) return;
    const next = this.toSay.shift();
    if (!next) return;
    this.saying = next;
    this.send(next);
    this.sayLater(() => this.sayTaken(), REFUSAL_WINDOW_MS);
  }

  private sayTaken(): void {
    if (!this.saying) return;
    this.saying = null;
    this.sayNext();
  }

  private sayAgain(): void {
    if (!this.saying) return;
    this.toSay.unshift(this.saying);
    this.sayLater(() => {
      this.saying = null;
      this.sayNext();
    }, SAY_AGAIN_MS);
  }

  private sayLater(then: () => void, ms: number): void {
    if (this.sayTimer) clearTimeout(this.sayTimer);
    this.sayTimer = setTimeout(then, ms);
    this.sayTimer.unref();
  }

  send(message: { type: string } & Record<string, unknown>): void {
    if (this.over || this.ws.readyState !== WebSocket.OPEN) return;
    this.lastSentAt = Date.now();
    this.trace(`out ${message.type}`);
    this.ws.send(JSON.stringify(message));
  }
}

export function createDeepgram({ agentUrl = AGENT_URL, apiUrl = API_URL, trace }: DeepgramOptions = {}): CallService {
  const answering = deepgramAnswering(agentUrl);
  return {
    id: "deepgram",
    sound: "relay",
    saysResults: "exact",
    outputRate: OUTPUT_RATE,
    models: { answering },
    acts: () => ({ pause: true, words: true }),
    languages: () => SPOKEN,
    speeds: ({ language, voice }) => ({ kind: "range", ...speedsOf(voiceFor(voice, language).languages![0]!) }),
    voices: async () => VOICES,

    checkKey: (key, signal) => askWithKey(`${apiUrl}/auth/token`, { authorization: `Token ${key}` }, signal, (status) => status === GENUINE_KEY_WITHOUT_RIGHTS
      ? { ok: true }
      : { ok: false, reason: status === 401 ? "refused" : status === 402 ? "allowance" : "unexpected", status }),

    async open(input, on, signal) {
      const log = traceSince(trace);
      const voice = voiceFor(input.voice, codeForCall(SPOKEN, input.language) ?? publishedCodes(SPOKEN, input.likely)[0] ?? "auto");
      const model = modelToUse(answering, input.picks.answering, input.key);
      return openSocket<CallLine>({
        url: agentUrl,
        headers: { authorization: `Token ${input.key}` },
        signal,
        log,
        refusedBy,
        line: {
          onMessage: (data, binary, ws) => {
            const message = binary ? null : jsonIn<ServerMessage>(data);
            if (!message) return undefined;
            log(logged(message));
            if (message.type === "Welcome") {
              log("out Settings");
              ws.send(JSON.stringify(settingsFor(input, voice, model)));
            }
            if (message.type === "Error") throw refusalIn(message.code, model);
            return message.type === "SettingsApplied" ? () => {
              const line = new DeepgramLine(ws, input, { voice, model }, on, log);
              ws.on("message", (next, isBinary) => line.receive(next, isBinary));
              ws.on("error", () => ws.terminate());
              ws.on("close", () => line.ended());
              on({ type: "open" });
              return line;
            } : undefined;
          },
        },
      });
    },
  };
}
