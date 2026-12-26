import type { KeyVerdict, ModelUse, PauseStep, RefusedModel, Speed, SpeedChoice, Voice, VoiceModel, VoiceServiceId } from "../../../packages/shared/voice-services.ts";
import type { TypedInChat } from "./typed-in-chat.ts";

export type { KeyVerdict, PauseStep, Speed, SpeedChoice, Voice, VoiceServiceId };

export type Picks = Readonly<Partial<Record<ModelUse, string>>>;

export interface ListedModel extends VoiceModel {
  languages?: readonly string[];
}

export interface ModelShelf {
  readonly recommended: ListedModel;
  read(key: string, signal: AbortSignal): Promise<readonly ListedModel[]>;
  lastReadOrAsIs(id: string, key: string): ListedModel | undefined;
}

/** A service that holds a spoken conversation. One adapter per service; nothing outside it knows the service's messages. */
export interface CallService {
  readonly id: VoiceServiceId;
  /** "relay": sound passes through the home server. "direct": the page sends it to the service itself. */
  readonly sound: "relay" | "direct";
  /** "exact": reads the given line word for word. "own-words": is told what to report and phrases it. */
  readonly saysResults: "exact" | "own-words";
  readonly outputRate: 16000 | 24000;
  readonly models: Readonly<Partial<Record<Exclude<ModelUse, "hearing">, ModelShelf>>>;
  acts(picks: Picks): { pause: boolean; words: boolean };
  languages(): readonly string[] | "auto";
  speeds(choice: { language: string; voice: string }): SpeedChoice;
  voices(key: string, signal: AbortSignal): Promise<readonly Voice[]>;
  checkKey(key: string, signal: AbortSignal): Promise<KeyVerdict>;
  /** Resolves once the service takes sound. A refusal rejects with a `CallRefused`. */
  open(input: OpenCall, on: (event: ServiceEvent) => void, signal: AbortSignal): Promise<CallLine>;
}

export interface OpenCall {
  key: string;
  /** "" is the service's own first choice. */
  voice: string;
  speed: Speed;
  /** "auto" or a language code. */
  language: string;
  /** Codes of the languages the person probably speaks, the likeliest first; for "auto". */
  likely: readonly string[];
  instructions: string;
  history: ReadonlyArray<{ who: "person" | "bot"; text: string }>;
  picks: Picks;
  pause: PauseStep;
  words: readonly string[];
  /** The page's connection offer; "direct" only. */
  offer?: string;
}

/** One open call. Everything here is safe to call after the line closed. */
export interface CallLine {
  /** The answer to the page's offer; "direct" only. */
  readonly answer?: string;
  /** The microphone: 16-bit mono at 16 kHz; "relay" only. */
  sound(pcm: Uint8Array): void;
  /** The job is with the bot: the voice goes on talking. */
  took(jobId: string): void;
  refuseTooLong(jobId: string): void;
  /** To be heard. */
  say(update: SayUpdate): void;
  readonly takesPictures: readonly string[];
  typedInChat(typed: TypedInChat): void;
  /** For the voice to know, not to say. */
  note(text: string): void;
  /** The page's count of what was played before a cut. */
  heard(turnId: string, ms: number): void;
  change(patch: { voice?: string; speed?: Speed; language?: string }): "now" | "next-call";
  close(): void;
}

export interface SayUpdate {
  jobId?: string;
  kind: "result" | "question" | "approval" | "line";
  /** The whole message, clamped; for "own-words". */
  full: string;
  /** At most two sentences; for "exact". */
  gist: string;
  when: "at-a-pause" | "now";
}

export type CloseReason = "done" | "refused" | "allowance" | "network" | "expired" | "service";

export type ServiceEvent =
  | { type: "open" }
  | { type: "sound"; turnId: string; pcm: Uint8Array }
  | { type: "person-started" }
  | { type: "person-stopped" }
  /** `text` is the whole turn so far, here and in `voice-words`. `overVoice`: what is new in it was said while the voice could
   * be heard, so it may be the voice's own echo; only from a "direct" service, whose `sound` never comes. */
  | { type: "person-words"; turnId: string; text: string; final: boolean; overVoice?: boolean }
  | { type: "voice-words"; turnId: string; text: string; final: boolean }
  | { type: "voice-stopped"; turnId: string }
  | { type: "cut-off"; turnId: string; heardMs?: number; heardText?: string }
  | { type: "job"; jobId: string; writtenTask?: string }
  | { type: "hang-up-asked" }
  /** `detail` is for logs only and holds no key, address or spoken words. */
  | { type: "closed"; why: CloseReason; seconds?: number; detail?: string; refusedModel?: RefusedModel };

export class CallRefused extends Error {
  readonly why: Exclude<CloseReason, "done">;
  constructor(why: Exclude<CloseReason, "done">, detail: string) {
    super(detail);
    this.name = "CallRefused";
    this.why = why;
  }
}

export class ModelRefused extends CallRefused {
  readonly model: RefusedModel;
  constructor(service: VoiceServiceId, use: ModelUse, { id, name }: VoiceModel) {
    super("service", `refused the ${use} model ${id}`);
    this.model = { service, use, id, name };
  }
}

/** The service, or the agent picked for it, holds no call in the chosen language. Nothing was opened. */
export class LanguageRefused extends CallRefused {
  readonly language: string;
  constructor(language: string) {
    super("service", `no call in ${language}`);
    this.language = language;
  }
}
