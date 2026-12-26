import { WebSocket, type RawData } from "ws";

import { ModelRefused, type CallLine, type CloseReason, type SayUpdate, type ServiceEvent, type Speed } from "./contract.ts";
import type { TurnImageInput } from "../contracts.ts";
import { reportOf } from "./job-tools.ts";
import { closeSocket, withoutSecrets } from "./service-socket.ts";
import { typedOf, type TypedInChat } from "./typed-in-chat.ts";

const REPLY_START_GRACE_MS = 3_000;

export type TellVoice = (text: string) => void;
interface VoiceTurn { readonly id: string; text: string }
export interface PersonTurn { readonly id: string; text: string; answered: boolean }

export interface LineEars {
  on(event: ServiceEvent): void;
  log(line: string): void;
}

export abstract class RelayLine implements CallLine {
  readonly takesPictures: readonly string[] = [];
  protected readonly ws: WebSocket;
  protected readonly on: (event: ServiceEvent) => void;
  protected readonly log: (line: string) => void;
  protected voiceTurn: VoiceTurn | null = null;
  private readonly bytesPerMs: number;
  private turns = 0;
  protected personTurn: PersonTurn | null = null;
  private personTalking = false;
  private replyDue = 0;
  private playsUntil = 0;
  private readonly waiting: Array<() => void> = [];
  private pause: ReturnType<typeof setTimeout> | null = null;
  private typing: Promise<void> = Promise.resolve();
  private failure: { why: CloseReason; detail: string } | null = null;
  private closing = false;
  private over = false;

  constructor(ws: WebSocket, { on, log }: LineEars, outputRate: number) {
    this.ws = ws;
    this.on = on;
    this.log = log;
    this.bytesPerMs = outputRate * Int16Array.BYTES_PER_ELEMENT / 1000;
    ws.on("message", (data, binary) => { if (!this.over) this.receive(data, binary); });
    ws.on("error", () => ws.terminate());
    ws.on("close", (code, reason) => this.ended(code, String(reason)));
  }

  abstract sound(pcm: Uint8Array): void;
  abstract took(jobId: string): void;
  abstract refuseTooLong(jobId: string): void;
  abstract note(text: string): void;
  abstract change(patch: { voice?: string; speed?: Speed; language?: string }): "now" | "next-call";
  protected abstract tellVoice(text: string): void;
  protected abstract receive(data: RawData, binary: boolean): void;
  protected abstract closedBy(code: number, reason: string): CloseReason | ModelRefused;

  heard(_turnId: string, _ms: number): void {}

  say(update: SayUpdate): void {
    const speak = () => this.askToSpeak(reportOf(update));
    if (update.when === "now") speak();
    else void this.typing.then(() => this.atAPause(speak));
  }

  typedInChat(typed: TypedInChat): void {
    this.typing = this.typing.then(async () => {
      const tell = typed.pictures.length ? await this.showPictures(typed.pictures).catch(() => null) : null;
      this.atAPause(() => this.askToSpeak(typedOf(typed, tell !== null), tell ?? undefined));
    });
  }

  protected async showPictures(_pictures: readonly TurnImageInput[]): Promise<TellVoice | null> {
    return null;
  }

  close(): void {
    if (this.closing || this.over) return;
    this.closing = true;
    closeSocket(this.ws);
  }

  private askToSpeak(text: string, tell: TellVoice = (words) => this.tellVoice(words)): void {
    this.replyDue = Date.now() + REPLY_START_GRACE_MS;
    tell(text);
  }

  protected atAPause(then: () => void): void {
    this.waiting.push(then);
    this.nextInPause();
  }

  protected send(name: string, message: object): void {
    if (this.over || this.ws.readyState !== WebSocket.OPEN) return;
    this.log(`out ${name}`);
    this.ws.send(JSON.stringify(message));
  }

  protected sendSound(data: Uint8Array | string): void {
    if (!this.over && this.ws.readyState === WebSocket.OPEN) this.ws.send(data, { binary: typeof data !== "string" });
  }

  protected fail(why: CloseReason, detail: string): void {
    this.failure = { why, detail };
    closeSocket(this.ws);
  }

  protected voiceSounds(pcm: Buffer): void {
    const { id } = this.openVoice();
    this.playsUntil = Math.max(this.playsUntil, Date.now()) + pcm.length / this.bytesPerMs;
    this.on({ type: "sound", turnId: id, pcm });
  }

  protected voiceSays(wholeTurn: string): void {
    const turn = this.openVoice();
    turn.text = wholeTurn;
    this.on({ type: "voice-words", turnId: turn.id, text: wholeTurn.trim(), final: false });
  }

  protected voiceDone(): void {
    const turn = this.voiceTurn;
    if (!turn) return this.nextInPause();
    this.voiceTurn = null;
    const text = turn.text.trim();
    if (text) this.on({ type: "voice-words", turnId: turn.id, text, final: true });
    this.on({ type: "voice-stopped", turnId: turn.id });
    this.nextInPause();
  }

  protected personInterrupts(): PersonTurn {
    if (this.personTalking && this.personTurn) return this.personTurn;
    const cut = this.voiceTurn;
    this.voiceTurn = null;
    this.playsUntil = 0;
    this.personTalking = true;
    this.settlePerson();
    const turn = this.newPersonTurn();
    this.on({ type: "person-started" });
    if (cut) this.on({ type: "cut-off", turnId: cut.id });
    return turn;
  }

  protected personStops(): void {
    if (!this.personTalking) return;
    this.personTalking = false;
    this.replyDue = Date.now() + REPLY_START_GRACE_MS;
    this.on({ type: "person-stopped" });
    this.nextInPause();
  }

  protected personSays(wholeTurn: string, { turn = this.personTurn ?? this.newPersonTurn(), final = false }: { turn?: PersonTurn; final?: boolean } = {}): void {
    turn.text = wholeTurn;
    turn.answered ||= final;
    const words = wholeTurn.trim();
    if (words) this.on({ type: "person-words", turnId: turn.id, text: words, final: turn.answered });
  }

  protected settlePerson(): void {
    const turn = this.personTurn;
    if (!turn || turn.answered) return;
    turn.answered = true;
    const text = turn.text.trim();
    if (text) this.on({ type: "person-words", turnId: turn.id, text, final: true });
  }

  protected get playsForMs(): number {
    return Math.max(0, this.playsUntil - Date.now());
  }

  protected get quiet(): boolean {
    return !this.voiceTurn && !this.playsForMs;
  }

  protected newPersonTurn(): PersonTurn {
    this.personTurn = { id: `person-${++this.turns}`, text: "", answered: false };
    return this.personTurn;
  }

  private openVoice(): VoiceTurn {
    if (!this.voiceTurn) {
      this.personStops();
      this.settlePerson();
      this.replyDue = 0;
      this.voiceTurn = { id: `voice-${++this.turns}`, text: "" };
    }
    return this.voiceTurn;
  }

  private nextInPause(): void {
    if (this.pause) clearTimeout(this.pause);
    this.pause = null;
    if (this.over || !this.waiting.length || this.voiceTurn || this.personTalking) return;
    const wait = Math.max(this.playsUntil, this.replyDue) - Date.now();
    if (wait <= 0) {
      this.waiting.shift()!();
      return this.nextInPause();
    }
    this.pause = setTimeout(() => this.nextInPause(), wait);
    this.pause.unref();
  }

  private ended(code: number, reason: string): void {
    if (this.over) return;
    if (this.pause) clearTimeout(this.pause);
    this.settlePerson();
    this.over = true;
    if (!this.closing) this.log(`closed ${code} ${withoutSecrets(reason)}`.trimEnd());
    const cause = this.closing ? "done" : this.failure?.why ?? this.closedBy(code, reason);
    if (cause instanceof ModelRefused) return this.on({ type: "closed", why: cause.why, detail: cause.message, refusedModel: cause.model });
    this.on({ type: "closed", why: cause, ...(cause === "done" ? {} : { detail: this.failure?.detail ?? `closed ${code}` }) });
  }
}
