import type { ComputerAnswer, ComputerInUse, ComputerMay, ComputerQuestion, ComputerStop, ComputerUnavailable, ComputerUseView } from "../../../packages/shared/computer-use.ts";
import type { WireEvent } from "../../../packages/shared/bot-work.ts";
import { settledWithin } from "../auto-vm-claims.ts";
import { TAB_ADDRESSES_TOOL } from "../browser/open-browser/tab-addresses.ts";
import { closesItsTabs, isBrowserTool } from "../browser/tools.ts";
import { CONTROL_WAIT_MS } from "../control-client.ts";
import type { ToolResult } from "./code-mode/script-tool.ts";
import type { ComputerTarget, ComputerTurn } from "./computer-tools.ts";

export type ComputerRefusal = "ask" | "never" | ComputerUnavailable | { stopped: ComputerStop };
export interface DeviceAnswer extends ToolResult { cut?: { stopped: ComputerStop } | "lost" }
type ComputerTrouble = Extract<WireEvent, { kind: "computer" }>["state"];

export interface DeviceCall {
  chat: string;
  turn: string;
  bot: { id: string; name: string; color: string };
  tool: string;
  arguments: Record<string, unknown>;
}

export interface DeviceControl {
  call(deviceId: string, call: DeviceCall, signal: AbortSignal): Promise<DeviceAnswer | { refused: ComputerRefusal }>;
  allow(deviceId: string, botId: string, chat: string, answer: Exclude<ComputerAnswer, "deny">): Promise<void>;
  view(deviceId: string): Promise<ComputerUseView>;
  change(deviceId: string, botId: string, may: ComputerMay): Promise<ComputerUseView>;
  picture(deviceId: string, turn: Pick<DeviceCall, "chat" | "turn" | "bot">): Promise<string | null>;
  turnOver(deviceId: string, turn: Pick<DeviceCall, "chat" | "turn"> & { stopped: boolean }): void;
}

export interface DeviceComputersDeps {
  control: Pick<DeviceControl, "call" | "allow" | "picture" | "turnOver">;
  nameOf(deviceId: string): string;
  bot(botId: string): DeviceCall["bot"];
  ask(turn: ComputerTurn, computer: ComputerQuestion): Promise<ComputerAnswer>;
  changed(turn: ComputerTurn, using: ComputerInUse | null): void;
  tellPerson(turn: ComputerTurn, computer: string, trouble: ComputerTrouble): void;
}

export const STILL_ASKING = "The person hasn't answered yet whether you may use this computer, so nothing ran. The question is in front of them. Call again to keep waiting.";
export const SAID_NO = "The person said no to using this computer, so nothing ran.";

const STOP_IN_CHAT: Record<ComputerStop, ComputerTrouble> = {
  pressed: "stopped", used: "interrupted", locked: "locked", asleep: "offline", "app-closed": "no-app", failed: "failed",
};

export function whyStopped(why: ComputerStop, name: string): string {
  switch (why) {
    case "pressed": return `The person stopped you on ${name}`;
    case "used": return `You were stopped because the person used the mouse or keyboard on ${name}`;
    case "locked": return `You were stopped because ${name} was locked`;
    case "asleep": return `You were stopped because ${name} went to sleep`;
    case "app-closed": return `You were stopped because Tako was closed on ${name}`;
    case "failed": return `You were stopped because Tako's Stop no longer worked on ${name}`;
  }
}

export function whyNotUsed(refusal: Exclude<ComputerRefusal, "ask" | { stopped: ComputerStop }>, name: string): string {
  switch (refusal) {
    case "never": return `The person doesn't let you use ${name}, so nothing ran.`;
    case "locked": return `${name} is locked, so nothing ran.`;
    case "offline": return `${name} is offline, so nothing ran.`;
    case "no-app": return `The Tako app isn't open on ${name}, so nothing ran.`;
    case "older-version": return `Tako on ${name} needs an update before you can use it, so nothing ran.`;
    case "unsupported": return `Bots can't control ${name}'s desktop yet, only Windows so far, so nothing ran. Commands and files there work: run_command with device ${JSON.stringify(name)}.`;
  }
}

const refuse = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true, endsScript: true });

const LONG_CALL_MS = 2_000;

export interface ChatOnDevice extends ComputerTurn { deviceId: string; worksThere: boolean }

interface OpenTurn {
  turn: ComputerTurn;
  computer: ComputerQuestion;
  asking?: Promise<string | null>;
  used: boolean;
  watch?: ComputerInUse["watch"];
  troubles: Set<ComputerTrouble>;
  callsRunning: number;
  stopped: boolean;
}

export function createDeviceComputers(deps: DeviceComputersDeps) {
  const open = new Map<string, OpenTurn>();
  const leftInTurn = new Map<string, OpenTurn[]>();
  const of = (turn: Pick<ComputerTurn, "threadId" | "generation">) => {
    const entry = open.get(turn.threadId);
    return entry?.turn.generation === turn.generation ? entry : undefined;
  };

  function noteUse(entry: OpenTurn, tool: string): void {
    if (tool === TAB_ADDRESSES_TOOL || of(entry.turn) !== entry) return;
    entry.used = true;
    const watch = isBrowserTool(tool) && entry.watch !== "screen" ? "tab" : "screen";
    if (entry.watch === watch) return;
    entry.watch = watch;
    deps.changed(entry.turn, { ...entry.computer, watch });
  }

  function nothingToWatch(entry: OpenTurn): void {
    if (!entry.watch) return;
    entry.watch = undefined;
    deps.changed(entry.turn, null);
  }

  function noLongerUses(entry: OpenTurn): void {
    entry.used = false;
    nothingToWatch(entry);
  }

  function tabGone(entry: OpenTurn): void {
    if (entry.watch === "tab") nothingToWatch(entry);
  }

  function tellOnce({ turn, computer, troubles }: OpenTurn, trouble: ComputerTrouble): void {
    if (troubles.has(trouble) || (trouble === "offline" && troubles.has("lost"))) return;
    troubles.add(trouble);
    deps.tellPerson(turn, computer.name, trouble);
  }

  function refused(entry: OpenTurn, refusal: ComputerRefusal, wasInUse: boolean): ToolResult {
    if (refusal === "ask") return refuse(STILL_ASKING);
    if (refusal !== "offline" || !wasInUse) noLongerUses(entry);
    if (typeof refusal === "object") {
      tellOnce(entry, STOP_IN_CHAT[refusal.stopped]);
      return refuse(`${whyStopped(refusal.stopped, entry.computer.name)}. Nothing more runs there in this turn.`);
    }
    if (refusal !== "never") tellOnce(entry, refusal);
    return refuse(whyNotUsed(refusal, entry.computer.name));
  }

  /** A yes is used up once the device has it: whoever takes it back there later is asked again. A no counts for the turn. */
  async function question(entry: OpenTurn): Promise<string | null> {
    try {
      const answer = await deps.ask(entry.turn, entry.computer);
      if (answer === "deny") return SAID_NO;
      await deps.control.allow(entry.computer.deviceId, entry.turn.botId, entry.turn.threadId, answer);
      entry.asking = undefined;
      return null;
    } catch (error) {
      entry.asking = undefined;
      tellOnce(entry, "lost");
      return `${error instanceof Error ? error.message : String(error)} Nothing ran.`;
    }
  }

  async function saidNo(entry: OpenTurn, signal: AbortSignal): Promise<string | null> {
    let no: string | null = STILL_ASKING;
    await settledWithin((entry.asking ??= question(entry)).then((answer) => { no = answer; }), CONTROL_WAIT_MS, signal);
    return no;
  }

  async function counted<T>(entry: OpenTurn, work: Promise<T>): Promise<T> {
    entry.callsRunning += 1;
    try { return await work; } finally { entry.callsRunning -= 1; }
  }

  async function call(entry: OpenTurn, name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolResult> {
    const { turn, computer } = entry;
    const wasInUse = entry.watch !== undefined;
    const asked: DeviceCall = { chat: turn.threadId, turn: turn.generation, bot: deps.bot(turn.botId), tool: name, arguments: args };
    const run = async () => {
      const longCall = setTimeout(() => noteUse(entry, name), LONG_CALL_MS);
      try { return await deps.control.call(computer.deviceId, asked, signal); } finally { clearTimeout(longCall); }
    };
    let answer = await run();
    if ("refused" in answer && answer.refused === "ask") {
      const no = await saidNo(entry, signal);
      if (no) return refuse(no);
      answer = await run();
    }
    if ("refused" in answer) return refused(entry, answer.refused, wasInUse);
    const { cut, ...result } = answer;
    if (cut) tellOnce(entry, cut === "lost" ? cut : STOP_IN_CHAT[cut.stopped]);
    if (typeof cut === "object") noLongerUses(entry);
    else if (closesItsTabs(name)) tabGone(entry);
    else noteUse(entry, name);
    return result;
  }

  function leave(turn: Pick<ComputerTurn, "threadId" | "generation">): void {
    const entry = of(turn);
    if (!entry) return;
    open.delete(turn.threadId);
    leftInTurn.set(turn.generation, [...leftInTurn.get(turn.generation) ?? [], entry]);
    deps.control.turnOver(entry.computer.deviceId, { chat: turn.threadId, turn: turn.generation, stopped: entry.stopped });
    noLongerUses(entry);
  }

  return {
    open(turn: ComputerTurn, deviceId: string): void {
      if (of(turn)?.computer.deviceId === deviceId) return;
      leave(turn);
      const before = leftInTurn.get(turn.generation)?.find((one) => one.computer.deviceId === deviceId);
      open.set(turn.threadId, before ?? { turn, computer: { deviceId, name: deps.nameOf(deviceId) }, troubles: new Set(), used: false, callsRunning: 0, stopped: false });
    },
    leave,
    deviceOf: (turn: Pick<ComputerTurn, "threadId" | "generation">): string | null => of(turn)?.computer.deviceId ?? null,
    /** The device the bot has worked on in this turn, also after it closed its tabs there. */
    usedIn(turn: Pick<ComputerTurn, "threadId" | "generation">): string | null {
      const entry = of(turn);
      return entry?.used ? entry.computer.deviceId : null;
    },
    /** What a view of the chat's tab learned from the device; false while a call runs there, which may open the tab yet. */
    tabGone(threadId: string): boolean {
      const entry = open.get(threadId);
      if (entry?.callsRunning) return false;
      if (entry) tabGone(entry);
      return true;
    },
    chats: (): ChatOnDevice[] => [...open.values()].map(({ turn, computer, watch, callsRunning }) => ({ ...turn, deviceId: computer.deviceId, worksThere: Boolean(watch || callsRunning) })),
    turnCutOff(threadId: string): void {
      const entry = open.get(threadId);
      if (entry) entry.stopped = true;
    },
    target(turn: Pick<ComputerTurn, "threadId" | "generation">): ComputerTarget | null {
      const entry = of(turn);
      return entry ? { call: (name, args, signal) => counted(entry, call(entry, name, args, signal)) } : null;
    },
    inUse(threadId: string): ComputerInUse | null {
      const entry = open.get(threadId);
      return entry?.watch ? { ...entry.computer, watch: entry.watch } : null;
    },
    async picture(threadId: string): Promise<string | null> {
      const entry = open.get(threadId);
      if (!entry?.watch || entry.stopped) return null;
      const { turn, computer } = entry;
      return deps.control.picture(computer.deviceId, { chat: turn.threadId, turn: turn.generation, bot: deps.bot(turn.botId) });
    },
    close(turn: Pick<ComputerTurn, "threadId" | "generation">): void {
      leave(turn);
      leftInTurn.delete(turn.generation);
    },
  };
}
