import { resolveAgentsCall } from "../../../packages/shared/agents-tool-names.ts";
import { allowsTool, type ToolScope } from "../../../packages/shared/tool-scope.ts";
import { NOT_ALLOWED } from "../ask-first.ts";
import type { ScriptStep, StepAnswer } from "../computers/code-mode/run-script.ts";
import { SCRIPT_RUN_HEADER, type ScriptRun } from "../script-run.ts";
import { callTool, toolCallContextFromEnv } from "./agents-call.ts";
import { availableTools, catalogProfileFromEnv } from "./agents-catalog.ts";
import type { Json } from "./agents-client.ts";
import { SCRIPTABLE_TOOL_NAMES } from "./agents-script-tool.ts";
import { sendToolReceipt } from "./agents-timing.ts";

export interface ScriptTurn {
  env: Record<string, string>;
  toolScope?: ToolScope;
}

function refusal({ env, toolScope }: ScriptTurn, name: string, args: Json): string | null {
  const runs = resolveAgentsCall(name, args).name;
  if (!SCRIPTABLE_TOOL_NAMES.has(runs)) return `${name} does not run in a script: call it directly.`;
  if (!availableTools(catalogProfileFromEnv(env)).some((tool) => tool.name === runs) || !allowsTool(toolScope, { kind: "mcp", server: "agents", name }, args)) {
    return `${name} is not available in this conversation.`;
  }
  return null;
}

export async function callFromScript(turn: ScriptTurn, run: ScriptRun, { command: name, args }: ScriptStep, stop: AbortSignal): Promise<StepAnswer> {
  const context = toolCallContextFromEnv(turn.env, stop, { [SCRIPT_RUN_HEADER]: run.id }), startedAt = Date.now();
  const refused = refusal(turn, name, args);
  if (refused) {
    await sendToolReceipt(context, name, args, startedAt, { ok: false, error: `script refused: ${refused}` });
    return { ends: refused };
  }
  try {
    const { text, isError, structured, waitsForPerson } = await callTool(name, args, context);
    await sendToolReceipt(context, name, args, startedAt, { ok: !isError, error: text });
    if (waitsForPerson || text === NOT_ALLOWED) return { ends: text };
    return isError ? { ok: false, error: text } : { ok: true, value: structured ?? text };
  } catch (error) {
    const message = (error as Error).message;
    await sendToolReceipt(context, name, args, startedAt, { ok: false, error: message });
    return { ok: false, error: message };
  }
}
