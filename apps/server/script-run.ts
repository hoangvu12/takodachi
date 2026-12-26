import { randomUUID } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";

import type { AskFirstOutcome } from "./ask-first.ts";

export const SCRIPT_RUN_HEADER = "x-tako-script-run";

const running = new Map<string, ScriptRun>();

export const scriptRunOf = (headers: IncomingHttpHeaders): ScriptRun | undefined => running.get(String(headers[SCRIPT_RUN_HEADER]));

export class ScriptRun {
  readonly id = randomUUID();
  private readonly answers = new Map<string, Promise<AskFirstOutcome>>();
  private openCards = 0;
  private waitingSince = 0;
  private waitedMs = 0;

  constructor() {
    running.set(this.id, this);
  }

  end(): void {
    running.delete(this.id);
  }

  readonly clockWithoutWaits = (): number => (this.openCards ? this.waitingSince : Date.now()) - this.waitedMs;

  async whileCardIsOpen(answer: Promise<AskFirstOutcome>): Promise<AskFirstOutcome> {
    if (!this.openCards) this.waitingSince = Date.now();
    this.openCards += 1;
    try {
      return await answer;
    } finally {
      this.openCards -= 1;
      if (!this.openCards) this.waitedMs += Date.now() - this.waitingSince;
    }
  }

  oneAnswerFor(actionId: string, ask: () => Promise<AskFirstOutcome>): Promise<AskFirstOutcome> {
    const answer = this.answers.get(actionId) ?? ask();
    this.answers.set(actionId, answer);
    return answer;
  }
}
