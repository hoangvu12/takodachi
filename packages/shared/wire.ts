/** The client-visible wire model for tasks, bots and messages. A field
 * here is one the server emits in every response and SSE frame that carries
 * the shape. */
import type { SkillSwitches } from "./app-skills.ts";
import type { ApprovalMode } from "./approval-mode.ts";
import type { ToolScope } from "./tool-scope.ts"; import type { ComputerAnswer, ComputerInUse, ComputerQuestion } from "./computer-use.ts";
import type { CommandAllowlistCandidate } from "./command-allowlist.ts";
import type { TurnDigest } from "./digest.ts";
import type { CompactedField, TaskCompactionFields } from "./compaction.ts"; import type { WireBotJob, WireCommand, WireEvent, WireJobPart, WireOpenBotJob, WireOpenedThread } from "./bot-work.ts";
import type { BotAvatarCrop, MascotFaceColor } from "./bot-avatar.ts";
import type { StoredBodyId } from "./bot-body.ts";
import type { ReplyStyle } from "./reply-style.ts";
import type { SharedListGap } from "./home.ts";
import type { CredentialTargetId, CUSTOM_SECRET_TARGET, SecretDelivery } from "./credential-request.ts";
import type { TeamSetupRequest } from "./team-setup.ts"; import type { DefaultBotFields, HelperIntroField } from "./default-bot.ts";
import type { SetupCardFields } from "./setup-card.ts";
import type { RoutineRequestCardData } from "./routine-request.ts";
import type { WebhookRequestCardData } from "./webhook-request.ts"; import type { WaitCardField, WaitLineField } from "./wait-request.ts"; import type { PurchaseCardField } from "./purchase.ts"; import type { EmailCardField } from "./email-review.ts"; import type { ScriptListCardField } from "./script-list.ts"; import type { MessageCardField } from "./message-review.ts"; import type { CardsField } from "./cards/index.ts";
import type { ProfileRequestCardData } from "./profile-request.ts";
import type { PlaceRow } from "./place-view.ts";
import type { ModelRequestCardData } from "./model-request.ts";
import type { ConnectorCardData } from "./connector-card.ts"; import type { McpChangeRequest } from "./mcp-request.ts";
import type { SkillRequestCardData } from "./skill-request.ts";
import type { SkillsChange } from "./skills-change.ts";
import type { SettingsChange } from "./settings-change.ts";
import type { QuestionRequestCardData } from "./ask-question.ts";
import type { AutomationLine, RoutineRunCardData, RoutineStartLine } from "./routine-run.ts";
import type { WidgetPayload } from "./widget.ts";
import type { UiCardPayload } from "./ui-card.ts";
import type { AppFromRef, AppPayload } from "./app.ts";
import type { GroupGoalRunCardData } from "./group-goal-run.ts";
import type { RuntimeEvent } from "./runtime-events.ts";
import type { NotificationLogEntry, NotifyPhoneState } from "./notification.ts";
import type { Routine, RoutineRun } from "./routines.ts";
import type { WebhookAttempt, WebhookTrigger } from "./webhooks.ts";
import type { InboxItem } from "./inbox.ts";
import type { ChangedList, LIST_CHANGED_FRAME } from "./list-changes.ts";
import type { TRACKED_TASKS_FRAME } from "./tracked-task-view.ts";
import type { SKILLS_FRAME } from "./app-skills.ts";
import type { LiveCallRecord, LiveCallState } from "./live-call-wire.ts";
import type { VoiceServiceId } from "./voice-services.ts";

export type { LiveCallRecord, LiveCallState, LiveCallStatus, LiveClient, LiveEndReason } from "./live-call-wire.ts";

/** Reasoning-effort levels, ascending: a union of what any engine accepts;
 * each driver declares the subset its CLI will take. */
export const EFFORT_LEVELS = ["none", "low", "medium", "high", "xhigh", "max"] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

export function isEffortLevel(value: unknown): value is EffortLevel {
  return typeof value === "string" && (EFFORT_LEVELS as readonly string[]).includes(value);
}

/** instanceId is the routing key. */
export interface ModelSelection {
  instanceId: string;
  model: string;
  /** Optional: no effort means no flag, and the CLI keeps its own default. */
  effort?: EffortLevel;
  /** Explicit model-specific variant. Omitted leaves the native session alone. */
  variant?: string;
}

/** The remote computer backend. Legacy "box" input is normalized to the user's VPS. */
export type CloudBackend = "box" | "vps";

/** A place a bot can act. `cloud` uses the user's own VPS. */
export type Surface = "cloud" | "local" | "browser";

export const TAKO_COLOR_NAMES = ["green", "blue", "red", "orange", "purple", "cyan", "pink", "yellow", "teal", "coral",
  "brown", "silver", "chrome", "plum", "lavender", "indigo", "lime", "grey"] as const;
export type TakoColor = (typeof TAKO_COLOR_NAMES)[number];

export function isTakoColor(value: unknown): value is TakoColor {
  return typeof value === "string" && (TAKO_COLOR_NAMES as readonly string[]).includes(value);
}

/** The face a bot rests on, as one of the engine's state names. */
export type TakoExpression = string;

/** What the bot is doing right now, as the harness sees it. `parked.computer`
 * is task-level only: a turn that settled at the computer wait ceiling and
 * resumes when the seat frees. It never elevates the bot-level activity and
 * never counts as busy. */
export type BotActivity = "working" | "waiting-on-you" | "idle" | "no-signal" | "dead" | "parked.computer";

export interface RemoteOrEngineParent { botId: string; threadId: string; worksInBotChat?: true }

/** The bot that opened a thread on itself or a teammate. */
export interface TaskOpenedBy {
  botId: string;
  name: string;
  delegationId?: string;
  kind?: "pair" | "work";
  /** The opener's own conversation this "work" thread was opened from.
   * Everything that conversation later sends this bot continues here. */
  threadId?: string;
  at: number;
}

/** The bot that closed a thread it opened (or one of its own). */
export interface TaskClosedBy {
  botId: string;
  name: string;
  at: number;
}

/** What a task has spent, banked once per settled turn. */
export interface TaskUsage {
  input: number;
  output: number;
  /** cached share of input (context the model re-read) */
  cachedInput?: number;
  /** null until any turn reported a cost, most engines never do */
  costUsd: number | null;
  turns: number;
  /** the most recent settled turn on its own */
  lastTurn?: { input: number; output: number; cachedInput?: number; costUsd: number | null };
  /** what filled the model's window on the last model call, and the window's size; each absent while not known */
  context?: { tokens?: number; window?: number };
}

export interface BotMovedTo {
  team: { id: string; name: string };
  state: "moving" | "moved";
  at: number;
}

/** One task = one conversation with its own context, thread and provider
 * session. */
export interface WireTask extends TaskCompactionFields {
  /** Outstanding handoffs, not an active provider turn. */
  waitingForTeammates?: boolean;
  threadId: string;
  title: string;
  createdAt: number;
  /** The first message already drove a title attempt for this thread, so a
   * later one does not rename a thread the person may have retitled. */
  titleFromFirstMessage?: true;
  /** Organizational grouping only; never a directory or provider context. */
  projectId?: string;
  /** The commands the bot runs from this conversation, oldest first. */
  commands?: WireCommand[];
  /** The open jobs this conversation asked other bots for, oldest first. */
  botJobs?: WireOpenBotJob[];
  /** Detached routine execution, reachable through its visible results card. */ routineRunId?: string; /** The bot works here apart from the person's chats and no list shows it: what it ends with, and a card it waits on, lands in its starred chat (apps/server/background-threads.ts). Only the person makes a visible chat. */ background?: true;
  /** Work from outside (a webhook, an app's event) reached this conversation: what it starts or runs stays confined, for good. */ outside?: true;
  /** This is a chat-app group's conversation with the bot: locked, and outside too. */ chatGroup?: { app: import("./messengers.ts").MessengerPlatform; chatId: string };
  openedBy?: TaskOpenedBy; parent?: RemoteOrEngineParent;
  /** The view of a subagent the bot's engine ran in `parent` (Claude's Task/Agent, Codex's spawn_agent): read-only, nobody
   * writes here, and its own words never reach the engine. `status`: running until the subagent reports back. */
  subagent?: { status: "running" | "done" | "failed" }; /** Started by the person beside another open conversation (/new): writing here never makes it main. */ side?: true;
  /** Set by close_thread; absent while the thread is open. */
  closedBy?: TaskClosedBy;
  archivedAt?: number;
  /** The id of the Device that hosts this thread for a bot that lives on another Device. */
  hostedOn?: string;
  /** Only true is stored; absent means unpinned. */
  pinned?: boolean;
  link?: string;
  linkAuto?: boolean;
  /** Epoch ms of the newest message, or createdAt when the thread has none.
   * Server-derived. Clients must not write it. */
  updatedAt?: number;
  lastThreadOrderAt?: number;
  /** 0 means "until new activity"; a future epoch ms means "until then", and
   * an expired value reads as absent. Absent = not snoozed. */
  snoozedUntil?: number;
  /** The thread's own model when a person picked one in it, else its bot's.
   * Always the effective one on the wire. */
  modelSelection?: ModelSelection;
  /** true: the thread runs on its bot's model and moves with it; false: a
   * person picked this thread's model. Derived at projection, never stored. */
  followsBotModel?: boolean; /** This conversation's own backups, in order; absent: its bot's, empty: No backup. */ fallback?: Array<{ instanceId: string; model: string }>;
  approvalMode?: ApprovalMode;
  autoApprove?: boolean;
  alwaysAllow?: string[];
  unread?: boolean;
  /** The newest message on screen the last time the person read this
   * conversation. The New divider goes after it. */
  lastReadMessageId?: string;
  /** true after an edit/branch-switch rewound the visible conversation. */
  rewound?: boolean;
  pinnedMessageId?: string;
  /** Runtime-only state, reset on load and never persisted. */
  activity?: BotActivity;
  busy?: boolean;
  /** Epoch ms when this task's current busy stretch began; runtime-only. */
  turnStartedAt?: number;
  /** Where this conversation works when pinned; absent = follow the bot. */
  surface?: Surface;
  /** The pin above was set by the machine (an Auto turn or the bot's
   * select_computer), not a person.
   * Derived at projection, never stored. */
  surfaceAuto?: true;
  usage?: TaskUsage;
  /** Prompt-cache keep-warm status for this thread, derived at projection;
   * absent when no window is open. */
  cacheKeepWarm?: CacheKeepWarmStatus;
  /** The thread runs on a backup because its own AI hit its limit, was signed out or did not answer: that AI, and when
   * the thread goes back to it (null: once it works again). Derived at projection, only while the thread is still on
   * that backup. */
  backup?: { from: ModelSelection; until: number | null; why?: "signed-out" | "provider" };
  /** the folder this task's turns run in, pinned on its first turn; one in its own folder moves to its bot's working folder. */
  cwd?: string | null;
  /** Set me up was pressed here (apps/server/setup-request.ts): the person's next line in this conversation runs as a
   * setup request. Server-owned; a client only shows it. */
  setupRequest?: { at: number };
}

/** One thread's keep-warm window as a client shows it. Times are epoch ms. */
export interface CacheKeepWarmStatus {
  state: "warm" | "stopped";
  until?: number;
  nextPingAt?: number;
  last?: { at: number; read: number; write: number; costUsd: number | null };
  stopped?: string;
}

/** A lightweight organizational label within one bot. */
export interface BotProject {
  id: string;
  name: string;
  emoji?: string;
}

/** Public, package-authored playbooks installed for a bot. Process
 * guidance only, never executable code, credentials, or grants. */
export interface InstalledPlaybook {
  key: string;
  name: string;
  summary: string;
  triggers: string[];
  instructions: string;
}

/** Listing provenance and connector intent. It never means the apps are
 * authorized. */
export interface InstalledPackageMetadata {
  id: string;
  name: string;
  release: string;
  requiredApps: Array<{ slug: string; label: string; reason: string; optional?: boolean }>;
  source?: "file";
  /** A random id per import. */
  installId?: string;
  /** This bot's key in the package, so a re-export keeps its identity. */
  agentKey?: string;
  /** Set when the bot was created from a package preset. */
  presetKey?: string;
  /** What the package suggested. Never applied: imported bots start at the default level. */
  suggestedApproval?: "ask" | "auto";
}

/** One service's connector tool grant: `"*"` widens to every tool on the
 * service, an explicit list names exact tools. */
export interface ConnectorToolGrant {
  tools: "*" | string[];
}

/** An app's id, e.g. `gmail`. */
export const CONNECTOR_SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,80}$/;
/** The name of an app's action, e.g. `gmail_send_email`. */
export const CONNECTOR_TOOL_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,127}$/;

/** Fails closed: only an absent switch or a strict true allows the helper model; a hand-edited "false" or 0 reads as never. */
export const helperModelAllowed = (bot: { helperModel?: unknown }): boolean => bot.helperModel === undefined || bot.helperModel === true;

/** A bot as a client may see it. avatarUrl is always present (null when the
 * bot has none). */
export interface WireBot extends DefaultBotFields, SkillSwitches {
  waitingForTeammates?: boolean;
  id: string;
  /** The task selected in the UI; running turns keep their own thread id. */
  threadId: string;
  /** Where a routine without a thread of its own reports. Absent only for a
   * bot without threads. */
  mainThreadId?: string;
  /** newest first */
  tasks?: WireTask[];
  projects?: BotProject[];
  name: string;
  title: string;
  description: string;
  /** Standing instructions, the persona body. */
  soul?: string;
  /** sha256 of soul, for spotting a SOUL.md edited outside the app. */
  soulHash?: string;
  /** The SOUL.md mirror differed from soul at the last turn dispatch. */
  soulDrift?: boolean;
  notifications: boolean;
  color: TakoColor;
  mascotExpression?: TakoExpression | null;
  mascotBody?: StoredBodyId | null;
  /** The tako's accessory. Kept apart from mascotBody, which older versions validate strictly. Any value reads through takoLookId; absent draws plain. */
  look?: string | null;
  /** The tako's body shape. Any value reads through takoBodyId; absent stands as the regular body. */
  takoBody?: string | null;
  /** Overrides both eyes and mouth. Absent or null preserves the body's default inks. */
  mascotFaceColor?: MascotFaceColor | null;
  /** App-owned attachment served as this bot's custom profile image;
   * always present on the wire, null when the bot has none. */
  avatarUrl: string | null;
  /** Mascot, or the crop applied to avatarUrl. */
  avatarCrop?: BotAvatarCrop;
  /** Zoom of a custom image. Absent means 1, the unzoomed cover crop. */
  avatarZoom?: number;
  /** Horizontal point of the image kept in the crop, 0–1. Absent means center. */
  avatarFocusX?: number;
  /** Vertical point of the image kept in the crop, 0–1. Absent means center. */
  avatarFocusY?: number;
  /** True when any task has unread output. */
  unread: boolean;
  /** The bot's model: every thread without a model of its own runs on it
   * and moves with it. Navigating tasks never changes this value. */
  modelSelection: ModelSelection;
  /** "Use computer": "off", or the id of the one Device or connected computer it may use. Unset = all of them. */
  computer?: string;
  /** The remote computer backend. Legacy "box" input is normalized to the user's VPS. */
  cloudBackend?: CloudBackend;
  /** Auto mode may prepare/start this bot's managed VPS container. */
  autoStartVps?: boolean;
  /** This bot's own SSH config alias for its managed VPS computer; absent
   * means the default server from Settings → API keys. */
  vpsAlias?: string;
  /** where its tasks run their tools; absent = each task's own folder. Its .claude/settings.json (else the bot folder's) applies in all. */
  cwd?: string;
  /** Auto mode: the bot approves its own tool permissions. */
  autoApprove?: boolean;
  /** Canonical approval level. Missing resolves through autoApprove. */
  approvalMode?: ApprovalMode;
  /** Tools this bot may always use without asking. */
  alwaysAllow?: string[];
  /** Speak this bot's replies aloud as they settle, without being asked. */
  speakReplies?: boolean;
  /** How replies are shaped. Absent = "default". */
  replyStyle?: ReplyStyle;
  /** This bot's own voice id, so bots don't all sound like one person. */
  voice?: string;
  /** Its voice on a call, per service, so switching the service and back keeps each choice. */
  voices?: Partial<Record<VoiceServiceId, string>>;
  voiceSpeed?: string;
  voiceLanguage?: string;
  /** Whether this bot may send voice notes. Absent/true = allowed; false
   * hides the tool and refuses the route even with a voice configured. */
  voiceNotes?: boolean;
  /** Whether this bot may use the X research tools (x_search and its
   * actions), which spend the workspace's treg balance.
   * Absent/false = off: the person turns it on per bot. */
  xResearch?: boolean;
  /** Whether this bot uses native memory. Absent/true = enabled. */
  memoryEnabled?: boolean;
  /** Queue direct-chat messages behind outstanding delegated work. */
  parkDirectMessages?: boolean;
  /** true after an edit/branch-switch rewound the visible conversation. */
  rewound?: boolean;
  pinned?: boolean;
  hidden?: boolean;
  /** On My Cloud, a bot its person moved into one of their teams: `moving` while it goes (no turns, its routines off),
   * `moved` once it lives there (archived here, shown as a line that opens the team). */
  movedTo?: BotMovedTo;
  /** Optional labeled divider used to organize this bot in the sidebar. */
  section?: string;
  /** the one message pinned to the top of this bot's active thread */
  pinnedMessageId?: string;
  /** The person's one Chief of Staff, who oversees and coordinates all their bots. */
  chiefOfStaff?: boolean;
  /** Pause for human approval before this bot talks to a peer. */
  approvePeerComms?: boolean;
  /** Bot ids this bot is allowed to contact. */
  peers?: string[];
  /** Whether this bot may use the workspace's connected apps. */
  composio?: boolean;
  /** Which connected-app tools this bot may call, by service slug. Absent
   * defers to `composio` (unset/true = every tool, false = none); `{}` grants
   * none. Grants never travel in shareable exports. */
  connectorTools?: Record<string, ConnectorToolGrant>;
  connectorScopes?: { apps: Record<string, "read" | "write"> };
  outbound?: { policy: "ask" | "allow"; dailyCap: number };
  /** Whether each of this bot's emails waits for the person. Absent: they do, unless `outbound.policy` is "allow". */
  emailReview?: boolean;
  /** Backups for a limited, signed-out or failing AI, in order. Absent: automatic; empty: No backup (patch null: automatic). */
  fallback?: Array<{ instanceId: string; model: string }>;
  /** What a turn does when its AI's usage limit refuses it and no backup can take over: "wait" (absent) holds it and
   * carries on by itself at the reset, "ask" offers the free model or the wait on a card, "free" moves to the free model. */
  limitMode?: LimitMode;
  /** What the coding threads this bot opens work with: "engine" (absent) is the engine's own skills and plugins on the
   * device the thread runs on, "bot" the skills switched on for the bot. */
  threadsUse?: ThreadsUse;
  /** Whether this bot gets the app's built-in browser. */
  browser?: boolean;
  /** Record a screenshot and a short note of each browser action, kept with the conversation. Off unless true. */
  recordBrowserSteps?: boolean;
  /** Something this bot wants to remember landed in Review learnings since the person last opened that tab, and something still waits there. */
  learningsUnseen?: true;
  /** session_search may read other bots' one-on-one chats, read-only, on the person's own message. On unless false. */
  readsOtherChats?: boolean;
  /** Prompt-cache keep-warm for this bot's Claude threads. Off unless true. */
  cacheKeepWarm?: boolean;
  /** false: the workspace's helper model never writes this bot's background texts. Absent or true: allowed. */
  helperModel?: boolean;
  /** Which of the app-wide MCP servers this bot mounts, by name. */
  mcpServers?: string[];
  /** The MCP servers from the person's own AI apps that are off for this bot, by name; every other one is on. */
  mcpServersOff?: string[];
  /** Owner-selected original tool identities. An empty allowlist permits none. */
  toolScope?: ToolScope;
  /** Id of a named browser profile; absent = the bot's own private session. */
  browserProfile?: string;
  playbooks?: InstalledPlaybook[];
  installedPackage?: InstalledPackageMetadata;
  /** Aggregate of task activity; transient, reset on load. */
  busy?: boolean;
  /** What the bot is doing right now; transient like busy. */
  activity?: BotActivity;
  createdAt: number;
}

/** Where a person's line came from, when they didn't type it in the app: spoken on a Live call, or written in a chat app. */
export type LineVia = "call" | import("./messengers.ts").MessengerPlatform;

/** The person a user message is from, as the server resolved it from their
 * own session; no request body can supply it. `name` is attribution only:
 * nothing may be allowed or refused because of it. `id` is an opaque
 * server-derived key that decides only whose session may answer a card this
 * request raised. */
export interface ResolvedSender {
  name: string;
  id?: string; /** A chat-only device, or another app relaying for someone. */ member?: true;
}

/** Who answered a card: a signed-in person (named as their messages are), the owner on this machine, a session-less
 * local caller on a shared server (`worker`: the Slack worker, or any other process on that machine), or at Full access
 * the bot that decides a teammate's question (`bot`: no `answeredText` yet while it decides; "" when it picks itself). */
export type CardAnswerer = (
  /** `person`: the answering session's opaque person key, so the owner checks
   * can tell whose answer it was. */
  | { kind: "session"; name: string; person?: string }
  | { kind: "loopback" }
  | { kind: "worker" } | { kind: "bot"; name: string }
) & {
  /** "call": decided by voice on a Live call; "reaction": by a 👍 or 👎 on the
   * card. Absent: tapped. */
  via?: "call" | "reaction";
};

/** Opens every compaction summary written without a model (recent excerpts only); the chat labels stored records by it. */
export const EXCERPT_SUMMARY_HEADER = "Historical excerpts in chronological order; newer corrections override older requests. These excerpts may omit earlier details.";

/** A picture's laid-out size in CSS pixels at 1x (EXIF orientation applied). */
export interface MediaSize { w: number; h: number }

/** One transcript line, serialized as stored. */
export interface WireMessage extends HelperIntroField, SetupCardFields, WaitLineField, CardsField, CompactedField {
  roomRequest?: { id: string; phase: "request" | "result" }; handoff?: import("./handoff-line.ts").HandoffLine;
  /** The coordinator's "resumed with X's results" row: the chat folds it into the reply line it follows. */
  peerResume?: true; /** The bot's first line in a chat the person opened (/new, New chat): never read back by a later greeting. */ newChatGreeting?: true;
  id: string;
  role: "bot" | "user";
  kind: "text" | "options" | "activity" | "screen" | "connector" | "secret" | "signin" | "routine.run" | "goal.run" | "digest" | "compaction" | "compacted" | "call" | "widget" | "app" | "ui" | "design";
  text?: string;
  digest?: TurnDigest;
  compaction?: {
    summary: string;
    firstKeptId: string;
    foldedThroughId: string;
    tokensBefore: number;
    by: "person" | "harness"; awayHours?: number;
    /** fresh: a session that started empty by itself, nothing folded is summarized. cleared: the person reset the conversation here, nothing before it reaches the bot, its searches or the chat. */
    fresh?: "day" | "idle"; cleared?: true;
  };
  /** Renderers receive only the allowlisted /api/attachments URL. `file`
   * entries are opened through the message-scoped file route, never by path. */
  attachments?: Array<
    | { kind: "image"; path: string; mime: string; name?: string }
    | { kind: "file"; path: string; mime: string; name: string; /** the stored copy's size; older messages have none */ bytes?: number }
    /** `text` is the words the note speaks (secret-redacted when stored): clients show it behind a
     * collapsed transcript, never as message body, and the model's replay folds it back after `text`. */
    | { kind: "audio"; path: string; mime: string; durationMs?: number; text?: string }
  >;
  /** Pixel sizes of the stored pictures this message shows, by stored file name (an image attachment's or an
   * attached-image line's basename), so clients reserve each picture's box before its bytes arrive. A name missing
   * here has no known size yet. */
  media?: Record<string, MediaSize>;
  card?: OptionCardData;
  /** widget rows (kind "widget"): a bot-authored UI tree. `text` is its
   * readable fallback for clients that do not know the kind. */
  widget?: WidgetPayload;
  /** UI card rows (kind "ui"): an A2UI v1.0 card a bot showed with show_ui. `text` is its readable fallback. */
  ui?: UiCardPayload; /** Design card rows (kind "design"). */ design?: import("./design/card.ts").DesignCardPayload;
  /** widget rows the server built from records (mail, calendar, other
   * bots' work) rather than the bot: replayed to the bot only as labelled
   * data, never as its own words, and never edited by a bot. */
  serverCard?: true;
  /** A person's line Set me up turned into a setup request: the bot reads it as `/setup <text>`; the chat shows `text`. */
  setupRequest?: true;
  /** user rows: the typed yes that allowed the request `replyToId` names. */
  allowedRequest?: true;
  /** app rows (kind "app"): bot HTML or an MCP server's UI. `text` is always the readable fallback. */
  app?: AppPayload;
  /** user rows sent by an app's ui/message: the app row that sent them. Every client draws "Sent from <title>". */
  fromApp?: AppFromRef;
  /** user rows sent with parts of a bot's page or Design the person pointed at: what each chip said. */
  pointed?: import("./design/pick.ts").PointedRef[]; /** user rows that pointed at chats, documents or files with @: what each one was. */ refs?: import("./references.ts").MessageRef[];
  connector?: ConnectorCardData;
  secret?: SecretRequestCardData;
  backup?: { id: string; name: string; bytes: number; gone?: true };
  /** signin rows: the bot asked the person to sign in to a site themselves. */
  signIn?: SignInRequestCardData;
  /** One idempotently updated status card for a routine run. */
  routineRun?: RoutineRunCardData;
  automation?: AutomationLine;
  /** user rows a routine run started with: the prompt is the bot's, never shown; clients draw a quiet line instead. */
  routineStart?: RoutineStartLine;
  /** Terminal receipt for a goal. */
  goalRun?: GroupGoalRunCardData;
  /** call rows (kind "call"): the finished Live call this row records. */
  call?: LiveCallRecord;
  /** activity messages: tool name + outcome. */
  tool?: {
    name: string; ok?: boolean; spoken?: string; setup?: boolean; terminal?: boolean; summary?: string; newSession?: true; // newSession: the line /new leaves in the chat it opened, never news for the notice card, the sidebar or the mascot
    /** A notice whose way out is signing in to an AI: the chat offers Sign in beside it. */
    signIn?: boolean; pickModel?: boolean; // pickModel: the bot moved to its backup because its own AI is gone, the chat offers Pick a model
    /** error rows: the turn waits for its AI's usage limit to reset and carries on by itself; Stop ends the wait. */
    limitHold?: LimitHoldState;
    input?: string; output?: string; clipped?: boolean; ms?: number;
    /** What the call works on, as its live status said it: the chip's and the "Now" card's specific words. `whose`: the person whose own app or MCP server the call used. */
    step?: import("./turn-progress.ts").LiveStep; whose?: { person: string; app: string };
    /** Words the harness wrote for what the call did, shown in place of `name`; `name` stays the tool's own. */
    label?: string;
    /** error rows: the installed Claude Code is too old for the model, and
     * the UI can offer to update it in place. notice rows: `rescue`, a turn that heard nothing from its AI for a while. */
    claudeUpdate?: boolean; rescue?: import("./first-reply-rescue.ts").FirstReplyRescue;
  /** error rows: the place this turn could not use. */
    place?: PlaceRow;
    /** error rows: epoch ms the server saw the cause fixed (the bot's computer ready again), so no card shows it. */
    resolvedAt?: number;
    /** error rows: epoch ms when the usage limit that stopped the turn resets. */
    limitResetsAt?: number;
    /** error rows: the reply came back; only a step the turn ran failed or wasn't allowed (`owned`: and it says so itself, so no card repeats it). */
    partial?: boolean; owned?: boolean;
    reason?: import("./failed-turn.ts").FailedReplyReason; blocker?: import("./failed-turn.ts").BrowserBlocker; errorRef?: string; verifyUrl?: string; // error rows: what stopped the reply, when the server could tell, the code it logged beside the real cause, and Google's page for an account it holds
    /** Provider item identity, scoped to the owning turn. */
    itemId?: string;
    /** Whether the harness captured the full redacted result. Private
     * server-local spill paths are not exposed to clients. */
    fullResult?: boolean;
    /** The saved redacted result: its file name in the chat's agent-tools folder, its size, and whether it was cut. */
    savedOutput?: { file: string; bytes: number; lines: number; cut: boolean };
  };
  /** A bot line a "post" webhook wrote: whoever called the webhook chose
   * its words. */
  webhookPost?: boolean; autoSummary?: true; // the warm summary's line: kept, never shown
  /** user messages sent INTO a running turn (capabilities.queueing). */
  steered?: boolean;
  /** user messages a peer bot handed to this thread's RUNNING turn: peer
   * context folded in mid-turn, never a new request. The text is stored
   * enveloped exactly as injected. */
  aside?: boolean;
  /** bot text rows saved by earlier versions as their own quick-reply
   * message: kept out of the model's history. */
  sideReply?: boolean;
  /** user messages sent while a turn worked: the bot's short answer to it,
   * shown under the message. It is no row of the conversation: the model
   * never reads it as a bot turn. */
  quickReply?: string;
  /** A person's line from outside the app (LineVia), or a bot's line that went out to a chat app or was said on a
   * voice call. No client draws a "call" line. */
  via?: LineVia;
  /** A bot's line that chat app didn't take: it stays here only. */
  notSent?: import("./messengers.ts").MessengerPlatform;
  /** The Live call a `via: "call"` line belongs to (LiveCallState.callId): a
   * job handed over on it, or what the bot had said aloud there. */
  callId?: string;
  /** A user line somebody other than the bot's person wrote, in a chat app group: never the person's own words or
   * request. */
  relayed?: boolean;
  /** Which person sent this user message, when the workspace has more than
   * one. Absent reads as the profile name. */
  sender?: ResolvedSender;
  /** Provider turn that produced this message. */
  turnId?: string;
  /** Server-proven originating user message, including supported harness
   * continuations. Absent means external clients must not infer ownership. */
  requestMessageId?: string;
  /** Provider completion outcome, independent of whether it emitted text. */
  turnSucceeded?: boolean;
  /** An exact request was stopped; a restart must not revive an old result. */
  requestCancelled?: boolean;
  /** Set before execution and cleared only after the request's verified
   * final turn and dependencies settle. A restart never clears it. */
  requestPending?: boolean;
  /** The last assistant text item from a settled provider turn. */
  turnTerminal?: boolean;
  turnCompletedAt?: number;
  /** screen messages: a frame of the bot's computer (base64 image) */
  png?: string;
  mime?: string;
  at: number;
  /** the message this one follows; null = thread root. */
  parentId?: string | null;
  /** Optional flat reply reference for an inline quote. */
  replyToId?: string;
  /** Stable client identity for at-most-once chat POST retries. */
  sendId?: string;
  /** A message sent as a goal. Absent is an ordinary message. */
  channelMode?: "chat" | "goal";
  /** Which bot said this. */
  from?: { botId: string; name: string; color: string };
  /** On a person's line sent in Saver mode: the picker label of the quick model its reply ran on. */
  quickModel?: string;
  /** On a "Sent to" hand-off row: the done_when the sender set, redacted, so the chip can show what counts as finished. */
  doneWhen?: string;
  /** Set on every line that hands work to this conversation: what the person wrote, word for word, in the chat the work
   * comes from. Empty when no person asked for it. `text` holds only the bot's brief. Never an approval. */
  passedOn?: PassedOnMessage[];
  /** Set on the user-role line another bot delivered into this bot's own
   * conversation (coordinate_bots, start_thread). `incident`: kept on older
   * lines, a failure notice an earlier version gave a Chief about the thread
   * in `threadId`, not its words; `notified`: the person was already buzzed. */
  peerAsk?: { botId: string; name: string; unattended?: boolean; incident?: { threadId: string; notified?: boolean } };
  /** One reaction per person or bot (packages/shared/reactions.ts REACTIONS). `by` is "user" for the person, else the
   * bot's key (botReactor); `name` is that bot's; `at` is when it was chosen. */
  reactions?: Array<{ emoji: string; by: string; name?: string; at?: number }>;
  /** user lines a 👍 or 👎 made: the person reacted with this emoji to
   * `replyToId` instead of typing. Clients show the reaction on that message
   * and draw no bubble for this line. */
  reaction?: string;
  /** A line the bot sent the person's inbox. */
  inbox?: InboxItem;
  /** thread chips: "Opened thread #Title on @X". */
  threadRef?: {
    botId: string; threadId: string; title: string; /** The thread runs on this other Device. */ device?: string;
    /** The thread is this bot's own engine subagent at work, not a message to a teammate. */ subagent?: true;
  };
  botJob?: WireBotJob; opened?: WireOpenedThread; event?: WireEvent;
  jobPart?: WireJobPart;
  /** Only the model reads this row; no client draws it. */
  forModel?: true;
  /** A document the bot made or changed (create_document, update_document): its file card. */ document?: import("./documents.ts").ChatDocumentCard;
  /** user messages waiting in the steer-queue while the bot is mid-turn. */
  queued?: boolean;
  /** steer-queue entry this drained user line came from. */
  queueId?: string;
}

export interface PassedOnMessage {
  id: string;
  text: string;
}

export const movesThreadToTop = (message: Pick<WireMessage, "role" | "kind" | "peerAsk" | "turnId" | "turnTerminal">): boolean =>
  message.role === "user" ? !message.peerAsk : message.kind === "text" && (message.turnTerminal === true || !message.turnId);

export function orderedThreadList<T extends { pinned?: boolean; lastThreadOrderAt?: number; createdAt?: number }>(tasks: readonly T[]): T[] {
  return tasks
    .map((task, index) => ({ task, index }))
    .sort((a, b) => {
      const pin = Number(b.task.pinned === true) - Number(a.task.pinned === true);
      if (pin) return pin;
      const recency = (b.task.lastThreadOrderAt ?? b.task.createdAt ?? 0) - (a.task.lastThreadOrderAt ?? a.task.createdAt ?? 0);
      if (recency) return recency;
      return a.index - b.index;
    })
    .map((entry) => entry.task);
}

/** 0 is the "until new activity" sentinel. The event stream never drops an expired snooze, so check the clock too. */
export const isSnoozed = (task: Pick<WireTask, "snoozedUntil">, now = Date.now()): boolean => task.snoozedUntil !== undefined && (task.snoozedUntil === 0 || task.snoozedUntil > now);

export const THREADS_USE = ["engine", "bot"] as const;
export type ThreadsUse = (typeof THREADS_USE)[number];

export const betweenBots = (task: { openedBy?: { kind?: unknown } }): boolean => task.openedBy?.kind !== undefined;

export const apartThread = (task: { routineRunId?: unknown; background?: unknown; subagent?: unknown; openedBy?: { kind?: unknown } }): boolean =>
  Boolean(task.routineRunId || task.background || task.subagent || betweenBots(task));
export const onBotRow = (task: Parameters<typeof apartThread>[0] & { chatGroup?: unknown }): boolean => !apartThread(task) && !task.chatGroup;
type OpenThreadCandidate = Pick<WireTask, "routineRunId" | "background" | "archivedAt" | "closedBy" | "openedBy" | "snoozedUntil" | "pinned" | "lastThreadOrderAt" | "createdAt">;

/** The top row of the bot's thread list, so deleting the open thread never pulls a hidden one into view. */
export function nextOpenThread<T extends OpenThreadCandidate>(tasks: readonly T[], now = Date.now()): T | undefined {
  const own = tasks.filter((task) => !apartThread(task));
  const open = own.filter((task) => task.archivedAt === undefined);
  const listed = open.filter((task) => task.pinned === true || !(task.closedBy || task.openedBy || isSnoozed(task, now)));
  return [listed, open, own].map((candidates) => orderedThreadList(candidates)[0]).find((task) => task !== undefined);
}

export interface OptionCardData extends WaitCardField, PurchaseCardField, EmailCardField, MessageCardField, ScriptListCardField {
  /** calls: one per outbound call the card covers, in subtitle order. purchase: it buys, books, subscribes or moves money. */
  outboundRequest?: { tool: string; app: string | null; calls?: Array<{ app: string | null; label: string }>; purchase?: true }; /** A card asking to send: `key` hashes exactly what would go out (packages/shared/declined-sends.ts), never the content; `declined`: the person said no, so the same send is refused in this chat until they ask again. */ send?: { key: string; declined?: true };
  /** @deprecated team memory is retired; only older messages carry this. */
  teamMemoryRequest?: { section: string; entryId: string; kind: string; revision?: string };
  title: string;
  subtitle: string;
  options: string[];
  /** Distinguishes a provider question from an approval after its live run ends. */
  requestType?: "permission" | "question";
  answered?: string;
  /** What was actually answered, when the answer is words rather than a
   * verdict. */
  answeredText?: string;
  dismissed?: boolean;
  /** Who settled the card, when a person or service answered it. */
  answeredBy?: CardAnswerer;
  /** The bot that answers this question; until it or the person answers, the card waits on that bot, not the person. */
  decider?: string;
  /** Present when this card is a live provider ask (approval/question). */
  requestId?: string;
  actionKind?: import("./action-kinds.ts").ActionKind;
  /** permission cards: the tool being requested. */
  tool?: string;
  /** permission cards for a connected app's tool: the app, the action in a few plain words (the tool's own title, or its
   * name without the app's prefix) and the thing it works on, so the card reads "Create a page in Notion: Launch
   * checklist" with the raw input behind Details. */
  appAction?: { app: string; domain?: string; action: string; target?: string };
  /** why this card is waiting: guard, mode, sandbox or delivery error. */
  held?: string;
  /** Terminal: no answer came in time, or this proposal went stale while open (revision mismatch or a superseding
   * request). Nothing can answer it; a fresh proposal is needed, and clients must not offer its options. */
  expired?: boolean;
  /** Stop ended the work that asked: nothing can answer it any more. */
  stopped?: boolean;
  /** Catalog key for held when it is one of the fixed notes. */
  heldCode?: string;
  /** the narrow grant "always allow" remembers for a harness-native card. */
  allowKey?: string;
  forScript?: true;
  /** allowSession: the provider remembers an allow for its session; allowTask: the rest of the task's outside-content asks. */
  allowSession?: boolean; allowTask?: boolean;
  /** Exact native command offered for an owner/admin to remember. */
  commandAllowlist?: CommandAllowlistCandidate;
  /** Local actions never share remembered grants with cloud/tool approvals. */
  /** The bot's change applied without a person (a change to the bot itself,
   * or Full access): clients show a one-line receipt with Undo instead of
   * the approval box. */
  autoApplied?: boolean;
  /** A person undid that change. */
  undone?: boolean;
  /** A durable chat-created routine proposal. */
  routineRequest?: RoutineRequestCardData;
  /** Jobs the check-in offers, each with Skip and Start. */
  jobOffer?: import("./check-in.ts").JobOfferCardData;
  /** A webhook trigger a bot made or changed from chat. */
  webhookRequest?: WebhookRequestCardData;
  /** A durable profile-change proposal (propose_profile). */
  profileRequest?: ProfileRequestCardData;
  /** A durable default-model proposal (propose_model). */
  modelRequest?: ModelRequestCardData;
  teamSetupRequest?: TeamSetupRequest;
  /** A bot's MCP server change waiting on the person (Ask, Edits or Auto). */
  mcpRequest?: McpChangeRequest;
  /** A durable learned-skill proposal. */
  skillRequest?: SkillRequestCardData;
  /** What a bot changed in the app's skills, shown as one line with Undo. */
  skillsChange?: SkillsChange;
  settingsChange?: SettingsChange;
  /** A provider's structured question set. */
  questionRequest?: QuestionRequestCardData;
  /** The options are the whole answer: clients offer no free-text reply. */
  fixedOptions?: boolean;
  quotaSwitch?: QuotaSwitchCardData;
  /** Asks before a bot uses one of the person's own computers. */
  computer?: ComputerQuestion & { answer?: ComputerAnswer };
}

/** Kept on the card so the offer survives a restart. `engines` follow the card's options; `messageId` is the
 * message to resend, `rootId` the failed request's job-runtime root. */
/** A held turn as its card shows it: when the limit resets, when known, and when a resumed turn refused again tries next. */
export interface LimitHoldState { resetsAt?: number; retryAt?: number }

export const LIMIT_MODES = ["wait", "ask", "free"] as const;
export type LimitMode = (typeof LIMIT_MODES)[number];

export interface QuotaSwitchCardData {
  engines: Array<{ instanceId: string; name: string }>;
  messageId?: string;
  rootId?: string;
  /** The option after `engines` waits for the limit to reset instead; `resetsAt` when the engine said. */
  wait?: { resetsAt?: number };
}

export interface SecretRequestCardData {
  /** Fixed allowlisted credential id, never a config path; CUSTOM_SECRET_TARGET: a secret the bot names, kept off Settings. */
  target: CredentialTargetId | typeof CUSTOM_SECRET_TARGET;
  label: string;
  description: string;
  placeholder: string;
  helpUrl: string;
  /** A custom secret's use: "ref", Tako's own tools only; "file", the bot's commands; "email", the Email connector, never a bot;
   * "login", a website login fill_login types for the bot, which never receives it. */ delivery?: SecretDelivery | "email" | "login" | "backup";
  backup?: "waiting" | "made" | "failed" | "cancelled";
  /** A login card: the site it fills on (a login page's host, or the domain the bot named). */ site?: string;
  /** An email card: the mailbox it is for, when known; off a phone the person can change it on the card. */ address?: string;
  /** A custom secret: the bot's own words on why; `description` adds what the bot may do with it, and helpUrl is empty. */
  reason?: string;
  /** When a custom secret was saved; its file goes a day later. */
  savedAt?: number;
  /** A custom secret: "vault", also saved to the Vault for this bot to use again; "once", used once, not kept. */ kept?: "vault" | "once";
  requestKey: string;
  phoneOperationId?: string;
  provided?: boolean;
  dismissed?: boolean;
  /** A newer request for the same credential replaced this card; it no
   * longer offers entry and cannot be provided or dismissed. */
  superseded?: boolean;
  resumed?: boolean;
  error?: string;
  /** Stop ended the turn this card paused: it offers no entry, and a key
   * saved afterwards is kept but continues nothing. */
  stopped?: boolean;
}

/** A bot asked the person to sign in to a website themselves: they type the
 * password into the page, or save a login the server fills for the bot. The
 * bot never sees the password either way. */
export interface SignInRequestCardData {
  /** The page to open, an http(s) address. */
  url: string;
  /** Its host, the card's headline. */
  site: string;
  /** The bot's own words: why it needs the sign-in. */
  reason?: string;
  /** Where the login has to happen: the place the asking turn worked in. */
  place: Surface;
  /** With `place: "local"`: the person's computer whose browser shows the page. */
  computer?: { deviceId: string; name: string };
  done?: boolean;
  cancelled?: boolean;
  /** A newer request for the same site in this conversation replaced this
   * card; it no longer offers Done or Cancel. */
  superseded?: boolean;
  /** Answered by saving a login: the site it was saved for (and a sign-in
   * host on another site the person confirmed), which the bot then fills
   * with fill_login. */
  savedLogin?: string;
  resumed?: boolean;
  error?: string;
  /** Stop ended the turn this card paused: it offers no Done or Cancel,
   * and an answer given afterwards is kept but continues nothing. */
  stopped?: boolean;
  /** The person answered in the conversation instead of pressing Done: it
   * offers no Done or Cancel, and the turn their line started goes on. */
  answeredInChat?: boolean;
  /** A human check (a CAPTCHA or a "verify you are human" page), not a login: it settles by itself once the page clears. */
  check?: true;
}

/** The open sign-in request a bot's computer plea stands for, so whichever
 * panel shows the plea can settle that card. */
export interface ComputerHelpRef {
  /** The asking bot: the shared computer's plea reaches every bot's panel. */
  botId: string;
  threadId: string;
  messageId: string;
  site: string;
  place: Surface;
  /** A human check rather than a sign-in. */
  check?: true;
}

/** How often a view holding a bot's computer posts `{ action: "check", controlLeaseId }` to
 * `/api/bots/:id/computer/control`; the server hands back a lease hold it has not heard from in about a minute. */
export const COMPUTER_CONTROL_HEARTBEAT_MS = 20_000;

/** Why a steer-queue entry waits: a shared thread slot, or the API keys only Home can give out. */
export type SteerQueueReason = "capacity" | "home-offline";

/** Pending steer-queue chips, as `queuedSteerSnapshot` emits them and the
 * `bot.queued` frame carries them: threadId → queued items. */
export type BotQueuedMessages = Record<string, Array<{ queueId: string; text: string; /** Never steered: it waits for a turn of its own. */ runsAlone?: true; reason?: SteerQueueReason; /** The reason in plain words, shown as it is. */ why?: string }>>;


/** What a `bot` frame becomes on a stream opened with `threads=changed` (the app's own page, for a person who sees
 * everything): `bot.tasks` holds only the threads that differ from the bot frame before, `threadIds` names every thread
 * in order. A whole `bot` frame still comes for a new bot, a thread switch, a bot on another device, a turn's end, and where this form would not be smaller. */
export type BotThreadsFrame = { kind: "bot.threads"; bot: WireBot; threadIds: string[] };

export type ServerFrame =
  | { kind: "sections"; sections: string[] }
  | { kind: "sharedList"; gap: SharedListGap }
  | { kind: "bot.queued"; queues: BotQueuedMessages }
  | { kind: "message"; threadId: string; message: WireMessage }
  | { kind: "message.patch"; threadId: string; message: WireMessage }
  | { kind: "thread"; threadId: string; activeLeafId: string }
  | { kind: "bot"; bot: WireBot }
  | { kind: "notify"; notification: NotificationLogEntry; phones?: Record<string, NotifyPhoneState> }
  | { kind: "notifications.read"; threadId: string; ids: string[] }
  | { kind: "routine"; routine: Routine }
  | { kind: "routine.deleted"; routineId: string }
  | { kind: "routine.run"; run: RoutineRun }
  | { kind: "webhook"; webhook: WebhookTrigger }
  | { kind: "webhook.attempt"; attempt: WebhookAttempt }
  | { kind: "webhook.deleted"; webhookId: string }
  /** Another Device's routines and webhooks may have changed unseen: read the lists again. */
  | { kind: "automations.stale" }
  | { kind: "waits" }
  | { kind: "ui-prefs" }
  | { kind: typeof LIST_CHANGED_FRAME; list: ChangedList }
  /** Another Device answered late, stopped answering, came back or was unlinked: read notifications, the inbox and Needs you again.
   * `chats`: messages there may have gone by unheard too, so read the chats again. */
  | { kind: "lists.stale"; chats?: true }
  /** A tracked task of this bot was added or changed: read the list of tasks again. */
  | { kind: typeof TRACKED_TASKS_FRAME; botId: string }
  | { kind: typeof SKILLS_FRAME }
  | { kind: "runtime"; event: RuntimeEvent }
  /** An MCP server was added, changed or removed: a list of them is stale. */
  | { kind: "mcp.changed" }
  /** `surface` names what the frame shows: the bot's desktop (`computer`) or its built-in browser. */
  | { kind: "screen"; botId: string; threadId: string; png: string; mime?: string; surface?: "browser" | "computer" }
  | { kind: "computer-use"; botId: string; threadId: string; using: ComputerInUse | null }
  | { kind: "computer-state"; botId: string; resourceKey: string; state: "starting" | "ready" | "stopped" | "failed"; problem?: string }
  | { kind: "computer-control"; botId: string; held: boolean; helpReason: string | null; help?: ComputerHelpRef | null }
  /** The desktop app's built-in browser is still downloading (apps/server/app-parts.ts): `botIds` are the bots that needed it
   * since, whose chats show one progress line until `phase` is "ready". */
  | { kind: "browser-part"; phase: "download" | "setup" | "failed" | "ready"; received: number; total: number; botIds: string[] }
  /** Where a bot just acted on its computer, in the desktop's own pixels; with `surface: "browser"`, in its page, in the page's
   * CSS pixels; with `screen`, on that display of a person's own computer, in the display's pixels. A double press is two
   * clicks; a drag starts where the pointer was last. */
  | { kind: "computer-pointer"; botId: string; threadId: string; x: number; y: number; phase: "move" | "click" | "drag"; surface?: "browser"; screen?: { deviceId: string; display: string } }
  | { kind: "bot.deleted"; botId: string } | import("./design/live.ts").DesignFrame
  /** The whole fleet in its new order (PUT /api/bots/order); a member is sent only the bots they see. */
  | { kind: "bots.order"; botIds: string[] }
  | { kind: "live.call"; botId: string; threadId: string; call: LiveCallState | null }
  /** A job is waiting for the phone whose registry key this is; it polls now. */
  /** The config status object spread flat into the frame. */
  | ({ kind: "config" } & Record<string, unknown>);
