import type { WebSocket } from "ws";

import { FLUX_LANGUAGES } from "../languages.ts";
import { answer, MIC_RATE, ON_IT, serveCalls, StandInCall, VOICE_RATE, wireOf, type Message, type Reaction, type ScriptedTurn, type StandIn } from "./call.ts";

const LATENCY_REPORT_MS = 240;
/** Which kind of model Deepgram takes from which company (developers.deepgram.com/docs/voice-agent-llm-models, read 2026-12-26). */
const COMPANY_OF: ReadonlyArray<[RegExp, string]> = [[/^claude-/, "anthropic"], [/^gpt-/, "open_ai"], [/^gemini-/, "google"], [/^openai\/gpt-oss/, "groq"], [/^nvidia\//, "nvidia"]];
/** The shape of developers.deepgram.com/reference/voice-agent/think-models, read 2026-12-26. */
const ANSWERING_MODELS = [
  { provider: "deepgram", id: "think-fast", name: "Think Fast" },
  { provider: "anthropic", id: "claude-haiku-5-5", name: "Claude Haiku 5.5" },
  { provider: "open_ai", id: "gpt-6-luna", name: "GPT-6 Luna" },
  { provider: "open_ai", id: "gpt-5.5", name: "GPT-5.5" },
  { provider: "open_ai", id: "gpt-5.4", name: "GPT-5.4" },
  { provider: "open_ai", id: "gpt-9-new", name: "GPT-9 New" },
  { provider: "nvidia", id: "nvidia/nemotron-3.5-lightning-30b-a3b", name: "Nemotron 3.5 Lightning" },
];
/** Each one's page at developers.openai.com/api/docs/models, read 2026-12-26. */
const REASONS_UNLESS_TOLD = /^gpt-(5\.[56]|6)/, CANNOT_REASON = /^(?!gpt-([5-9]))/;
const NO_FUNCTIONS = `Error making request to think provider. Code: 400 Bad Request. Body: {
  "error": { "message": "On this model, function tools conflict with the default reasoning_effort in Chat Completions. To disable reasoning in Chat, set reasoning_effort to 'none'." }
}`;
const within = (value: number | undefined, least: number, most: number) => value === undefined || (value >= least && value <= most);

/** Speaks the messages of Deepgram's Voice Agent API (https://developers.deepgram.com/docs/voice-agent-message-flow). Which
 * messages come, and in what order, is as the service sent them on 2026-12-25; its docs leave out `EndOfTurn` and the echoed
 * `FunctionCallResponse`. */
export class DeepgramStandInCall extends StandInCall {
  settings: Message | null = null;
  hearsLanguage = "en";
  private readonly jobs = new Map<string, object>();
  private latencyReports: ReturnType<typeof setInterval> | undefined;
  private readonly listedButRefused: ReadonlySet<string>;

  constructor(ws: WebSocket, script: readonly ScriptedTurn[], listedButRefused: ReadonlySet<string>) {
    super(wireOf(ws), script);
    this.listedButRefused = listedButRefused;
    this.tell({ type: "Welcome", request_id: "00000000-0000-4000-8000-000000000000" });
  }

  /** What it sent on 2026-12-26 for gpt-6-luna without `reasoning_mode`: nothing until the first turn, then three tries. */
  override finishTalking(words: string, then?: Reaction): void {
    const { model, reasoning_mode: reasoning } = this.settings!.agent.think.provider;
    if (reasoning === "none" || !REASONS_UNLESS_TOLD.test(model)) return super.finishTalking(words, then);
    this.personTalking = false;
    this.personSaid(words);
    this.turnEnded();
    for (let tries = 0; tries < 3; tries += 1) this.tell({ type: "Warning", code: "THINK_REQUEST_FAILED", description: NO_FUNCTIONS });
    this.fail("FAILED_TO_THINK");
  }

  fail(code: string): void {
    this.tell({ type: "Error", description: "a stand-in failure", code });
  }

  giveUp(): void {
    this.fail("INTERNAL_SERVER_ERROR");
  }

  override ended(): void {
    clearInterval(this.latencyReports);
    super.ended();
  }

  protected personBegan(cut: boolean): void {
    this.tell({ type: "UserStartedSpeaking" });
    if (cut) this.tell({ type: "AgentAudioDone" });
  }

  protected personSaid(words: string): void {
    this.tell({ type: "UserStartedSpeaking" });
    this.tell({ type: "ConversationText", role: "user", content: words, languages: [this.hearsLanguage] });
    this.tell({ type: "History", role: "user", content: words });
  }

  protected asks(id: string, name: string, args: object): void {
    const call = { id, name, arguments: JSON.stringify(args), client_side: true };
    this.jobs.set(id, call);
    this.tell({ type: "FunctionCallRequest", functions: [call] });
  }

  protected override turnEnded(): void {
    this.tell({ type: "EndOfTurn" });
  }

  protected voiceBegan(): void {}

  protected voiceSounds(pcm: Buffer): void {
    this.wire.send(pcm);
  }

  protected voiceSaid(sentence: string): void {
    this.tell({ type: "ConversationText", role: "assistant", content: sentence });
    this.tell({ type: "History", role: "assistant", content: sentence });
  }

  protected voiceEnded(): void {
    this.tell({ type: "AgentAudioDone" });
  }

  protected take(message: Message): void {
    switch (message.type) {
      case "Settings":
        if (this.settings || message.audio?.input?.sample_rate !== MIC_RATE || message.audio?.output?.sample_rate !== VOICE_RATE || !message.agent?.listen || !message.agent?.think || !message.agent?.speak) return this.fail("UNPARSABLE_CLIENT_MESSAGE");
        if (!(message.agent.listen.provider.language_hints ?? []).every((code: string) => FLUX_LANGUAGES.includes(code))) return this.fail("INVALID_SETTINGS");
        if (this.listedButRefused.has(message.agent.think.provider.model) || !COMPANY_OF.some(([models, company]) => models.test(message.agent.think.provider.model) && company === message.agent.think.provider.type)) return this.fail("INVALID_SETTINGS");
        if (message.agent.think.provider.reasoning_mode && CANNOT_REASON.test(message.agent.think.provider.model)) return this.fail("INVALID_SETTINGS");
        if (!within(message.agent.listen.provider.eot_threshold, 0.5, 1) || !within(message.agent.listen.provider.eot_timeout_ms, 500, 60_000)) return this.fail("INVALID_SETTINGS");
        this.settings = message;
        this.openingInstructions = `${message.agent.think.prompt}\n${JSON.stringify(message.agent.context ?? {})}`;
        this.tell({ type: "SettingsApplied" });
        this.latencyReports = setInterval(() => this.tell({ type: "LatencyReport", stt_latency: 0.04 }), LATENCY_REPORT_MS);
        return;
      case "FunctionCallResponse":
        this.jobsTaken.push(message.id);
        this.tell(message);
        this.tell({ type: "History", function_calls: [{ ...this.jobs.get(message.id), response: message.content }] });
        if (message.name === "delegate") this.say(ON_IT);
        return;
      case "InjectAgentMessage":
        if (this.personTalking && message.behavior !== "interrupt") return this.tell({ type: "InjectionRefused", message: "the user is speaking" });
        if (message.behavior === "interrupt") this.hush();
        this.askedToSay.push(String(message.message));
        return this.say(String(message.message));
      case "InjectUserMessage":
        if (this.personTalking || this.talking) return this.tell({ type: "InjectionRefused", message: "someone is speaking" });
        this.askedToSay.push(String(message.content));
        this.tell({ type: "ConversationText", role: "user", content: message.content });
        return this.say("Here is what came back.");
      case "UpdatePrompt":
        this.toldQuietly.push(String(message.prompt));
        return this.tell({ type: "PromptUpdated" });
      case "UpdateListen":
        if (!(message.listen.provider.language_hints ?? []).every((code: string) => FLUX_LANGUAGES.includes(code))) return this.fail("INVALID_SETTINGS");
        return this.tell({ type: "ListenUpdated" });
      case "UpdateSpeak":
        return this.tell({ type: "SpeakUpdated" });
    }
  }
}

export function startDeepgramStandIn(script: readonly ScriptedTurn[] = []): Promise<StandIn<DeepgramStandInCall>> {
  const listedButRefused = new Set<string>();
  return serveCalls({
    listedButRefused,
    keyIn: (request) => /^Token (.+)$/.exec(request.headers.authorization ?? "")?.[1],
    http: (_request, response, url) => {
      if (url.pathname === "/v1/agent/settings/think/models") return answer(response, 200, { models: ANSWERING_MODELS });
      answer(response, url.pathname === "/v1/auth/token" ? 200 : 404);
    },
    opens: (url) => url.pathname === "/v1/agent/converse",
    call: (ws) => new DeepgramStandInCall(ws, script, listedButRefused),
    env: ({ http, ws }) => ({ TAKO_DEEPGRAM_AGENT_URL: `${ws}/v1/agent/converse`, TAKO_DEEPGRAM_API: `${http}/v1` }),
  });
}
