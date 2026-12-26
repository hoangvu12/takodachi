import { callScriptTool, type ToolResult } from "../computers/code-mode/script-tool.ts";
import { callFromScript, type ScriptTurn } from "../drivers/agents-script-call.ts";
import { TAKO_SCRIPT_PATH, TAKO_SCRIPT_TIME } from "../drivers/agents-script-tool.ts";
import type { HeldCall } from "../script-lists.ts";
import { ScriptRun } from "../script-run.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface TakoScriptDeps {
  turn: ScriptTurn | undefined;
  botName: string;
  showStatus(status: string): void;
  showList(calls: HeldCall[]): string;
  live(): boolean;
  readBody(): Promise<unknown>;
}

export function createTakoScriptRoute(deps: TakoScriptDeps): RouteHandler {
  const withHeldCalls = (result: ToolResult, held: HeldCall[]): ToolResult => {
    if (!held.length) return result;
    const text = result.isError ? `The script failed, so its queued calls (${held.length}) were dropped: nothing of them was done, and the person was not asked.` : deps.showList(held);
    return { ...result, content: [...result.content, { type: "text", text }] };
  };

  return async ({ res, path, method, json }) => {
    if (method !== "POST" || path !== TAKO_SCRIPT_PATH) return PASS;
    const { turn } = deps;
    if (!turn) return json(res, 403, { error: "Scripts are not available in this conversation." });
    const args = await deps.readBody() as { script?: unknown }, abort = new AbortController(), run = new ScriptRun(deps.botName, String(args.script));
    res.once("close", () => { if (!res.writableEnded) abort.abort(); });
    try {
      const result = await callScriptTool(args, "tako", async (step, stop) =>
        deps.live() ? callFromScript(turn, run, step, stop, deps.showStatus) : { ends: "The turn ended, so the script was stopped." }, abort.signal, { time: TAKO_SCRIPT_TIME, clock: run.clockWithoutWaits });
      return json(res, 200, withHeldCalls(result, run.heldForTheEnd));
    } finally {
      run.end();
    }
  };
}
