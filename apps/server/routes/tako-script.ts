import { callScriptTool } from "../computers/code-mode/script-tool.ts";
import { callFromScript, type ScriptTurn } from "../drivers/agents-script-call.ts";
import { TAKO_SCRIPT_PATH, TAKO_SCRIPT_TIME } from "../drivers/agents-script-tool.ts";
import { ScriptRun } from "../script-run.ts";
import { PASS, type RouteHandler } from "./table.ts";

export function createTakoScriptRoute(deps: { turn: ScriptTurn | undefined; botName: string; showStatus(status: string): void; live(): boolean; readBody(): Promise<unknown> }): RouteHandler {
  return async ({ res, path, method, json }) => {
    if (method !== "POST" || path !== TAKO_SCRIPT_PATH) return PASS;
    const { turn } = deps;
    if (!turn) return json(res, 403, { error: "Scripts are not available in this conversation." });
    const args = await deps.readBody() as { script?: unknown }, abort = new AbortController(), run = new ScriptRun(deps.botName, String(args.script));
    res.once("close", () => { if (!res.writableEnded) abort.abort(); });
    try {
      return json(res, 200, await callScriptTool(args, "tako", async (step, stop) =>
        deps.live() ? callFromScript(turn, run, step, stop, deps.showStatus) : { ends: "The turn ended, so the script was stopped." }, abort.signal, { time: TAKO_SCRIPT_TIME, clock: run.clockWithoutWaits }));
    } finally {
      run.end();
    }
  };
}
