import { WebSocket } from "ws";

import { appendsOf, clampAppend, commentaryChunks } from "../../../packages/shared/live-call.ts";
import { checkProviderKey } from "../provider-key-check.ts";
import { CallRefused, ModelRefused, type CallLine, type CallService, type CloseReason, type ListedModel, type OpenCall, type PauseStep, type SayUpdate, type ServiceEvent } from "./contract.ts";
import { briefOf } from "./job-tools.ts";
import { modelToUse } from "./models.ts";
import { isAboutTheModel, OPENAI_ANSWERING } from "./openai-models.ts";
import { OPENAI_VOICES } from "./openai-voices.ts";
import { inWords, type TypedInChat } from "./typed-in-chat.ts";
import { closeSocket, jsonIn, OPEN_TIMEOUT_MS, openSocket, refusedBy, traceSince } from "./service-socket.ts";

const API_URL = "https://api.openai.com";
/** developers.openai.com/api/docs/guides/live-conversations, read 2026-12-26: a call that says nothing gets "medium". */
const PAUSES: Readonly<Record<PauseStep, object>> = { patient: { speech_eagerness: "low" }, normal: {}, eager: { speech_eagerness: "high" } };
const NEW_TURN_AFTER_MS = 1_500;
const ROOM_FOR_WHAT_IT_IS = 200;
const ECHO_LAG_MS = 300;
const SESSION_CLOSED_WAIT_MS = 2_000;
const LATE_ANSWER_MS = 120_000;

/** Security: the page's data channel is untrusted. It may only hang up; every append goes over the server's own socket. */
const DATA_CHANNEL = {
  allowed_client_events: ["session.close"],
  allowed_server_events: ["session.started", "session.input_transcript.delta", "session.output_transcript.delta", "session.closed", "error", "info"].map((type) => ({ type })),
};

const ENDS: Readonly<Record<string, CloseReason>> = { close_requested: "done", remote_hangup: "done", expired: "expired", connection_lost: "network" };

export interface OpenAiOptions {
  apiUrl?: string;
  /** One line per message with its kind; never words, sound or the key. */
  trace?(line: string): void;
}

type ServerMessage = {
  type?: string;
  delta?: string;
  start_ms?: number;
  end_ms?: number;
  delegation?: { id?: string };
  reason?: string;
  usage?: { seconds?: number };
};

const said = ({ who, text }: OpenCall["history"][number]) => who === "person"
  ? { type: "message", role: "user", content: [{ type: "input_text", text }] }
  : { type: "message", role: "assistant", content: [{ type: "output_text", text }] };

const SESSION_ID = /"session"\s*:\s*\{[^{}]*?"id"\s*:\s*"([^"]+)"/;

async function createSession(apiUrl: string, input: OpenCall, model: ListedModel): Promise<{ id: string; answer?: string }> {
  let response: Response;
  try {
    response = await fetch(`${apiUrl}/v1/live/sessions`, {
      method: "POST",
      headers: { authorization: `Bearer ${input.key}`, "content-type": "application/json" },
      body: JSON.stringify({
        session: {
          model: model.id,
          ...PAUSES[input.pause],
          instructions: briefOf({ ...input, history: [] }, { functions: false }),
          delegation: { type: "client" },
          audio: { output: { voice: input.voice || OPENAI_VOICES[0]!.id } },
          client: { data_channel: DATA_CHANNEL },
          ...(input.history.length ? { input: input.history.map(said) } : {}),
        },
        transport: { type: "webrtc", sdp: input.offer },
      }),
      redirect: "error",
      signal: AbortSignal.timeout(LATE_ANSWER_MS),
    });
  } catch {
    throw new CallRefused("network", "no session");
  }
  if (!response.ok) {
    const { error } = await response.json().catch(() => ({})) as { error?: { code?: string } };
    throw isAboutTheModel(error?.code) ? new ModelRefused("openai", "answering", model) : new CallRefused(refusedBy(response.status), `HTTP ${response.status}`);
  }
  const text = await textSoFar(response), id = SESSION_ID.exec(text)?.[1];
  if (!id) throw new CallRefused("service", "no session in the answer");
  return { id, answer: answerIn(text) };
}

async function textSoFar({ body }: Response): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  try { for await (const chunk of body ?? []) text += decoder.decode(chunk, { stream: true }); }
  catch { return text; }
  return text;
}

function answerIn(text: string): string | undefined {
  try { return (JSON.parse(text) as { transport?: { sdp?: string } }).transport?.sdp; }
  catch { return undefined; }
}

const unlessStopped = <T>(work: Promise<T>, signal: AbortSignal): Promise<T> => Promise.race([work, new Promise<never>((_resolve, reject) => {
  const stop = () => reject(new CallRefused("network", "no session in time"));
  if (signal.aborted) stop();
  else signal.addEventListener("abort", stop, { once: true });
})]);

const sidebandOf = (apiUrl: string, id: string) => `${apiUrl.replace(/^http/, "ws")}/v1/live/sessions/${encodeURIComponent(id)}/attach`;

const closeOverSideband = (apiUrl: string, key: string, id: string): Promise<void> => openSocket({
  url: sidebandOf(apiUrl, id),
  headers: { authorization: `Bearer ${key}` },
  signal: AbortSignal.timeout(OPEN_TIMEOUT_MS),
  log: () => {},
  line: {
    greet: (ws) => ws.send(JSON.stringify({ type: "session.close" })),
    onMessage: (data, _binary, ws) => jsonIn<ServerMessage>(data)?.type === "session.closed" ? () => {
      ws.on("error", () => ws.terminate());
      closeSocket(ws);
    } : undefined,
  },
});

async function hangUp(apiUrl: string, key: string, id: string): Promise<void> {
  const response = await fetch(`${apiUrl}/v1/live/sessions/${encodeURIComponent(id)}/hangup`, {
    method: "POST", headers: { authorization: `Bearer ${key}` }, redirect: "error", signal: AbortSignal.timeout(OPEN_TIMEOUT_MS),
  });
  await response.body?.cancel();
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
}

const closeSession = (apiUrl: string, key: string, id: string): Promise<void> => closeOverSideband(apiUrl, key, id).catch(() => hangUp(apiUrl, key, id));

interface Side { readonly who: "person" | "voice"; id: string; text: string; startMs: number; endMs: number; open: boolean; quiet: ReturnType<typeof setTimeout> | null }
const newSide = (who: Side["who"]): Side => ({ who, id: "", text: "", startMs: 0, endMs: -Infinity, open: false, quiet: null });

class OpenAiLine implements CallLine {
  readonly answer: string;
  readonly takesPictures = [];
  private readonly ws: WebSocket;
  private readonly on: (event: ServiceEvent) => void;
  private readonly log: (line: string) => void;
  private readonly person = newSide("person");
  private readonly voice = newSide("voice");
  private readonly voiceSpans: Array<{ fromMs: number; toMs: number }> = [];
  private personSpokeAtMs = 0;
  private personOverVoice = false;
  private readonly jobs = new Set<string>();
  private turns = 0;
  private closing = false;
  private ending: { why: CloseReason; seconds?: number } | null = null;

  constructor(ws: WebSocket, answer: string, { on, log }: { on(event: ServiceEvent): void; log(line: string): void }) {
    this.ws = ws;
    this.answer = answer;
    this.on = on;
    this.log = log;
    ws.on("message", (data) => {
      const message = jsonIn<ServerMessage>(data);
      if (message) this.receive(message);
    });
    ws.on("error", () => ws.terminate());
    ws.on("close", (code) => this.ended(code));
  }

  sound(): void {}
  /** GPT-Live says by itself that it is on a job. */
  took(): void {}
  refuseTooLong(): void {}
  heard(): void {}

  say({ full, jobId }: SayUpdate): void {
    for (const content of commentaryChunks([full])) this.append("commentary", content, jobId);
  }

  typedInChat(typed: TypedInChat): void {
    const parts = appendsOf(inWords(typed), ROOM_FOR_WHAT_IT_IS), last = parts.pop() ?? "";
    for (const [at, part] of parts.entries()) this.append("thinking", `The user is typing a long text in the chat, part ${at + 1} of ${parts.length + 1}. Wait for the last part: "${part}"`);
    this.append("thinking", `Reply aloud now to what the user just typed in the chat${parts.length ? `, this last part and the ${parts.length} before it` : ""}. Your work has it already, so delegate it only if the user asked out loud for something that needs it: "${last}"`);
  }

  note(text: string): void {
    this.append("thinking", clampAppend(text));
  }

  change(): "next-call" {
    return "next-call";
  }

  close(): void {
    if (this.closing) return;
    this.closing = true;
    this.send({ type: "session.close" });
    setTimeout(() => this.ws.terminate(), SESSION_CLOSED_WAIT_MS).unref();
  }

  private append(kind: "commentary" | "thinking", content: string, jobId?: string): void {
    this.send({ type: `session.${kind}.append`, delegation_id: jobId && this.jobs.has(jobId) ? jobId : null, content });
  }

  private send(message: { type: string } & Record<string, unknown>): void {
    if (this.ws.readyState !== WebSocket.OPEN) return;
    this.log(`out ${message.type}`);
    this.ws.send(JSON.stringify(message));
  }

  private receive(message: ServerMessage): void {
    switch (message.type) {
      case "session.input_transcript.delta": return this.words(this.person, this.voice, message);
      case "session.output_transcript.delta": return this.words(this.voice, this.person, message);
      case "session.delegation.created": {
        const jobId = message.delegation?.id;
        this.log("in session.delegation.created");
        if (!jobId || this.jobs.has(jobId)) return;
        this.jobs.add(jobId);
        this.on({ type: "job", jobId });
        return;
      }
      case "session.closed":
        this.log("in session.closed");
        this.ending = { why: ENDS[message.reason ?? ""] ?? "service", ...(message.usage?.seconds === undefined ? {} : { seconds: message.usage.seconds }) };
        closeSocket(this.ws);
        return;
      case "error": this.log("in error");
    }
  }

  /** GPT-Live sends bits of words with their time and no turns, and both sides may talk at once. */
  private words(side: Side, other: Side, { delta, start_ms: start = side.endMs, end_ms: end = start }: ServerMessage): void {
    if (!delta) return;
    const otherHadATurnBetween = other.startMs >= side.endMs && start >= (side.who === "person" ? other.startMs : other.endMs);
    if (!side.open || start - side.endMs > NEW_TURN_AFTER_MS || otherHadATurnBetween) {
      this.finish(side);
      Object.assign(side, { id: `${side.who}-${++this.turns}`, text: "", startMs: start, open: true });
      if (side.who === "person") this.on({ type: "person-started" });
      else this.voiceSpans.push({ fromMs: start, toMs: end });
    }
    side.text += delta;
    side.endMs = end;
    if (side.who === "person") {
      this.personSpokeAtMs = start;
      this.personOverVoice = this.couldBeEcho();
    } else this.voiceSpans.at(-1)!.toMs = end;
    this.tell(side, false);
    if (side.who === "voice" && this.person.open && !this.personOverVoice && this.couldBeEcho()) {
      this.personOverVoice = true;
      this.tell(this.person, false);
    }
    if (side.quiet) clearTimeout(side.quiet);
    side.quiet = setTimeout(() => this.finish(side), NEW_TURN_AFTER_MS);
    side.quiet.unref();
  }

  private couldBeEcho(): boolean {
    return this.voiceSpans.some(({ fromMs, toMs }) => this.personSpokeAtMs >= fromMs && this.personSpokeAtMs < toMs + ECHO_LAG_MS);
  }

  private tell({ who, id, text }: Side, final: boolean): void {
    const words = text.replace(/\s+/g, " ").trim();
    if (!words) return;
    if (who === "voice") this.on({ type: "voice-words", turnId: id, text: words, final });
    else this.on({ type: "person-words", turnId: id, text: words, final, ...(final ? {} : { overVoice: this.personOverVoice }) });
  }

  private finish(side: Side): void {
    if (!side.open) return;
    side.open = false;
    if (side.quiet) clearTimeout(side.quiet);
    this.tell(side, true);
    this.on(side.who === "person" ? { type: "person-stopped" } : { type: "voice-stopped", turnId: side.id });
  }

  private ended(code: number): void {
    this.finish(this.person);
    this.finish(this.voice);
    const { why, ...rest } = this.ending ?? { why: "network" as const };
    this.on({ type: "closed", why: this.closing ? "done" : why, ...rest, ...(this.closing || why === "done" ? {} : { detail: `closed ${code}` }) });
  }
}

export function createOpenAi({ apiUrl = API_URL, trace }: OpenAiOptions = {}): CallService {
  return {
    id: "openai",
    sound: "direct",
    saysResults: "own-words",
    outputRate: 24_000,
    models: { answering: OPENAI_ANSWERING },
    acts: () => ({ pause: true, words: false }),
    languages: () => "auto",
    speeds: () => ({ kind: "words" }),
    voices: async () => OPENAI_VOICES,
    checkKey: async (key, signal) => {
      const verdict = await checkProviderKey({ provider: "openai", key, url: `${apiUrl}/v1`, modelLimit: Infinity }, (url, init) => fetch(url, { ...init, signal }));
      if (!verdict.ok) return { ok: false, reason: verdict.reason === "unreachable" ? "unreachable" : verdict.status === 401 ? "refused" : verdict.status === 403 ? "no-access" : verdict.status === 429 ? "allowance" : "unexpected", ...(verdict.status ? { status: verdict.status } : {}) };
      return verdict.models.includes(OPENAI_ANSWERING.recommended.id) ? { ok: true } : { ok: false, reason: "no-access" };
    },
    open: async (input, on, signal) => {
      const log = traceSince(trace);
      const creating = createSession(apiUrl, input, modelToUse(OPENAI_ANSWERING, input.picks.answering, input.key));
      try {
        const { id, answer } = await unlessStopped(creating, AbortSignal.any([signal, AbortSignal.timeout(OPEN_TIMEOUT_MS)]));
        if (!answer) throw new CallRefused("service", "no answer to the page's offer");
        return await openSocket<CallLine>({
          url: sidebandOf(apiUrl, id),
          headers: { authorization: `Bearer ${input.key}` },
          signal,
          log,
          line: { onOpen: (ws) => {
            const line = new OpenAiLine(ws, answer, { on, log });
            on({ type: "open" });
            return line;
          } },
        });
      } catch (error) {
        void creating.then(({ id }) => closeSession(apiUrl, input.key, id)).catch(() => log("no session was closed"));
        throw error;
      }
    },
  };
}
