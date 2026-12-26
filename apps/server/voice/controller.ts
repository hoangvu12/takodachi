import { randomUUID } from "node:crypto";

import { spokenConsent } from "../../../packages/shared/call-consent.ts";
import { LIVE_COPY, liveCardKind, liveStepLabel } from "../../../packages/shared/live-approval.ts";
import { commentaryChunks } from "../../../packages/shared/live-call.ts";
import { signInWaits } from "../../../packages/shared/sign-in-request.ts";
import type { CallStart, CallTrouble, CallTurn } from "../../../packages/shared/voice-call.ts";
import type { RefusedModel } from "../../../packages/shared/voice-services.ts";
import type { LiveCallRecord, LiveCallState, LiveClient, LiveEndReason } from "../../../packages/shared/wire.ts";
import type { RequestAuth } from "../request-auth.ts";
import { isStopCommand } from "../stop-command.ts";
import type { Message, StoreChange } from "../store.ts";
import type { CallWords } from "./call-words.ts";
import { CallRefused, LanguageRefused, ModelRefused, type CallLine, type CallService, type OpenCall, type SayUpdate, type ServiceEvent } from "./contract.ts";
import { CallBusyError, CallSignedOutError, CallTroubleError } from "./call-errors.ts";
import { END_OF, endedFrame, soundOfEnded } from "./ended-call.ts";
import { Heard } from "./heard.ts";
import { withLastWords } from "./call-task.ts";
import { MAX_TASK_CHARS, typedForVoice } from "./job-tools.ts";
import { spokenHangUp } from "./opening.ts";
import type { SoundCall, SoundPage } from "./sound-socket.ts";
import { spokenIn, type Spoken } from "./spoken.ts";
import { textHeard, textHeardBy, type VoiceTurn } from "./voice-turn.ts";

export const TRAILING_WORDS_MS = 700;
export const CONSENT_SETTLE_MS = 1_200;
export const PROGRESS_INTERVAL_MS = 4_000;
export const IDLE_CHECK_MS = 15_000;
export const STATUS_INTERVAL_MS = 30_000;
export const GOODBYE_MS = 4_000;
export const PAGE_RETURN_MS = 60_000;
export const PAUSE_LIMIT_MS = 30 * 60_000;
const RESUME_HISTORY_TURNS = 8;
const DECISION_ECHO_MS = 4_000;
const PLAYBACK_LAG_MS = 300;
const HEARD_ANSWER_MS = 1_000;
const MAX_ERRORS = 5;
const MAX_REVOKED_DEVICES = 200;
const UNTOLD_ENDS: ReadonlySet<LiveEndReason> = new Set(["deleted", "shutdown", "signed-out"]);

export type CallActivity = "idle" | "working" | "waiting";
export type CallSendResult = { kind: "started" | "steered"; messageId: string } | { kind: "queued"; queueId: string };
export type CallRespondResult = { ok: true } | { ok: false; error: string };
export type VoiceChoice = Pick<OpenCall, "voice" | "speed" | "language" | "picks" | "pause" | "words">;

export interface CallDeps {
  store: { onChange(listener: (change: StoreChange) => void): () => void };
  send(input: { auth: RequestAuth; botId: string; threadId: string; text: string; callId: string }): Promise<CallSendResult>;
  respond(input: { auth: RequestAuth; threadId: string; requestId: string; behavior: "allow" | "deny" | "answer"; message?: string; callId?: string }): Promise<CallRespondResult>;
  queued(botId: string, threadId: string, queueId: string): boolean;
  signedIn(auth: RequestAuth): boolean;
  personKey(auth: RequestAuth): string | undefined;
  activity(botId: string, threadId: string): CallActivity;
  broadcast(frame: { kind: "live.call"; botId: string; threadId: string; call: LiveCallState | null }): void;
  service(botId: string): { service: CallService; key: string } | { trouble: CallTrouble; language?: string } | { next: "turns" };
  settings(): { readTypedReplies: boolean; idleMinutes: number };
  voice(botId: string, service: CallService): VoiceChoice;
  opening(botId: string, threadId: string): Pick<OpenCall, "instructions" | "history" | "likely">;
  language(threadId: string, choice: string): string | undefined;
  speakable(text: string): string[];
  gist(botId: string, answer: string): Promise<string>;
  writeTask(botId: string, said: OpenCall["history"]): Promise<string | null>;
  callEnded(input: { botId: string; threadId: string; saidSinceTask: readonly string[] }): void;
  words: Pick<CallWords, "put">;
  recordCall(input: { threadId: string; botName: string; record: LiveCallRecord }): void;
  log(line: string): void;
  now?(): number;
}

type Timer = ReturnType<typeof setTimeout>;

interface OpenCard {
  requestId: string;
  submitted: boolean;
}

interface Call {
  state: LiveCallState;
  auth: RequestAuth;
  phoneId: string | null;
  personKey: string | undefined;
  botName: string;
  service: CallService;
  line: CallLine | null;
  opening: AbortController;
  say: ReturnType<typeof spokenIn>;
  choice: VoiceChoice;
  page: SoundPage | null;
  pageCame: boolean;
  holdTimer: Timer | null;
  pausedAt: number | null;
  pausedMs: number;
  said: Array<OpenCall["history"][number]>;
  wentLive: boolean;
  heard: Heard;
  personSpokeOverVoice: boolean;
  personTurns: Map<string, number>;
  voiceTurns: VoiceTurn[];
  audibleUntil: number;
  cut: { turns: VoiceTurn[]; at: number; timer: Timer } | null;
  lastDecision: { at: number; copy: string } | null;
  droppedJobs: Set<string>;
  activeJob: string | undefined;
  lastProgressAt: number;
  lastActivityAt: number;
  lastActivity: CallActivity;
  workStartedAt: number | null;
  workSteps: number;
  lastStep: string | null;
  lastStepAt: number;
  lastStatusAt: number;
  approval: OpenCard | null;
  question: OpenCard | null;
  waitingCards: Message[];
  announced: Set<string>;
  pendingCall: Set<string>;
  followedRequests: Set<string>;
  claimNextTerminal: boolean;
  queuedIds: Set<string>;
  typedTexts: Map<string, string>;
  saidSinceTask: string[];
  toldByBot: boolean;
  batches: Map<string, string[]>;
  drainBatch: string[] | null;
  spokenAnswers: Set<string>;
  goodbye: boolean;
  timers: Set<Timer>;
  consentTimer: Timer | null;
  idleTimer: ReturnType<typeof setInterval> | null;
  unsubscribe: (() => void) | null;
  stats: { jobs: number; sentToBot: number; answers: number; approvals: number; notHeard: number; replies: number; errors: string[] };
}

const sameCaller = (a: RequestAuth, b: RequestAuth): boolean =>
  a.kind === "session" && b.kind === "session" ? a.session.id === b.session.id : a.kind === b.kind;

export class CallController {
  private readonly deps: CallDeps;
  private call: Call | null = null;
  private endedBeforeItsPage: Call | null = null;
  private readonly revokedDevices = new Set<string>();

  constructor(deps: CallDeps) {
    this.deps = deps;
  }

  current(): LiveCallState | null {
    return this.call ? { ...this.call.state } : null;
  }

  async start(input: { auth: RequestAuth; device?: string; botId: string; botName: string; threadId: string; client: LiveClient; offer?: string; callId?: string }): Promise<CallStart> {
    const running = this.call;
    const resumes = running !== null && sameCaller(running.auth, input.auth) && running.state.botId === input.botId && running.state.threadId === input.threadId
      && (running.state.paused === true || running.state.callId === input.callId);
    if (running && !resumes) throw new CallBusyError({ ...running.state });
    if (input.device && this.revokedDevices.has(input.device)) throw new CallSignedOutError();
    const chosen = this.deps.service(input.botId);
    if (running && (!("service" in chosen) || chosen.service !== running.service)) this.finish(running, "hung-up");
    if ("next" in chosen) return chosen;
    if ("trouble" in chosen) throw new CallTroubleError(chosen.trouble, undefined, { language: chosen.language });
    const { service, key } = chosen;
    if (service.sound === "direct" && !input.offer) return { next: "offer" };
    const resumed = this.call;
    if (resumed) {
      this.pause(resumed);
      if (!resumed.state.paused) throw new CallBusyError({ ...resumed.state });
      this.leavePause(resumed);
      this.takeSettings(resumed);
    }
    const call = resumed ?? this.newCall(input, service);
    this.call = call;
    this.emit(call);
    const opening = call.opening;
    let line: CallLine;
    try {
      const { history, ...opened } = this.deps.opening(input.botId, input.threadId);
      line = await service.open(
        { key, ...call.choice, ...opened, history: [...history, ...call.said.slice(-RESUME_HISTORY_TURNS)], ...(input.offer ? { offer: input.offer } : {}) },
        (event) => this.countingErrors(call, () => { if (call.opening === opening) this.onService(call, event); }),
        opening.signal,
      );
    } catch (error) {
      const why = error instanceof CallRefused ? error.why : "service", refusedModel = error instanceof ModelRefused ? error.model : undefined;
      if (!(error instanceof CallRefused)) this.recordError(call, "open");
      this.deps.log(`[call] could not start bot=${input.botId} service=${service.id} client=${input.client} why=${why}`);
      if (call.state.status !== "ended") this.finish(call, END_OF[why].reason, END_OF[why].trouble, refusedModel);
      throw new CallTroubleError(END_OF[why].trouble ?? "service", service.id, { refusedModel, ...(error instanceof LanguageRefused ? { language: error.language } : {}) });
    }
    if (this.call !== call || call.opening !== opening) {
      line.close();
      throw new CallTroubleError("service");
    }
    call.line = line;
    this.touch(call);
    if (!resumed) {
      call.state.status = "live";
      call.state.startedAt = this.now();
      call.lastActivity = this.deps.activity(input.botId, input.threadId);
      if (call.lastActivity === "working") this.beginWork(call);
      call.unsubscribe = this.deps.store.onChange((change) => this.onStoreChange(call, change));
      call.idleTimer = setInterval(() => this.countingErrors(call, () => this.checkIdle(call)), IDLE_CHECK_MS);
      call.idleTimer.unref();
    }
    this.hold(call);
    this.deps.log(`[call] ${resumed ? "resumed" : "started"} bot=${input.botId} service=${service.id} client=${input.client}`);
    this.emit(call);
    return {
      call: { ...call.state },
      sound: service.sound === "relay"
        ? { kind: "relay", outputRate: service.outputRate }
        : { kind: "direct", answer: line.answer ?? "" },
    };
  }

  soundOf(callId: string, auth: RequestAuth): ((page: SoundPage) => SoundCall) | null {
    const call = [this.call, this.endedBeforeItsPage].find((one) => one?.state.callId === callId);
    if (!call?.line || !sameCaller(call.auth, auth)) return null;
    if (call.state.status === "ended") return soundOfEnded(call.state);
    return (page) => {
      call.page?.close();
      call.page = page;
      call.pageCame = true;
      call.wentLive = true;
      if (call.holdTimer) this.clear(call, call.holdTimer);
      call.holdTimer = null;
      page.tell({ type: "open" });
      return {
        sound: (pcm) => { if (call.page === page) call.line?.sound(pcm); },
        heard: (turn, ms) => this.countingErrors(call, () => this.onHeard(call, turn, ms)),
        pause: () => this.countingErrors(call, () => { if (call.page === page) this.pause(call); }),
        gone: (left) => {
          if (call.page !== page) return;
          call.page = null;
          if (call.state.status === "ended") return;
          if (left) return this.finish(call, "hung-up");
          this.hold(call);
          if (call.service.sound === "relay") this.pause(call);
        },
      };
    };
  }

  heardIn(threadId: string): string | null {
    const call = this.call;
    return call?.line && call.state.status === "live" && !call.goodbye && call.state.threadId === threadId ? call.state.callId : null;
  }

  end(callId: string): LiveCallState | null {
    const call = this.call;
    if (!call || call.state.callId !== callId) return null;
    this.finish(call, "hung-up");
    return { ...call.state };
  }

  shutdown(): void {
    if (this.call) this.finish(this.call, "shutdown");
  }

  deviceRevoked(deviceId: string): LiveCallState | null {
    this.revokedDevices.add(deviceId);
    if (this.revokedDevices.size > MAX_REVOKED_DEVICES) this.revokedDevices.delete(this.revokedDevices.values().next().value!);
    const call = this.call;
    if (!call || call.phoneId !== deviceId) return null;
    this.finish(call, "signed-out");
    return { ...call.state };
  }

  sessionRevoked(sessionId: string): LiveCallState | null {
    const call = this.call;
    if (!call || call.auth.kind !== "session" || call.auth.session.id !== sessionId) return null;
    this.finish(call, "signed-out");
    return { ...call.state };
  }

  private newCall(input: { auth: RequestAuth; device?: string; botId: string; botName: string; threadId: string; client: LiveClient }, service: CallService): Call {
    const now = this.now();
    const choice = this.deps.voice(input.botId, service);
    return {
      state: { callId: randomUUID(), botId: input.botId, threadId: input.threadId, client: input.client, service: service.id, startedAt: now, status: "connecting" },
      auth: input.auth,
      phoneId: input.device ?? null,
      personKey: this.deps.personKey(input.auth),
      botName: input.botName,
      service,
      line: null,
      opening: new AbortController(),
      say: spokenIn(this.deps.language(input.threadId, choice.language)),
      choice,
      page: null,
      pageCame: false,
      holdTimer: null,
      pausedAt: null,
      pausedMs: 0,
      said: [],
      wentLive: false,
      heard: new Heard(),
      personSpokeOverVoice: false,
      personTurns: new Map(),
      voiceTurns: [],
      audibleUntil: 0,
      cut: null,
      lastDecision: null,
      droppedJobs: new Set(),
      activeJob: undefined,
      lastProgressAt: 0,
      lastActivityAt: now,
      lastActivity: "idle",
      workStartedAt: null,
      workSteps: 0,
      lastStep: null,
      lastStepAt: 0,
      lastStatusAt: 0,
      approval: null,
      question: null,
      waitingCards: [],
      announced: new Set(),
      pendingCall: new Set(),
      followedRequests: new Set(),
      claimNextTerminal: false,
      queuedIds: new Set(),
      typedTexts: new Map(),
      saidSinceTask: [],
      toldByBot: false,
      batches: new Map(),
      drainBatch: null,
      spokenAnswers: new Set(),
      goodbye: false,
      timers: new Set(),
      consentTimer: null,
      idleTimer: null,
      unsubscribe: null,
      stats: { jobs: 0, sentToBot: 0, answers: 0, approvals: 0, notHeard: 0, replies: 0, errors: [] },
    };
  }

  private hold(call: Call): void {
    if (call.holdTimer) this.clear(call, call.holdTimer);
    call.holdTimer = this.later(call, () => {
      if (call.pageCame) this.pause(call);
      if (!call.state.paused) this.finish(call, "connection-lost", "network");
    }, PAGE_RETURN_MS);
  }

  private pause(call: Call): void {
    if (call.state.status !== "live" || call.state.paused || call.goodbye) return;
    this.settleCut(call);
    this.keepVoiceTurns(call);
    call.opening.abort();
    call.opening = new AbortController();
    call.line?.close();
    call.line = null;
    call.activeJob = undefined;
    const page = call.page;
    call.page = null;
    page?.tell({ type: "ended", trouble: "network" });
    page?.close();
    call.state.paused = true;
    call.pausedAt = this.now();
    if (call.holdTimer) this.clear(call, call.holdTimer);
    call.holdTimer = this.later(call, () => this.finish(call, "idle"), PAUSE_LIMIT_MS);
    this.deps.log(`[call] paused bot=${call.state.botId} service=${call.state.service} client=${call.state.client}`);
    this.emit(call);
  }

  private leavePause(call: Call): void {
    if (call.pausedAt === null) return;
    call.pausedMs += this.now() - call.pausedAt;
    call.pausedAt = null;
    delete call.state.paused;
  }

  private takeSettings(call: Call): void {
    call.choice = this.deps.voice(call.state.botId, call.service);
    call.say = spokenIn(this.deps.language(call.state.threadId, call.choice.language));
    delete call.state.changesNextCall;
  }

  private finish(call: Call, reason: LiveEndReason, trouble?: CallTrouble, refusedModel?: RefusedModel): void {
    if (call.state.status === "ended") return;
    if (reason !== "deleted") {
      this.settleCut(call);
      this.keepVoiceTurns(call);
    }
    this.leavePause(call);
    call.state.status = "ended";
    call.state.endReason = reason;
    if (trouble) call.state.trouble = trouble;
    if (refusedModel) call.state.refusedModel = refusedModel;
    for (const timer of call.timers) clearTimeout(timer);
    call.timers.clear();
    if (call.idleTimer) clearInterval(call.idleTimer);
    call.unsubscribe?.();
    call.opening.abort();
    call.line?.close();
    call.page?.tell(endedFrame(call.state));
    call.page?.close();
    this.endedBeforeItsPage = call.page ? null : call;
    if (this.call === call) this.call = null;
    this.emit(call);
    this.writeRecord(call, reason);
    if (!UNTOLD_ENDS.has(reason) && (call.saidSinceTask.length || call.stats.sentToBot)) this.deps.callEnded({ botId: call.state.botId, threadId: call.state.threadId, saidSinceTask: call.saidSinceTask });
    const { errors, ...counts } = call.stats;
    this.deps.log(`[call] ended bot=${call.state.botId} service=${call.state.service} client=${call.state.client} seconds=${this.secondsOf(call)} ${Object.entries(counts).map(([name, count]) => `${name}=${count}`).join(" ")} end=${reason} errors=${errors.join(",") || "none"}`);
  }

  private secondsOf(call: Call): number {
    return call.wentLive ? Math.max(0, Math.round((this.now() - call.state.startedAt - call.pausedMs) / 1000)) : 0;
  }

  private writeRecord(call: Call, reason: LiveEndReason): void {
    if (!call.wentLive) return;
    try {
      this.deps.recordCall({
        threadId: call.state.threadId,
        botName: call.botName,
        record: {
          callId: call.state.callId,
          botId: call.state.botId,
          client: call.state.client,
          startedAt: call.state.startedAt,
          endedAt: this.now(),
          seconds: this.secondsOf(call),
          endReason: reason,
        },
      });
    } catch {
      this.recordError(call, "record");
    }
  }

  private checkIdle(call: Call): void {
    if (!this.deps.signedIn(call.auth)) return this.endSignedOut(call);
    if (call.state.paused) return;
    if (this.deps.activity(call.state.botId, call.state.threadId) === "working") {
      this.touch(call);
      this.maybeStatus(call);
      return;
    }
    if (this.now() - call.lastActivityAt >= this.deps.settings().idleMinutes * 60_000) this.finish(call, "idle");
  }

  private onService(call: Call, event: ServiceEvent): void {
    if (call.state.status === "ended") return;
    switch (event.type) {
      case "open":
        return;
      case "sound": {
        const turn = this.voiceTurn(call, event.turnId);
        const ms = event.pcm.length / 2 / call.service.outputRate * 1000;
        turn.sentMs += ms;
        call.audibleUntil = turn.audibleUntil = Math.max(call.audibleUntil, this.now()) + ms;
        call.page?.sound(event.pcm);
        this.touch(call);
        return;
      }
      case "person-started":
        call.personSpokeOverVoice ||= this.audible(call);
        call.page?.tell({ type: "person", speaking: true });
        this.touch(call);
        this.cutVoice(call);
        return;
      case "person-stopped":
        call.page?.tell({ type: "person", speaking: false });
        return;
      case "person-words": {
        const at = call.personTurns.get(event.turnId);
        if (at === undefined) call.personTurns.set(event.turnId, this.now());
        call.heard.add(event.turnId, event.text, event.overVoice ?? (this.audible(call) || (at === undefined && call.personSpokeOverVoice)));
        if (event.final) {
          call.personSpokeOverVoice = false;
          this.keep(call, { id: event.turnId, who: "person", text: event.text, at: at ?? this.now() });
          if (event.text.trim()) call.saidSinceTask.push(event.text.trim());
        }
        call.page?.tell({ type: "words", id: event.turnId, who: "person", text: event.text, final: event.final });
        this.touch(call);
        if (call.approval && !call.approval.submitted) this.scheduleConsentCheck(call);
        return;
      }
      case "voice-words": {
        if (!event.final) this.voiceTurn(call, event.turnId);
        const turn = call.voiceTurns.find(({ id }) => id === event.turnId);
        if (turn) turn.text = event.text;
        call.page?.tell({ type: "words", id: event.turnId, who: "bot", text: event.text, final: event.final });
        this.touch(call);
        return;
      }
      case "voice-stopped": {
        const turn = call.voiceTurns.find(({ id }) => id === event.turnId);
        if (turn) turn.over = true;
        call.page?.tell({ type: "voice-end", turn: event.turnId });
        return;
      }
      case "cut-off":
        if (call.voiceTurns.at(-1)?.id === event.turnId) this.cutVoice(call, event.heardText);
        return;
      case "job":
        call.stats.jobs += 1;
        this.touch(call);
        if ((event.writtenTask?.length ?? 0) > MAX_TASK_CHARS) return call.line?.refuseTooLong(event.jobId);
        call.line?.took(event.jobId);
        this.later(call, () => this.delegate(call, event.jobId, event.writtenTask), TRAILING_WORDS_MS);
        return;
      case "job-dropped":
        call.droppedJobs.add(event.jobId);
        return;
      case "hang-up-asked":
        this.sayGoodbye(call);
        return;
      case "closed": {
        const { reason, trouble } = END_OF[event.why];
        if (event.detail) this.recordError(call, event.detail);
        if (event.why === "network" && call.pageCame) this.pause(call);
        if (call.state.paused) return;
        if (call.goodbye) this.finish(call, "hung-up");
        else this.finish(call, reason, trouble, event.refusedModel);
      }
    }
  }

  private voiceTurn(call: Call, id: string): VoiceTurn {
    const current = call.voiceTurns.at(-1);
    if (current?.id === id) return current;
    this.settleCut(call);
    if (!this.audible(call)) this.keepVoiceTurns(call);
    const turn = { id, text: "", at: this.now(), sentMs: 0, audibleUntil: 0, over: false, played: false };
    call.voiceTurns.push(turn);
    call.page?.tell({ type: "voice", turn: id });
    return turn;
  }

  private audible(call: Call): boolean {
    return this.now() < call.audibleUntil + PLAYBACK_LAG_MS;
  }

  private cutVoice(call: Call, heardText?: string): void {
    const turns = call.voiceTurns, last = turns.at(-1);
    if (!last || turns.every(({ played }) => played) || (last.over && !this.audible(call))) return;
    call.voiceTurns = [];
    const at = call.audibleUntil = this.now();
    call.page?.tell({ type: "stop", turn: last.id });
    const unknown: VoiceTurn[] = [];
    for (const turn of turns) {
      if (turn.played) this.keepVoice(call, turn, turn.text);
      else if (turn === last && heardText !== undefined) this.keepCut(call, turn, heardText);
      else if (call.page && turn.sentMs) unknown.push(turn);
      else this.keepCut(call, turn, textHeardBy(turn, at));
    }
    if (unknown.length) call.cut = { turns: unknown, at, timer: this.later(call, () => this.settleCut(call), HEARD_ANSWER_MS) };
  }

  private onHeard(call: Call, turnId: string, ms: number): void {
    const cut = call.cut, turn = cut?.turns.find(({ id }) => id === turnId);
    if (!cut || !turn) {
      const ended = call.voiceTurns.find(({ id }) => id === turnId);
      if (ended) ended.played = true;
      return;
    }
    call.line?.heard(turnId, ms);
    cut.turns = cut.turns.filter((other) => other !== turn);
    if (!cut.turns.length) this.settleCut(call);
    this.keepCut(call, turn, textHeard(turn, ms));
  }

  private settleCut(call: Call): void {
    const cut = call.cut;
    if (!cut) return;
    this.clear(call, cut.timer);
    call.cut = null;
    for (const turn of cut.turns) this.keepCut(call, turn, textHeardBy(turn, cut.at));
  }

  private keepCut(call: Call, turn: VoiceTurn, text: string): void {
    call.page?.tell({ type: "words", id: turn.id, who: "bot", text, final: true });
    this.keepVoice(call, turn, text);
  }

  private keepVoiceTurns(call: Call): void {
    for (const turn of call.voiceTurns) this.keepVoice(call, turn, textHeardBy(turn, this.now()));
    call.voiceTurns = [];
  }

  private keepVoice(call: Call, turn: VoiceTurn, text: string): void {
    this.keep(call, { id: turn.id, who: "bot", text, at: turn.at });
  }

  private keep(call: Call, turn: CallTurn): void {
    if (!turn.text) return;
    call.said.push({ who: turn.who, text: turn.text });
    try { this.deps.words.put({ threadId: call.state.threadId, callId: call.state.callId }, turn); }
    catch { this.recordError(call, "words"); }
  }

  private async delegate(call: Call, jobId: string, request: string | undefined): Promise<void> {
    if (call.state.status !== "live" || call.goodbye || call.droppedJobs.delete(jobId)) return;
    const { text: said, withoutEcho } = call.heard.take();
    if (spokenHangUp(withoutEcho) && spokenHangUp(said)) return this.sayGoodbye(call);
    const onlyYesOrNo = !request || spokenConsent(request, "live") !== null;
    if (call.approval && !call.approval.submitted && (said || onlyYesOrNo)) return this.decide(call, withoutEcho, jobId, said);
    const question = call.question;
    if (question && !question.submitted && said) {
      question.submitted = true;
      call.activeJob = jobId;
      call.stats.answers += 1;
      const result = await this.respond(call, { auth: call.auth, threadId: call.state.threadId, requestId: question.requestId, behavior: "answer", message: request ?? (withoutEcho || said), callId: call.state.callId });
      if (!result || call.goodbye) return;
      if (result.ok) call.line?.note(LIVE_COPY.answerPassed);
      else if (call.question === question) {
        question.submitted = false;
        this.say(call, "line", call.say.saveFailed(result.error.trim().slice(0, 200)), jobId);
      }
      return;
    }
    const decision = call.lastDecision;
    if (!said && onlyYesOrNo && decision && this.now() - decision.at <= DECISION_ECHO_MS) {
      call.line?.note(decision.copy);
      return;
    }
    if (!said && !request) {
      call.stats.notHeard += 1;
      this.say(call, "line", call.say.notHeard(), jobId);
      return;
    }
    call.activeJob = jobId;
    call.line?.note(LIVE_COPY.working);
    await this.handOver(call, request, said, jobId);
  }

  private async handOver(call: Call, request: string | undefined, said: string, jobId: string): Promise<void> {
    const { botId, threadId, callId } = call.state;
    const heardBefore = call.saidSinceTask.length;
    call.stats.sentToBot += 1;
    try {
      const text = request ?? (isStopCommand(said) ? said : await this.deps.writeTask(botId, withLastWords(call.said, said)) ?? said);
      const result = await this.deps.send({ auth: call.auth, botId, threadId, text, callId });
      call.saidSinceTask.splice(0, heardBefore);
      if (result.kind === "queued") call.queuedIds.add(result.queueId);
      else this.follow(call, result.messageId);
      if (result.kind === "steered") call.claimNextTerminal = true;
    } catch (error) {
      if (error instanceof CallSignedOutError) return this.endSignedOut(call);
      this.recordError(call, "send-failed");
      if (!call.goodbye) this.say(call, "line", call.say.sendFailed(error instanceof Error ? error.message.trim().slice(0, 200) : ""), jobId);
    }
  }

  private async decide(call: Call, said: string, jobId: string | undefined, heard: string = said): Promise<void> {
    if (call.state.status !== "live" || call.goodbye) return;
    const open = call.approval;
    if (!open || open.submitted) return;
    const decision = spokenConsent(said, "live");
    if (!decision) {
      if (heard.trim()) this.say(call, "line", call.say.notClear(), jobId);
      return;
    }
    call.heard.consumeAll();
    open.submitted = true;
    call.stats.approvals += 1;
    const copy = decision === "allow" ? call.say.granted() : call.say.denied();
    call.lastDecision = { at: this.now(), copy: copy.full };
    this.say(call, "line", copy, jobId);
    const result = await this.respond(call, {
      auth: call.auth,
      threadId: call.state.threadId,
      requestId: open.requestId,
      behavior: decision,
      ...(decision === "deny" ? { message: LIVE_COPY.deniedMessage } : {}),
    });
    if (!result || call.goodbye) return;
    if (!result.ok && call.approval === open) {
      open.submitted = false;
      this.say(call, "line", call.say.saveFailed(result.error.trim().slice(0, 200)), jobId);
    }
  }

  private scheduleConsentCheck(call: Call): void {
    if (call.consentTimer) this.clear(call, call.consentTimer);
    call.consentTimer = this.later(call, () => {
      call.consentTimer = null;
      if (!call.approval || call.approval.submitted) return;
      const pending = call.heard.pendingWithoutEcho();
      return spokenConsent(pending, "live") ? this.decide(call, pending, call.activeJob) : undefined;
    }, CONSENT_SETTLE_MS);
  }

  private onStoreChange(call: Call, change: StoreChange): void {
    if (change.type === "thread.deleted" && change.threadId === call.state.threadId) this.afterStoreWrite(call, () => this.finish(call, "deleted"));
    else if ((change.type === "bot.deleted" || change.type === "bot.left") && change.botId === call.state.botId) this.afterStoreWrite(call, () => this.finish(call, "deleted"));
    else if ((change.type === "message" || change.type === "message.patch") && change.threadId === call.state.threadId) {
      const { type, message } = change;
      this.afterStoreWrite(call, () => this.onMessage(call, type, message));
    } else if (change.type === "bot" && change.botId === call.state.botId) this.afterStoreWrite(call, () => this.onBotChange(call));
  }

  private onBotChange(call: Call): void {
    if (call.state.status === "ended") return;
    this.followVoice(call);
    const activity = this.deps.activity(call.state.botId, call.state.threadId);
    const was = call.lastActivity;
    call.lastActivity = activity;
    if (activity === "working") this.touch(call);
    if (activity === "working" && (was === "idle" || call.workStartedAt === null)) this.beginWork(call);
    if (activity === "idle") call.workStartedAt = null;
    if (was === "idle" || activity !== "idle" || call.goodbye) return;
    this.forgetUnqueued(call);
    if (call.approval || call.question || call.queuedIds.size) return;
    const told = call.toldByBot;
    call.toldByBot = false;
    if (!call.pendingCall.size && !call.claimNextTerminal) return;
    call.pendingCall.clear();
    call.claimNextTerminal = false;
    if (told) return;
    this.say(call, "line", call.say.noAnswer());
  }

  private followVoice(call: Call): void {
    const now = this.deps.voice(call.state.botId, call.service), was = call.choice;
    if (!call.line || (now.voice === was.voice && now.speed === was.speed && now.language === was.language)) return;
    call.choice = now;
    const from = call.line.change({
      ...(now.voice === was.voice ? {} : { voice: now.voice }),
      ...(now.speed === was.speed ? {} : { speed: now.speed }),
      ...(now.language === was.language ? {} : { language: now.language }),
    });
    if (from === "now" || call.state.changesNextCall) return;
    call.state.changesNextCall = true;
    this.emit(call);
  }

  private forgetUnqueued(call: Call): void {
    for (const queueId of call.queuedIds) {
      if (!this.deps.queued(call.state.botId, call.state.threadId, queueId)) call.queuedIds.delete(queueId);
    }
  }

  private onMessage(call: Call, type: "message" | "message.patch", message: Message): void {
    if (call.state.status === "ended") return;
    this.touch(call);
    if (type === "message") this.trackDrain(call, message);
    if (message.role === "user") {
      if (type !== "message" || message.kind !== "text") return;
      if (message.via === "call") {
        if (message.queueId) call.queuedIds.delete(message.queueId);
        this.follow(call, message.id);
      } else if (message.peerAsk?.botId === call.state.botId) {
        call.followedRequests.add(message.id);
      } else if (!call.goodbye && this.typedByCaller(call, message)) {
        call.typedTexts.set(message.id, message.text ?? "");
        if (!this.deps.settings().readTypedReplies) return;
        call.said.push({ who: "person", text: typedForVoice(message.text ?? "") });
        call.line?.typedInChat(typedForVoice(message.text ?? ""));
      }
      return;
    }
    if (call.goodbye) return;
    if (message.kind === "options") return this.onCard(call, message);
    if (message.kind === "connector" || message.kind === "secret" || message.kind === "signin") return this.onSetupCard(call, message);
    if (message.kind === "activity") {
      if (type !== "message" || !message.tool) return;
      if (call.workStartedAt !== null) {
        call.workSteps += 1;
        call.lastStep = liveStepLabel(message.tool);
        call.lastStepAt = this.now();
      }
      if (!this.mayNarrate(call)) return;
      if (message.tool.spoken && this.now() - call.lastProgressAt > PROGRESS_INTERVAL_MS) {
        call.lastProgressAt = this.now();
        call.line?.note(LIVE_COPY.progress(message.tool.spoken));
      }
      return;
    }
    if (message.kind !== "text") return;
    if (type === "message" && message.via === "call") {
      call.toldByBot = this.sayAnswer(call, message, { jobId: call.activeJob }) || call.toldByBot;
      return;
    }
    if (call.spokenAnswers.has(message.id) && !(call.toldByBot && message.turnTerminal)) return;
    if (message.turnTerminal) this.onAnswer(call, message);
    else if (type === "message" && fromBackgroundWork(message)) this.sayAnswer(call, message);
  }

  private typedByCaller(call: Call, message: Message): boolean {
    if (message.peerAsk || message.aside || message.relayed || !message.sendId) return false;
    return message.sender?.id === call.personKey;
  }

  private follow(call: Call, requestId: string): void {
    call.pendingCall.add(requestId);
    call.followedRequests.add(requestId);
  }

  private trackDrain(call: Call, message: Message): void {
    if (message.role !== "user" || message.kind !== "text" || !message.queueId) {
      call.drainBatch = null;
      return;
    }
    call.drainBatch ??= [];
    call.drainBatch.push(message.id);
    call.batches.set(message.id, call.drainBatch);
    if (call.batches.size > 200) call.batches.delete(call.batches.keys().next().value!);
  }

  private onAnswer(call: Call, message: Message): void {
    const request = message.requestMessageId;
    const batch = request === undefined ? [] : call.batches.get(request) ?? [request];
    const awaited = batch.some((id) => call.pendingCall.has(id)) || call.claimNextTerminal || (request === undefined && call.pendingCall.size > 0);
    const forCall = awaited || batch.some((id) => call.followedRequests.has(id));
    const typed = !forCall && request !== undefined ? call.typedTexts.get(request) : undefined;
    const settle = () => {
      for (const id of batch) {
        call.pendingCall.delete(id);
        call.typedTexts.delete(id);
        call.batches.delete(id);
      }
    };
    if (!forCall && typed === undefined) return;
    if (call.toldByBot) {
      call.toldByBot = false;
      call.spokenAnswers.add(message.id);
      settle();
      if (awaited) this.stopAwaiting(call, request);
      return;
    }
    if (!forCall && !this.deps.settings().readTypedReplies) {
      settle();
      call.spokenAnswers.add(message.id);
      return;
    }
    if (!this.sayAnswer(call, message, { ...(typed === undefined ? {} : { lead: LIVE_COPY.typedAnswerLead(typed) }), ...(awaited ? { jobId: call.activeJob } : {}) })) return;
    settle();
    if (awaited) this.stopAwaiting(call, request);
  }

  private stopAwaiting(call: Call, request: string | undefined): void {
    if (request === undefined || call.claimNextTerminal) call.pendingCall.clear();
    call.claimNextTerminal = false;
  }

  private sayAnswer(call: Call, message: Message, { lead, jobId }: { lead?: string; jobId?: string } = {}): boolean {
    const utterances = this.deps.speakable(message.text ?? "");
    if (!utterances.length) return false;
    call.spokenAnswers.add(message.id);
    call.stats.replies += 1;
    const full = commentaryChunks([...(lead ? [lead] : []), ...utterances]).join(" ");
    if (call.service.saysResults === "own-words" || message.via === "call") {
      this.say(call, "result", { full, gist: full }, jobId);
      return true;
    }
    this.countingErrors(call, async () => {
      const gist = await this.deps.gist(call.state.botId, utterances.join(" "));
      if (!call.goodbye) this.say(call, "result", { full, gist }, jobId);
    });
    return true;
  }

  private onCard(call: Call, message: Message): void {
    const card = message.card;
    if (!card?.requestId) return;
    const kind = liveCardKind(card);
    if (!kind) return this.onCardSettled(call, card.requestId);
    if (call.announced.has(card.requestId)) return;
    if ((kind === "approval" || kind === "question") && (call.approval || call.question)) {
      if (!call.waitingCards.some((waiting) => waiting.card?.requestId === card.requestId)) call.waitingCards.push(message);
      return;
    }
    call.announced.add(card.requestId);
    if (kind === "review") return this.say(call, "line", call.say.review(card));
    call[kind] = { requestId: card.requestId, submitted: false };
    call.heard.consumeAll();
    this.say(call, kind, call.say[kind](card));
  }

  /** A credential must never be spoken into the call. */
  private onSetupCard(call: Call, message: Message): void {
    const { connector, secret, signIn } = message;
    const waiting = message.kind === "connector"
      ? Boolean(connector && connector.status !== "connected" && !connector.dismissed && !connector.resumed)
      : message.kind === "signin"
        ? Boolean(signIn && signInWaits(signIn))
        : Boolean(secret && !secret.provided && !secret.dismissed && !secret.superseded && !secret.resumed);
    const key = `${message.kind}:${message.id}`;
    if (!waiting || call.announced.has(key)) return;
    call.announced.add(key);
    this.say(call, "line", connector ? call.say.connector(connector.label) : signIn ? call.say.signIn(signIn.site) : call.say.secret(secret?.label ?? ""));
  }

  private onCardSettled(call: Call, requestId: string): void {
    call.waitingCards = call.waitingCards.filter((waiting) => waiting.card?.requestId !== requestId);
    const open = call.approval?.requestId === requestId ? call.approval : call.question?.requestId === requestId ? call.question : null;
    if (!open) return;
    if (call.approval === open) call.approval = null;
    else call.question = null;
    if (!open.submitted) call.line?.note(LIVE_COPY.answeredInChat);
    const next = call.waitingCards.shift();
    if (next) this.onCard(call, next);
  }

  private beginWork(call: Call): void {
    const now = this.now();
    call.workStartedAt = now;
    call.workSteps = 0;
    call.lastStep = null;
    call.lastStepAt = now;
    call.lastStatusAt = now;
  }

  private maybeStatus(call: Call): void {
    if (call.workStartedAt === null) return this.beginWork(call);
    const now = this.now();
    if (now - call.lastStatusAt < STATUS_INTERVAL_MS) return;
    call.lastStatusAt = now;
    if (this.mayNarrate(call)) call.line?.note(LIVE_COPY.status(now - call.workStartedAt, call.workSteps, call.lastStep, now - call.lastStepAt));
  }

  private mayNarrate(call: Call): boolean {
    return this.deps.settings().readTypedReplies || call.pendingCall.size > 0 || call.claimNextTerminal;
  }

  private say(call: Call, kind: SayUpdate["kind"], { full, gist }: Spoken, jobId?: string): void {
    call.line?.say({ kind, full, gist, when: "at-a-pause", ...(jobId ? { jobId } : {}) });
  }

  private sayGoodbye(call: Call): void {
    if (call.goodbye) return;
    call.goodbye = true;
    this.say(call, "line", call.say.goodbye());
    this.later(call, () => this.finish(call, "hung-up"), GOODBYE_MS);
  }

  private emit(call: Call): void {
    try {
      this.deps.broadcast({ kind: "live.call", botId: call.state.botId, threadId: call.state.threadId, call: { ...call.state } });
    } catch {
      this.recordError(call, "broadcast");
    }
  }

  private touch(call: Call): void {
    call.lastActivityAt = this.now();
  }

  private later(call: Call, fn: () => unknown, ms: number): Timer {
    const timer = setTimeout(() => {
      call.timers.delete(timer);
      this.countingErrors(call, fn);
    }, ms);
    timer.unref();
    call.timers.add(timer);
    return timer;
  }

  private afterStoreWrite(call: Call, fn: () => unknown): void {
    queueMicrotask(() => this.countingErrors(call, fn));
  }

  private countingErrors(call: Call, fn: () => unknown): void {
    if (call.state.status === "ended") return;
    try {
      const result = fn();
      if (result instanceof Promise) result.catch(() => this.recordError(call, "internal"));
    } catch {
      this.recordError(call, "internal");
    }
  }

  private async respond(call: Call, input: Parameters<CallDeps["respond"]>[0]): Promise<CallRespondResult | null> {
    try {
      return await this.deps.respond(input);
    } catch (error) {
      if (error instanceof CallSignedOutError) {
        this.endSignedOut(call);
        return null;
      }
      this.recordError(call, "respond-failed");
      return { ok: false, error: "" };
    }
  }

  private endSignedOut(call: Call): void {
    if (call.state.status === "ended") return;
    this.recordError(call, "signed-out");
    this.finish(call, "signed-out");
  }

  private recordError(call: Call, code: string): void {
    if (call.stats.errors.length < MAX_ERRORS) call.stats.errors.push(code);
  }

  private clear(call: Call, timer: Timer): void {
    clearTimeout(timer);
    call.timers.delete(timer);
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }
}

function fromBackgroundWork({ automation }: Message): boolean {
  return automation?.trigger === "post" || automation?.trigger === "thread" || automation?.trigger === "teammate";
}
