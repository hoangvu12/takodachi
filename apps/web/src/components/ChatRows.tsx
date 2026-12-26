import { createContext, memo, use, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch } from "react";
import { phoneApp } from "@/lib/store-app";
import { RefreshCw, Webhook } from "../icons";
import { ChatBusyContext, MESSAGE_ROW, MessageActions, messageActionClass, ReplyAction } from "@/components/MessageActions";
import { ReactAction, ReactionChips } from "@/components/Reactions";
import { copyItem, useAskedTruncate, useBotMessageMenu, userMessageMenu } from "@/components/message-menu";
import { useSpeech } from "@/lib/tts/useSpeech";
import { api, formatTime, type Action, type Bot, type ConfigStatus, type Message, type AppState } from "@/state/store";

import { openBotSettings } from "./bot-panel/panel-link";

import { botTextForDisplay, isPureLeakedBotText } from "../../../../packages/shared/system-message-guard.ts";
import { ConversationalReply, QuickModelNote, useReplySegments } from "./ConversationalReply";
import { isCancelledTranscriptRow, PERSON_STOPPED_TURN_NAME } from "../../../../packages/shared/client-cancel";
import { BotAvatar } from "./Avatar";
import { normalizeState } from "@/lib/mascot";
import { peerLine, peerRequest, threadMail, type PeerLine } from "@/lib/peer-message";
import { OWN_ENTRANCE } from "@/hooks/use-arrival-flow";
import { usePrefersReducedMotion } from "@/components/mascot-clock";
import { dropSendLaunch, enterFromComposer, growFromMascot, hasSendLaunch } from "./bubble-entrance";
import { routineStartName } from "./RoutineStartLine";
import { isSettledRow } from "@/lib/stop-turn";
import { ChatMarkdown } from "./ChatMarkdown";
import { LiveToolsContext } from "@/hooks/use-live-tool-ids";
import { VoiceNoteBubble, type VoiceNoteAttachment } from "./VoiceNoteBubble";
import type { MentionPeer } from "@/lib/mentions";
import { asksPerson, OffWhileOffline } from "./OfflineDevice"; import { useOtherDevice } from "@/lib/other-device";
import { grokAccentText, userBubbleStyle } from "@/lib/user-bubble-tone";
import { ToolActivity } from "./ToolActivity";
import { DocumentCard } from "./documents/DocumentCard";
import { LinkAlone, linkAlone, LINK_ALONE_WIDTH } from "./cards/links/alone";
import { withRefPeers } from "@/lib/mention-picks";
import { ThreadRefText } from "./ThreadRefs";
import { optionsCardRow, settledCardGoes } from "./OptionsCardRow";
import { MessageBoundary } from "./MessageBoundary";
import { chatAppDelivery, RichMessageRow, UserLineNote, richRowKind } from "./RichMessageRow"; import { SetupOffer } from "./SetupOffer";
import { FoldedNoticesContext } from "./FailedReplyCard";
import { QuotedText, ReplyQuote } from "./ReplyQuote"; import { useQuotedMessage } from "@/lib/quoted-messages";
import { ConnectorCard } from "./ConnectorCard";
import { ComputerCardSlot, ComputerQuestionSlot } from "./ComputerCard"; import type { ComputerCard } from "@/hooks/use-computer-card";
import { BackupFileCard } from "./BackupFileCard";
import { SecretRequestCard } from "./SecretRequestCard";
import { SignInRequestCard } from "./SignInRequestCard";
import { RoutineRunRow } from "./RoutineRunCard"; import { InboxCaption } from "./InboxLine";
import { CallRecordRow } from "./CallRecordRow";
import { AttachmentGallery, collectMessageFiles, replyAttachmentGroup, splitMessageAttachments } from "./AttachmentGallery";
import { ScreenFrame } from "./ScreenFrame";
import { noteMediaSizes } from "@/lib/image-cache";
import { SpeakButton } from "./SpeakButton";
import { toolPlace, type EffectivePlace } from "@/lib/place";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { groupTranscript, isStatusActivity, statusActivity } from "@/lib/activity-runs";
import { ActivityRun } from "./ActivityRun";
import { AdvancedTurn } from "./advanced/AdvancedTurn"; import { turnExtras } from "@/lib/advanced-turns"; import { ReplyDetails } from "./advanced/ReplyDetails";
import { BubbleEditor } from "./BubbleEditor";
import { ReplyBlocks } from "./ReplyBlocks";
import { webhookMessageView } from "@/lib/webhook-message";
import { splitTranscriptAttachments } from "@/lib/composer-attachments";
import { saidOnACall } from "@/lib/hidden-chat-line";
import { NewMessagesDivider } from "./NewMessagesDivider";
import { EventRow, LINE_ACTION } from "./EventRow";
import { eventOf, linesInARow, type EventLine } from "@/lib/event-of";
import { taskTitles } from "@/lib/task-titles";
import { ConnectAiDialog } from "./onboarding/ConnectAi";
import { unreadMessageIds } from "@/lib/unread-divider";
import { type TranscriptLookups } from "@/lib/transcript-derivations"; import { DaySeparator } from "./DaySeparator";
import { splitReplyBlocks, type ReplyBlock } from "@/lib/formatted-reply"; import { usePullRequestCards } from "@/lib/pull-requests"; import { PullRequestBlock } from "./PullRequestCard";
import { messengerSpeaker } from "@/lib/messenger-speaker";
import { SettledChangeEvent, showsSettledChange } from "./ApprovalCard";
import { emojiOnly, EMOJI_ONLY_TEXT, joinedCorners, needsStamp, quietRow, simpleRowLayout, SIMPLE_BOT_BUBBLE, SIMPLE_BUBBLE_MAX, SIMPLE_BUBBLE_TEXT, SIMPLE_STACKED, SIMPLE_USER_BUBBLE, type BubbleJoin } from "./chat-bubble";

const USER_COLLAPSE_CHARS = 600;
const USER_COLLAPSE_LINES = 8;

export interface ChatRows {
  botId: string; threadId: string; botName: string; botColor: Bot["color"]; voiceId?: string;
  tts: ConfigStatus["tts"]; localVoice: boolean;
  hasMore: boolean; bots: readonly Bot[];
  mentionPeers: readonly MentionPeer[]; mentionPerson: { profileName?: string };
  focus: AppState["focusMessage"];
  showToolCalls: boolean;
  locale: string;
  bubbleStyle?: ReturnType<typeof userBubbleStyle>;
  dispatch: Dispatch<Action>;
  conversational: boolean; canReact: boolean;
  openedAt: number;
  cancelTool?: (itemId: string) => void;
  shows: ChatShows;
}

export type ChatShows = { trace: boolean; model: boolean; usage: boolean; timing: boolean; modelLabel: (id: string) => string };

export const ChatRowsContext = createContext<ChatRows | null>(null);

function useChatRows(): ChatRows {
  const rows = useContext(ChatRowsContext);
  if (!rows) throw new Error("a chat row outside ChatView");
  return rows;
}

const Bubble = memo(function Bubble({
  message,
  emerging = false,
  eagerAttachments = false,
  joinAbove = false,
  joinBelow = false,
  delivery = null,
  editing,
  pinned,
  onStartEdit,
  onCancelEdit,
  onSubmitEdit,
  onRegenerate,
  replyTarget: loadedReplyTarget,
  onReply,
  underItsLine = false,
}: {
  message: Message;
  underItsLine?: boolean;
  emerging?: boolean;
  eagerAttachments?: boolean;
  joinAbove?: boolean;
  joinBelow?: boolean;
  delivery?: string | null;
  editing: boolean;
  pinned: boolean;
  onStartEdit: (messageId: string) => void;
  onCancelEdit: () => void;
  onSubmitEdit: (messageId: string, text: string) => void;
  onRegenerate?: () => void;
  replyTarget?: Message;
  onReply: (message: Message) => void;
}) {
  const { botId, threadId, botName, voiceId, tts, localVoice, bots, mentionPeers, mentionPerson, focus, dispatch, bubbleStyle, conversational, canReact, openedAt } = useChatRows(), busy = onRegenerate ? use(ChatBusyContext) : false;
  const offline = useOtherDevice()?.offline, quoted = useQuotedMessage(threadId, message.replyToId, loadedReplyTarget), replyTarget = message.allowedRequest ? undefined : quoted;
  const peer = peerLine(message) ?? peerRequest(message, botId);
  const user = message.role === "user" && !peer;
  const speaker = messengerSpeaker(message);
  const ownBubbleStyle = speaker ? undefined : bubbleStyle;
  const [expanded, setExpanded] = useState(false);
  const focusedSearch = focus?.messageId === message.id && Boolean(focus.matchText);
  const speech = useSpeech();
  const speaking = speech.messageId === message.id && speech.status !== "idle";
  const rawText = peer ? peer.body : (message.text ?? "");
  const text = user ? rawText : botTextForDisplay(rawText);
  const truncate = useAskedTruncate(canReact && message.kind === "text" && message.parentId && !message.id.startsWith("optimistic-")
    ? () => dispatch({ type: "truncateFrom", botId, threadId, messageId: message.id }) : undefined);
  const pin = offline ? undefined : {
    pinned,
    onToggle: () => dispatch({ type: "updateTask", botId, threadId, patch: { pinnedMessageId: pinned ? "" : message.id } }),
  };
  const botMenu = useBotMessageMenu({
    text,
    botId,
    messageId: message.id,
    voiceId,
    tts,
    localVoice,
    canSpeak: message.kind === "text" && !peer,
    onRegenerate: !busy && !offline ? onRegenerate : undefined,
    onTruncate: peer ? undefined : truncate,
    pin,
    onStopSending: message.automation && !offline ? () => void api("/api/proactive/stop", { method: "POST", body: JSON.stringify({ threadId, messageId: message.id }) }).catch(() => {}) : undefined,
  });
  noteMediaSizes(message.media);
  const attached = useMemo(() => splitMessageAttachments(message.attachments), [message.attachments]);
  const generatedPaths = attached.images;
  const linkedFiles = useMemo(
    () => user ? [] : [...attached.files, ...collectMessageFiles(text, [...attached.images, ...attached.files.map((file) => file.path)])],
    [user, text, attached],
  );
  const group = useMemo(
    () => !user && text.trim() ? replyAttachmentGroup(text, message.attachments) : null,
    [user, text, message.attachments],
  );
  const voiceNotes = useMemo(
    () => message.attachments?.filter((attachment): attachment is VoiceNoteAttachment => attachment.kind === "audio") ?? [],
    [message.attachments],
  );
  const join: BubbleJoin = { above: joinAbove, below: joinBelow };
  const fresh = !emerging && message.at > openedAt && !isSettledRow(message.id);
  const cards = usePullRequestCards(user || peer ? "" : text, threadId), reply = useReplySegments(conversational && !user && !peer && !replyTarget && message.kind === "text", text, cards);
  const split = reply.segments.length > 1;
  const blocks = useMemo(() => !user && !peer && !split && text ? splitReplyBlocks(text, cards) : null, [user, peer, split, text, cards]);
  const lifted = Boolean(blocks?.some((block) => block.kind !== "prose"));
  const webhookView = user ? webhookMessageView(text) : null;
  const attachments = user && !webhookView ? splitTranscriptAttachments(text) : null;
  const visibleText = webhookView?.task ?? attachments?.display ?? text;
  const hasAttachments = Boolean(attachments && (attachments.images.length || attachments.files.length));
  const imagesAbove = attachments && (attachments.images.length > 0 || attachments.files.length > 0) && visibleText.trim() ? attachments : null;
  const alone = linkAlone(message);
  const attachmentsOnly = Boolean(alone) || (!webhookView && !replyTarget && !visibleText.trim() &&
    (user ? hasAttachments : generatedPaths.length + linkedFiles.length > 0));
  const collapsible =
    user && !webhookView && !expanded && (visibleText.length > USER_COLLAPSE_CHARS || visibleText.split("\n").length > USER_COLLAPSE_LINES);
  useEffect(() => {
    if (focusedSearch && collapsible) setExpanded(true);
  }, [focusedSearch, collapsible, focus?.nonce]);
  const reduced = usePrefersReducedMotion();
  const own = useRef<{ bubble: HTMLDivElement | null; entered: boolean }>({ bubble: null, entered: false });
  const [entrance] = useState<"send" | "grow" | null>(() => {
    if (!fresh) return null;
    if (!user) return message.kind === "text" ? "grow" : null;
    const plain = !webhookView && Boolean(visibleText.trim()) && (phoneApp() ? !hasAttachments || Boolean(imagesAbove) : !hasAttachments && !emojiOnly(visibleText));
    return plain && hasSendLaunch(message.sendId) ? "send" : dropSendLaunch(message.sendId);
  });
  useLayoutEffect(() => {
    const parts = own.current;
    if (parts.entered || !entrance || !parts.bubble) return;
    parts.entered = true;
    if (entrance === "grow") growFromMascot(parts.bubble, reduced);
    else enterFromComposer(parts.bubble, message.sendId, reduced);
  }, [entrance, reduced, message.sendId]);

  if (user && editing && !webhookView && !hasAttachments) {
    return (
      <div className="flex w-full justify-end">
        <BubbleEditor initial={text} bubbleStyle={bubbleStyle} onCancel={onCancelEdit} onSubmit={(edited) => onSubmitEdit(message.id, edited)} />
      </div>
    );
  }

  const mediaSplit = Boolean(!user && !split && !lifted && text.trim() && (voiceNotes.length > 0 || generatedPaths.length + linkedFiles.length > 0 || (group && group.images.length + group.files.length > 0)));
  const bigEmoji = !webhookView && !replyTarget && !hasAttachments && !split && !lifted && !mediaSplit && !collapsible && emojiOnly(visibleText);
  const floatReactions = Boolean(message.reactions?.length && !split && !attachmentsOnly && !webhookView);
  const mediaReactions = floatReactions && mediaSplit;
  const reactionsOnBubble = floatReactions && !mediaSplit && !lifted;
  const mediaChips = mediaReactions && <ReactionChips float threadId={threadId} message={message} bots={bots} align="start" canReact={canReact} />;
  const botActions = !user && (
    <MessageActions side="bot" forceOpen={speaking} menu={[...copyItem(text), ...botMenu]}>
      {canReact && !peer && <ReactAction threadId={threadId} message={message} />}
      <ReplyAction onReply={() => onReply(message)} />
      {text && speaking && <SpeakButton text={text} botId={botId} messageId={message.id} voiceId={voiceId} tts={tts} localVoice={localVoice} className={cn(messageActionClass, "text-accent")} />}
    </MessageActions>
  );

  const prose = <ChatMarkdown text={text} mentionPeers={mentionPeers} mentionPerson={mentionPerson} message={{ threadId, messageId: message.id }} delivered={group?.delivered} />;
  const drawBlock = (block: ReplyBlock) => block.kind === "pull" ? <PullRequestBlock address={block.pull} message={{ threadId, messageId: message.id }} />
    : <ChatMarkdown text={block.text} sourceStart={block.start} mentionPeers={mentionPeers} mentionPerson={mentionPerson} message={{ threadId, messageId: message.id }} delivered={group?.delivered} />;

  return (
    <div {...{ [MESSAGE_ROW]: "", ...(entrance ? { [OWN_ENTRANCE]: "" } : {}) }} data-sent-at={message.at || undefined} data-arrival={fresh ? (user ? "end" : "start") : undefined} className={cn("group relative flex w-full flex-col", (reactionsOnBubble || (mediaReactions && !group)) && "pt-[26px]", user ? "items-end" : "items-start", joinAbove && SIMPLE_STACKED)}>
      {peer && !underItsLine && <PeerLabel peer={peer} />}
      {speaker && <div className="mb-0.5 px-1 text-[12px] font-medium text-ink-secondary">{speaker}</div>}
      {imagesAbove && <AttachmentGallery media={message.media} images={imagesAbove.images} files={imagesAbove.files} message={{ threadId, messageId: message.id }} eager={eagerAttachments} align="end" className="mb-1" />}
      <div data-own-row={user ? "" : undefined} className={cn("flex w-full items-center gap-1.5", user ? "justify-end" : "justify-start")}>
        {user && (
          <MessageActions
            side="user"
            menu={[
              ...copyItem(visibleText),
              ...userMessageMenu({
                onEdit: !offline && !speaker && message.kind === "text" && !webhookView && !hasAttachments && !message.id.startsWith("optimistic-")
                  ? () => onStartEdit(message.id) : undefined,
                onTruncate: !speaker ? truncate : undefined,
                pin,
              }),
            ]}
          >
            <ReplyAction own onReply={() => onReply(message)} />
          </MessageActions>
        )}
        <div
          ref={(el) => { own.current.bubble = el; }}
          data-chat-bubble="simple"
          className={cn(
            lifted || cards.size > 0 ? "w-full" : "w-fit",
            !lifted && SIMPLE_BUBBLE_MAX,
            emerging && "turn-answer",
            alone && LINK_ALONE_WIDTH,
            bigEmoji
              ? EMOJI_ONLY_TEXT
              : user && webhookView
              ? cn("overflow-hidden rounded-[18px] border border-accent/25 bg-card text-ink", SIMPLE_BUBBLE_TEXT)
              : attachmentsOnly || split || lifted || mediaSplit
                ? cn("text-ink", SIMPLE_BUBBLE_TEXT, mediaSplit && "flex flex-col items-start gap-1")
                : user
                  ? cn("whitespace-pre-wrap [overflow-wrap:anywhere] text-ink", SIMPLE_USER_BUBBLE, ownBubbleStyle && "user-bubble-colored antialiased")
                  : SIMPLE_BOT_BUBBLE,
            !split && !attachmentsOnly && !lifted && !mediaSplit && joinedCorners(user ? "end" : "start", join),
          )}
          data-emoji-only={bigEmoji ? "" : undefined}
          data-bubble-group={attachmentsOnly || split || lifted || mediaSplit ? "" : undefined}
          data-quotable={user ? undefined : ""}
          data-sending={user && message.id.startsWith("optimistic-") ? t("chat.sending") : undefined}
          style={user && !webhookView && !attachmentsOnly && !bigEmoji ? ownBubbleStyle : undefined}
          data-reacted={reactionsOnBubble ? "" : undefined}
        >
          {replyTarget && (
            <div className="mb-2">
              <ReplyQuote
                message={replyTarget}
                fallbackName={botName}
                onJump={() =>
                  dispatch({ type: "focusMessage", threadId, messageId: replyTarget.id })
                }
              />
            </div>
          )}
          {user && webhookView ? (
            <div className="min-w-[300px] max-w-[520px]">
              <div className="flex items-center gap-2 border-b border-transparent px-4 py-2.5 text-[12px] font-medium text-ink-secondary">
                <Webhook size={13} />
                <span>{t("chat.webhookTask")}</span>
              </div>
              <div className="chat-text px-4 py-3 whitespace-pre-wrap">{webhookView.task}</div>
              {webhookView.payload && (
                <details className="border-t border-transparent bg-inset/25 px-4 py-2.5 text-[12px] text-ink-secondary">
                  <summary className="cursor-pointer select-none hover:text-ink">{t("chat.viewPayload")}</summary>
                  <pre className="mt-2 max-h-48 overflow-auto rounded-lg border border-transparent bg-black/25 p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-ink-secondary">{webhookView.payload}</pre>
                </details>
              )}
            </div>
          ) : user ? (
            <>
              {attachments && !imagesAbove && <AttachmentGallery media={message.media} images={attachments.images} files={attachments.files} message={{ threadId, messageId: message.id }} eager={eagerAttachments} align="end" className={!visibleText ? "mb-0" : undefined} />}
              {visibleText && (
                <div className={cn("chat-text", collapsible && "max-h-40 overflow-hidden [mask-image:linear-gradient(to_bottom,black_60%,transparent)]")}>
                  <QuotedText text={visibleText} render={(rest) => <ThreadRefText text={rest} peers={withRefPeers(mentionPeers, message.refs)} />} />
                </div>
              )}
              {message.quickModel && <QuickModelNote model={message.quickModel} />}
              <UserLineNote message={message} />
              {collapsible && (
                <button onClick={() => setExpanded(true)} className="mt-1 text-[13px] text-ink-secondary hover:text-ink pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center">
                  {t("chat.showFull")}
                </button>
              )}
              {expanded && (
                <button onClick={() => setExpanded(false)} className="mt-1 text-[13px] text-ink-secondary hover:text-ink pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center">
                  {t("chat.showLess")}
                </button>
              )}
            </>
          ) : (
            <MessageBoundary fallbackText={text || t("chat.generatedImage")}>
              {voiceNotes.length > 0 && (
                <div className="flex flex-col gap-1">
                  {voiceNotes.map((note) => (
                    <VoiceNoteBubble key={note.path} attachment={note} />
                  ))}
                </div>
              )}
              {!group && (mediaChips && (generatedPaths.length + linkedFiles.length > 0)
                ? <div data-media-reactions="" className="relative max-w-full">{mediaChips}<AttachmentGallery media={message.media} images={attached.pictures} files={linkedFiles} message={{ threadId, messageId: message.id }} eager={eagerAttachments} /></div>
                : <AttachmentGallery media={message.media} images={attached.pictures} files={linkedFiles} message={{ threadId, messageId: message.id }} eager={eagerAttachments} />)}
              {split ? (
                <ConversationalReply join={join} segments={reply.segments} firstNew={reply.firstNew}
                  renderSegment={drawBlock} />
              ) : lifted && blocks ? (
                <ReplyBlocks blocks={blocks} join={join} tray={botActions}
                  chips={floatReactions && <ReactionChips float threadId={threadId} message={message} bots={bots} align="start" canReact={canReact} />}
                  render={drawBlock} />
              ) : text && mediaSplit ? (
                <div data-chat-bubble="simple" className={cn("w-fit max-w-full", SIMPLE_BOT_BUBBLE, joinedCorners("start", join))}>{prose}</div>
              ) : alone ? <LinkAlone url={alone} sentAt={message.at} /> : text ? prose : null}
              {group && (mediaChips
                ? <div data-media-reactions="" className="relative mt-[26px] max-w-full">{mediaChips}<AttachmentGallery media={message.media} images={group.pictures} files={group.files} message={{ threadId, messageId: message.id }} eager={eagerAttachments} /></div>
                : <AttachmentGallery media={message.media} images={group.pictures} files={group.files} message={{ threadId, messageId: message.id }} eager={eagerAttachments} />)}
              {message.backup && <BackupFileCard threadId={threadId} backup={message.backup} />}
            </MessageBoundary>
          )}
          {reactionsOnBubble && <ReactionChips float threadId={threadId} message={message} bots={bots} align={user ? "end" : "start"} canReact={canReact} />}
        </div>
        {!lifted && botActions}
      </div>
      {delivery && <div data-chat-app-delivery="" className="mt-1 px-1 text-[11px] text-ink-tertiary">{delivery}</div>}
      <time dateTime={new Date(message.at).toISOString()} className="chat-row-ts" aria-label={new Date(message.at).toLocaleTimeString()}>{formatTime(message.at)}</time>
      {!floatReactions && <ReactionChips threadId={threadId} message={message} bots={bots} align={user ? "end" : "start"} canReact={canReact} />}
      {user && message.quickReply && (
        <div data-chat-bubble="simple" data-quotable="" className={cn("mt-1 w-fit self-start", SIMPLE_BUBBLE_MAX, SIMPLE_BOT_BUBBLE)}>
          <ChatMarkdown text={message.quickReply} mentionPeers={mentionPeers} mentionPerson={mentionPerson} message={{ threadId, messageId: message.id }} />
        </div>
      )}
    </div>
  );
});

function PeerLabel({ peer }: { peer: PeerLine }) {
  const { bots } = useChatRows();
  const author =
    bots.find((b) => b.id === peer.botId) ?? bots.find((b) => b.name === peer.name);
  const how =
    peer.delivery === "delegate_bot"
      ? t("chat.peer.handedTask")
      : peer.delivery === "coordinate_bots"
        ? t("chat.peer.requested")
        : t("chat.peer.asked");
  return (
    <div className="mb-1 flex items-center gap-1.5 pl-0.5" data-testid="peer-label">
      <BotAvatar
        bot={author ?? { name: peer.name, color: "blue" }}
        state={normalizeState(author?.mascotExpression) ?? "happy"}
        size={16}
        motion="none"
        motionKey={0}
        animated={false}
      />
      <span className="text-[11px] font-medium text-ink-secondary">{peer.name}</span>
      <span className="text-[11px] text-ink-tertiary">· {how}</span>
    </div>
  );
}

const ActivityChip = memo(function ActivityChip({ message, place }: { message: Message; place: EffectivePlace }) {
  const { threadId, cancelTool } = useChatRows(), liveTools = use(LiveToolsContext);
  const tool = message.tool;
  if (!tool) return null;
  const live = liveTools.has(message.id), itemId = tool.itemId;
  return <ToolActivity tool={tool} live={live} place={toolPlace(tool.name, place)} source={{ threadId, messageId: message.id }} onCancel={live && itemId && cancelTool ? () => cancelTool(itemId) : undefined} />;
});

const stableRowKey = (message: Message): string => message.sendId ? `send:${message.sendId}` : message.id;

export function hiddenChatRow(message: Message, botId: string, showToolCalls: boolean): boolean {
  if (saidOnACall(message) || message.forModel || message.reaction || message.tool?.newSession) return true;
  if (isCancelledTranscriptRow(message) && message.tool?.name !== PERSON_STOPPED_TURN_NAME) return true;
  switch (richRowKind(message)) {
    case "activity":
      return Boolean(message.peerResume) || (!isStatusActivity(message) && quietRow(message, showToolCalls));
    case "compaction":
    case "digest":
      return true;
    case "screen":
      return !showToolCalls;
    case "secret":
      return !message.secret;
    case "signin":
      return !message.signIn;
    case "connector":
      return !message.connector;
    case "compacted":
      return !message.compacted;
    case "call":
      return !message.call;
    case "options":
      return Boolean(message.helperFollowup || (settledCardGoes(message) && !showsSettledChange(message.card)));
    case "ui":
      return Boolean(message.ui?.deleted);
    case "widget":
    case "app":
    case "design":
    case "routine.run":
      return false;
    default:
      if (message.document) return false;
      if (message.role === "user" && !peerLine(message) && !peerRequest(message, botId)) return routineStartName(message) !== null;
      return !message.attachments?.length && isPureLeakedBotText(message.text);
  }
}

export const MessagesList = memo(function MessagesList({
  messages,
  transcript,
  lookups,
  place,
  pinnedMessageId,
  today,
  editingId,
  lastBotTextId,
  emergingId,
  canRetryLast,
  unreadDividerId,
  unreadDividerFading,
  onStartEdit,
  onCancelEdit,
  onSubmitEdit,
  onRegenerate,
  onReply,
  workingLineAnchorId = null,
  computerCardUnderId,
  cardInPlaceOf,
  cardStands,
}: Pick<ComputerCard, "computerCardUnderId" | "cardInPlaceOf" | "cardStands"> & {
  messages: Message[];
  transcript: Message[];
  lookups: TranscriptLookups;
  place: EffectivePlace;
  pinnedMessageId?: string;
  today: number;
  editingId: string | null;
  lastBotTextId: string | undefined;
  emergingId?: string | null;
  canRetryLast: boolean;
  unreadDividerId: string | null;
  unreadDividerFading: boolean;
  onStartEdit: (id: string) => void;
  onCancelEdit: () => void;
  onSubmitEdit: (id: string, text: string) => void;
  onRegenerate: () => void;
  onReply: (message: Message) => void;
  workingLineAnchorId?: string | null;
}) {
  const { botId, threadId, botName, botColor, bots, focus, showToolCalls, locale, bubbleStyle, cancelTool, shows, openedAt, dispatch } = useChatRows();
  const folded = use(FoldedNoticesContext);
  const items = useMemo(() => groupTranscript(messages, { advanced: showToolCalls }), [messages, locale, showToolCalls]);
  const linePlace = useMemo(() => ({ botId, titleOf: taskTitles(bots) }), [botId, bots]);
  const lines = useMemo(() => {
    const rows = items.flatMap((item) => item.kind === "message" ? [item.message] : []);
    const opened = new Set(rows.flatMap((row) => row.opened ? [row.opened.threadId] : []));
    const saidByItsOpenedLine = (row: Message) => {
      const mail = threadMail(row, linePlace);
      return mail?.kind === "result" && opened.has(mail.threadId);
    };
    const saidByACard = (row: Message) => statusActivity(row)?.kind === "notice" && Boolean(row.tool?.setup || row.tool?.rescue || folded.has(row.id));
    const drawsNothing = new Set(rows.filter((row) => hiddenChatRow(row, botId, showToolCalls) || saidByItsOpenedLine(row) || saidByACard(row)).map((row) => row.id));
    const lineOf = new Map(rows.map((row) => [row.id, drawsNothing.has(row.id) ? null : eventOf(row, linePlace)] as const));
    const runs = linesInARow(rows, (row) => drawsNothing.has(row.id) ? "skip" : lineOf.get(row.id) ?? null);
    for (const [row, run] of runs) if (run === "joined") drawsNothing.add(row.id);
    return { lineOf, runs, drawsNothing };
  }, [items, botId, showToolCalls, linePlace, folded]);
  const { traces, details } = useMemo(() => turnExtras(messages), [messages]);
  const newestMessageId = messages.at(-1)?.id;
  let newestUserMessageId: string | undefined;
  for (let i = messages.length - 1; i >= 0 && !newestUserMessageId; i--) {
    if (messages[i]!.role === "user") newestUserMessageId = messages[i]!.id;
  }
  const focusedId = focus && !focus.consumed ? focus.messageId : null;
  const unreadIds = useMemo(() => unreadMessageIds(messages, unreadDividerId), [messages, unreadDividerId]);
  let dividerPlaced = false;
  const layout = useMemo(() => simpleRowLayout(items, { botId, showToolCalls, drawsNothing: lines.drawsNothing, unreadIds, computerCardUnderId: cardStands ? computerCardUnderId : undefined }), [items, lines, unreadIds, showToolCalls, botId, cardStands, computerCardUnderId]);
  const joins = useMemo(() => {
    if (!workingLineAnchorId) return layout.joins;
    const at = items.findIndex((item) => item.kind === "message" && item.message.id === workingLineAnchorId);
    return at < 0 ? layout.joins : layout.joins.map((join, index) => index === at ? { ...join, below: true } : join);
  }, [layout, items, workingLineAnchorId]);
  const deliveries = useMemo(() => {
    const lines = items.map((item) => item.kind === "message" ? chatAppDelivery(item.message) : null);
    return lines.map((line, i) => line && layout.joins[i]?.below && line === lines[layout.joins.findIndex((join, at) => at > i && join.above)] ? null : line);
  }, [items, layout]);
  const dividerAbove = (rows: readonly Message[]) => {
    if (!unreadIds || dividerPlaced || !rows.some((row) => unreadIds.has(row.id))) return null;
    dividerPlaced = true;
    return <NewMessagesDivider fading={unreadDividerFading} tint={bubbleStyle ? `var(--identity-${botColor})` : undefined} grokTint={grokAccentText(botColor)} />;
  };
  const bubbleUnder = (m: Message, text: string) => (
    <Bubble message={{ ...m, text }} editing={false} pinned={m.id === pinnedMessageId} onStartEdit={onStartEdit} onCancelEdit={onCancelEdit} onSubmitEdit={onSubmitEdit} onReply={onReply} underItsLine />
  );
  const lineRow = (m: Message, line: EventLine) => {
    const said = line.opens?.kind !== "message" ? null
      : m.compacted ? m.compacted.summary?.trim() ?? ""
      : m.role === "user" ? threadMail(m, linePlace)?.body ?? peerLine(m)?.body ?? "" : m.text ?? "";
    const behind = said === null ? undefined
      : m.compacted ? <div data-chat-bubble="simple" className={cn(SIMPLE_BOT_BUBBLE, "max-w-full self-start text-start [overflow-wrap:anywhere]")}><div className="chat-text"><ChatMarkdown text={said} /></div></div>
      : bubbleUnder(m, said);
    const beside = line.pickModel ? <button type="button" onClick={() => openBotSettings(dispatch, "model", { botId: m.from?.botId ?? botId })} className={LINE_ACTION}>{t("chat.refused.pickModel")}</button>
      : line.signIn ? <SignInBeside />
      : m.tool?.partial && m.id === lookups.retryableId && canRetryLast ? <button type="button" onClick={onRegenerate} className={LINE_ACTION}><RefreshCw size={12} aria-hidden="true" /> {t("chat.retry")}</button>
      : undefined;
    return <EventRow line={line} botId={botId} behind={behind} beside={beside} data-line-of={m.id} />;
  };
  return (
    <>
      {items.map((item, i) => {
        const prev = layout.stampsCompareWith[i];
        const first = item.kind === "message" ? item.message : item.messages[0];
        const stamp = needsStamp(prev, first) && <DaySeparator at={first.at} today={today} prev={prev} next={first} />;
        const dividerRow = dividerAbove(item.kind === "message" ? [item.message] : item.messages);
        const card = computerCardUnderId && (item.kind === "message" ? [item.message] : item.messages).some(({ id }) => id === computerCardUnderId) ? <ComputerCardSlot key="computer-card" /> : null;
        if (item.kind === "turn" || item.kind === "run") {
          if (!showToolCalls) return (dividerRow || card) && <div key={card ? computerCardUnderId : item.id} className="contents" data-mid={card ? computerCardUnderId : undefined}>{dividerRow}{card}</div>;
          const forceOpen = item.messages.some((step) => step.id === focusedId);
          const steps = item.messages.map((step) => <div key={step.id} className="contents" data-mid={step.id}><ActivityChip message={step} place={place} /></div>);
          return (
            <div key={item.id} className="contents">
              {dividerRow}
              {stamp}
              {item.kind === "turn"
                ? <AdvancedTurn turnId={item.turnId} messages={item.messages} label={item.label} startedAt={item.startedAt} unended={item.unended} threadId={threadId} forceOpen={forceOpen} trace={shows.trace ? traces.get(item.turnId) : undefined} cancelTool={cancelTool} />
                : <ActivityRun messages={item.messages} forceOpen={forceOpen}>{steps}</ActivityRun>}
              {card}
            </div>
          );
        }
        const m = item.message;
        const row = (() => {
          if (lines.drawsNothing.has(m.id)) return null;
          const run = lines.runs.get(m);
          if (run && run !== "joined") return <EventRow line={run.line} botId={botId} data-line-of={m.id} behind={run.rows.map((one) => <div key={one.id} className="contents" data-mid={one.id}>{lineRow(one, lines.lineOf.get(one.id)!)}</div>)} />;
          const line = lines.lineOf.get(m.id);
          if (line) return lineRow(m, line);
          switch (richRowKind(m)) {
            case "secret":
              return m.secret ? <SecretRequestCard botId={botId} threadId={threadId} message={m} /> : null;
            case "signin":
              return m.signIn ? <SignInRequestCard botId={botId} botName={botName} color={botColor} threadId={threadId} message={m} /> : null;
            case "connector":
              return m.connector ? <ConnectorCard botId={botId} threadId={threadId} message={m} /> : null;
            case "options":
              if (m.card && settledCardGoes(m)) return <SettledChangeEvent message={m} threadId={threadId} />;
              return optionsCardRow({ message: m, transcript, botId, botName, botColor, threadId, asker: bots.find((one) => one.id === botId) });
            case "widget":
            case "app":
            case "ui":
            case "design":
              return <RichMessageRow botId={botId} botName={botName} threadId={threadId} message={m} isArriving={m.at > openedAt} />;
            case "routine.run":
              return <RoutineRunRow message={m} botId={botId} />;
            case "call":
              return m.call ? <CallRecordRow message={m} botName={botName} threadId={threadId} bubbleStyle={bubbleStyle} isArriving={m.at > openedAt} /> : null;
            case "activity": {
              return <ActivityChip message={m} place={place} />;
            }
            case "screen":
              return <ScreenFrame threadId={threadId} message={m} />;
            default: {
              if (m.document) return <DocumentCard message={m} threadId={threadId} />;
              return (
                <Bubble
                  message={m}
                  emerging={m.id === emergingId}
                  eagerAttachments={m.id === newestMessageId || m.id === newestUserMessageId}
                  joinAbove={joins[i]?.above}
                  joinBelow={joins[i]?.below}
                  delivery={deliveries[i]}
                  editing={editingId === m.id}
                  pinned={m.id === pinnedMessageId}
                  onStartEdit={onStartEdit}
                  onCancelEdit={onCancelEdit}
                  onSubmitEdit={onSubmitEdit}
                  onRegenerate={m.id === lastBotTextId && !m.automation ? onRegenerate : undefined}
                  replyTarget={lookups.replyTarget(m)}
                  onReply={onReply}
                />
              );
            }
          }
        })();
        if (!row) return (dividerRow || card) && <div key={m.id} className="contents" data-mid={card ? m.id : undefined}>{dividerRow}{card}</div>;
        return (
          <div key={stableRowKey(m)} className="contents" data-mid={m.id} data-tuck={layout.tucks[i] ? "" : undefined}>
            {dividerRow}
            {stamp}
            {m.inbox && <InboxCaption message={m} />}
            {m.card?.computer ? <ComputerQuestionSlot cardStands={cardStands && cardInPlaceOf === m.id} answered={Boolean(m.card.answered || m.card.expired || m.card.stopped)}><OffWhileOffline>{row}</OffWhileOffline></ComputerQuestionSlot> : asksPerson(m) ? <OffWhileOffline>{row}</OffWhileOffline> : row}{card}{(shows.model || shows.usage || shows.timing) && details.has(m.id) && <ReplyDetails digest={details.get(m.id)!} model={shows.model} usage={shows.usage} timing={shows.timing} modelLabel={shows.modelLabel} />}{m.setupOffer && <OffWhileOffline><SetupOffer botId={botId} threadId={threadId} message={m} transcript={transcript} /></OffWhileOffline>}
          </div>
        );
      })}
    </>
  );
});

function SignInBeside() {
  const [connecting, setConnecting] = useState(false);
  return <>
    <button type="button" onClick={() => setConnecting(true)} className={LINE_ACTION}>{t("chat.notice.signIn")}</button>
    {connecting && <ConnectAiDialog tested={null} onClose={() => setConnecting(false)} />}
  </>;
}
