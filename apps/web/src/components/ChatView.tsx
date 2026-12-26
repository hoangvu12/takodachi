import { FrameReadout } from "./FrameMeter";
import { useBotPanel } from "@/hooks/use-bot-panel";
import { startTransition, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { usePhoneLayout } from "@/lib/use-media-query";
import { phoneApp } from "@/lib/store-app";
import { ThreadLinkContext } from "@/components/ThreadLinkMenu";
import { ChatBusyContext } from "@/components/MessageActions";
import { localSystemVoiceActive } from "@/lib/local-voice";
import { useCaptionChrome } from "@/components/DesktopCapabilities";
import { api, currentTaskBot, shownTranscript, useStore, visibleMessages, type Bot, type ConfigStatus, type InstanceInfo, type Message } from "@/state/store";
import { ChatRowsContext, hiddenChatRow, MessagesList, type ChatRows, type ChatShows } from "./ChatRows";
import { codexUsageLimitReached } from "../../../../packages/shared/codex-usage-limit";
import { ComposerNoticeSlot } from "./ComposerNoticeSlot";
import { useSurfaceOpener } from "./right-side/use-surface-opener";
import { isConversational, useThreadOpenedAt } from "./ConversationalReply";
import { isStoppedTurnName } from "../../../../packages/shared/client-cancel";
import { poolWords } from "@/lib/friendly-activity";
import { STATUS_EXIT_MS, TurnPresence, TYPING_PHASE } from "./TurnPresence";
import { TranscriptCardSlot } from "./TranscriptCardSlot";
import { WorkingMascot } from "./WorkingMascot";
import { BrowserPartLine } from "./BrowserPartLine";
import { browserPartFor } from "@/lib/browser-part";
import { advancedFeature, showToolCallsEnabled } from "@/lib/feature-flags";
import { threadParent } from "@/lib/child-threads";
import { peerLine } from "@/lib/peer-message";
import { lineBackAfterReplyMs, replyHidesLine, sendNotYetDelivered, showWorkingDots } from "@/lib/turn-tail";
import { useLandedReply } from "@/hooks/use-landed-reply";
import { useNotesWork } from "@/lib/notes-arrival";
import { useTypingHold } from "@/hooks/use-typing-hold";
import { useChatSwitchMotion } from "@/hooks/use-chat-switch-motion";
import { useLingering } from "@/hooks/use-lingering"; import { STATUS_MOUNT_MS, useReached } from "@/hooks/use-reached";
import { lifeDraw } from "@/lib/reply-life";
import { lastNonReceipt } from "@/lib/receipts";
import { routineToRun, useRoutineRetry } from "@/lib/routine-retry"; import { useTurnLive } from "@/state/turn-status"; import { useLiveReplyActive } from "@/state/live-reply"; import { useTurnNow } from "./NowCard";
import { followSentTurn, sentTurn, useSentTurn } from "@/state/sent-turn";
import { waitsForNetwork } from "@/state/network-wait";
import { useOffline } from "@/mobile/network";
import { forgetLateRow, isLateRow, noteLateRow, noteSettledRow, useStopPress, type StopPress } from "@/lib/stop-turn";
import { sendCancelTool } from "@/lib/cancel-tool"; import { isKeyForChat } from "@/lib/chat-pane"; import { isForChat } from "@/state/side-thread";
import { friendlyError } from "@/lib/plain-error";
import { shownReplyText } from "@/state/live-reply";
import { TranscriptStaging } from "./transcript-staging";
import { LiveToolsContext, useLiveToolIds } from "@/hooks/use-live-tool-ids";
import { DeviceOfflineInstead, ViewOnlyInstead } from "./ComposerInstead";
import { useColorUserBubbles } from "@/lib/user-bubble-preference";
import { userBubbleStyle } from "@/lib/user-bubble-tone";
import { MessageBoundary } from "./MessageBoundary"; import { ConversationImageViewer } from "./MessageImages"; import { PictureMarking } from "./PictureMarking";
import { Composer } from "./Composer"; import { ComposerSignInNotice } from "./ComposerSignInNotice"; import { FailedReplyCard, FoldedNoticesContext, foldedNoticeIds, useTrailingRows } from "./FailedReplyCard";
import { ChatErrorBanner, ChatNotice } from "./ChatErrorBanner";
import { useGreetingPending } from "@/lib/greeting-pending"; import { personStoppedLastTurn } from "@/lib/stop-tail";
import { UsageAlert } from "./EngineUsage";
import { ChatFindBar } from "./ChatFindBar";
import { WeeklyLimitLine } from "./usage/WeeklyLimitLine";
import { ChatHeadPill, HEAD_COLUMNS } from "./ChatHeadPill"; import { ParentThreadShortcut, SubagentReadOnly } from "./ChildThreads";
import { LiveConnectionStrip } from "./LiveConnectionStrip";
import { ChatMoreMenu } from "./ChatMoreMenu";
import { useChatFindRequests } from "@/lib/chat-find";
import { CallElsewhere, CallInName, CallOnMessageBox, useWorkSaidAboveMessageBox, WorkAboveMessageBox } from "./voice/call/places";
import { effectivePlace } from "@/lib/place";
import { cn } from "@/lib/cn";
import { activeLocale, t } from "@/lib/i18n";
import { statusActivity } from "@/lib/activity-runs";
import { stepsSinceAsk } from "@/lib/advanced-turns";  import { modelName } from "@/lib/model-label";
import { splitTranscriptAttachments } from "@/lib/composer-attachments";
import { saidOnACall } from "@/lib/hidden-chat-line";
import { useComposerDockPad } from "@/lib/composer-dock";
import { GlassBar, GlassScrollFrame } from "./GlassScrollFrame";
import { useTranscriptViewport } from "@/hooks/use-transcript-viewport";
import { tailWindowStart } from "@/lib/transcript-window";
import { useUnreadDivider } from "@/hooks/use-unread-divider";
import { useReplyDraft } from "@/lib/drafts";
import { localDay, settledUnderYes, transcriptLookups } from "@/lib/transcript-derivations";
import { EmptyChat } from "./ChatEmptyState";
import { PinnedBanner } from "./ChatPinnedBanner";
import { latestFailure, latestReply, type TranscriptSnapshot } from "@/lib/transcript-announcer";
import { pendingApprovals } from "./PendingApproval";
import { TranscriptAnnouncer } from "./TranscriptAnnouncer";
import { ComputerCardContext } from "./ComputerCard"; import { ComputerPill } from "./ComputerPill"; import { useComputerCard } from "@/hooks/use-computer-card";
import { JumpToLatestButton } from "./JumpToLatestButton"; import { StartedWorkPill } from "./StartedWork"; import { teammatesWorkingLabel } from "@/lib/started-work";
import { UsageBanner } from "./native/UsageMeter";
import { mayTakeOver, useRescueGrace } from "@/lib/rescue-grace";
import { answeringModel } from "@/lib/thread-backup";
import { openSettings } from "@/lib/open-settings";
import { useTimestampPeek } from "./chat-timestamp-peek";
import { grokUserBubbleFill, isBotTextRow, quietRow, SIMPLE_STACKED } from "./chat-bubble";

function useChatShows(config: ConfigStatus | null | undefined, instances: readonly InstanceInfo[]): ChatShows {
  const trace = advancedFeature(config, "advancedTrace");
  const model = advancedFeature(config, "advancedModelName"), usage = advancedFeature(config, "advancedTurnUsage"), timing = advancedFeature(config, "advancedTurnTiming");
  return useMemo(() => ({ trace, model, usage, timing, modelLabel: (id: string) => modelName(id, instances) }),
    [trace, model, usage, timing, instances]);
}

const drawnBot = (bot: Bot) =>
  [bot.id, bot.name, bot.hidden, bot.color, bot.look, bot.takoBody, bot.mascotExpression, bot.mascotFaceColor, bot.avatarUrl, bot.avatarCrop, bot.avatarZoom, bot.avatarFocusX, bot.avatarFocusY].join("\u0001");

function useDrawnBots(bots: readonly Bot[]): readonly Bot[] {
  const signature = bots.map(drawnBot).join("\u0002");
  const cache = useRef({ signature, bots });
  if (cache.current.signature !== signature) cache.current = { signature, bots };
  return cache.current.bots;
}

export { MessageBoundary };

/** True while `on`, and for `ms` after it goes false: what is still on screen while it leaves. */
/** The turn the person stopped, as the chat shows it from the press: what the bot had said stays, the words that had
 * streamed by then settle at once as its last bubble (the server's own copy takes that bubble's place when it lands), and
 * anything else of that turn that lands after the press is kept out, then and later. */
export function withoutLateRows(messages: Message[], press: StopPress | undefined, onScreen: ReadonlySet<string> | undefined): Message[] {
  const flat = (text: string) => text.replace(/\s+/g, " ").trim();
  const said = press?.said ? flat(press.said) : "";
  let settled = false;
  const late = (message: Message) => {
    // the server's copy of the words the Stop settled (trimmed to them if their item finished on the way) takes the place
    // of the bubble the Stop drew; a row of more than that waits, hidden, until it is trimmed
    const words = message.role === "bot" && message.kind === "text" ? flat(message.text ?? "") : "";
    if (said && words && said.includes(words) && (isLateRow(message.id) || (onScreen && !onScreen.has(message.id)))) {
      forgetLateRow(message.id);
      noteSettledRow(message.id);
      settled = true;
      return false;
    }
    if (isLateRow(message.id)) return true;
    if (!press || !onScreen || onScreen.has(message.id) || message.role !== "bot" || message.kind === "compaction") return false;
    if (press.turnId && message.turnId && message.turnId !== press.turnId) return false;
    // the server's own stopped row is how the Stop is remembered: it stays
    if (message.kind === "activity" && isStoppedTurnName(message.tool?.name ?? "")) return false;
    noteLateRow(message.id);
    return true;
  };
  const kept = messages.some(late) ? messages.filter((message) => !late(message)) : messages;
  if (!press?.said || settled || !onScreen) return kept;
  return [...kept, { id: `stop-said:${press.at}`, role: "bot", kind: "text", text: shownReplyText(press.said), at: press.at,
    ...(press.turnId ? { turnId: press.turnId } : {}) } as Message];
}

/** Simple mode's room under the last row, above the composer's own clearance: the last bubble ends 64px over the composer,
 * 10px more than grok's 54 so the mascot's line is not crowded against the message box. */
export const SIMPLE_TRAILING_GAP = 44;
/** The part of that room the status line's slot takes: its 36px row and the 4px it sits under a bubble, so an idle chat's
 * last bubble still ends 64px over the composer and the line itself 24px over it. */
export const SIMPLE_STATUS_SLOT = 40;

/** How many of a window's newest rows an opened chat paints in its first frame, and how many older ones each later step adds. */
export const FIRST_PAINT_ROWS = 16;
export const MOUNT_STEP_ROWS = 24;
/** A phone's screen holds far fewer rows, and its slower CPU pays for each one before the chat can start sliding in. */
export const PHONE_FIRST_PAINT_ROWS = 8;
const firstPaintRows = () => phoneApp() ? PHONE_FIRST_PAINT_ROWS : FIRST_PAINT_ROWS;

/** A chat opened on a long window paints its newest rows first, then mounts the older ones above them a step at a time in
 * interruptible renders, so switching into it never blocks a frame. A search jump, a New line or a window off the latest
 * rows (`hold`) mounts whole, since it scrolls to a row that may sit above the tail. */
export function useFirstPaintRows(key: string, rows: Message[], hold: boolean, scrollRef?: RefObject<HTMLElement | null>, pinned = false): Message[] {
  const first = firstPaintRows();
  const [shown, setShown] = useState({ key, count: first });
  if (shown.key !== key) setShown({ key, count: first });
  // a chat whose rows all showed once keeps showing all of them as it grows, without another render to say so
  const whole = useRef<string | null>(null);
  const count = hold || whole.current === key ? Infinity : shown.key === key ? shown.count : first;
  const total = rows.length;
  // Sixteen messages can fold into a few rows (a turn's tool steps are one): a first paint shorter than the viewport sits at
  // the top, then the chat jumps down as the older rows land. Such a paint grows before the browser shows it.
  // once a paint fills the view, a bigger one does too: the check reads the transcript's height, which forces its whole
  // style and layout, so it stops there instead of running again at each step the rows grow by
  const filled = useRef<string | null>(null);
  useLayoutEffect(() => {
    const el = scrollRef?.current;
    if (!el || count >= total || filled.current === key) return;
    if (el.scrollHeight > el.clientHeight + 1) { filled.current = key; return; }
    setShown({ key, count: count + first >= total ? Infinity : count + first });
  }, [key, count, total, scrollRef, first]);
  // older rows mounting above keep a chat held at its newest row there in the same frame, not a frame later (rows jumping
  // down and back); following again is not a mount, Jump to latest glides there itself
  const pinnedNow = useRef(pinned);
  pinnedNow.current = pinned;
  useLayoutEffect(() => { const el = scrollRef?.current; if (el && pinnedNow.current) el.scrollTop = el.scrollHeight; }, [count, scrollRef]);
  const staging = useContext(TranscriptStaging);
  useEffect(() => {
    if (count >= total) {
      whole.current = key;
      return;
    }
    const step = () => startTransition(() => setShown({ key, count: count + MOUNT_STEP_ROWS >= total ? Infinity : count + MOUNT_STEP_ROWS }));
    if (staging.afterSlide) return staging.afterSlide(step);
    step();
  }, [key, count, total, hold, staging]);
  return useMemo(() => (count >= rows.length ? rows : rows.slice(-count)), [count, rows]);
}


export function ChatView({ bot: profile, besideTheChat = false, onComputer }: { bot: Bot; besideTheChat?: boolean; onComputer?: () => void }) {
  const bot = useMemo(() => shownTranscript(currentTaskBot(profile)), [profile]);
  const transcriptPending = profile.transcriptLoaded === false;
  const { state, dispatch } = useStore();
  const { dragProps: headerDragProps, noDragStyle: headerNoDragStyle } = useCaptionChrome();
  const composerDockRef = useRef<HTMLDivElement>(null);
  const composerDock = useComposerDockPad(composerDockRef, () => scrollRef.current);
  const phone = usePhoneLayout();
  const botPanel = useBotPanel();
  const currentTask = bot.tasks?.find((task) => task.threadId === bot.threadId), subagent = currentTask?.subagent;
  const busy = Boolean(bot.busy) || subagent?.status === "running";
  const canWrite = !subagent && !bot.deviceOffline;

  const browserPart = browserPartFor(state.browserPart, bot.id);
  const mascotMotion = state.mascotMotion?.botId === bot.id ? state.mascotMotion : null;
  const root = useRef<HTMLElement>(null);
  const [findOpen, setFindOpen] = useState(false);
  const { replyTo, selectReply, clearReply, consumeReply, restoreReply } = useReplyDraft(
    bot.threadId,
    `bot:${bot.id}:${bot.threadId}`,
    bot.messages,
  );
  useEffect(() => setFindOpen(false), [bot.threadId]);
  useChatFindRequests(bot.threadId, findOpen, setFindOpen);
  useEffect(() => {
    const onFind = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
        if (!isKeyForChat(root.current, event.target)) return;
        event.preventDefault();
        setFindOpen(true);
      }
    };
    window.addEventListener("keydown", onFind);
    return () => window.removeEventListener("keydown", onFind);
  }, []);

  const { messages: allMessages, activeLeafId } = bot;
  const visible = useMemo(() => visibleMessages({ messages: allMessages, activeLeafId }), [allMessages, activeLeafId]);
  const hasMore = Boolean(bot.hasMore) && !allMessages.some((message) => message.compaction?.cleared);
  // Stop shows the turn over at the press: what the bot had said stays, what its turn says after never lands
  const press = useStopPress(bot.threadId);
  const stopCut = Boolean(press) && !((sentTurn(bot.threadId)?.at ?? 0) > press!.at);
  const pressedOn = useRef<{ at: number; ids: ReadonlySet<string> } | null>(null);
  if (!press) pressedOn.current = null;
  else if (pressedOn.current?.at !== press.at) pressedOn.current = { at: press.at, ids: new Set(visible.map((message) => message.id)) };
  const shownMessages = useMemo(() => withoutLateRows(visible, press, pressedOn.current?.ids), [visible, press]);
  // each new bot bubble waits for its "Typing…" beat on the status line before it lands; a Stop lets what was said land now
  const hold = useTypingHold(`${bot.id}:${bot.threadId ?? ""}`, shownMessages, bot.id, Boolean(bot.busy));
  const branch = stopCut ? shownMessages : hold.rows;
  const messages = useMemo(() => settledUnderYes(branch), [branch]);
  const lookups = useMemo(() => transcriptLookups(allMessages, messages), [allMessages, messages]);
  const liveTools = useLiveToolIds(messages, { busy, turnStartedAt: bot.turnStartedAt ?? (subagent ? currentTask?.createdAt : undefined) });
  const showToolCalls = showToolCallsEnabled(state.config) || (Boolean(currentTask && threadParent(currentTask)) && currentTask?.threadId !== bot.mainThreadId && advancedFeature(state.config, "threadSteps"));
  const shows = useChatShows(state.config, state.instances);
  const isVisibleRow = useCallback((message: Message) => !hiddenChatRow(message, bot.id, showToolCalls), [bot.id, showToolCalls]);
  const latestVisibleIndex = useMemo(() => messages.findLastIndex(isVisibleRow), [messages, isVisibleRow]);
  const focus = state.focusMessage?.threadId === bot.threadId ? state.focusMessage : null;

  const {
    scrollRef,
    clipRef,
    transcriptRef,
    topSentinelRef,
    transcriptKey,
    following,
    windowedMessages,
    hiddenCount,
    laterCount,
    olderPending,
    showLater,
    jumpToLatest,
    scrollHandlers,
  } = useTranscriptViewport({
    ownerId: bot.id,
    threadId: bot.threadId,
    messages,
    pinOn: [bot.busy, composerDock.pad],
    hasMore,
    isVisible: isVisibleRow,
  });
  useTimestampPeek(scrollRef);

  const oldestId = allMessages[0]?.id;
  const historyKey = `${transcriptKey}:${state.transcriptGeneration[bot.threadId] ?? 0}:${oldestId}`;
  const attemptedEarlier = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!following || (focus && !focus.consumed) || transcriptPending || bot.transcriptStale || olderPending ||
        latestVisibleIndex >= 0 || !hasMore || !oldestId || attemptedEarlier.current === historyKey) return;
    attemptedEarlier.current = historyKey;
    dispatch({ type: "loadOlderMessages", threadId: bot.threadId });
  }, [following, focus, transcriptPending, bot.transcriptStale, olderPending, latestVisibleIndex, hasMore, oldestId, historyKey, bot.threadId, dispatch]);

  const lastBotTextId = useMemo(
    () => [...messages].reverse().find((m) => m.role === "bot" && m.kind === "text")?.id,
    [messages],
  );
  const unreadDivider = useUnreadDivider({ threadId: bot.threadId, messages, following });

  const bots = useDrawnBots(state.bots);
  const mentionPeers = useMemo(() => bots.filter((peer) => peer.id !== bot.id), [bots, bot.id]);
  const tts = state.config?.tts;
  const localVoice = localSystemVoiceActive(tts, bot.voice);
  const locale = activeLocale();
  const openedAt = useThreadOpenedAt(bot.threadId);
  const colorMine = useColorUserBubbles();
  // your bubble takes one flat tone of the bot's colour
  const bubbleStyle = useMemo(() => {
    if (!colorMine) return undefined;
    const style = userBubbleStyle(bot.color, { flat: true });
    // chat.css lays grok's gloss over the fill, and the grok skins swap in grok's own fill for the colour
    const { backgroundImage: _flat, ...rest } = style;
    const grok = grokUserBubbleFill(bot.color);
    return grok ? { ...rest, backgroundColor: `var(--grok-bubble, ${String(style.backgroundColor)})`, "--grok-bubble-fill": grok } as typeof style : rest;
  }, [colorMine, bot.color]);
  const cancels = state.instances.find((i) => i.instanceId === bot.modelSelection.instanceId)?.capabilities?.cancelActiveTool === true;
  const stopStep = advancedFeature(state.config, "advancedStopStep");
  const cancelTool = useMemo(() => cancels && canWrite && stopStep
    ? (itemId: string) => sendCancelTool(api, { botId: bot.id, threadId: bot.threadId, itemId }, (error) => dispatch({ type: "error", message: friendlyError(error), threadId: bot.threadId }))
    : undefined, [cancels, canWrite, stopStep, bot.id, bot.threadId, dispatch]);
  const rows = useMemo<ChatRows>(
    () => ({ botId: bot.id, threadId: bot.threadId, botName: bot.name, botColor: bot.color, voiceId: bot.voice, tts, localVoice, hasMore, bots, mentionPeers, mentionPerson: { profileName: state.config?.profile?.name }, focus, showToolCalls, locale, dispatch, bubbleStyle, conversational: isConversational(bot.replyStyle), canReact: canWrite, openedAt, cancelTool, shows }),
    [bot.id, bot.threadId, bot.name, bot.color, bot.voice, tts, localVoice, hasMore, bots, mentionPeers, state.config?.profile?.name, focus, showToolCalls, locale, dispatch, bubbleStyle, bot.replyStyle, canWrite, openedAt, cancelTool, shows],
  );
  const place = effectivePlace(bot, currentTask);

  const [editingId, setEditingId] = useState<string | null>(null);
  useEffect(() => setEditingId(null), [bot.id, bot.threadId]);
  const startEdit = useCallback((id: string) => setEditingId(id), []);
  const cancelEdit = useCallback(() => setEditingId(null), []);
  const submitEdit = useCallback(
    (messageId: string, text: string) => {
      setEditingId(null); // closes the editor first, so a double Enter can't fork twice
      dispatch({ type: "editMessage", botId: bot.id, threadId: bot.threadId, messageId, text });
    },
    [bot.id, bot.threadId, dispatch],
  );
  const [lastUserMessage, lastTypedMessage] = useMemo(() => {
    const said = messages.filter((m) => m.role === "user" && m.kind === "text" && !peerLine(m));
    return [said.at(-1), said.findLast((m) => !m.reaction && !saidOnACall(m))];
  }, [messages]);
  const lastTypedMessageHasAttachments = useMemo(() => {
    if (!lastTypedMessage?.text) return false;
    const attached = splitTranscriptAttachments(lastTypedMessage.text);
    return attached.images.length > 0 || attached.files.length > 0;
  }, [lastTypedMessage]);
  const lastEditableMessageId = lastTypedMessage && !lastTypedMessageHasAttachments && !bot.busy && !lastTypedMessage.id.startsWith("optimistic-") ? lastTypedMessage.id : null;
  const onEditLast = useMemo(() => (lastEditableMessageId ? () => setEditingId(lastEditableMessageId) : undefined), [lastEditableMessageId]);

  const lastMessage = lastNonReceipt(messages);
  // a first reply's wait is no phrase for the line: the line already says the bot is at work
  const lastForLine = useMemo(() => lastMessage?.tool?.rescue ? lastNonReceipt(messages.filter((m) => !m.tool?.rescue)) : lastMessage, [messages, lastMessage]);
  const surfaceOpener = useSurfaceOpener(bot);
  const { work, ...cardPlace } = useComputerCard(bot, messages, besideTheChat ? () => undefined : surfaceOpener ?? (() => onComputer && { label: t("mobile.chat.computer"), open: onComputer }));
  const cardRowId = cardPlace.cardInPlaceOf ?? cardPlace.computerCardUnderId;
  const live = useTurnLive(bot.threadId), now = useTurnNow(bot, messages, lastForLine, live);
  // a send from this window is the turn's start here: its row shows with the bubble, before the server answers the send
  const sent = useSentTurn(bot.threadId);
  useEffect(() => { if (bot.threadId) followSentTurn(bot.threadId, Boolean(bot.busy)); }, [bot.threadId, bot.busy]);
  const networkWait = waitsForNetwork(messages, useOffline());
  const turnBusy = busy || sent?.phase === "sending";
  const turnStartedAt = sent?.at ?? bot.turnStartedAt;
  const phoneAppLine = phoneApp();
  const landed = useLandedReply(`${bot.id}:${bot.threadId ?? ""}`, messages, lineBackAfterReplyMs(phoneAppLine));
  // a reply takes the line's place in the frame it lands, even before the turn's end reaches this client; the line comes
  // back under it for a named step or once the turn has gone on a while (longer on the phone)
  // on the phone a send still on its way keeps the line's room, opened with the send's glide, and its words wait there
  const sendOnItsWay = phoneAppLine && !bot.busy && sendNotYetDelivered(sent?.phase === "sending", lastTypedMessage);
  const waiting = Boolean(turnBusy && bot.activity !== "waiting-on-you" && showWorkingDots(turnBusy, lastMessage, sent?.phase === "sending" ? false : live.ended))
    && !replyHidesLine(landed.sinceMs, now.phase, phoneAppLine) && !sendOnItsWay;
  const teammatesWorking = !bot.busy && Boolean(bot.waitingForTeammates);
  // the reply is written whole; while the engine types it the mark only looks like it is answering
  const streamingReply = useLiveReplyActive(bot.threadId);
  const chatKey = `${bot.id}:${bot.threadId ?? ""}`;
  useChatSwitchMotion(scrollRef, chatKey);
  const [busyMark, setBusyMark] = useState<{ chat: string; at: number } | null>(null);
  useEffect(() => {
    setBusyMark(turnBusy ? { chat: chatKey, at: turnStartedAt ?? Date.now() } : null);
  }, [turnBusy, chatKey, turnStartedAt]);
  const busySince = busyMark?.chat === chatKey ? busyMark.at : null;
  const presenceSeed = `${chatKey}:${busySince ?? ""}`;
  // grok's line comes 0.55 to 1.2 s after a send, wordless; a bubble waiting on its typing beat brings it at once
  // a turn whose start this client does not know (a chat opened mid-turn from an older server) shows its line at once,
  // and so does a new bot's hello in a chat with nothing in it yet: there is no send for the wait to follow
  // a send from this window shows it at once: the person pressed Enter and is looking for the bot to pick it up
  const mountDelay = sent ? 0 : lifeDraw(presenceSeed, "mount", STATUS_MOUNT_MS);
  const mountDue = useReached(!turnBusy ? null : turnStartedAt && messages.length > 0 ? turnStartedAt + mountDelay : 0);
  // notes from another AI being brought in: the import's own steps are this bot's working row until its summary lands
  const importing = useNotesWork(bot.id);
  const greetingWritten = useGreetingPending(bot.threadId, latestVisibleIndex >= 0);
  const presenceVisible = !stopCut && (greetingWritten || hold.typing || (waiting && mountDue) || teammatesWorking || Boolean(importing) || networkWait);
  // while the turn runs its notices are the working row's to say, not the chat's too; once it ends, what it left is one
  // card above the composer
  const trailing = useTrailingRows(messages, !bot.busy);
  // the bubble the line hangs under keeps its pinched corner until the line has finished leaving, as grok's does
  const presenceLingers = useLingering(presenceVisible, STATUS_EXIT_MS);
  const expandedTail = following && latestVisibleIndex >= 0 && latestVisibleIndex < tailWindowStart(messages.length);
  const paintedMessages = useFirstPaintRows(transcriptKey, windowedMessages, expandedTail || Boolean(focus && !focus.consumed) || laterCount > 0 || unreadDivider.messageId !== null, scrollRef, following && unreadDivider.messageId === null);
  const lastShownRow = windowedMessages.findLast((message) => !quietRow(message, showToolCalls));
  const lastRowIsBubble = Boolean(lastShownRow && isBotTextRow(lastShownRow, bot.id));
  const presenceUnderBubble = lastRowIsBubble && !(cardPlace.cardStands && windowedMessages.findIndex(({ id }) => id === cardRowId) > windowedMessages.indexOf(lastShownRow!));
  const lastRowUnderLine = useRef<string | undefined>(undefined);
  if (presenceVisible) lastRowUnderLine.current = lastShownRow?.id;
  const replyTookLine = lastRowIsBubble && lastShownRow?.id !== lastRowUnderLine.current;
  // a reply landing as the line leaves takes its place in the same frame: the line fading on under it, pushed below the
  // new bubble, read as a flicker
  const presenceShown = presenceLingers && (presenceVisible || !replyTookLine);
  // grok keeps the status line's slot at the end of the conversation whether it shows or not, so it never moves a row
  const statusSlot = windowedMessages.length > 0 || busy;
  const announcement = useMemo((): TranscriptSnapshot => {
    const approval = pendingApprovals(messages)[0];
    return {
      busy: Boolean(bot.busy),
      reply: latestReply(messages, () => bot.name),
      failure: latestFailure(messages, () => bot.name),
      approval: approval ? { id: approval.requestId, name: bot.name } : undefined,
    };
  }, [messages, bot.busy, bot.name]);
  const writing = !stopCut && (streamingReply || live.status?.activity === "reply" || hold.typing);
  const turnLineSays = showToolCalls && turnBusy && stepsSinceAsk(messages);
  const workAboveBox = useWorkSaidAboveMessageBox(bot) && !besideTheChat && !phoneApp();
  const stoppedShown = stopCut && !personStoppedLastTurn(messages) && !presenceVisible;
  const typingPhrases = useMemo(() => poolWords("typing"), [locale]);
  // the bot's own label stays on the line while it leaves, after the turn's end has cleared it
  const shownLabel = useRef<{ chat: string; seed: string; label?: string }>({ chat: chatKey, seed: presenceSeed });
  // a new turn starts clean; the end of this one (busySince gone) keeps it
  if (shownLabel.current.chat !== chatKey || ((turnBusy || busySince !== null) && shownLabel.current.seed !== presenceSeed)) shownLabel.current = { chat: chatKey, seed: presenceSeed };
  if (live.label) shownLabel.current.label = live.label;
  const turnLabel = live.label ?? shownLabel.current.label;
  const rescuing = useRescueGrace(Boolean(bot.busy), mayTakeOver(bot, state.instances), `${bot.id}:${bot.threadId}`);
  const answering = answeringModel(profile, bot.threadId, bot.modelSelection);
  const folded = useMemo(() => {
    const ids = new Set(foldedNoticeIds(trailing));
    if (!turnBusy) return ids;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const message = messages[i]!;
      if (message.role === "user") break;
      if (statusActivity(message)?.kind === "notice" && !message.tool?.rescue) ids.add(message.id);
    }
    return ids;
  }, [trailing, turnBusy, messages]);
  const thisChat = { threadId: bot.threadId, isBeside: besideTheChat }, error = isForChat(state.errorHelperThreadId, thisChat) ? state.error : null;
  const clearLimitError = useCallback(() => dispatch({ type: "error", message: null }), [dispatch]);
  const { retry: routineRetry, known: routineRetryKnown, canRetry } = useRoutineRetry(lastUserMessage, state.routines, bot.deviceOffline ? undefined : state.routinesLoadState), canRegenerate = canRetry && !bot.deviceOffline;
  const regenerate = useCallback(() => {
    if (bot.busy) return;
    if (routineRetry) { const routineId = routineToRun(routineRetry); if (routineId) dispatch({ type: "runRoutine", routineId }); return; }
    if (lastUserMessage?.text && !lastUserMessage.id.startsWith("optimistic-")) {
      dispatch({ type: "editMessage", botId: bot.id, threadId: bot.threadId, messageId: lastUserMessage.id, text: lastUserMessage.text });
    }
  }, [lastUserMessage, routineRetry, bot.busy, bot.id, bot.threadId, dispatch]);

  const currentLink = profile.tasks?.find((task) => task.threadId === bot.threadId)?.link;
  const threadLink = useMemo(() => canWrite
    ? { link: currentLink, assign: (link: string | null) => dispatch({ type: "updateTask", botId: bot.id, threadId: bot.threadId, patch: { link } }) }
    : null, [canWrite, currentLink, bot.id, bot.threadId, dispatch]);

  const turnLine = (presenceVisible || presenceShown) && (!turnLineSays || live.lastSurface) && <TurnPresence
    key={chatKey}
    avatar={<WorkingMascot bot={bot} size={workAboveBox ? 18 : phoneApp() ? 24 : 26} />}
    wordsAtOnce
    simple
    className={cn(!statusSlot && presenceUnderBubble && SIMPLE_STACKED)}
    label={networkWait ? t("mobile.chat.waitingForConnection") : teammatesWorking ? teammatesWorkingLabel(state.bots, bot) : importing && !turnBusy ? importing : undefined}
    visible={presenceVisible}
    opens={live.lastSurface && surfaceOpener?.(live.lastSurface)}
    {...now}
    card={undefined}
    phrases={networkWait || teammatesWorking || (importing && !turnBusy) ? undefined : writing ? typingPhrases : turnLabel ? [turnLabel] : now.phrases}
    phase={writing ? TYPING_PHASE : turnLabel ? `label:${turnLabel}` : now.phase}
    seed={presenceSeed}
    since={busySince ?? (turnBusy ? turnStartedAt ?? null : null)}
  />;
  const botName = (
    <ChatHeadPill
      bot={bot}
      avatar={{ state: "idle", motion: mascotMotion?.kind ?? "none", motionKey: mascotMotion?.nonce ?? 0, animated: false }}
      onToggle={botPanel.toggle}
    />
  );
  return (
    <ThreadLinkContext value={threadLink}>
    <PictureMarking bot={bot} canWrite={canWrite && !bot.awaitingThreadSnapshot}>
    <main ref={root} className="relative flex h-full min-w-0 flex-1 flex-col bg-app">
      <GlassScrollFrame className="flex-1 [--glass-tint:var(--color-app)]">
      <GlassBar edge="top" fade className="z-[25]">
      {!besideTheChat && <div
        {...headerDragProps}
        className={cn(
          // A container query never matches the container itself, so the row that wraps is the child below.
          "@container/chathead",
          "px-5 pt-2.5 pb-2.5 max-md:pl-[var(--narrow-lead,3.5rem)] max-md:pr-3",
        )}
      >
        <div data-chathead-row className={cn("relative items-center justify-between", phone ? "flex gap-2" : HEAD_COLUMNS)}>
        <FrameReadout />
        <div data-chathead-identity className={cn("flex min-w-0 items-center gap-2", phone ? "flex-1 justify-center" : "col-start-2 justify-self-center")} style={headerNoDragStyle}>
          {phoneApp() ? botName : <CallInName bot={bot} bubbleStyle={bubbleStyle}>{botName}</CallInName>}
          <ParentThreadShortcut bot={bot} />
          <span role="status" className="sr-only" data-chathead-status>{bot.busy ? t("sidebar.preview.working") : ""}</span>
        </div>
        <div
          data-chathead-controls
          className={cn("mr-[calc(max(var(--caption-room,0px),0.75rem)-0.75rem)] flex shrink-0 items-center gap-2", !phone && "col-start-3 justify-self-end")}
        >
          {phone && <UsageAlert engine={bot.modelSelection?.instanceId} />}
          {!phoneApp() && <CallElsewhere bot={bot} />}
          {phone && <ChatMoreMenu bot={bot} phoneHeader />}
        </div>
        </div>
      </div>}

      {findOpen && <ChatFindBar threadId={bot.threadId} onClose={() => setFindOpen(false)} />}

      <PinnedBanner
        bot={bot}
        pinnedId={bot.pinnedMessageId}
        messages={messages}
        onJump={(messageId) =>
          dispatch({ type: "focusMessage", threadId: bot.threadId, messageId })
        }
        onUnpin={bot.deviceOffline ? undefined : () =>
          dispatch({ type: "updateTask", botId: bot.id, threadId: bot.threadId, patch: { pinnedMessageId: "" } })
        }
      />
      {!besideTheChat && !phoneApp() && <div className="pointer-events-none relative h-0">
        <div className="absolute inset-x-4 top-1 flex justify-center"><LiveConnectionStrip connected={state.connected} hydrated={state.hydrated === true} /></div>
      </div>}
      </GlassBar>

      <div
        ref={scrollRef}
        // grok insets its transcript and composer 16px from the pane's edges
        className={cn("glass-scroller h-full overflow-x-hidden overflow-y-auto overscroll-y-contain px-4 [overflow-anchor:none]", !phone && "[scrollbar-gutter:stable]")}
        // the composer sits on plain canvas, so a row scrolled into view stops clear of it
        style={{ scrollPaddingBottom: composerDock.pad }}
        {...scrollHandlers}
      >
        <div ref={clipRef}>
        <div
          ref={transcriptRef}
          // groups sit 16px apart
          data-simple-rows=""
          className="glass-scroller-content chat-column relative flex w-full transition-none flex-col gap-4 rounded-[18px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          data-dock-pad=""
          // 64px between the last row and the composer (grok leaves 54), so the working line has room above the message box
          style={{ paddingBottom: `calc(${composerDock.pad} + ${SIMPLE_TRAILING_GAP - (statusSlot ? SIMPLE_STATUS_SLOT : 0)}px)` }}
          role="log"
          aria-busy={transcriptPending || undefined}
          // focusable like grok's transcript, so the keyboard can scroll it
          tabIndex={0}
          // off: a polite log re-reads every tick and chip while the bot works; TranscriptAnnouncer speaks once when
          // done.
          aria-live="off"
          aria-label={t("chat.conversationWith", { name: bot.name })}
        >
          {olderPending ? (
            <div className="flex items-center justify-center gap-2 py-3 text-xs text-ink-tertiary">
              <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-accent border-t-transparent" />
              <span>{t("chat.loadingEarlier")}</span>
            </div>
          ) : hiddenCount > 0 || hasMore ? (
            <div ref={topSentinelRef} className="h-2 w-full pointer-events-none" aria-hidden="true" />
          ) : null}
          {(windowedMessages.length === 0 || (latestVisibleIndex === -1 && hiddenCount === 0 && !hasMore)) && !bot.busy && !transcriptPending && !greetingWritten && <EmptyChat bot={bot} />}
          <ComputerCardContext value={work}><ChatRowsContext.Provider value={rows}><LiveToolsContext value={liveTools}><ChatBusyContext value={busy}><FoldedNoticesContext value={folded}><ConversationImageViewer conversation={transcriptKey} messages={messages} transcript={scrollRef}>
            <MessagesList
              messages={paintedMessages}
              transcript={messages}
              lookups={lookups}
              place={place}
              pinnedMessageId={bot.pinnedMessageId}
              today={localDay(Date.now())}
              editingId={editingId}
              lastBotTextId={lastBotTextId}
              emergingId={null}
              canRetryLast={!bot.busy && canRegenerate}
              unreadDividerId={unreadDivider.messageId}
              unreadDividerFading={unreadDivider.fading}
              onStartEdit={startEdit}
              onCancelEdit={cancelEdit}
              onSubmitEdit={submitEdit}
              onRegenerate={regenerate}
              onReply={selectReply}
              {...cardPlace}
              workingLineAnchorId={presenceUnderBubble && presenceShown ? lastShownRow?.id ?? null : null}
            />
          </ConversationImageViewer></FoldedNoticesContext></ChatBusyContext></LiveToolsContext></ChatRowsContext.Provider></ComputerCardContext>
          {laterCount > 0 && (
            // clear of the jump-to-latest button, which floats over the transcript's last 40px while this shows
            <div className="mb-10 flex justify-center">
              <button
                onClick={showLater}
                className="ui-pill"
              >
                {t("chat.showLater", { count: laterCount })}
              </button>
            </div>
          )}
          {browserPart && (
            <div className="flex justify-start">
              <BrowserPartLine part={browserPart} />
            </div>
          )}
          <TranscriptCardSlot key={transcriptKey}><FailedReplyCard rows={rescuing ? null : trailing} botId={bot.id} threadId={bot.threadId} onRetry={canRegenerate ? regenerate : undefined} routine={routineRetryKnown ?? undefined} /></TranscriptCardSlot>
          <div className={statusSlot ? cn("turn-status-slot h-9 shrink-0", presenceUnderBubble && SIMPLE_STACKED) : "contents"}>
          {!workAboveBox && turnLine}
          {sendOnItsWay && !presenceShown && <div aria-hidden data-send-room className="h-9" />}
          {stoppedShown && !presenceShown && (
            <div data-turn-stopped role="status" className={cn("turn-stopped flex h-9 items-center ps-3 text-[13px] text-ink-tertiary", !statusSlot && presenceUnderBubble && SIMPLE_STACKED)}>
              {t("chat.turnStopped")}
            </div>
          )}
          </div>
          <TranscriptCardSlot key={`pill:${transcriptKey}`}>{work && <div data-pill-clearance="" className={phoneAppLine ? "h-6" : "h-3"} />}</TranscriptCardSlot>
        </div>
        </div>
      </div>

      <TranscriptAnnouncer threadKey={transcriptKey} snapshot={announcement} />

      <div ref={composerDockRef} data-grok-inset="" className="pointer-events-none absolute inset-x-0 bottom-0 z-[2] chat-column-dock">
      <StartedWorkPill threadId={bot.threadId} beside={work && <ComputerPill work={work} onShow={() => dispatch({ type: "focusMessage", threadId: bot.threadId, messageId: cardRowId! })} />} jumpShown={!following} jump={<JumpToLatestButton shown={!following} onClick={jumpToLatest} className="pointer-events-auto bottom-2" />} />
      {/* every card above the composer comes and goes through one slot, so the composer and the chat never jump; each row
          stays mounted and its card decides whether it shows */}
      <ComposerNoticeSlot>
        {/* grok's usage warning rides just above the composer, near or at a limit; a failed reply's card already says so, so it wins */}
        {canWrite && !rescuing && !trailing?.failures.length && !(lastShownRow && codexUsageLimitReached(`${lastShownRow.text ?? ""} ${lastShownRow.tool?.name ?? ""}`)) && (
          // empty, it takes no room: its padding coming and going with a turn moved the whole chat 8px
          <div className="pointer-events-auto px-5 pb-2 empty:hidden">
            <WeeklyLimitLine onSeeUsage={() => dispatch(openSettings("usage"))} error={error} clearError={clearLimitError} />
            <UsageBanner engine={answering.instanceId} onSeeUsage={() => dispatch(openSettings("usage"))} />
          </div>
        )}
        {/* grok says what went wrong, or a passing note, in one quiet line just above the message box; at the top it ran
            into the transcript's first time stamp */}
        <div className="pointer-events-auto"><ChatNotice notice={isForChat(state.notice?.threadId, thisChat) ? state.notice : null} /></div>
        <div className="pointer-events-auto"><ChatErrorBanner message={error} botId={bot.id} onDismiss={() => dispatch({ type: "error", message: null })} /></div>
        <div className="pointer-events-auto">{canWrite && !trailing?.failures.length && !trailing?.notices.length && <ComposerSignInNotice bot={bot} />}</div>
      </ComposerNoticeSlot>
      {workAboveBox && turnLine && <WorkAboveMessageBox onStop={turnBusy ? () => dispatch({ type: "interrupt", botId: bot.id, threadId: bot.threadId }) : undefined}>{turnLine}</WorkAboveMessageBox>}
      {!besideTheChat && !phoneApp() && <CallOnMessageBox bot={bot} bubbleStyle={bubbleStyle} messages={messages} />}
      {subagent ? <SubagentReadOnly subagent={subagent} /> : bot.deviceOffline ? <DeviceOfflineInstead of={bot} /> : !canWrite ? (
        <ViewOnlyInstead bot={bot} />
      ) : (
      <Composer
        key={bot.threadId}
        bot={profile}
        replyTo={replyTo}
        onClearReply={clearReply}
        onConsumeReply={consumeReply}
        onRestoreReply={restoreReply}
        onEditLast={onEditLast}
        invitation={besideTheChat ? t("side.helper.placeholder") : undefined}
      />
      )}
      </div>
      </GlassScrollFrame>

    </main>
    </PictureMarking>
    </ThreadLinkContext>
  );
}
