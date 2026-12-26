import { resolveAgentsCall } from "../../../packages/shared/agents-tool-names.ts";
import { allowsTool, type ToolScope } from "../../../packages/shared/tool-scope.ts";
import { STATUS_TOOL } from "../../../packages/shared/turn-progress.ts";
import { NOT_ALLOWED } from "../ask-first.ts";
import { RUN_SCRIPT_TOOL } from "../computers/code-mode/script-tool.ts";
import type { HarnessMcpKind } from "../harness-mcp-request.ts";
import type { ScriptStep, StepAnswer } from "../computers/code-mode/run-script.ts";
import { CONFIRM_PURCHASE_TOOL } from "../outbound-hold.ts";
import { SCRIPT_RUN_HEADER, type ScriptRun } from "../script-run.ts";
import { callScriptServer, SERVER_NAMES, serversWith, type ScriptServer } from "../script-servers.ts";
import { hasPlaceholder } from "../secret-placeholders.ts";
import { callTool, toolCallContextFromEnv, type ToolCallResult } from "./agents-call.ts";
import { availableTools, catalogProfileFromEnv } from "./agents-catalog.ts";
import type { Json } from "./agents-client.ts";
import { SECRET_TOOL_NAMES, TAKO_SCRIPT_TOOL } from "./agents-script-tool.ts";
import { sendToolReceipt } from "./agents-timing.ts";

export interface ScriptTurn {
  env: Record<string, string>;
  toolScope?: ToolScope;
}

const SECRET_FIELDS: ReadonlySet<string> = new Set(["secret", "secrets", "clientSecret", "secretRef"]);

function carriesSecret(value: unknown): boolean {
  if (typeof value === "string") return hasPlaceholder(value) || value.includes("secret-ref:");
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(([field, inner]) => (SECRET_FIELDS.has(field) && Boolean(inner)) || carriesSecret(inner));
}

export interface ScriptHost {
  showStatus(status: string): void;
  server(kind: HarnessMcpKind): ScriptServer | undefined;
  usedScreen(surface: "browser" | "computer"): void;
}

function refusal({ env, toolScope }: ScriptTurn, runs: string, name: string, args: Json, server: ScriptServer | undefined): string | null {
  if (runs === TAKO_SCRIPT_TOOL || runs === RUN_SCRIPT_TOOL) return "A script can't start another script: put the calls in this one.";
  if (SECRET_TOOL_NAMES.has(runs) || carriesSecret(args)) return `Secrets stay out of scripts: call ${name} directly.`;
  if (server) return allowsTool(toolScope, { kind: "mcp", server: SERVER_NAMES[server.kind], name }, args) ? null : `${name} is not available in this conversation.`;
  if (!availableTools(catalogProfileFromEnv(env)).some((tool) => tool.name === runs) || !allowsTool(toolScope, { kind: "mcp", server: "agents", name }, args)) {
    return `${name} is not available in this conversation.`;
  }
  return null;
}

export async function callFromScript(turn: ScriptTurn, run: ScriptRun, { command: name, args }: ScriptStep, stop: AbortSignal, host: ScriptHost): Promise<StepAnswer> {
  const context = toolCallContextFromEnv(turn.env, stop, { [SCRIPT_RUN_HEADER]: run.id }), startedAt = Date.now();
  const runs = resolveAgentsCall(name, args).name;
  const server = serversWith(runs).flatMap((kind) => host.server(kind) ?? [])[0];
  const refused = refusal(turn, runs, name, args, server);
  if (refused) {
    await sendToolReceipt(context, name, args, startedAt, { ok: false, error: `script refused: ${refused}` });
    return { ends: refused };
  }
  if (server) {
    const answer = await callScriptServer(server, turn.env.TAKO_HARNESS_URL!, run, name, args, stop);
    const error = "ends" in answer ? answer.ends : answer.ok ? undefined : answer.error;
    await sendToolReceipt(context, name, args, startedAt, { ok: error === undefined, error });
    if (server.kind === "browser" || server.kind === "computer") host.usedScreen(server.kind);
    return run.personSaidNo ? { ends: error ?? NOT_ALLOWED } : answer;
  }
  const calling = callTool(name, args, context).catch((error: Error): ToolCallResult => ({ text: error.message, isError: true }));
  const { text, isError, structured, images } = await (runs === CONFIRM_PURCHASE_TOOL ? run.whileCardIsOpen(calling) : calling);
  await sendToolReceipt(context, name, args, startedAt, { ok: !isError, error: text });
  if (run.personSaidNo) return { ends: isError ? text : NOT_ALLOWED };
  if (isError) return { ok: false, error: text };
  if (runs === STATUS_TOOL) host.showStatus(String(args.status));
  return { ok: true, value: structured ?? text, ...(images ? { pictures: images } : {}) };
}
