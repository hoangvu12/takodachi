import { z } from "zod";

import { EMAIL_TOOL_NAMES } from "../../packages/shared/email.ts";
import { APP_TOOLS } from "./app-door/tools.ts";
import { plainToolRequest } from "./app-door/plain-tools.ts";
import type { StepAnswer } from "./computers/code-mode/run-script.ts";
import { jsonIn, RUN_SCRIPT_TOOL, stepAnswer, textOf, type ToolResult } from "./computers/code-mode/script-tool.ts";
import { SAID_NO, STILL_ASKING } from "./computers/device-computers.ts";
import { APPS_PROXY_TIMEOUT_MS } from "./harness-budget.ts";
import { harnessMcpRequest, type HarnessMcpKind } from "./harness-mcp-request.ts";
import { SCRIPT_RUN_HEADER, type ScriptRun } from "./script-run.ts";

export interface ScriptServer { kind: HarnessMcpKind; token: string }

export const SERVER_NAMES: Record<HarnessMcpKind, string> = { connectors: "apps", email: "email", browser: "browser", computer: "computer" };

const replied = z.object({ result: z.custom<ToolResult>((value) => Array.isArray((value as ToolResult | undefined)?.content)) });

export function serversWith(tool: string): readonly HarnessMcpKind[] {
  if ((EMAIL_TOOL_NAMES as readonly string[]).includes(tool)) return ["email"];
  if (APP_TOOLS.some(({ name }) => name === tool) || plainToolRequest(tool, {})) return ["connectors"];
  if (tool.startsWith("agent_browser_")) return ["browser", "computer"];
  return tool.startsWith("desktop_") || tool === RUN_SCRIPT_TOOL ? ["computer"] : [];
}

export async function callScriptServer({ kind, token }: ScriptServer, harnessUrl: string, run: ScriptRun, name: string, args: unknown, stop: AbortSignal): Promise<StepAnswer> {
  const frame = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } };
  const call = async () => replied.parse(await harnessMcpRequest(frame, { url: harnessUrl, token, kind, stop, headers: { [SCRIPT_RUN_HEADER]: run.id }, timeoutMs: APPS_PROXY_TIMEOUT_MS })).result;
  let result = await call();
  while (textOf(result) === STILL_ASKING) result = await run.whileCardIsOpen(call());
  if (textOf(result) === SAID_NO) return { ends: SAID_NO };
  if (kind === "browser" || kind === "computer") return stepAnswer(result, name.startsWith("agent_browser_") ? "browser" : "desktop");
  const text = textOf(result);
  if (result.isError) return { ok: false, error: text };
  const data = (result.structuredContent as { data?: unknown } | undefined)?.data;
  return { ok: true, value: data ?? jsonIn(text) ?? text };
}
