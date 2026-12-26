import type { WebSocket } from "ws";

import { GEMINI_LANGUAGES } from "../languages.ts";
import { answer, ON_IT, serveCalls, StandInCall, wireOf, type Message, type ScriptedTurn, type StandIn } from "./call.ts";

const CALL = ["generateContent", "bidiGenerateContent"];
const INVENTED_NEWER_MODEL = ["gemini-9-live-new", "Gemini 9 Live New", CALL] as const;
/** Two pages of its list: what a call can be held with, and what it cannot (as an account's list had them on 2026-12-26). */
const MODEL_LIST_PAGES = [
  [["gemini-4-live", "Gemini 4 Live", CALL], ["gemini-3.8-flash", "Gemini 3.8 Flash", ["generateContent"]], ["gemini-live-duplex-1", "Gemini Live Duplex 1", CALL], ["gemini-live-1", "Gemini Live 1", CALL]],
  [["gemini-3.8-live", "Gemini 3.8 Live", CALL], ["gemini-robotics-er-2-streaming-preview", "Gemini Robotics-ER 2 Streaming Preview", CALL], INVENTED_NEWER_MODEL, ["gemini-4-live-translate", "Gemini 4 Live Translate", CALL], ["gemini-3.1-flash-live-preview", "Gemini 3.1 Flash Live Preview", CALL]],
] as const;
const TAKE_WORDS = ["models/gemini-live-1", "models/gemini-4-live"];

/** Speaks the messages of Gemini's BidiGenerateContent (https://ai.google.dev/api/live, read 2026-12-25), each in a binary frame. */
export class GeminiStandInCall extends StandInCall {
  setup: Message | null = null;
  private readonly ws: WebSocket;
  private readonly listedButRefused: ReadonlySet<string>;

  constructor(ws: WebSocket, script: readonly ScriptedTurn[], listedButRefused: ReadonlySet<string>) {
    super(wireOf(ws), script);
    this.ws = ws;
    this.listedButRefused = listedButRefused;
  }

  giveUp(): void {
    this.ws.close(1011, "Internal error encountered.");
  }

  protected override tell(message: Message): void {
    if (!this.closed) this.wire.send(Buffer.from(JSON.stringify(message)));
  }

  protected personBegan(cut: boolean): void {
    this.tell({ voiceActivity: { type: "ACTIVITY_START" } });
    if (cut) this.cutItself();
  }

  protected personSaid(words: string): void {
    for (const part of words.split(/(?= )/)) this.tell({ serverContent: { inputTranscription: { text: part } } });
    this.tell({ voiceActivity: { type: "ACTIVITY_END" } });
  }

  protected asks(id: string, name: string, args: object): void {
    this.tell({ toolCall: { functionCalls: [{ id, name, args }] } });
  }

  protected voiceBegan(): void {}

  protected voiceSounds(pcm: Buffer): void {
    this.tell({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: pcm.toString("base64") } }] } } });
  }

  protected voiceSaid(sentence: string): void {
    this.tell({ serverContent: { outputTranscription: { text: `${sentence} ` } } });
  }

  protected voiceEnded(): void {
    this.tell({ serverContent: { generationComplete: true } });
    this.tell({ serverContent: { turnComplete: true } });
  }

  protected take({ setup, realtimeInput, clientContent, toolResponse }: Message): void {
    if (setup) {
      const id = String(setup.model).replace("models/", ""), listed = MODEL_LIST_PAGES.flat().find(([one]) => one === id);
      if (!listed) return this.ws.close(1008, `${setup.model} is not found for API version v1beta, or is not supported for bidiGenerateContent.`);
      // Seen on 2026-12-26 for gemini-live-duplex-1.
      if (id === "gemini-live-duplex-1" || this.listedButRefused.has(id)) return this.ws.close(1007, "This model only supports Interactions API.");
      if (setup.inputAudioTranscription.customVocabulary && !TAKE_WORDS.includes(setup.model)) return this.ws.close(1007, "Request contains an invalid argument.");
      const roles = new Set((clientContent?.turns ?? []).map(({ role }: Message) => role));
      if (this.setup || setup.historyConfig || roles.has("model") || setup.generationConfig?.responseModalities?.[0] !== "AUDIO" || !GEMINI_LANGUAGES.includes(setup.generationConfig.speechConfig?.languageCode ?? "en")) return this.ws.close(1007, "Request contains an invalid argument.");
      this.setup = setup;
      this.openingInstructions = setup.systemInstruction.parts[0].text;
      return this.tell({ setupComplete: {} });
    }
    if (!this.setup) return this.ws.close(1007, "The first message must be setup.");
    if (realtimeInput?.audio) this.hear(Buffer.from(realtimeInput.audio.data, "base64"));
    if (realtimeInput?.video) this.pictures.push(realtimeInput.video);
    if (clientContent) {
      if (this.talking) {
        this.hush();
        this.cutItself();
      }
      const text = String(clientContent.turns[0].parts[0].text);
      if (!clientContent.turnComplete) this.toldQuietly.push(text);
      else {
        this.askedToSay.push(text);
        this.say("Here is what came back.");
      }
    }
    for (const { id, name } of toolResponse?.functionResponses ?? []) {
      this.jobsTaken.push(id);
      if (name === "delegate") this.say(ON_IT);
    }
  }

  private cutItself(): void {
    this.tell({ serverContent: { interrupted: true } });
    this.tell({ serverContent: { turnComplete: true } });
  }
}

const WRONG_KEY = "API key not valid. Please pass a valid API key.";

export const startGeminiStandIn = (script: readonly ScriptedTurn[] = [], listedButRefused = new Set<string>()): Promise<StandIn<GeminiStandInCall>> => serveCalls({
  listedButRefused,
  keyIn: (request, url) => url.searchParams.get("key") ?? (request.headers["x-goog-api-key"] as string | undefined),
  http: (_request, response, url) => {
    if (url.pathname === "/v1beta/models") {
      const at = Number(url.searchParams.get("pageToken") ?? 0);
      return answer(response, 200, { models: MODEL_LIST_PAGES[at]!.map(([id, displayName, supportedGenerationMethods]) => ({ name: `models/${id}`, displayName, supportedGenerationMethods })), ...(at + 1 < MODEL_LIST_PAGES.length ? { nextPageToken: String(at + 1) } : {}) });
    }
    answer(response, MODEL_LIST_PAGES.flat().some(([id]) => url.pathname === `/v1beta/models/${id}`) ? 200 : 404);
  },
  wrongKey: [400, { error: { code: 400, message: WRONG_KEY, status: "INVALID_ARGUMENT" } }],
  opens: (url) => url.pathname === "/live",
  refuseAfterOpening: (ws, status) => status === 401 ? ws.close(1008, WRONG_KEY) : ws.close(1011, "You exceeded your current quota."),
  call: (ws) => new GeminiStandInCall(ws, script, listedButRefused),
  env: ({ http, ws }) => ({ TAKO_GEMINI_LIVE_URL: `${ws}/live`, TAKO_GEMINI_API: `${http}/v1beta` }),
});
