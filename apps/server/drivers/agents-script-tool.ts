import { SCRIPT_LIMITS } from "../computers/code-mode/run-script.ts";
import { SCRIPT_INPUT_SCHEMA, textOf, type ToolResult } from "../computers/code-mode/script-tool.ts";
import type { ToolCallContext, ToolCallResult } from "./agents-call.ts";
import type { Json } from "./agents-client.ts";

export const TAKO_SCRIPT_TOOL = "run_tako_script";
export const TAKO_SCRIPT_PATH = "/api/internal/tako-script";

export const SCRIPTABLE_TOOL_NAMES: ReadonlySet<string> = new Set([
  "read_file", "assignment_status", "assignment_control", "list_bots", "get_bot", "usage_limits",
  "create_document", "update_document", "list_documents", "list_threads", "close_thread", "start_thread",
  "message_thread", "read_thread", "stop_thread", "list_engines", "list_models", "create_tracked_tasks", "list_tracked_tasks",
  "update_tracked_tasks", "create_bot", "list_team_setup", "list_team_library", "web_search_many", "x_search",
  "research_search", "research_endpoint", "research_call", "tell_me_about", "commitment",
  "manage_bot_skills", "list_devices", "memory_update", "retry_thread", "recall_memory", "session_search",
  "trigger_info", "trigger", "delete_trigger", "wait_until", "list_waits", "cancel_wait", "background_job", "read_skill",
  "skills_list", "skill_manage", "read_pages", "list_unread_notifications", "mark_notifications_read", "tako_action",
]);

export async function callTakoScript(args: Json, context: ToolCallContext): Promise<ToolCallResult> {
  const result = await context.client.api(TAKO_SCRIPT_PATH, { method: "POST", body: JSON.stringify(args) }) as unknown as ToolResult;
  return { text: textOf(result), ...(result.isError ? { isError: true } : {}) };
}

export const TAKO_SCRIPT_DEFINITION = {
  name: TAKO_SCRIPT_TOOL,
  description:
    `Run JavaScript that calls Tako's tools. Worth using for many similar calls, or a chain where one result feeds the next: only what the script returns or logs comes back to you. ` +
    `\`await tako(tool, args)\` calls one tool of this server by its name with that tool's own arguments, e.g. \`await tako("list_bots", {})\`. It returns the tool's data, an object where the tool has one and its text otherwise, and throws when the call fails. ` +
    `Lookups, searches, quiet changes and tako_action work in a script; sends, secrets and cards of other tools stay direct calls. A tako_action that needs the person's yes waits for one card, and that yes covers every repeat of the Action in the script. ` +
    `A no, and any other call that is refused or needs the person's approval, ends the script; what already ran stays done. ` +
    `Also there: \`await sleep(ms)\` and console.log; no files, network or shell. ` +
    `Limits: ${SCRIPT_LIMITS.steps} calls, ${SCRIPT_LIMITS.maxMs / 1000} seconds, ${SCRIPT_LIMITS.outputChars} characters of output.`,
  inputSchema: SCRIPT_INPUT_SCHEMA,
};
