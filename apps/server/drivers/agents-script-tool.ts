import { SCRIPT_LIMITS } from "../computers/code-mode/run-script.ts";
import { scriptInputSchema, textOf, type ScriptTime, type ToolResult } from "../computers/code-mode/script-tool.ts";
import type { ToolCallContext, ToolCallResult } from "./agents-call.ts";
import type { Json } from "./agents-client.ts";

export const TAKO_SCRIPT_TOOL = "run_tako_script";
export const TAKO_SCRIPT_PATH = "/api/internal/tako-script";
export const TAKO_SCRIPT_TIME: ScriptTime = { defaultMs: 120_000, maxMs: 600_000 };

export const SECRET_TOOL_NAMES: ReadonlySet<string> = new Set(["request_credential", "use_secret", "fill_login", "connect_ai_key"]);

export async function callTakoScript(args: Json, context: ToolCallContext): Promise<ToolCallResult> {
  const result = await context.client.api(TAKO_SCRIPT_PATH, { method: "POST", body: JSON.stringify(args) }) as unknown as ToolResult;
  const images = result.content.flatMap((part) => part.type === "image" ? [part] : []);
  return { text: textOf(result), ...(images.length ? { images } : {}), ...(result.isError ? { isError: true } : {}) };
}

export const TAKO_SCRIPT_DEFINITION = {
  name: TAKO_SCRIPT_TOOL,
  description:
    `Run JavaScript that calls Tako's tools. Worth using for many similar calls, or a chain where one result feeds the next: only what the script returns or logs comes back to you, and the last ${SCRIPT_LIMITS.pictures} pictures its calls gave. ` +
    `\`await tako(tool, args)\` calls one tool of this server by its name with that tool's own arguments, e.g. \`await tako("list_bots", {})\`. It returns the tool's data, an object where the tool has one and its text otherwise, and throws when the call fails. ` +
    `A call in a script has the permissions of a direct one. Where that needs the person's yes, the script waits for the card, and one yes covers its repeats: the same Action or setting, or every command on that computer. ` +
    `A no ends the script; what already ran stays done. Secrets stay out: ${[...SECRET_TOOL_NAMES].join(", ")} and a call that carries a secret are direct calls, and end the script. ` +
    `Also there: \`await sleep(ms)\` and console.log; no files, network or shell of its own. ` +
    `Limits: ${SCRIPT_LIMITS.steps} calls, ${TAKO_SCRIPT_TIME.maxMs / 1000} seconds without the waits for cards, ${SCRIPT_LIMITS.outputChars} characters of output.`,
  inputSchema: scriptInputSchema(TAKO_SCRIPT_TIME),
};
