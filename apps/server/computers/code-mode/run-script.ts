import { existsSync } from "node:fs";
import { Worker } from "node:worker_threads";

import "../../designs/wasm-crash-fix.ts";
import { recordsText } from "../../records-block.ts";

export const SCRIPT_LIMITS = {
  scriptChars: 65_536,
  defaultMs: 30_000,
  maxMs: 120_000,
  steps: 500,
  memoryMb: 64,
  outputChars: 20_000,
  pictures: 4,
} as const;

const SANDBOX_START_TIMEOUT_MS = 30_000;
const LISTED_STEPS = 30;
const SHORTEST_RECHECK_MS = 100;

export type ScriptCommands = "computer" | "apps" | "tako";
export interface WorkerInput { script: string; commands: ScriptCommands }
export interface Picture { data: string; mimeType: string }
export interface ScriptStep { program: string; command: string; args: Record<string, unknown> }
export type StepAnswer =
  | { ok: true; value: unknown; pictures?: Picture[] }
  | { ok: false; error: string; details?: unknown }
  | { ends: string };

export type ToWorker = { step: number; answer: { ok: true; value: unknown } | { ok: false; error: string; details?: unknown } };
export type FromWorker = { ready: true } | { step: number; ask: ScriptStep } | { done: ScriptEnd };
export interface ScriptEnd { ok: boolean; said: string; cut?: boolean; returned?: string }

export interface ScriptResult extends ScriptEnd { text: string; pictures: Picture[]; steps: RunningStep[] }

interface RunningStep { label: string; state: "running" | "done" | "failed" | "refused"; error?: string }

export async function runScript(input: {
  script: string;
  commands: ScriptCommands;
  timeoutMs: number;
  signal: AbortSignal;
  runStep(step: ScriptStep, signal: AbortSignal): Promise<StepAnswer>;
  clock?: () => number;
}): Promise<ScriptResult> {
  const source = new URL("./script.worker.ts", import.meta.url);
  const worker = new Worker(existsSync(source) ? source : new URL("./computers/code-mode/script.worker.js", import.meta.url), {
    workerData: { script: input.script, commands: input.commands } satisfies WorkerInput, execArgv: [], env: {}, resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 },
  });
  const over = new AbortController();
  const origin = input.commands === "tako" ? "your script" : "your script on this computer";
  const clock = input.clock ?? Date.now;
  const steps: RunningStep[] = [];
  const pictures: Picture[] = [];
  let timer: NodeJS.Timeout | undefined;
  let endsAt = 0;

  const end = await new Promise<ScriptEnd>((resolve) => {
    const stop = (said: string) => resolve({ ok: false, said });
    const stoppedOutside = () => stop(typeof input.signal.reason === "string" ? input.signal.reason : "The request ended, so the script was stopped.");
    if (input.signal.aborted) return stoppedOutside();
    input.signal.addEventListener("abort", stoppedOutside, { signal: over.signal });
    timer = setTimeout(() => stop("The script's sandbox did not start, so nothing ran."), SANDBOX_START_TIMEOUT_MS);

    async function take(step: number, ask: ScriptStep): Promise<void> {
      if (steps.length >= SCRIPT_LIMITS.steps) return stop(`The script was stopped after ${SCRIPT_LIMITS.steps} steps.`);
      const listed: RunningStep = { label: `${ask.program} ${ask.command}`, state: "running" };
      steps.push(listed);
      const answer = await input.runStep(ask, over.signal).catch((error: unknown): StepAnswer => ({ ok: false, error: error instanceof Error ? error.message : String(error) }));
      if ("ends" in answer) {
        listed.state = "refused";
        return stop(answer.ends);
      }
      if (over.signal.aborted) return;
      listed.state = answer.ok ? "done" : "failed";
      if (!answer.ok) {
        listed.error = answer.error;
        return worker.postMessage({ step, answer } satisfies ToWorker);
      }
      pictures.push(...answer.pictures ?? []);
      worker.postMessage({ step, answer: { ok: true, value: answer.value } } satisfies ToWorker);
    }

    function timeOver(): void {
      const left = endsAt - clock();
      if (left > 0) {
        timer = setTimeout(timeOver, Math.max(left, SHORTEST_RECHECK_MS));
        return;
      }
      over.abort();
      const unlessAStepEndedIt = () => stop(`The script ran for more than ${input.timeoutMs / 1000} seconds and was stopped.`);
      setImmediate(unlessAStepEndedIt);
    }

    worker.on("message", (message: FromWorker) => {
      if ("ready" in message) {
        clearTimeout(timer);
        endsAt = clock() + input.timeoutMs;
        timer = setTimeout(timeOver, input.timeoutMs);
      } else if ("ask" in message) void take(message.step, message.ask);
      else resolve({ ...message.done, said: message.done.said && recordsText(origin, message.done.said) });
    });
    worker.once("error", (error) => stop(`The script was stopped: ${recordsText(origin, error instanceof Error ? error.message : String(error))}`));
  });

  clearTimeout(timer);
  over.abort();
  void worker.terminate();
  return { ...end, text: `${end.said}${stepList(end.ok, steps)}`.trim(), pictures: pictures.slice(-SCRIPT_LIMITS.pictures), steps };
}

function stepList(ok: boolean, steps: readonly RunningStep[]): string {
  const failed = steps.filter(({ state }) => state === "failed").length;
  if (ok) return `\n${steps.length === 1 ? "1 step" : `${steps.length} steps`} ran${failed ? `, ${failed} failed` : ""}.`;
  if (!steps.length) return "\nNo step ran.";
  const shown = steps.slice(-LISTED_STEPS);
  const lines = shown.map(({ label, state }, index) =>
    `${steps.length - shown.length + index + 1}. ${label}: ${state === "running" ? "was running, so it may have happened" : state}`);
  return `\nSteps${shown.length < steps.length ? ` (the last ${shown.length} of ${steps.length})` : ""}:\n${lines.join("\n")}`;
}
