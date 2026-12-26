import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { OptionCardData } from "../../packages/shared/wire.ts";
import { writeFileAtomic } from "./atomic.ts";
import type { Store } from "./store.ts";

export interface WaitingCard {
  requestId: string;
  botId: string;
  threadId: string;
  messageId: string;
  news?: { text: string; wakes: boolean };
}

export interface WaitingCardsDeps {
  store: Pick<Store, "appendMessage" | "bot" | "messagesFor" | "onChange" | "patchMessage">;
  dataDir: string;
  cannotStartNow(botId: string, threadId: string): boolean;
  startTurn(botId: string, threadId: string, text: string): Promise<unknown>;
}

interface Kind { file: string; newsTurn: string; newsHeading: string }

const AFTER_TURN_MS = 400;

export class WaitingCards<T extends WaitingCard> {
  private readonly deps: WaitingCardsDeps;
  private readonly kind: Kind;
  private readonly file: string;
  private readonly telling = new Map<string, string[]>();
  private cards: Map<string, T>;

  constructor(deps: WaitingCardsDeps, kind: Kind) {
    this.deps = deps;
    this.kind = kind;
    this.file = join(deps.dataDir, kind.file);
    this.cards = this.load();
    deps.store.onChange((change) => {
      if (change.type === "bot.deleted" || change.type === "bot.left") this.drop((card) => card.botId === change.botId);
      else if (change.type === "thread.deleted") this.drop((card) => card.threadId === change.threadId);
    });
  }

  private load(): Map<string, T> {
    try {
      return new Map((JSON.parse(readFileSync(this.file, "utf8")) as T[]).map((card) => [card.requestId, card]));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`${this.kind.file}: the cards that wait for the person could not be read:`, error);
      return new Map();
    }
  }

  private write(next: Map<string, T>): void {
    writeFileAtomic(this.file, JSON.stringify([...next.values()]), { mode: 0o600 });
    this.cards = next;
  }

  private drop(gone: (card: T) => boolean): void {
    const kept = [...this.cards].filter(([, card]) => !gone(card));
    if (kept.length !== this.cards.size) this.write(new Map(kept));
  }

  all(): T[] {
    return [...this.cards.values()];
  }

  get(requestId: string): T | undefined {
    return this.cards.get(requestId);
  }

  save(card: T): void {
    this.write(new Map(this.cards).set(card.requestId, card));
  }

  show(threadId: string, data: OptionCardData, recordOf: (messageId: string) => T): void {
    const message = this.deps.store.appendMessage(threadId, { role: "bot", kind: "options", card: data });
    const card = recordOf(message.id);
    try {
      this.save(card);
    } catch (error) {
      this.patchCard(card, { answered: "unavailable", dismissed: true });
      throw error;
    }
  }

  patchCard({ threadId, messageId }: Pick<WaitingCard, "threadId" | "messageId">, patch: Partial<OptionCardData>): void {
    const card = this.deps.store.messagesFor(threadId).find((message) => message.id === messageId)?.card;
    if (card) this.deps.store.patchMessage(threadId, messageId, { card: { ...card, ...patch } });
  }

  alreadySettled(threadId: string, requestId: string): { status: number; body: Record<string, unknown> } {
    const message = this.deps.store.messagesFor(threadId).find((one) => one.card?.requestId === requestId)!;
    if (!message.card!.answered) {
      this.patchCard({ threadId, messageId: message.id }, { answered: "unavailable", dismissed: true });
      return { status: 200, body: { ok: true, outcome: "unavailable" } };
    }
    return { status: 200, body: { ok: true, outcome: message.card!.answered === "allow" ? "allowed-once" : "rejected", alreadySettled: true } };
  }

  settle(card: T, patch: Partial<OptionCardData>): void {
    if (!this.cards.has(card.requestId)) return;
    this.save(card);
    this.patchCard(card, patch);
    this.startNewsTurn(card.threadId);
  }

  private startNewsTurn(threadId: string): void {
    const owed = this.all().find((card) => card.threadId === threadId && card.news?.wakes);
    if (!owed || this.telling.has(threadId) || this.deps.cannotStartNow(owed.botId, threadId)) return;
    this.telling.set(threadId, []);
    void this.deps.startTurn(owed.botId, threadId, this.kind.newsTurn).catch(() => this.keepNewsForNextTurn(threadId));
  }

  private keepNewsForNextTurn(threadId: string): void {
    this.telling.delete(threadId);
    this.write(new Map([...this.cards].map(([id, card]) => [id, card.threadId === threadId && card.news ? { ...card, news: { ...card.news, wakes: false } } : card])));
  }

  takeNews(threadId: string): string {
    const owed = this.all().filter((card) => card.threadId === threadId && card.news);
    if (!owed.length) return "";
    this.telling.set(threadId, owed.map((card) => card.requestId));
    return `\n\n[${this.kind.newsHeading}]\n${owed.map((card) => card.news!.text).join("\n\n")}`;
  }

  onTurnEnd(threadId: string, ok: boolean): void {
    const told = this.telling.get(threadId);
    if (told && ok) {
      this.telling.delete(threadId);
      this.drop((card) => told.includes(card.requestId));
    } else if (told) this.keepNewsForNextTurn(threadId);
    setTimeout(() => this.startNewsTurn(threadId), AFTER_TURN_MS).unref?.();
  }

  startNewsTurns(): void {
    for (const threadId of new Set(this.all().map((card) => card.threadId))) this.startNewsTurn(threadId);
  }
}
