import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import type { RawData, WebSocket } from "ws";

import type { TurnImageInput } from "../contracts.ts";
import { listVoices } from "../tts/gemini.ts";
import { ModelRefused, type CallService, type CloseReason, type ListedModel, type OpenCall, type PauseStep } from "./contract.ts";
import { geminiAnswering, takesWords } from "./gemini-models.ts";
import { briefOf, DELEGATE, END_CALL, ENDING, noteOf, RECEIPT, TOO_LONG, requestIn } from "./job-tools.ts";
import { codeForCall, GEMINI_LANGUAGES } from "./languages.ts";
import { modelToUse } from "./models.ts";
import { RelayLine, type LineEars, type TellVoice } from "./relay-line.ts";
import { askWithKey, jsonIn, openSocket, traceSince } from "./service-socket.ts";

const LIVE_URL = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
const API_URL = "https://generativelanguage.googleapis.com/v1beta";
const OUTPUT_RATE = 24_000;
const FIRST_VOICE = "Zephyr";
const SILENCE_AFTER_MS = 30_000;
/** ai.google.dev/gemini-api/docs/live-api/capabilities, read 2026-12-26: 500 to 800 ms suits most calls and 2,000 ms is too long. A call without either uses high sensitivity and about 800 ms. */
const PAUSES: Readonly<Record<PauseStep, object | null>> = {
  patient: { endOfSpeechSensitivity: "END_SENSITIVITY_LOW", silenceDurationMs: 1_200 },
  normal: null,
  eager: { endOfSpeechSensitivity: "END_SENSITIVITY_HIGH", silenceDurationMs: 500 },
};
/** ai.google.dev/gemini-api/docs/live-api/capabilities, read 2026-12-26: pictures go in as video frames, JPEG or PNG, at most one a second. */
const PICTURES = ["image/jpeg", "image/png"], BETWEEN_PICTURES_MS = 1_000;
const SILENCE = Buffer.alloc(3_200).toString("base64");

export interface GeminiOptions {
  liveUrl?: string;
  apiUrl?: string;
  /** One line per message with its kind; never words, sound or the key. */
  trace?(line: string): void;
}

type ServerMessage = {
  setupComplete?: object;
  serverContent?: {
    modelTurn?: { parts?: Array<{ inlineData?: { data?: string } }> };
    inputTranscription?: { text?: string };
    outputTranscription?: { text?: string };
    interrupted?: boolean;
    generationComplete?: boolean;
    turnComplete?: boolean;
  };
  toolCall?: { functionCalls?: Array<{ id?: string; name?: string; args?: unknown }> };
  voiceActivity?: { type?: string };
  goAway?: object;
};

function setupFor(input: OpenCall, model: string) {
  const spoken = codeForCall(GEMINI_LANGUAGES, input.language), pause = PAUSES[input.pause];
  return { setup: {
    model: `models/${model}`,
    generationConfig: {
      responseModalities: ["AUDIO"],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: input.voice || FIRST_VOICE } }, ...(spoken ? { languageCode: spoken } : {}) },
    },
    systemInstruction: { parts: [{ text: briefOf(input) }] },
    tools: [{ functionDeclarations: [{ ...DELEGATE, behavior: "NON_BLOCKING" }, { ...END_CALL, behavior: "NON_BLOCKING" }] }],
    ...(pause ? { realtimeInputConfig: { automaticActivityDetection: pause } } : {}),
    inputAudioTranscription: takesWords(model) && input.words.length ? { customVocabulary: input.words } : {},
    outputAudioTranscription: {},
    contextWindowCompression: { slidingWindow: {} },
  } };
}

/** https://ai.google.dev/api/live#websocket-close-codes: one code covers several causes, told apart by the reason. */
function closedBy(code: number, reason: string, model: ListedModel): Exclude<CloseReason, "done"> | ModelRefused {
  if (/api.?key|credential|permission|unauthenticated/i.test(reason)) return "refused";
  if (/quota|exhausted|billing|credit/i.test(reason)) return "allowance";
  if (/deadline|duration/i.test(reason)) return "expired";
  if (code === 1006 || /inactivity/i.test(reason)) return "network";
  if (/\bmodels?\b/i.test(reason)) return new ModelRefused("gemini", "answering", model);
  return code === 1008 ? "refused" : "service";
}

class GeminiLine extends RelayLine {
  override readonly takesPictures = PICTURES;
  private readonly jobs = new Map<string, string>();
  private leaving = false;
  /** The turn the person cut still ends with a "turnComplete". */
  private cutEnds = false;
  private lastSentAt = Date.now();
  private readonly model: ListedModel;
  private readonly keepOpen: ReturnType<typeof setInterval>;

  constructor(ws: WebSocket, ears: LineEars, model: ListedModel) {
    super(ws, ears, OUTPUT_RATE);
    this.model = model;
    // Gemini closes a session that hears nothing for 120 seconds; a ping does not count.
    this.keepOpen = setInterval(() => { if (Date.now() - this.lastSentAt >= SILENCE_AFTER_MS) this.hear(SILENCE); }, SILENCE_AFTER_MS / 2);
    this.keepOpen.unref();
    ws.on("close", () => clearInterval(this.keepOpen));
  }

  sound(pcm: Uint8Array): void {
    this.hear(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString("base64"));
  }

  took(jobId: string): void {
    this.answerJob(jobId, RECEIPT, "WHEN_IDLE");
  }

  refuseTooLong(jobId: string): void {
    this.answerJob(jobId, TOO_LONG, "WHEN_IDLE");
  }

  note(text: string): void {
    // Any client content interrupts the voice, so a quiet note waits for it too.
    this.atAPause(() => this.tell(noteOf(text), false));
  }

  change(): "next-call" {
    return "next-call";
  }

  protected tellVoice(text: string): void {
    this.tell(text, true);
  }

  protected override async showPictures(pictures: readonly TurnImageInput[]): Promise<TellVoice> {
    for (const { path, mime: mimeType } of pictures) {
      const data = await readFile(path, "base64");
      this.send("realtimeInput video", { realtimeInput: { video: { data, mimeType } } });
      await delay(BETWEEN_PICTURES_MS, undefined, { ref: false });
    }
    return (text) => this.tellVoice(text);
  }

  protected receive(data: RawData): void {
    const message = jsonIn<ServerMessage>(data);
    if (!message) return;
    const { serverContent: content, toolCall, voiceActivity, goAway } = message;
    if (goAway) this.leaving = true;
    if (voiceActivity?.type) this.log(`in voiceActivity ${voiceActivity.type}`);
    if (voiceActivity?.type === "ACTIVITY_START") this.personInterrupts();
    if (voiceActivity?.type === "ACTIVITY_END") this.personStops();
    if (content) this.receiveContent(content);
    for (const { id, name, args } of toolCall?.functionCalls ?? []) {
      if (!id || !name) continue;
      this.log(`in toolCall ${name === END_CALL.name ? name : DELEGATE.name}`);
      this.settlePerson();
      this.jobs.set(id, name);
      if (name === END_CALL.name) {
        this.answerJob(id, ENDING, "SILENT");
        this.on({ type: "hang-up-asked" });
        continue;
      }
      const request = requestIn(args);
      this.on({ type: "job", jobId: id, ...(request ? { writtenTask: request } : {}) });
    }
  }

  protected closedBy(code: number, reason: string): CloseReason | ModelRefused {
    return this.leaving ? "expired" : closedBy(code, reason, this.model);
  }

  private receiveContent({ modelTurn, inputTranscription, outputTranscription, interrupted, generationComplete, turnComplete }: NonNullable<ServerMessage["serverContent"]>): void {
    if (interrupted) {
      this.log("in interrupted");
      this.cutEnds = true;
      this.personInterrupts();
    }
    if (inputTranscription?.text) {
      // The words can arrive after the reply to them began, and must not cut it then.
      if (this.quiet && this.personTurn?.answered !== false) this.personInterrupts();
      this.personSays((this.personTurn?.text ?? "") + inputTranscription.text);
    }
    for (const { inlineData } of modelTurn?.parts ?? []) if (inlineData?.data) this.voiceSounds(Buffer.from(inlineData.data, "base64"));
    if (outputTranscription?.text) this.voiceSays((this.voiceTurn?.text ?? "") + outputTranscription.text);
    if (generationComplete) this.log("in generationComplete");
    if (!turnComplete) return;
    this.log("in turnComplete");
    if (this.cutEnds) this.cutEnds = false;
    else {
      this.personStops();
      this.voiceDone();
    }
  }

  private hear(data: string): void {
    this.lastSentAt = Date.now();
    this.sendSound(JSON.stringify({ realtimeInput: { audio: { data, mimeType: "audio/pcm;rate=16000" } } }));
  }

  private tell(text: string, turnComplete: boolean): void {
    this.send("clientContent", { clientContent: { turns: [{ role: "user", parts: [{ text }] }], turnComplete } });
  }

  private answerJob(id: string, output: string, scheduling: "WHEN_IDLE" | "SILENT"): void {
    const name = this.jobs.get(id);
    if (!name) return;
    this.jobs.delete(id);
    this.send("toolResponse", { toolResponse: { functionResponses: [{ id, name, response: { output }, scheduling }] } });
  }
}

export function createGemini({ liveUrl = LIVE_URL, apiUrl = API_URL, trace }: GeminiOptions = {}): CallService {
  const answering = geminiAnswering(apiUrl), recommended = answering.recommended.id;
  return {
    id: "gemini",
    sound: "relay",
    saysResults: "own-words",
    outputRate: OUTPUT_RATE,
    models: { answering },
    acts: ({ answering: model = recommended }) => ({ pause: true, words: takesWords(model) }),
    languages: () => GEMINI_LANGUAGES,
    speeds: () => ({ kind: "words" }),
    voices: async () => listVoices().map(({ id, label }) => ({ id, name: label })),
    checkKey: (key, signal) => askWithKey(`${apiUrl}/models/${recommended}`, { "x-goog-api-key": key }, signal, (status, body) => ({
      ok: false,
      reason: status === 401 || (status === 400 && /api.?key/i.test(body)) ? "refused" : status === 403 || status === 404 ? "no-access" : status === 429 ? "allowance" : "unexpected",
      status,
    })),
    open: async (input, on, signal) => {
      const log = traceSince(trace), model = modelToUse(answering, input.picks.answering, input.key);
      const first = JSON.stringify(setupFor(input, model.id));
      return openSocket({
        // Security: the key is part of the address, so the address never reaches a log or an error.
        url: `${liveUrl}?key=${encodeURIComponent(input.key)}`,
        signal,
        log,
        closedBy: (code, reason) => closedBy(code, reason, model),
        line: {
          greet: (ws) => ws.send(first),
          onMessage: (data, _binary, ws) => jsonIn<ServerMessage>(data)?.setupComplete ? () => {
            const line = new GeminiLine(ws, { on, log }, model);
            on({ type: "open" });
            return line;
          } : undefined,
        },
      });
    },
  };
}
