import type { CallTrouble } from "../../../packages/shared/voice-call.ts";
import type { LiveCallRecord, LiveCallState } from "../../../packages/shared/wire.ts";
import type { RequestAuth } from "../request-auth.ts";
import type { StoreChange } from "../store.ts";
import type { CallWords } from "./call-words.ts";
import type { CallService, OpenCall } from "./contract.ts";

export type CallActivity = "idle" | "working" | "waiting";
export type CallSendResult = { kind: "started" | "steered"; messageId: string } | { kind: "queued"; queueId: string };
export type CallRespondResult = { ok: true } | { ok: false; error: string };
export type VoiceChoice = Pick<OpenCall, "voice" | "speed" | "language" | "picks" | "pause" | "words">;

export interface CallDeps {
  store: { onChange(listener: (change: StoreChange) => void): () => void };
  send(input: { auth: RequestAuth; botId: string; threadId: string; text: string; callId: string }): Promise<CallSendResult>;
  respond(input: { auth: RequestAuth; threadId: string; requestId: string; behavior: "allow" | "deny" | "answer"; message?: string; callId?: string }): Promise<CallRespondResult>;
  queued(botId: string, threadId: string, queueId: string): boolean;
  signedIn(auth: RequestAuth): boolean;
  personKey(auth: RequestAuth): string | undefined;
  activity(botId: string, threadId: string): CallActivity;
  broadcast(frame: { kind: "live.call"; botId: string; threadId: string; call: LiveCallState | null }): void;
  service(botId: string): { service: CallService; key: string } | { trouble: CallTrouble; language?: string } | { next: "turns" };
  settings(): { readTypedReplies: boolean; idleMinutes: number };
  voice(botId: string, service: CallService): VoiceChoice;
  opening(botId: string, threadId: string): Pick<OpenCall, "instructions" | "history" | "likely">;
  language(threadId: string, choice: string): string | undefined;
  speakable(text: string): string[];
  gist(botId: string, answer: string): Promise<string>;
  writeTask(botId: string, said: OpenCall["history"]): Promise<string | null>;
  callEnded(input: { botId: string; threadId: string; saidSinceTask: readonly string[] }): void;
  words: Pick<CallWords, "put">;
  recordCall(input: { threadId: string; botName: string; record: LiveCallRecord }): void;
  log(line: string): void;
  now?(): number;
}
