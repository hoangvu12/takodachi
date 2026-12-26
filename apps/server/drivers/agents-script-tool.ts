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
    `Run JavaScript that calls Tako's tools: for many similar calls, or a chain where one result feeds the next. Only what the script returns or logs comes back, and its last ${SCRIPT_LIMITS.pictures} pictures. ` +
    `\`await tako(tool, args)\` calls one tool of this server, or of your apps, email, browser or computer, e.g. \`await tako("list_bots", {})\`. It returns the tool's data, or its text, and throws when the call fails. ` +
    `Calls have the permissions of direct ones. One that needs a yes waits for the card, and one yes covers repeats: the same Action, setting or app change, or every command on that computer. A no ends the script; what ran stays done. ` +
    `One that can't be undone (an email, a message, deleting a bot, a chat or files) returns \`{ queued: true }\`: those go on one card when the script finishes; none run if it fails. ` +
    `Secrets stay out: ${[...SECRET_TOOL_NAMES].join(", ")} and calls that carry a secret are direct calls. ` +
    `Also: \`await sleep(ms)\`, console.log; no files, network or shell. ` +
    `Limits: ${SCRIPT_LIMITS.steps} calls, ${TAKO_SCRIPT_TIME.maxMs / 1000} seconds without waits for cards, ${SCRIPT_LIMITS.outputChars} characters of output.`,
  inputSchema: scriptInputSchema(TAKO_SCRIPT_TIME),
};
