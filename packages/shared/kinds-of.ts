import type { ActionKind } from "./action-kinds.ts";
import { buysWithApp, changesApp, sendsWithApp, type AppCall } from "./app-calls.ts";
import { appMailOf } from "./app-mail.ts";
import type { WireEvent } from "./bot-work.ts";
import type { EmailToolName } from "./email.ts";
import { messageReviewOf } from "./message-review.ts";
import { nameIsCommand } from "./tool-name.ts";
import type { OptionCardData, WireMessage } from "./wire.ts";

export type ToolKind = ActionKind | "by what it calls";

export const BOT_TOOL_KINDS: Readonly<Record<string, ToolKind>> = {
  set_status: "app-note",
  send_message: "words",
  read_file: "look",
  coordinate_bots: "message-bot",
  submit_output: "message-bot",
  assignment_status: "look",
  assignment_control: "message-bot",
  list_bots: "look",
  get_bot: "look",
  usage_limits: "look",
  run_tako_script: "by what it calls",
  checklist: "bot-card",
  react: "words",
  create_document: "file",
  update_document: "file",
  list_documents: "look",
  draw_design: "design",
  read_design: "look",
  export_design: "file",
  delete_design: "delete-data",
  select_computer: "use-computer",
  list_threads: "look",
  close_thread: "message-bot",
  start_thread: "start-work",
  message_thread: "message-bot",
  read_thread: "look",
  stop_thread: "message-bot",
  list_engines: "look",
  list_models: "look",
  create_tracked_tasks: "small-change",
  list_tracked_tasks: "look",
  update_tracked_tasks: "small-change",
  vm_exec: "remote-command",
  attach_file: "file",
  show_widget: "bot-card",
  show_html: "bot-card",
  show_ui: "bot-card",
  confirm_purchase: "buy",
  show_cards: "found",
  create_bot: "make-bot",
  list_team_setup: "look",
  list_team_library: "look",
  propose_team_setup: "make-bot",
  propose_bot_deletion: "delete-bot",
  request_credential: "type-secret",
  use_secret: "use-login",
  request_sign_in: "do-yourself",
  fill_login: "use-login",
  send_voice_note: "words",
  web_search_many: "look",
  read_pages: "look",
  x_search: "look",
  research_search: "look",
  research_endpoint: "look",
  research_call: "look",
  message_person: "words",
  check_in_message: "words",
  list_unread_notifications: "look",
  mark_notifications_read: "small-change",
  tell_me_about: "own-memory",
  commitment: "own-memory",
  app_settings: "small-change",
  manage_tako: "look",
  tako_action: "by what it calls",
  manage_bot_skills: "own-work",
  connect_ai_key: "connection",
  chat_app_bots: "connection",
  list_devices: "look",
  run_command: "remote-command",
  memory_update: "own-memory",
  retry_thread: "message-bot",
  recall_memory: "look",
  vault_contact: "small-change",
  session_search: "look",
  trigger_info: "look",
  trigger: "own-work",
  delete_trigger: "delete-data",
  wait_until: "app-note",
  list_waits: "look",
  cancel_wait: "app-note",
  background_job: "start-work",
  propose_profile: "own-work",
  propose_model: "small-change",
  read_skill: "look",
  skills_list: "look",
  skill_manage: "own-work",
  mcp_server: "access-setting",
};

export const APP_TOOL_KINDS: Readonly<Record<string, ToolKind>> = {
  find_app_actions: "look",
  read_app_action: "look",
  run_app_action: "by what it calls",
  connect_apps: "connect-app",
};

export const EMAIL_TOOL_KINDS: Readonly<Record<EmailToolName, ActionKind>> = {
  EMAIL_LIST_MAILBOXES: "look",
  EMAIL_LIST_MESSAGES: "look",
  EMAIL_SEARCH_MESSAGES: "look",
  EMAIL_READ_MESSAGE: "look",
  EMAIL_MOVE_MESSAGES: "app-change",
  EMAIL_ARCHIVE_MESSAGES: "app-change",
  EMAIL_MARK_MESSAGES: "app-change",
  EMAIL_SEND_MESSAGE: "message",
};

export const BROWSER_TOOL_KINDS: Readonly<Record<string, ToolKind>> = {
  agent_browser_skills_get: "look",
  agent_browser_open: "browser-move",
  agent_browser_back: "browser-move",
  agent_browser_forward: "browser-move",
  agent_browser_reload: "browser-move",
  agent_browser_close: "browser-move",
  agent_browser_tab_new: "browser-move",
  agent_browser_tab_list: "browser-move",
  agent_browser_tab_switch: "browser-move",
  agent_browser_tab_close: "browser-move",
  agent_browser_snapshot: "browser-move",
  agent_browser_read: "browser-move",
  agent_browser_screenshot: "browser-move",
  agent_browser_get_text: "browser-move",
  agent_browser_get_url: "browser-move",
  agent_browser_get_title: "browser-move",
  agent_browser_console: "browser-move",
  agent_browser_wait_ms: "browser-move",
  agent_browser_wait_for_load: "browser-move",
  agent_browser_wait_for_selector: "browser-move",
  agent_browser_wait_for_text: "browser-move",
  agent_browser_scroll: "browser-move",
  agent_browser_hover: "browser-move",
  agent_browser_type: "browser-move",
  agent_browser_fill: "browser-move",
  restart_browser: "browser-move",
  agent_browser_click: "browser-commit",
  agent_browser_press: "browser-commit",
  agent_browser_select: "browser-commit",
  agent_browser_check: "browser-commit",
  agent_browser_uncheck: "browser-commit",
  agent_browser_drag: "browser-commit",
  agent_browser_upload: "browser-commit",
  agent_browser_dialog: "browser-commit",
  agent_browser_eval: "browser-commit",
  agent_browser_batch: "by what it calls",
};

export const COMPUTER_COMMAND_KINDS: Readonly<Record<string, ActionKind>> = {
  "snapshot": "computer-move",
  "find": "computer-move",
  "screenshot": "computer-move",
  "get": "computer-move",
  "is": "computer-move",
  "wait": "computer-move",
  "list-windows": "computer-move",
  "list-apps": "computer-move",
  "list-displays": "computer-move",
  "list-surfaces": "computer-move",
  "list-notifications": "computer-move",
  "clipboard-get": "computer-move",
  "status": "computer-move",
  "skills get": "computer-move",
  "type": "computer-move",
  "set-value": "computer-move",
  "clear": "computer-move",
  "focus": "computer-move",
  "expand": "computer-move",
  "collapse": "computer-move",
  "scroll": "computer-move",
  "scroll-to": "computer-move",
  "hover": "computer-move",
  "mouse-move": "computer-move",
  "mouse-wheel": "computer-move",
  "launch": "computer-move",
  "focus-window": "computer-move",
  "resize-window": "computer-move",
  "move-window": "computer-move",
  "minimize": "computer-move",
  "maximize": "computer-move",
  "restore": "computer-move",
  "open-system-surface": "computer-move",
  "clipboard-set": "computer-move",
  "clipboard-clear": "computer-move",
  "dismiss-notification": "computer-move",
  "dismiss-all-notifications": "computer-move",
  "click": "computer-commit",
  "double-click": "computer-commit",
  "triple-click": "computer-commit",
  "right-click": "computer-commit",
  "mouse-click": "computer-commit",
  "press": "computer-commit",
  "drag": "computer-commit",
  "select": "computer-commit",
  "toggle": "computer-commit",
  "check": "computer-commit",
  "uncheck": "computer-commit",
  "close-app": "computer-commit",
  "notification-action": "computer-commit",
};

const ENGINE_TOOL_KINDS: Readonly<Record<string, ActionKind>> = {
  Bash: "command",
  PowerShell: "command",
  shell: "command",
  Write: "file-change",
  Edit: "file-change",
  MultiEdit: "file-change",
  NotebookEdit: "file-change",
  edit: "file-change",
  delete: "file-change",
  move: "file-change",
  Read: "look",
  read: "look",
  search: "look",
  think: "look",
  WebFetch: "look",
  WebSearch: "look",
  fetch: "look",
};

const RESERVED_SERVER_TOOLS: Readonly<Record<string, Readonly<Record<string, ToolKind>>>> = {
  agents: BOT_TOOL_KINDS, apps: APP_TOOL_KINDS, browser: BROWSER_TOOL_KINDS,
};

const kindIn = (kinds: Readonly<Record<string, ToolKind>>, name: string): ToolKind | undefined => Object.hasOwn(kinds, name) ? kinds[name] : undefined;

export function toolKind(name: string): ToolKind {
  const [, server = "", tool = ""] = /^mcp__([a-z]+)__(.+)$/.exec(name) ?? [];
  const known = server ? kindIn(RESERVED_SERVER_TOOLS[server] ?? {}, tool) : kindIn(ENGINE_TOOL_KINDS, name);
  return known ?? (nameIsCommand(name) ? "command" : "added-tool");
}

export function appActionKind(call: AppCall): ActionKind {
  if (appMailOf(call)) return "message";
  if (buysWithApp(call)) return "buy";
  if (call.app.effect === "delete") return "app-delete";
  if (messageReviewOf([call])) return "message";
  if (sendsWithApp(call)) return "app-send";
  return changesApp(call) ? "app-change" : "look";
}

export const MESSAGE_KINDS: Readonly<Record<Exclude<WireMessage["kind"], "options">, ActionKind>> = {
  "text": "words",
  "activity": "app-note",
  "screen": "computer-move",
  "connector": "connect-app",
  "secret": "type-secret",
  "signin": "do-yourself",
  "routine.run": "start-work",
  "goal.run": "start-work",
  "digest": "app-note",
  "compaction": "app-note",
  "compacted": "app-note",
  "call": "call",
  "widget": "bot-card",
  "app": "bot-card",
  "ui": "bot-card",
  "design": "design",
};

export const EVENT_KINDS: Readonly<Record<WireEvent["kind"], ActionKind>> = {
  "wait": "app-note",
  "ai": "app-note",
  "batch": "app-note",
  "app": "access-setting",
  "routine": "app-note",
  "same-name": "app-note",
  "computer": "app-note",
  "answered-for-you": "message-bot",
};

type DetailOfACard =
  | "title" | "subtitle" | "options" | "requestType" | "answered" | "answeredText" | "dismissed" | "answeredBy" | "decider" | "requestId" | "tool"
  | "actionKind" | "held" | "expired" | "stopped" | "heldCode" | "allowKey" | "forScript" | "allowSession" | "allowTask" | "autoApplied" | "undone"
  | "fixedOptions" | "send" | "waits" | "revision" | "emailProblem" | "sendResult";

type CardKinds = { readonly [Field in Exclude<keyof OptionCardData, DetailOfACard>]-?: ActionKind | ((value: NonNullable<OptionCardData[Field]>) => ActionKind) };

export const CARD_KINDS: CardKinds = {
  purchase: "buy",
  email: "message",
  messageReview: "message",
  outboundRequest: ({ purchase }) => purchase ? "buy" : "app-send",
  scriptList: "script-list",
  computer: "use-computer",
  jobOffer: "job-offer",
  routineRequest: "suggested-routine",
  webhookRequest: "own-work",
  skillRequest: "own-work",
  skillsChange: "own-work",
  profileRequest: "own-work",
  modelRequest: "small-change",
  settingsChange: "access-setting",
  mcpRequest: "access-setting",
  teamSetupRequest: ({ deletion }) => deletion ? "delete-bot" : "make-bot",
  teamMemoryRequest: "own-memory",
  commandAllowlist: "command",
  appAction: "app-change",
  questionRequest: "your-words",
  quotaSwitch: "your-words",
  waitRequest: "app-note",
};

export function cardKind(card: OptionCardData): ToolKind {
  if (card.actionKind) return card.actionKind;
  for (const field of Object.keys(CARD_KINDS) as (keyof CardKinds)[]) {
    const value = card[field], kind = CARD_KINDS[field] as ActionKind | ((value: unknown) => ActionKind);
    if (value !== undefined) return typeof kind === "function" ? kind(value) : kind;
  }
  return card.tool && card.requestType !== "question" ? toolKind(card.tool) : "your-words";
}
