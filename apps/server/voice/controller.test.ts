import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { LIVE_COPY } from "../../../packages/shared/live-approval.ts";
import type { CallFrame } from "../../../packages/shared/voice-call.ts";
import type { LiveCallState } from "../../../packages/shared/wire.ts";
import type { RequestAuth } from "../request-auth.ts";
import type { Message, StoreChange } from "../store.ts";
import { CallBusyError, CallSignedOutError, CallTroubleError } from "./call-errors.ts";
import { CallRefused, LanguageRefused, ModelRefused, type CallLine, type CallService, type OpenCall, type SayUpdate, type ServiceEvent } from "./contract.ts";
import type { CallActivity, CallDeps, VoiceChoice } from "./call-deps.ts";
import {
  CallController, CONSENT_SETTLE_MS, GOODBYE_MS, PAGE_RETURN_MS, PAUSE_LIMIT_MS, IDLE_CHECK_MS, PROGRESS_INTERVAL_MS,
} from "./controller.ts";
import { TRAILING_WORDS_MS } from "./jobs-on-the-way.ts";
import type { TypedInChat } from "./typed-in-chat.ts";

const owner: RequestAuth = { kind: "loopback", scopes: ["admin", "client"] };
const session = (id: string): RequestAuth => ({
  kind: "session", via: "cookie", scopes: ["admin"],
  session: { id, tokenHash: "x".repeat(64), label: "Safari", scopes: ["admin"], createdAt: 0, lastSeenAt: 0, expiresAt: 0 },
});
const BOT = { botId: "bot1", botName: "Ada", threadId: "t1" };
const KEY = "a-key-nobody-may-see";

class ScriptedLine implements CallLine {
  readonly given: OpenCall;
  readonly tell: (event: ServiceEvent) => void;
  readonly answer = "answer-sdp";
  readonly said: SayUpdate[] = [];
  readonly notes: string[] = [];
  readonly takesPictures = [];
  readonly typedIn: string[] = [];
  readonly taken: string[] = [];
  readonly tooLong: string[] = [];
  readonly changes: object[] = [];
  readonly heardMs: Array<[string, number]> = [];
  microphone = 0;
  closed = false;
  constructor(given: OpenCall, tell: (event: ServiceEvent) => void) { this.given = given; this.tell = tell; }
  sound(pcm: Uint8Array) { this.microphone += pcm.length; }
  took(jobId: string) { this.taken.push(jobId); }
  refuseTooLong(jobId: string) { this.tooLong.push(jobId); }
  say(update: SayUpdate) { this.said.push(update); }
  typedInChat({ text }: TypedInChat) { this.typedIn.push(text); }
  note(text: string) { this.notes.push(text); }
  heard(turnId: string, ms: number) { this.heardMs.push([turnId, ms]); }
  change(patch: { language?: string }) { this.changes.push(patch); return patch.language ? "next-call" as const : "now" as const; }
  close() { this.closed = true; }
}

function setup(overrides: Partial<CallDeps> = {}, kind: Partial<CallService> = {}) {
  const listeners = new Set<(change: StoreChange) => void>();
  const lines: ScriptedLine[] = [];
  const states: Array<LiveCallState | null> = [];
  const logs: string[] = [];
  const queue = new Set<string>();
  const settings = { readTypedReplies: true, idleMinutes: 5 };
  const kept: Array<{ who: string; text: string }> = [];
  const choice: VoiceChoice = { voice: "sol", speed: 1, language: "en", picks: {}, pause: "normal", words: [] };
  let activity: CallActivity = "idle";
  let messages = 0;
  const service: CallService = {
    id: "deepgram", sound: "relay", saysResults: "own-words", outputRate: 24_000,
    models: {}, acts: () => ({ pause: true, words: true }), languages: () => ["en"], speeds: () => ({ kind: "range", min: 0.5, max: 1.5, step: 0.05 }),
    voices: async () => [], checkKey: async () => ({ ok: true }),
    open: async (given, tell) => { const line = new ScriptedLine(given, tell); lines.push(line); return line; },
    ...kind,
  };
  const send = vi.fn<CallDeps["send"]>(async () => ({ kind: "started", messageId: `m${++messages}` }));
  const respond = vi.fn<CallDeps["respond"]>(async () => ({ ok: true }));
  const recordCall = vi.fn<CallDeps["recordCall"]>();
  const callEnded = vi.fn<CallDeps["callEnded"]>();
  const deps: CallDeps = {
    store: { onChange: (listener) => { listeners.add(listener); return () => listeners.delete(listener); } },
    send, respond,
    queued: (_bot, _thread, id) => queue.has(id),
    signedIn: () => true,
    personKey: (auth) => (auth.kind === "session" ? `p_${auth.session.id}` : undefined),
    activity: () => activity,
    broadcast: ({ call }) => { states.push(call); },
    service: () => ({ service, key: KEY }),
    settings: () => settings,
    voice: () => ({ ...choice }),
    opening: () => ({ instructions: "Be Ada.", history: [{ who: "person", text: "hello" }], likely: ["vi"] }),
    language: () => "en",
    speakable: (text) => text.split(/(?<=[.!?])\s+/).filter(Boolean),
    gist: async (_bot, answer) => `In short: ${answer.split(". ")[0]}.`,
    writeTask: async () => null,
    callEnded,
    words: { put: (_call, turn) => { kept.push({ who: turn.who, text: turn.text }); } },
    recordCall,
    log: (line) => { logs.push(line); },
    ...overrides,
  };
  const controller = new CallController(deps);
  const emit = (change: StoreChange) => { for (const listener of listeners) listener(change); };
  const settle = () => vi.advanceTimersByTimeAsync(0);
  let turns = 0;
  const line = () => lines.at(-1)!;
  return {
    controller, send, respond, recordCall, callEnded, lines, states, logs, queue, settings, choice, kept, emit, settle, line,
    message: (m: Partial<Message> & { id: string }) => emit({ type: "message", threadId: "t1", message: { role: "bot", kind: "text", ...m } as Message }),
    patch: (m: Partial<Message> & { id: string }) => emit({ type: "message.patch", threadId: "t1", message: { role: "bot", kind: "text", ...m } as Message }),
    setActivity: async (next: CallActivity) => { activity = next; emit({ type: "bot", botId: "bot1" }); await settle(); },
    start: (input: Partial<Parameters<CallController["start"]>[0]> = {}) => controller.start({ auth: owner, ...BOT, client: "desktop", ...input }),
    join: (auth = owner, callId = controller.current()!.callId) => {
      const frames: CallFrame[] = [];
      let sound = 0, closed = false;
      const page = { tell: (frame: CallFrame) => { frames.push(frame); }, sound: (pcm: Uint8Array) => { sound += pcm.length; }, close: () => { closed = true; } };
      const joined = controller.soundOf(callId, auth)?.(page);
      return { frames, call: joined!, joined: Boolean(joined), sound: () => sound, closed: () => closed };
    },
    hear: (text: string) => line().tell({ type: "person-words", turnId: `person-${++turns}`, text, final: true }),
    speak: (turnId: string, text: string, seconds: number) => {
      line().tell({ type: "voice-words", turnId, text, final: false });
      line().tell({ type: "sound", turnId, pcm: new Uint8Array(seconds * 24_000 * 2) });
    },
    ask: async (jobId: string, request?: string) => {
      line().tell({ type: "job", jobId, ...(request ? { writtenTask: request } : {}) });
      await vi.advanceTimersByTimeAsync(TRAILING_WORDS_MS + 1);
    },
    type: (text: string, more: Partial<Message> = {}) => emit({ type: "message", threadId: "t1", message: { id: `typed-${++turns}`, role: "user", kind: "text", text, sendId: `s${turns}`, ...more } as Message }),
    sent: () => send.mock.calls.map(([{ text }]) => text),
    said: (kind?: SayUpdate["kind"]) => line().said.filter((update) => !kind || update.kind === kind).map((update) => update.full),
  };
}

async function onCall(overrides: Partial<CallDeps> = {}, kind: Partial<CallService> = {}) {
  const t = setup(overrides, kind);
  await t.start();
  return { ...t, page: t.join() };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("a call's start and end", () => {
  it("opens the service with its key, the bot's voice and the chat so far, and keeps the key to itself", async () => {
    const t = setup();
    const answer = await t.start({ client: "ios" });
    expect(t.line().given).toEqual({ key: KEY, voice: "sol", speed: 1, language: "en", picks: {}, pause: "normal", words: [], likely: ["vi"], instructions: "Be Ada.", history: [{ who: "person", text: "hello" }] });
    expect(answer).toMatchObject({ call: { botId: "bot1", threadId: "t1", client: "ios", service: "deepgram", status: "live" }, sound: { kind: "relay", outputRate: 24_000 } });
    expect(t.states.map((state) => state?.status)).toEqual(["connecting", "live"]);
    t.controller.shutdown();
    expect(JSON.stringify([answer, t.states, t.logs])).not.toContain(KEY);
  });

  it("asks the page for its offer first where the page sends sound to the service itself", async () => {
    const t = setup({}, { sound: "direct" });
    expect(await t.start()).toEqual({ next: "offer" });
    expect(t.controller.current()).toBeNull();
    expect(await t.start({ offer: "offer-sdp" })).toMatchObject({ sound: { kind: "direct", answer: "answer-sdp" } });
    expect(t.line().given.offer).toBe("offer-sdp");
  });

  it("holds a call whose sound goes straight to the service a minute after its page is gone, and not while it is here", async () => {
    const t = setup({}, { sound: "direct" });
    await t.start({ offer: "offer-sdp" });
    const callId = t.controller.current()!.callId;
    const page = t.join();
    await vi.advanceTimersByTimeAsync(PAGE_RETURN_MS + 1_000);
    page.call.gone(false);
    await vi.advanceTimersByTimeAsync(PAGE_RETURN_MS - 1_000);
    expect(t.controller.current()?.paused).toBeUndefined();
    expect(t.line().closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.controller.current()).toMatchObject({ callId, status: "live", paused: true });
    expect(t.line().closed).toBe(true);
    await expect(t.start({ offer: "offer-sdp" })).resolves.toMatchObject({ call: { callId, status: "live" } });
  });

  it("ends a call whose sound goes straight to the service when its page never came, and leaves no record of it", async () => {
    const t = setup({}, { sound: "direct" });
    await t.start({ offer: "offer-sdp" });
    await vi.advanceTimersByTimeAsync(PAGE_RETURN_MS);
    expect(t.line().closed).toBe(true);
    expect(t.controller.current()).toBeNull();
    expect(t.recordCall).not.toHaveBeenCalled();
  });

  it("sends the page to the voice on the computer when calls use that", async () => {
    const t = setup({ service: () => ({ next: "turns" }) });
    expect(await t.start()).toEqual({ next: "turns" });
    expect(t.states).toEqual([]);
  });

  it("refuses a second call while one is opening, and says which one runs", async () => {
    const t = setup();
    const first = t.start();
    await expect(t.start({ client: "ios" })).rejects.toMatchObject({ call: { client: "desktop" } });
    await expect(t.start()).rejects.toBeInstanceOf(CallBusyError);
    await first;
    expect(t.lines).toHaveLength(1);
  });

  it("says when nothing is set up", async () => {
    const t = setup({ service: () => ({ trouble: "nothing-set-up" }) });
    await expect(t.start()).rejects.toMatchObject({ trouble: "nothing-set-up" });
    expect(t.controller.current()).toBeNull();
  });

  it.each([["refused", "key"], ["allowance", "allowance"], ["network", "network"], ["service", "service"]] as const)("tells the page %s at the start as the trouble %s, and is free again", async (why, trouble) => {
    const t = setup({}, { open: async () => { throw new CallRefused(why, "a detail for the log"); } });
    const failed = await t.start().catch((error: unknown) => error);
    expect(failed).toBeInstanceOf(CallTroubleError);
    expect(failed).toMatchObject({ trouble, service: "deepgram" });
    expect(t.states.at(-1)).toMatchObject({ status: "ended", trouble });
    expect(t.controller.current()).toBeNull();
    expect(t.recordCall).not.toHaveBeenCalled();
  });

  it("names the chosen language when that is why the service took no call", async () => {
    const t = setup({}, { open: async () => { throw new LanguageRefused("ca"); } });
    await expect(t.start()).rejects.toMatchObject({ trouble: "service", service: "deepgram", language: "ca" });
  });

  it("names the picked model when the service refuses it, at the start and just after", async () => {
    const refusedModel = { service: "deepgram", use: "answering", id: "gpt-5.5", name: "GPT-5.5" } as const;
    const atStart = setup({}, { open: async () => { throw new ModelRefused("deepgram", "answering", { id: "gpt-5.5", name: "GPT-5.5" }); } });
    await expect(atStart.start()).rejects.toMatchObject({ trouble: "service", service: "deepgram", refusedModel });
    expect(atStart.states.at(-1)).toMatchObject({ status: "ended", trouble: "service", refusedModel });
    const after = await onCall();
    after.line().tell({ type: "closed", why: "service", refusedModel });
    expect(after.page.frames.at(-1)).toEqual({ type: "ended", trouble: "service", refusedModel });
    expect(after.states.at(-1)).toMatchObject({ status: "ended", trouble: "service", refusedModel });
  });

  it("tells a page that joins after the service ended the call why it ended, and no one else", async () => {
    const refusedModel = { service: "elevenlabs", use: "voice", id: "eleven_v3_conversational", name: "Eleven v3 Conversational" } as const;
    const t = setup();
    await t.start();
    const { callId } = t.controller.current()!;
    t.line().tell({ type: "closed", why: "service", refusedModel });
    expect(t.join(session("someone-else"), callId).joined).toBe(false);
    const late = t.join(owner, callId);
    expect(late.frames).toEqual([{ type: "ended", trouble: "service", refusedModel }]);
    expect(late.closed()).toBe(true);
  });

  it.each([["refused", "key", "error"], ["allowance", "allowance", "error"], ["service", "service", "error"], ["expired", undefined, "expired"], ["done", undefined, "hung-up"]] as const)(
    "tells the page when the service ends a running call: %s", async (why, trouble, endReason) => {
      const t = await onCall();
      t.line().tell({ type: "closed", why });
      expect(t.page.frames.at(-1)).toEqual({ type: "ended", ...(trouble ? { trouble } : {}) });
      expect(t.page.closed()).toBe(true);
      expect(t.states.at(-1)).toMatchObject({ status: "ended", endReason, ...(trouble ? { trouble } : {}) });
    });

  it("hangs up once: the line, the page and the state all end, and no other call id does it", async () => {
    const t = await onCall();
    expect(t.controller.end("another")).toBeNull();
    const { callId } = t.controller.current()!;
    expect(t.controller.end(callId)).toMatchObject({ status: "ended", endReason: "hung-up" });
    expect(t.line().closed).toBe(true);
    expect(t.page.closed()).toBe(true);
    expect(t.controller.end(callId)).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("lets go of a service that opens only after the person hung up", async () => {
    const opened: { line?: ScriptedLine; resolve?: (line: CallLine) => void } = {};
    const t = setup({}, { open: (given, tell) => new Promise((resolve) => { opened.line = new ScriptedLine(given, tell); opened.resolve = resolve; }) });
    const starting = t.start();
    t.controller.end(t.controller.current()!.callId);
    opened.resolve!(opened.line!);
    await expect(starting).rejects.toBeInstanceOf(CallTroubleError);
    expect(opened.line!.closed).toBe(true);
    expect(t.controller.current()).toBeNull();
  });

  it("holds a call whose page dropped: the service's line closes at once, and the same call goes on when the page asks again", async () => {
    const t = await onCall();
    const callId = t.controller.current()!.callId;
    t.page.call.gone(false);
    expect(t.lines[0]!.closed).toBe(true);
    expect(t.controller.current()).toMatchObject({ callId, status: "live", paused: true });
    await vi.advanceTimersByTimeAsync(PAGE_RETURN_MS * 5);
    expect(await t.start({ callId })).toMatchObject({ call: { callId, status: "live" } });
    expect(t.join().joined).toBe(true);
    t.controller.end(callId);
    expect(t.recordCall).toHaveBeenCalledTimes(1);
  });

  it("holds a running call whose line to the service dropped, tells the page, and writes one record for the call that went on", async () => {
    const t = await onCall();
    const callId = t.controller.current()!.callId;
    t.line().tell({ type: "closed", why: "network" });
    expect(t.page.frames.at(-1)).toEqual({ type: "ended", trouble: "network" });
    expect(t.page.closed()).toBe(true);
    expect(t.controller.current()).toMatchObject({ callId, status: "live", paused: true });
    expect(t.recordCall).not.toHaveBeenCalled();
    expect(await t.start({ callId })).toMatchObject({ call: { callId, status: "live" } });
    expect(t.lines).toHaveLength(2);
    t.controller.end(callId);
    expect(t.recordCall).toHaveBeenCalledTimes(1);
  });

  it("lets the page that names its call go on with it while its old connection still looks open, and nobody else", async () => {
    const t = await onCall();
    const callId = t.controller.current()!.callId;
    await expect(t.start()).rejects.toBeInstanceOf(CallBusyError);
    await expect(t.start({ callId, auth: session("other") })).rejects.toBeInstanceOf(CallBusyError);
    expect(t.lines[0]!.closed).toBe(false);
    expect(await t.start({ callId })).toMatchObject({ call: { callId, status: "live" } });
    expect(t.lines[0]!.closed).toBe(true);
    expect(t.page.closed()).toBe(true);
    expect(t.lines).toHaveLength(2);
  });

  it("ends at once when the page was closed", async () => {
    const t = await onCall();
    t.page.call.gone(true);
    expect(t.states.at(-1)).toMatchObject({ status: "ended", endReason: "hung-up" });
  });

  it("closes the service's line when the page pauses the call, and keeps the call for half an hour", async () => {
    const t = await onCall();
    const first = t.line();
    t.page.call.pause();
    expect(first.closed).toBe(true);
    expect(t.page.closed()).toBe(true);
    expect(t.controller.current()).toMatchObject({ status: "live", paused: true });
    first.tell({ type: "closed", why: "done" });
    await vi.advanceTimersByTimeAsync(PAUSE_LIMIT_MS - 1_000);
    expect(t.controller.current()).toMatchObject({ status: "live", paused: true });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.states.at(-1)).toMatchObject({ status: "ended", endReason: "idle" });
  });

  it("resumes a paused call for whoever started it, on a new line that knows what was said, and counts no paused time", async () => {
    const t = await onCall();
    const callId = t.controller.current()!.callId;
    t.hear("Is the build green?");
    await vi.advanceTimersByTimeAsync(10_000);
    t.page.call.pause();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await expect(t.start({ auth: session("other") })).rejects.toBeInstanceOf(CallBusyError);
    expect(await t.start()).toMatchObject({ call: { callId, status: "live" }, sound: { kind: "relay" } });
    expect(t.controller.current()?.paused).toBeUndefined();
    expect(t.lines).toHaveLength(2);
    expect(t.line().given.history).toEqual([{ who: "person", text: "hello" }, { who: "person", text: "Is the build green?" }]);
    expect(t.join().joined).toBe(true);
    await vi.advanceTimersByTimeAsync(20_000);
    t.controller.end(callId);
    expect(t.recordCall.mock.calls[0]![0].record.seconds).toBe(30);
  });

  it("goes on with a held call on the settings as they are then", async () => {
    const t = await onCall({ language: (_thread, choice) => choice });
    t.choice.language = "vi";
    await t.setActivity("working");
    expect(t.controller.current()?.changesNextCall).toBe(true);
    t.page.call.pause();
    const changed = { voice: "luna", speed: 1.2, picks: { answering: "gpt-5.5" }, pause: "patient", words: ["Nguyễn"] } as const;
    Object.assign(t.choice, changed);
    await t.start();
    expect(t.line().given).toMatchObject({ ...changed, language: "vi" });
    expect(t.controller.current()?.changesNextCall).toBeUndefined();
  });

  it("ends a held call whose picked model is refused when it goes on, and names the model", async () => {
    const refusedModel = { service: "deepgram", use: "answering", id: "gpt-5.5", name: "GPT-5.5" } as const;
    const lines: ScriptedLine[] = [];
    const t = await onCall({}, { open: async (given, tell) => {
      if (lines.length) throw new ModelRefused("deepgram", "answering", { id: "gpt-5.5", name: "GPT-5.5" });
      lines.push(new ScriptedLine(given, tell));
      return lines[0]!;
    } });
    t.page.call.pause();
    await expect(t.start()).rejects.toMatchObject({ trouble: "service", refusedModel });
    expect(t.states.at(-1)).toMatchObject({ status: "ended", refusedModel });
    expect(t.controller.current()).toBeNull();
  });

  it("tells the returning page of a held call which model was refused just after the call went on", async () => {
    const refusedModel = { service: "elevenlabs", use: "voice", id: "eleven_v3_conversational", name: "Eleven v3 Conversational" } as const;
    const t = await onCall();
    const { callId } = t.controller.current()!;
    t.page.call.pause();
    await t.start();
    t.line().tell({ type: "closed", why: "service", refusedModel });
    expect(t.join(owner, callId).frames).toEqual([{ type: "ended", trouble: "service", refusedModel }]);
    expect(t.controller.current()).toBeNull();
  });

  it("asks a paused call's page for a new offer before it resumes where the page sends sound to the service itself", async () => {
    const t = setup({}, { sound: "direct" });
    await t.start({ offer: "offer-sdp" });
    const callId = t.controller.current()!.callId;
    t.join().call.pause();
    expect(await t.start()).toEqual({ next: "offer" });
    expect(t.controller.current()).toMatchObject({ callId, paused: true });
    expect(await t.start({ offer: "second-offer" })).toMatchObject({ call: { callId }, sound: { kind: "direct" } });
    expect(t.line().given.offer).toBe("second-offer");
  });

  it("gives a call's sound only to whoever started it", async () => {
    const t = setup();
    await t.start({ auth: session("mine") });
    expect(t.join(session("other")).joined).toBe(false);
    expect(t.join(session("mine")).joined).toBe(true);
  });

  it("hangs up after the idle minutes without speech or work, and not while the bot works", async () => {
    const t = await onCall();
    await t.setActivity("working");
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(t.controller.current()?.status).toBe("live");
    await t.setActivity("idle");
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    t.message({ id: "u1", role: "user", text: "still there?" });
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(t.controller.current()?.status).toBe("live");
    await vi.advanceTimersByTimeAsync(60_000 + IDLE_CHECK_MS);
    expect(t.states.at(-1)).toMatchObject({ status: "ended", endReason: "idle" });
  });

  it("ends when its chat or its bot is deleted", async () => {
    for (const change of [{ type: "thread.deleted", threadId: "t1" }, { type: "bot.deleted", botId: "bot1" }] as StoreChange[]) {
      const t = await onCall();
      t.emit(change);
      await t.settle();
      expect(t.states.at(-1)).toMatchObject({ status: "ended", endReason: "deleted" });
    }
  });

  it("ends a phone's call when that phone is unpaired, and refuses it another", async () => {
    const t = setup();
    await t.start({ device: "phone-1", client: "ios" });
    expect(t.controller.deviceRevoked("phone-2")).toBeNull();
    expect(t.controller.deviceRevoked("phone-1")).toMatchObject({ status: "ended", endReason: "signed-out" });
    await expect(t.start({ device: "phone-1", client: "ios" })).rejects.toBeInstanceOf(CallSignedOutError);
    await expect(t.start()).resolves.toBeTruthy();
  });

  it("ends when the sign-in that started it is revoked, or found gone while the person still talks", async () => {
    const revoked = setup();
    await revoked.start({ auth: session("s1") });
    expect(revoked.controller.sessionRevoked("s2")).toBeNull();
    expect(revoked.controller.sessionRevoked("s1")).toMatchObject({ endReason: "signed-out" });

    let signedIn = true;
    const gone = await onCall({ signedIn: () => signedIn });
    signedIn = false;
    gone.hear("still here");
    await vi.advanceTimersByTimeAsync(IDLE_CHECK_MS);
    expect(gone.states.at(-1)).toMatchObject({ status: "ended", endReason: "signed-out" });
  });

  it("leaves one record of a call a page was on, with its length and nothing said, and none of one nobody joined", async () => {
    const t = await onCall();
    const { callId, startedAt } = t.controller.current()!;
    t.hear("what is on my calendar");
    await vi.advanceTimersByTimeAsync(61_400);
    t.controller.end(callId);
    t.controller.shutdown();
    expect(t.recordCall.mock.calls).toEqual([[{
      threadId: "t1", botName: "Ada",
      record: { callId, botId: "bot1", client: "desktop", startedAt, endedAt: startedAt + 61_400, seconds: 61, endReason: "hung-up" },
    }]]);
    const alone = setup();
    await alone.start();
    alone.controller.shutdown();
    expect(alone.recordCall).not.toHaveBeenCalled();
  });

  it("ends cleanly when the record cannot be written", async () => {
    const t = await onCall({ recordCall: () => { throw new Error("disk full"); } });
    t.controller.shutdown();
    expect(t.controller.current()).toBeNull();
    expect(t.logs.at(-1)).toContain("errors=record");
    await expect(t.start()).resolves.toBeTruthy();
  });

  it("logs numbers and never what was said", async () => {
    const t = await onCall();
    t.hear("my secret plan");
    await t.ask("j1", "the secret plan");
    t.controller.shutdown();
    expect(t.logs.join("\n")).toContain("jobs=1");
    expect(t.logs.join("\n")).not.toContain("secret");
  });
});

describe("what the page gets", () => {
  it("carries the microphone to the service and the voice to the page, with whose turn it is", async () => {
    const t = await onCall();
    t.page.call.sound(new Uint8Array(640));
    expect(t.line().microphone).toBe(640);
    t.line().tell({ type: "person-started" });
    t.line().tell({ type: "person-stopped" });
    t.hear("hi");
    t.speak("v1", "Hello there.", 1);
    t.line().tell({ type: "voice-words", turnId: "v1", text: "Hello there.", final: true });
    t.line().tell({ type: "voice-stopped", turnId: "v1" });
    expect(t.page.frames).toEqual([
      { type: "open" },
      { type: "person", speaking: true },
      { type: "person", speaking: false },
      { type: "words", id: "person-1", who: "person", text: "hi", final: true },
      { type: "voice", turn: "v1" },
      { type: "words", id: "v1", who: "bot", text: "Hello there.", final: false },
      { type: "words", id: "v1", who: "bot", text: "Hello there.", final: true },
      { type: "voice-end", turn: "v1" },
    ]);
    expect(t.page.sound()).toBe(48_000);
  });

  it("stops a voice that is talked over, also one the service already sent whole, and keeps only what was heard of it", async () => {
    const t = await onCall();
    t.speak("v1", "one two three four five six seven eight nine ten", 10);
    t.line().tell({ type: "voice-stopped", turnId: "v1" });
    await vi.advanceTimersByTimeAsync(4_000);
    t.line().tell({ type: "person-started" });
    expect(t.page.frames.at(-1)).toEqual({ type: "stop", turn: "v1" });
    t.page.call.heard("v1", 4_000);
    expect(t.line().heardMs).toEqual([["v1", 4_000]]);
    expect(t.page.frames.at(-1)).toEqual({ type: "words", id: "v1", who: "bot", text: "one two three four", final: true });
    expect(t.kept).toEqual([{ who: "bot", text: "one two three four" }]);
  });

  it("leaves alone a voice the page has played to its end, however soon after it the person speaks", async () => {
    const t = await onCall();
    t.speak("v1", "All of it.", 1);
    t.line().tell({ type: "voice-stopped", turnId: "v1" });
    await vi.advanceTimersByTimeAsync(1_000);
    t.page.call.heard("v1", 1_000);
    t.line().tell({ type: "person-started" });
    expect(t.page.frames.some((frame) => frame.type === "stop")).toBe(false);
    expect(t.line().heardMs).toEqual([]);
    t.controller.shutdown();
    expect(t.kept).toEqual([{ who: "bot", text: "All of it." }]);
  });

  it("keeps every word of a voice that ended while the stop was on its way, its length rounded to a millisecond", async () => {
    const t = await onCall();
    t.speak("v1", "All of it.", 1.0004);
    t.line().tell({ type: "voice-stopped", turnId: "v1" });
    await vi.advanceTimersByTimeAsync(990);
    t.line().tell({ type: "person-started" });
    t.page.call.heard("v1", 1_000);
    expect(t.kept).toEqual([{ who: "bot", text: "All of it." }]);
  });

  it("keeps of two voices in a row only what was heard of each when the person talks over the first", async () => {
    const t = await onCall();
    t.speak("v1", "one two three four five six seven eight nine ten", 10);
    t.line().tell({ type: "voice-stopped", turnId: "v1" });
    t.speak("v2", "The result is in.", 2);
    t.line().tell({ type: "voice-stopped", turnId: "v2" });
    await vi.advanceTimersByTimeAsync(4_000);
    t.line().tell({ type: "person-started" });
    t.page.call.heard("v1", 4_000);
    t.page.call.heard("v2", 0);
    expect(t.line().heardMs).toEqual([["v1", 4_000], ["v2", 0]]);
    t.controller.shutdown();
    expect(t.kept).toEqual([{ who: "bot", text: "one two three four" }]);
  });

  it("keeps the whole of a voice that ended before the next one was talked over", async () => {
    const t = await onCall();
    t.speak("v1", "All of it.", 1);
    t.line().tell({ type: "voice-stopped", turnId: "v1" });
    t.speak("v2", "one two three four", 4);
    await vi.advanceTimersByTimeAsync(2_000);
    t.page.call.heard("v1", 1_000);
    t.line().tell({ type: "person-started" });
    t.page.call.heard("v2", 1_000);
    t.controller.shutdown();
    expect(t.kept).toEqual([{ who: "bot", text: "All of it." }, { who: "bot", text: "one" }]);
  });

  it("keeps only what was heard when the person hangs up in the middle of a voice, and nothing of one that waited behind it", async () => {
    const t = await onCall();
    t.speak("v1", "one two three four five six seven eight nine ten", 10);
    t.line().tell({ type: "voice-stopped", turnId: "v1" });
    t.speak("v2", "The result is in.", 2);
    await vi.advanceTimersByTimeAsync(4_000);
    t.controller.end(t.controller.current()!.callId);
    expect(t.kept).toEqual([{ who: "bot", text: "one two three four" }]);
  });

  it("keeps only what was heard when the person talks over a voice and hangs up before the page has answered", async () => {
    const t = await onCall();
    t.speak("v1", "one two three four five six seven eight nine ten", 10);
    await vi.advanceTimersByTimeAsync(4_000);
    t.line().tell({ type: "person-started" });
    await vi.advanceTimersByTimeAsync(500);
    t.controller.end(t.controller.current()!.callId);
    expect(t.kept).toEqual([{ who: "bot", text: "one two three four" }]);
  });

  it("does not stop a voice that has long been heard to its end", async () => {
    const t = await onCall();
    t.speak("v1", "All of it.", 1);
    t.line().tell({ type: "voice-stopped", turnId: "v1" });
    await vi.advanceTimersByTimeAsync(3_000);
    t.line().tell({ type: "person-started" });
    expect(t.page.frames.some((frame) => frame.type === "stop")).toBe(false);
    t.controller.shutdown();
    expect(t.kept).toEqual([{ who: "bot", text: "All of it." }]);
  });

  it("lets the service follow a new speed or voice at once, and says when a language waits for the next call", async () => {
    const t = await onCall();
    t.choice.speed = 1.25;
    await t.setActivity("idle");
    expect(t.line().changes).toEqual([{ speed: 1.25 }]);
    expect(t.controller.current()).not.toHaveProperty("changesNextCall");
    t.choice.language = "fr";
    await t.setActivity("idle");
    expect(t.states.at(-1)).toMatchObject({ changesNextCall: true });
  });
});

describe("work handed to the bot", () => {
  it("sends the task the voice wrote and not the words it heard, while the voice goes on", async () => {
    const t = await onCall();
    const { callId } = t.controller.current()!;
    t.hear("wat is on mike callender");
    await t.ask("j1", "Look up today's calendar.");
    expect(t.send.mock.calls).toEqual([[{ auth: owner, botId: "bot1", threadId: "t1", text: "Look up today's calendar.", callId }]]);
    expect(t.line().taken).toEqual(["j1"]);
    expect(t.line().notes).toEqual([LIVE_COPY.working]);
  });

  it("starts nothing for a task over 8000 characters, and tells the voice so", async () => {
    const t = await onCall();
    t.hear("compare these laptops");
    await t.ask("j1", "x".repeat(8_001));
    expect(t.send).not.toHaveBeenCalled();
    expect([t.line().taken, t.line().tooLong]).toEqual([[], ["j1"]]);
    await t.ask("j2", "x".repeat(8_000));
    expect(t.sent()).toEqual(["x".repeat(8_000)]);
  });

  it("sends each task when the voice writes two from one sentence", async () => {
    const t = await onCall();
    t.hear("check my calendar and then my mail");
    await t.ask("j1", "Check today's calendar.");
    await t.ask("j2", "Check the mail.");
    expect(t.sent()).toEqual(["Check today's calendar.", "Check the mail."]);
    expect(t.said()).toEqual([]);
  });

  it("has the task written from the call for a voice that writes none, and sends the heard words only when that fails", async () => {
    const writeTask = vi.fn<CallDeps["writeTask"]>(async () => "Compare the weight of the Falcon and the Heron.");
    const t = await onCall({ writeTask });
    t.hear("I am looking at the Falcon and the Heron");
    t.hear("which one is lighter");
    await t.ask("j1");
    expect(writeTask).toHaveBeenCalledWith("bot1", [{ who: "person", text: "I am looking at the Falcon and the Heron" }, { who: "person", text: "which one is lighter" }]);
    writeTask.mockResolvedValue(null);
    t.hear("and the cheapest");
    await t.ask("j2");
    expect(t.sent()).toEqual(["Compare the weight of the Falcon and the Heron.", "and the cheapest"]);
  });

  it("asks the person to repeat what was not heard", async () => {
    const t = await onCall();
    await t.ask("j1");
    expect(t.send).not.toHaveBeenCalled();
    expect(t.line().said).toEqual([expect.objectContaining({ jobId: "j1", full: LIVE_COPY.notHeard })]);
  });

  it("says only the bot's final answer, once, for the job it answers", async () => {
    const t = await onCall();
    t.hear("check my mail");
    await t.ask("j1");
    t.message({ id: "b1", text: "Let me look.", requestMessageId: "m1" });
    const answer = { id: "b2", text: "You have two new emails. One is from Sam.", requestMessageId: "m1", turnTerminal: true };
    t.patch(answer);
    t.patch({ ...answer, turnSucceeded: true });
    await t.settle();
    expect(t.line().said).toEqual([{ kind: "result", jobId: "j1", full: "You have two new emails. One is from Sam.", gist: "You have two new emails. One is from Sam.", when: "at-a-pause" }]);
  });

  it("has a voice that reads word for word say the short version", async () => {
    const t = await onCall({}, { saysResults: "exact" });
    t.hear("check my mail");
    await t.ask("j1");
    t.patch({ id: "b2", text: "You have two new emails. One is from Sam.", requestMessageId: "m1", turnTerminal: true });
    await t.settle();
    expect(t.line().said).toEqual([expect.objectContaining({ kind: "result", gist: "In short: You have two new emails." })]);
  });

  it("says a result that comes back from background work after the turn ended", async () => {
    const t = await onCall();
    t.hear("compare the laptops");
    await t.ask("j1");
    t.patch({ id: "b1", text: "I started on it in the background.", requestMessageId: "m1", turnTerminal: true });
    await t.settle();
    t.message({ id: "b2", text: "The comparison is ready.", automation: { routineId: "t2", runId: "r1", name: "Compare the laptops", trigger: "thread", executionThreadId: "t2", scheduledFor: 0 } });
    await t.settle();
    expect(t.said("result").at(-1)).toBe("The comparison is ready.");
  });

  it("points at the chat when the work ends without an answer, and not while a request waits in the queue", async () => {
    const t = await onCall();
    t.hear("do it");
    await t.ask("j1");
    await t.setActivity("working");
    t.send.mockImplementationOnce(async () => { t.queue.add("q1"); return { kind: "queued", queueId: "q1" }; });
    t.hear("and then the weather");
    await t.ask("j2");
    await t.setActivity("idle");
    expect(t.said()).toEqual([]);
    t.queue.clear();
    t.message({ id: "m9", role: "user", text: "and then the weather", via: "call", queueId: "q1" });
    await t.setActivity("working");
    await t.setActivity("idle");
    expect(t.said()).toEqual([LIVE_COPY.noAnswer]);
  });

  it("answers spoken lines that ran together once, even when a typed one came last", async () => {
    const t = await onCall();
    t.settings.readTypedReplies = false;
    await t.setActivity("working");
    t.send.mockImplementationOnce(async () => { t.queue.add("q1"); return { kind: "queued", queueId: "q1" }; });
    t.hear("what is the weather");
    await t.ask("j1");
    t.queue.clear();
    t.message({ id: "m1", role: "user", text: "what is the weather", via: "call", queueId: "q1" });
    t.message({ id: "m2", role: "user", text: "in Utrecht", sendId: "s2", queueId: "q2" });
    t.patch({ id: "b1", text: "Sunny in Utrecht.", requestMessageId: "m2", turnTerminal: true });
    await t.settle();
    await t.setActivity("idle");
    expect(t.said()).toEqual(["Sunny in Utrecht."]);
  });

  it("tells the voice, without having it said, what the bot is doing", async () => {
    const t = await onCall();
    await t.setActivity("working");
    t.message({ id: "a1", kind: "activity", tool: { name: "gmail", spoken: "Reading your inbox" } });
    t.message({ id: "a2", kind: "activity", tool: { name: "mcp__team-notes__query_database", summary: "SELECT secrets FROM /Users/someone", spoken: "Asking the notes" } });
    await t.settle();
    expect(t.line().notes).toEqual(["Progress: Reading your inbox"]);
    await vi.advanceTimersByTimeAsync(PROGRESS_INTERVAL_MS + 31_000);
    const status = t.line().notes.at(-1)!;
    expect(status).toContain("2 steps");
    expect(status).toContain("last step: Asking the notes");
    expect(status).not.toMatch(/secrets|Users/);
    expect(t.said()).toEqual([]);
    await t.setActivity("idle");
    const before = t.line().notes.length;
    await vi.advanceTimersByTimeAsync(90_000);
    expect(t.line().notes).toHaveLength(before);
  });

  it("reads the answer to what the caller typed, with what they typed, and nobody else's", async () => {
    const t = await onCall();
    t.message({ id: "u1", role: "user", text: "kun je mij verstaan", sendId: "s1" });
    t.message({ id: "p1", role: "user", text: "Bo asks: is it ready?", peerAsk: { botId: "bo", name: "Bo" }, sendId: "s2" });
    t.message({ id: "r1", role: "user", text: "Ada asks: is it ready?", relayed: true, sendId: "s3" });
    t.message({ id: "u2", role: "user", text: "from Sam", sendId: "s4", sender: { name: "Sam", id: "p_sam" } });
    await t.settle();
    for (const [id, text] of [["u1", "Ja, ik versta je."], ["p1", "Yes."], ["r1", "Yes."], ["u2", "Hi Sam."]]) t.patch({ id: `b-${id}`, text, requestMessageId: id, turnTerminal: true });
    await t.settle();
    expect(t.said()).toHaveLength(1);
    expect(t.said()[0]).toContain("kun je mij verstaan");
    expect(t.said()[0]).toContain("Ja, ik versta je.");
  });

  it("gives the service nothing about a typed exchange when reading typed replies is off", async () => {
    const t = await onCall();
    t.settings.readTypedReplies = false;
    t.message({ id: "u1", role: "user", text: "also book a table", sendId: "s1" });
    await t.setActivity("working");
    t.message({ id: "a1", kind: "activity", tool: { name: "mcp__resy__book", spoken: "Booking at Luigi's" } });
    await vi.advanceTimersByTimeAsync(31_000 + IDLE_CHECK_MS);
    t.patch({ id: "b1", text: "Booked for eight.", requestMessageId: "u1", turnTerminal: true });
    await t.setActivity("idle");
    expect(t.said()).toEqual([]);
    expect(t.line().notes).toEqual([]);
  });

  it("ends the call instead of asking to repeat when the caller's sign-in is gone", async () => {
    const t = await onCall({ send: async () => { throw new CallSignedOutError(); } });
    t.hear("what is on my calendar");
    await t.ask("j1");
    expect(t.said()).toEqual([]);
    expect(t.states.at(-1)).toMatchObject({ status: "ended", endReason: "signed-out" });
  });

  it("says so when a request could not be sent", async () => {
    const t = await onCall({ send: async () => { throw new Error("offline"); } });
    t.hear("check my mail");
    await t.ask("j1");
    expect(t.said()).toEqual(["The request could not be sent: offline"]);
    expect(t.controller.current()?.status).toBe("live");
  });
});

describe("a message typed during the call", () => {
  const LINK = "https://example.com/a_b/?q=caf%C3%A9&x=1#top";

  it("reaches the voice letter for letter, and the call hands the bot nothing for it", async () => {
    const t = await onCall();
    t.type(LINK);
    await t.settle();
    expect(t.line().typedIn).toEqual([LINK]);
    expect(t.send).not.toHaveBeenCalled();
  });

  it("tells the voice that there is a picture, without its place on the computer", async () => {
    const t = await onCall();
    t.type('What is this?\n<attached-image path="/tmp/a.png" />');
    await t.settle();
    expect(t.line().typedIn).toEqual([expect.stringMatching(/^What is this\?\n\(a picture[^<]*\)$/)]);
  });

  it("stays out of the call when someone else typed it, or typed messages are not for the voice", async () => {
    const t = await onCall();
    t.type("from Sam", { sender: { name: "Sam", id: "p_sam" } });
    await t.settle();
    t.settings.readTypedReplies = false;
    t.type("also book a table");
    await t.settle();
    expect(t.line().typedIn).toEqual([]);
  });
});

describe("what the bot says on the call", () => {
  const aloud = (id: string, text: string, more: Partial<Message> = {}) => ({ id, text, via: "call" as const, requestMessageId: "m1", turnId: "x1", ...more });

  it("is said at once, and what the bot posts in the chat beside it is not read out", async () => {
    const t = await onCall();
    t.hear("which laptop is lighter");
    await t.ask("j1", "Find the lighter laptop.");
    await t.setActivity("working");
    t.message(aloud("a1", "The Falcon is lighter."));
    await t.settle();
    expect(t.said()).toEqual(["The Falcon is lighter."]);
    t.message({ id: "a2", text: "| Falcon | 980 g |", requestMessageId: "m1", turnId: "x1" });
    t.patch({ id: "a2", text: "| Falcon | 980 g |", requestMessageId: "m1", turnId: "x1", turnTerminal: true });
    await t.setActivity("idle");
    expect(t.said()).toEqual(["The Falcon is lighter."]);
  });

  it("is said whole by a service that reads lines word for word", async () => {
    const t = await onCall({}, { saysResults: "exact" });
    await t.ask("j1", "Look at the page.");
    t.message(aloud("a1", "It looks good. The cards line up. One picture is broken."));
    await t.settle();
    expect(t.line().said.map(({ gist }) => gist)).toEqual(["It looks good. The cards line up. One picture is broken."]);
  });

  it("does not silence the next job's answer that comes only in the chat", async () => {
    const t = await onCall();
    await t.ask("j1", "Find the lighter laptop.");
    t.message(aloud("a1", "The Falcon is lighter."));
    t.patch(aloud("a1", "The Falcon is lighter.", { turnTerminal: true }));
    await t.ask("j2", "Find the cheaper one.");
    t.message({ id: "a2", text: "The Wren is cheaper.", requestMessageId: "m2", turnId: "x2", turnTerminal: true });
    await t.settle();
    expect(t.said()).toEqual(["The Falcon is lighter.", "The Wren is cheaper."]);
  });

  it("is heard only while the voice is on the line", async () => {
    const t = await onCall();
    const { callId } = t.controller.current()!;
    expect(t.controller.heardIn("t1")).toBe(callId);
    expect(t.controller.heardIn("t2")).toBeNull();
    t.page.call.pause();
    expect(t.controller.heardIn("t1")).toBeNull();
    t.controller.end(callId);
    expect(t.controller.heardIn("t1")).toBeNull();
  });
});

describe("telling the bot that the call ended", () => {
  it("brings what the person said since the last job", async () => {
    const t = await onCall();
    t.hear("check my mail");
    await t.ask("j1", "Check the mail.");
    t.hear("thanks");
    t.hear("remind me about the dentist");
    t.controller.end(t.controller.current()!.callId);
    expect(t.callEnded.mock.calls).toEqual([[{ botId: "bot1", threadId: "t1", saidSinceTask: ["thanks", "remind me about the dentist"] }]]);
  });

  it("keeps what was said for a job that never reached the bot", async () => {
    const t = await onCall();
    t.send.mockRejectedValueOnce(new Error("offline"));
    t.hear("check my mail");
    await t.ask("j1", "Check the mail.");
    t.controller.end(t.controller.current()!.callId);
    expect(t.callEnded.mock.calls[0]![0].saidSinceTask).toEqual(["check my mail"]);
  });

  it("comes after a job handed over just before the hang-up, and leaves out the words that job was for", async () => {
    const t = await onCall();
    let arrives = () => {};
    t.send.mockImplementationOnce(() => new Promise((resolve) => { arrives = () => resolve({ kind: "started", messageId: "m1" }); }));
    t.hear("check my mail");
    t.line().tell({ type: "job", jobId: "j1", writtenTask: "Check the mail." });
    await vi.advanceTimersByTimeAsync(TRAILING_WORDS_MS / 2);
    t.controller.end(t.controller.current()!.callId);
    await t.settle();
    expect(t.sent()).toEqual(["Check the mail."]);
    expect(t.callEnded).not.toHaveBeenCalled();
    arrives();
    await t.settle();
    expect(t.callEnded.mock.calls).toEqual([[{ botId: "bot1", threadId: "t1", saidSinceTask: [] }]]);
    await vi.advanceTimersByTimeAsync(TRAILING_WORDS_MS);
    expect(t.sent()).toEqual(["Check the mail."]);
  });

  it("waits for a job that is still being written for a voice that writes none", async () => {
    let written = (_text: string) => {};
    const t = await onCall({ writeTask: () => new Promise((resolve) => { written = resolve; }) });
    t.hear("check my mail");
    await t.ask("j1");
    t.controller.end(t.controller.current()!.callId);
    await t.settle();
    expect(t.callEnded).not.toHaveBeenCalled();
    written("Check the mail for news from Sam.");
    await t.settle();
    expect(t.sent()).toEqual(["Check the mail for news from Sam."]);
    expect(t.callEnded).toHaveBeenCalledOnce();
  });

  it("does not happen when nothing was said, or the chat is gone", async () => {
    const silent = await onCall();
    silent.controller.end(silent.controller.current()!.callId);
    expect(silent.callEnded).not.toHaveBeenCalled();
    const gone = await onCall();
    gone.hear("check my mail");
    gone.line().tell({ type: "job", jobId: "j1", writtenTask: "Check the mail." });
    gone.emit({ type: "thread.deleted", threadId: "t1" } as StoreChange);
    await vi.advanceTimersByTimeAsync(TRAILING_WORDS_MS);
    expect(gone.controller.current()).toBeNull();
    expect(gone.sent()).toEqual([]);
    expect(gone.callEnded).not.toHaveBeenCalled();
  });
});

describe("hanging up by voice", () => {
  it("says goodbye, takes no more work, then ends", async () => {
    const t = await onCall();
    t.hear("okay, thanks, you can hang up now.");
    await t.ask("j1");
    expect(t.said()).toEqual([LIVE_COPY.goodbye]);
    t.hear("wait");
    await t.ask("j2");
    expect(t.send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(GOODBYE_MS);
    expect(t.states.at(-1)).toMatchObject({ status: "ended", endReason: "hung-up" });
  });

  it("sends the bot no job that only asks to hang up, also when the call is ended by hand right after", async () => {
    const t = await onCall();
    t.hear("hang up");
    t.line().tell({ type: "job", jobId: "j1" });
    t.controller.end(t.controller.current()!.callId);
    await vi.advanceTimersByTimeAsync(TRAILING_WORDS_MS);
    expect(t.sent()).toEqual([]);
  });

  it.each([["job", "hang-up"], ["hang-up", "job"]] as const)("still hands over the job of the sentence that also asked to hang up, when the service tells the %s before the %s", async (...order) => {
    const t = await onCall();
    t.hear("check my mail and then hang up");
    for (const one of order) t.line().tell(one === "job" ? { type: "job", jobId: "j1", writtenTask: "Check the mail." } : { type: "hang-up-asked" });
    await vi.advanceTimersByTimeAsync(GOODBYE_MS);
    expect(t.sent()).toEqual(["Check the mail."]);
    expect(t.said()).toEqual([LIVE_COPY.goodbye]);
    expect(t.states.at(-1)).toMatchObject({ status: "ended", endReason: "hung-up" });
    expect(t.callEnded.mock.calls).toEqual([[{ botId: "bot1", threadId: "t1", saidSinceTask: [] }]]);
  });

  it("does the same when the service itself noticed the request", async () => {
    const t = await onCall();
    t.line().tell({ type: "hang-up-asked" });
    expect(t.said()).toEqual([LIVE_COPY.goodbye]);
    await vi.advanceTimersByTimeAsync(GOODBYE_MS);
    expect(t.states.at(-1)).toMatchObject({ status: "ended", endReason: "hung-up" });
  });

  it.each(["don't hang up", "how do I end the call?", "hang up the poster in my room", "end the call with Sam on my calendar", "bye"])("sends the bot anything else: %s", async (text) => {
    const t = await onCall();
    t.hear(text);
    await t.ask("j1");
    await vi.advanceTimersByTimeAsync(GOODBYE_MS);
    expect(t.send.mock.calls.map(([input]) => input.text)).toEqual([text]);
    expect(t.controller.current()?.status).toBe("live");
  });

  it("never hangs up on the voice's own words, heard back through a speaker", async () => {
    const t = await onCall();
    t.speak("v1", "Should I hang up?", 2);
    t.hear("hang up");
    await t.ask("j1");
    await vi.advanceTimersByTimeAsync(GOODBYE_MS);
    expect(t.controller.current()?.status).toBe("live");
  });

  it("speaks no more of the bot's work once the goodbye started", async () => {
    const t = await onCall();
    t.hear("check my mail");
    await t.ask("j1");
    t.hear("hang up");
    await t.ask("j2");
    t.patch({ id: "b1", text: "You have two new emails.", requestMessageId: "m1", turnTerminal: true });
    await t.settle();
    expect(t.said()).toEqual([LIVE_COPY.goodbye]);
  });
});

describe("the bot's questions", () => {
  const approval = (card: Partial<Message["card"]> = {}) => ({
    id: "c1", kind: "options" as const,
    card: { title: "Approval needed", subtitle: "rm -rf build", options: ["Allow", "Deny"], requestId: "r1", tool: "Bash", ...card },
  });
  const question = { id: "q1", kind: "options" as const, card: { title: "Your bot has a question", subtitle: "Which account?", options: ["Main", "Savings"], requestId: "r7" } };
  async function asked(card: Partial<Message> & { id: string }, overrides: Partial<CallDeps> = {}) {
    const t = await onCall(overrides);
    t.message(card);
    await t.settle();
    return t;
  }

  it.each([["yes go ahead", "allow", LIVE_COPY.granted], ["no", "deny", LIVE_COPY.denied]] as const)("reads an approval aloud and takes a clear %s as %s", async (words, behavior, answer) => {
    const t = await asked(approval());
    expect(t.said("approval")).toEqual([expect.stringContaining("rm -rf build")]);
    t.hear(words);
    await t.ask("j1");
    expect(t.respond.mock.calls).toEqual([[expect.objectContaining({ auth: owner, threadId: "t1", requestId: "r1", behavior })]]);
    expect(t.send).not.toHaveBeenCalled();
    expect(t.said().at(-1)).toBe(answer);
  });

  it("takes a yes said in a quiet moment, without the service handing it over, and does not ask again when it then does", async () => {
    const t = await asked(approval());
    t.hear("okay, yes");
    await vi.advanceTimersByTimeAsync(CONSENT_SETTLE_MS + 1);
    expect(t.respond.mock.calls).toEqual([[expect.objectContaining({ behavior: "allow" })]]);
    t.patch(approval({ answered: "allow" }));
    await t.ask("j1");
    expect(t.said()).not.toContain(LIVE_COPY.notHeard);
    expect(t.line().notes.at(-1)).toBe(LIVE_COPY.granted);
  });

  it("grants nothing when only the voice says that the person agreed", async () => {
    const t = await asked(approval());
    await t.ask("j1", "Yes");
    expect(t.respond).not.toHaveBeenCalled();
    expect(t.send).not.toHaveBeenCalled();
  });

  it("still hands over a task from before the bot asked", async () => {
    const t = await onCall();
    t.hear("check my mail");
    t.message(approval());
    t.message(question);
    await t.settle();
    await t.ask("j1", "Check the mail.");
    expect(t.sent()).toEqual(["Check the mail."]);
    expect(t.respond).not.toHaveBeenCalled();
  });

  it.each(["yes, but do not delete it", "yes: wait, no", "yes, what does that delete?", "okay", "hmm what does that do"])("grants nothing on an unclear answer, and asks again: %s", async (words) => {
    const t = await asked(approval());
    t.hear(words);
    await vi.advanceTimersByTimeAsync(CONSENT_SETTLE_MS + 1);
    await t.ask("j1");
    expect(t.respond).not.toHaveBeenCalled();
    expect(t.said().at(-1)).toBe(LIVE_COPY.notClear);
  });

  it("does not take the voice's own words, heard back, for the person's answer", async () => {
    const t = await asked(approval());
    t.speak("v1", "Yes, I need your okay to run a command. May I?", 2);
    t.hear("yes");
    await vi.advanceTimersByTimeAsync(CONSENT_SETTLE_MS + 1);
    expect(t.respond).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    t.hear("no");
    await t.ask("j1");
    expect(t.respond.mock.calls).toEqual([[expect.objectContaining({ behavior: "deny" })]]);
  });

  it("still takes them for its own when the service says twice that the person started", async () => {
    const t = await asked(approval());
    t.speak("v1", "Yes, I need your okay to run a command. May I?", 4);
    await vi.advanceTimersByTimeAsync(1_000);
    t.line().tell({ type: "person-started" });
    await vi.advanceTimersByTimeAsync(1_200);
    t.line().tell({ type: "person-started" });
    t.hear("yes");
    await vi.advanceTimersByTimeAsync(CONSENT_SETTLE_MS + 1);
    await t.ask("j1");
    expect(t.respond).not.toHaveBeenCalled();
    t.hear("no");
    await t.ask("j2");
    expect(t.respond.mock.calls).toEqual([[expect.objectContaining({ behavior: "deny" })]]);
  });

  it("grants nothing heard after the person asked to hang up", async () => {
    const t = await asked(approval());
    t.hear("hang up");
    await t.ask("j1");
    t.hear("yes");
    await vi.advanceTimersByTimeAsync(CONSENT_SETTLE_MS + 1);
    expect(t.respond).not.toHaveBeenCalled();
  });

  it("grants nothing and hands nothing over when the call ends right after a yes that came with a job", async () => {
    const t = await asked(approval());
    t.hear("yes");
    t.line().tell({ type: "job", jobId: "j1", writtenTask: "Yes, go ahead." });
    t.controller.end(t.controller.current()!.callId);
    await vi.advanceTimersByTimeAsync(TRAILING_WORDS_MS + CONSENT_SETTLE_MS);
    expect(t.respond).not.toHaveBeenCalled();
    expect(t.send).not.toHaveBeenCalled();
  });

  it.each([["is refused", async () => ({ ok: false as const, error: "The bot is not running." })], ["throws", async () => { throw new Error("store offline"); }]])("lets the person answer again when saving %s", async (_how, fail) => {
    const respond = vi.fn<CallDeps["respond"]>(async () => ({ ok: true })).mockImplementationOnce(fail);
    const t = await asked(approval(), { respond });
    t.hear("yes");
    await t.ask("j1");
    expect(t.said().at(-1)).toContain("could not be saved");
    t.hear("yes");
    await t.ask("j2");
    expect(respond).toHaveBeenCalledTimes(2);
  });

  it("forgets an approval answered in the chat, and announces the next one", async () => {
    const t = await asked(approval());
    t.message({ ...approval({ requestId: "r2", subtitle: "ls" }), id: "c2" });
    await t.settle();
    expect(t.said("approval")).toHaveLength(1);
    t.patch(approval({ answered: "allow" }));
    await t.settle();
    expect(t.line().notes).toEqual([LIVE_COPY.answeredInChat]);
    expect(t.said("approval").at(-1)).toContain("ls");
  });

  it("answers a question with the person's words, leaving out what the voice said itself", async () => {
    const t = await asked(question);
    expect(t.said("question")).toEqual([expect.stringContaining("Which account?")]);
    t.speak("v1", "Which account? Main or Savings?", 1);
    t.hear("which account main or savings");
    await vi.advanceTimersByTimeAsync(2_000);
    t.hear("savings");
    await t.ask("j1");
    expect(t.respond.mock.calls).toEqual([[{ auth: owner, threadId: "t1", requestId: "r7", behavior: "answer", message: "savings", callId: t.controller.current()!.callId }]]);
    expect(t.send).not.toHaveBeenCalled();
  });

  it("answers a question with the option the voice understood", async () => {
    const t = await asked(question);
    t.hear("the safe ings one");
    await t.ask("j1", "Savings");
    expect(t.respond.mock.calls).toEqual([[expect.objectContaining({ behavior: "answer", message: "Savings" })]]);
  });

  it("keeps an answer said over the voice", async () => {
    const t = await asked(question);
    t.speak("v1", "Which account? Main or Savings?", 3);
    t.hear("savings");
    await t.ask("j1");
    expect(t.respond.mock.calls).toEqual([[expect.objectContaining({ message: "savings" })]]);
  });

  it("sends what must be read to the screen, and never decides it by voice", async () => {
    const t = await asked(approval({ tool: "stage_skill", title: "Enable the invoice skill", skillRequest: { action: "create" } as never }));
    expect(t.said("line")).toEqual([expect.stringContaining("decision in the chat")]);
    t.hear("yes");
    await t.ask("j1");
    expect(t.respond).not.toHaveBeenCalled();
  });

  it("points at the chat for an app to connect and for a credential, never asking for it aloud", async () => {
    const connector = { slug: "gmail", label: "Gmail", description: "Read mail", status: "required" as const, resumeKey: "k1" };
    const t = await asked({ id: "k1", kind: "connector", connector });
    t.patch({ id: "k1", kind: "connector", connector: { ...connector, status: "authorizing" } });
    t.message({ id: "k2", kind: "secret", secret: { target: "fishAudioKey", label: "Image key", description: "", placeholder: "sk-", helpUrl: "", requestKey: "r1" } as never });
    await t.settle();
    expect(t.said()).toHaveLength(2);
    expect(t.said()[0]).toContain("Gmail");
    expect(t.said()[1]).toContain("Image key");
    expect(t.said()[1]).toMatch(/never ask .*aloud/i);
  });
});
