import { callScriptTool } from "../computers/code-mode/script-tool.ts";
import { callFromScript, type ScriptTurn } from "../drivers/agents-script-call.ts";
import { TAKO_SCRIPT_PATH } from "../drivers/agents-script-tool.ts";
import { ScriptRun } from "../script-run.ts";
import { PASS, type RouteHandler } from "./table.ts";

export function createTakoScriptRoute(deps: { turn: ScriptTurn | undefined; live(): boolean; readBody(): Promise<unknown> }): RouteHandler {
  return async ({ res, path, method, json }) => {
    if (method !== "POST" || path !== TAKO_SCRIPT_PATH) return PASS;
    const { turn } = deps;
    if (!turn) return json(res, 403, { error: "Scripts are not available in this conversation." });
    const args = await deps.readBody(), abort = new AbortController(), run = new ScriptRun();
    res.once("close", () => { if (!res.writableEnded) abort.abort(); });
    try {
      return json(res, 200, await callScriptTool(args, "tako", async (step, stop) =>
        deps.live() ? callFromScript(turn, run, step, stop) : { ends: "The turn ended, so the script was stopped." }, abort.signal, run.clockWithoutWaits));
    } finally {
      run.end();
    }
  };
}
