import { randomUUID } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";

import { RUN_COMMAND_TOOL } from "../../packages/shared/ask-first.ts";
import type { AskFirstCardRequest, AskFirstOutcome, AskFirstRequest } from "./ask-first.ts";
import { redactSecretsInText } from "./redact.ts";
import type { HeldCall } from "./script-lists.ts";

export const SCRIPT_RUN_HEADER = "x-tako-script-run";

const running = new Map<string, ScriptRun>();

export const scriptRunOf = (headers: IncomingHttpHeaders): ScriptRun | undefined => running.get(String(headers[SCRIPT_RUN_HEADER]));

export class ScriptRun {
  readonly id = randomUUID();
  private readonly botName: string;
  private readonly script: string;
  private readonly answers = new Map<string, Promise<AskFirstOutcome>>();
  readonly heldForTheEnd: HeldCall[] = [];
  private openCards = 0;
  private waitingSince = 0;
  private waitedMs = 0;
  private declined = false;

  constructor(botName: string, script: string) {
    this.botName = botName;
    this.script = script;
    running.set(this.id, this);
  }

  end(): void {
    running.delete(this.id);
  }

  get personSaidNo(): boolean {
    return this.declined;
  }

  readonly clockWithoutWaits = (): number => (this.openCards ? this.waitingSince : Date.now()) - this.waitedMs;

  async whileCardIsOpen<T>(answer: Promise<T>): Promise<T> {
    if (!this.openCards) this.waitingSince = Date.now();
    this.openCards += 1;
    try {
      return await answer;
    } finally {
      this.openCards -= 1;
      if (!this.openCards) this.waitedMs += Date.now() - this.waitingSince;
    }
  }

  async ask(request: AskFirstRequest, showCard: (card: AskFirstCardRequest) => Promise<AskFirstOutcome>): Promise<AskFirstOutcome> {
    const key = request.oncePerScript;
    const answer = await (key === undefined
      ? this.whileCardIsOpen(showCard(request))
      : this.oneAnswerFor(key, () => this.whileCardIsOpen(showCard({ ...request, change: this.changeForScript(request), forScript: true }))));
    if (answer === "deny") this.declined = true;
    return answer;
  }

  private oneAnswerFor(key: string, ask: () => Promise<AskFirstOutcome>): Promise<AskFirstOutcome> {
    const answer = this.answers.get(key) ?? ask();
    this.answers.set(key, answer);
    return answer;
  }

  private changeForScript({ tool, subject, change }: AskFirstRequest): string {
    return tool === RUN_COMMAND_TOOL
      ? `${change}\n\n${this.botName}'s script may run more commands on ${subject}: your answer counts for all of them. The script:\n${redactSecretsInText(this.script)}`
      : `${change}\n${this.botName}'s script may do this many times: your answer counts for all of them.`;
  }
}
