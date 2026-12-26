import { randomUUID } from "node:crypto";
import type { WebSocket } from "ws";

import { answer, bodyOf, fileIn, SOUND_SENT_BEFORE_CUT, ON_IT, serveCalls, STAND_IN_KEYS, StandInCall, wireOf, type Message, type ScriptedTurn, type StandIn } from "./call.ts";

export interface StandInAccount {
  agents: Map<string, Message>;
  tools: Map<string, Message>;
  files: Map<string, { mimeType: string; data: string }>;
  agentsAvailable: boolean;
  credits: { character_count: number; character_limit: number } | "key-may-not-read-them";
}

/** Speaks the messages of ElevenLabs' agent socket (https://elevenlabs.io/docs/eleven-agents/api-reference, read 2026-12-25). */
export class ElevenLabsStandInCall extends StandInCall {
  opening: Message | null = null;
  readonly agentId: string;
  private readonly ws: WebSocket;
  private readonly agent: Message;
  private readonly files: StandInAccount["files"];
  private readonly listedButRefused: ReadonlySet<string>;
  private events = 0;
  private spoken = "";

  constructor(ws: WebSocket, agentId: string, agent: Message, files: StandInAccount["files"], script: readonly ScriptedTurn[], listedButRefused: ReadonlySet<string>) {
    super(wireOf(ws), script);
    this.ws = ws;
    this.agentId = agentId;
    this.agent = agent;
    this.files = files;
    this.listedButRefused = listedButRefused;
  }

  giveUp(): void {
    this.tell({ type: "client_error", error_event: { code: 1011, error_name: "internal_error", message: "Something went wrong." } });
  }

  protected personBegan(cut: boolean): void {
    this.tell({ type: "vad_score", vad_score_event: { vad_score: 0.95 } });
    if (!cut) return;
    this.tell({ type: "interruption", interruption_event: { event_id: this.events } });
    this.tell({ type: "audio", audio_event: { audio_base_64: SOUND_SENT_BEFORE_CUT.toString("base64"), event_id: this.events } });
  }

  protected personSaid(words: string): void {
    this.tell({ type: "user_transcript", user_transcription_event: { user_transcript: words, event_id: ++this.events } });
  }

  protected asks(id: string, name: string, args: object): void {
    this.tell({ type: "client_tool_call", client_tool_call: { tool_name: name, tool_call_id: id, parameters: args, expects_response: true } });
  }

  protected voiceBegan(): void {
    this.spoken = "";
  }

  protected voiceSounds(pcm: Buffer): void {
    this.tell({ type: "audio", audio_event: { audio_base_64: pcm.toString("base64"), event_id: ++this.events } });
  }

  protected voiceSaid(sentence: string): void {
    this.spoken = this.spoken ? `${this.spoken} ${sentence}` : sentence;
    this.tell({ type: "agent_response", agent_response_event: { agent_response: this.spoken, event_id: this.events } });
  }

  protected voiceEnded(): void {
    this.tell({ type: "agent_response_complete", agent_response_complete_event: { event_id: this.events } });
  }

  protected take(message: Message): void {
    if (message.user_audio_chunk) return this.hear(Buffer.from(message.user_audio_chunk, "base64"));
    switch (message.type) {
      case "conversation_initiation_client_data": return this.open(message);
      case "user_message": return this.takeTyped(message.text);
      case "multimodal_message":
        this.pictures.push(...message.files.map(({ file_id }: Message) => this.files.get(file_id)));
        return this.takeTyped(message.text.text);
      case "contextual_update":
        this.toldQuietly.push(message.text);
        return;
      case "client_tool_result":
        this.jobsTaken.push(message.tool_call_id);
        if (/under way/i.test(message.result)) this.say(ON_IT);
    }
  }

  private takeTyped(text: string): void {
    if (this.talking) this.startTalking();
    this.personTalking = false;
    this.askedToSay.push(text);
    this.tell({ type: "user_transcript", user_transcription_event: { user_transcript: text, event_id: ++this.events } });
    this.say("Here is what came back.");
  }

  private open(message: Message): void {
    const wants = message.conversation_config_override ?? {}, allows = this.agent.platform_settings?.overrides?.conversation_config_override ?? {};
    const refused = Object.entries(wants).flatMap(([part, fields]) => Object.keys(fields as object).filter((field) => !allows[part]?.[field]));
    if (refused.length) return this.ws.close(1008, `Override for field '${refused[0]}' is not allowed by config.`);
    const { language: first = "en" } = this.agent.conversation_config?.agent ?? {}, { language = first } = wants.agent ?? {};
    if (language !== first && !this.agent.conversation_config?.language_presets?.[language]) return this.ws.close(1008, `Language '${language}' is not supported by this agent.`);
    this.opening = message;
    this.openingInstructions = wants.agent?.prompt?.prompt ?? "";
    this.tell({ type: "conversation_initiation_metadata", conversation_initiation_metadata_event: {
      conversation_id: "conv_1",
      agent_output_audio_format: this.agent.conversation_config?.tts?.agent_output_audio_format ?? "pcm_16000",
      user_input_audio_format: this.agent.conversation_config?.asr?.user_input_audio_format ?? "pcm_16000",
    } });
    if (MODELS_REFUSED.test(wants.tts?.model_id) || this.listedButRefused.has(this.agent.conversation_config?.tts?.model_id)) return this.ws.close(1008, "Invalid message received");
    this.tell({ type: "ping", ping_event: { event_id: ++this.events, ping_ms: 40 } });
  }
}

/** ElevenLabs closes a call that asks for one of these in its opening, although its published schema lists them (seen 2026-12-26). */
const MODELS_REFUSED = /^eleven_(flash|turbo|multilingual)_/;
/** The shape of elevenlabs.io/docs/api-reference/llm/list, read 2026-12-26. */
const ANSWERING_MODELS = [
  { llm: "gpt-4o-mini", is_checkpoint: false, deprecation_info: { llm: "gpt-4o-mini", is_deprecated: true } },
  { llm: "gpt-5.5", is_checkpoint: false, deprecation_info: { llm: "gpt-5.5", is_deprecated: false } },
  { llm: "gpt-5.5-2026-04-23", is_checkpoint: true },
  { llm: "claude-sonnet-5-5", is_checkpoint: false, supports_image_input: true, deprecation_info: null },
  { llm: "glm-52", is_checkpoint: false, supports_image_input: false },
  { llm: "custom-llm", is_checkpoint: false },
];
const NOT_AVAILABLE = "The AI agent you are trying to reach is not available.";
const QUOTA_SPENT = "This request exceeds your quota limit.";

export async function startElevenLabsStandIn(script: readonly ScriptedTurn[] = []): Promise<StandIn<ElevenLabsStandInCall> & { account: StandInAccount }> {
  const account: StandInAccount = { agents: new Map(), tools: new Map(), files: new Map(), agentsAvailable: true, credits: { character_count: 1_200, character_limit: 64_469 } };
  const listedButRefused = new Set<string>();
  const signed = new Map<string, { agentId: string; key: string }>();
  let origin = "";
  const signedIn = (url: URL) => signed.get(url.searchParams.get("token") ?? "");

  const service = await serveCalls({
    listedButRefused,
    keyIn: (request, url) => {
      const key = url.pathname === "/convai" ? signedIn(url)?.key : request.headers["xi-api-key"] as string | undefined;
      return key === STAND_IN_KEYS.empty && url.pathname !== "/convai" ? STAND_IN_KEYS.good : key;
    },
    http: async (request, response, url) => {
      if (request.method === "POST" && url.pathname === "/v1/convai/conversations/conv_1/files") {
        const file = await fileIn(request), file_id = `file_${account.files.size + 1}`;
        account.files.set(file_id, { mimeType: file.type, data: Buffer.from(await file.arrayBuffer()).toString("base64") });
        return answer(response, 200, { file_id });
      }
      const [, kind, id] = /^\/v1\/convai\/(agents|tools|conversation)(?:\/([\w-]+))?$/.exec(url.pathname) ?? [];
      if (url.pathname === "/v1/voices") return answer(response, 200, { voices: [{ voice_id: "rachel", name: "Rachel", description: "Calm", preview_url: "https://storage.googleapis.com/eleven-public-prod/rachel.mp3" }, { voice_id: "adam", name: "Adam", preview_url: null }] });
      if (url.pathname === "/v1/convai/llm/list") return answer(response, 200, { llms: ANSWERING_MODELS, default_deprecation_config: {} });
      if (url.pathname === "/v1/user/subscription") return account.credits === "key-may-not-read-them" ? answer(response, 401, { detail: { status: "missing_permissions" } }) : answer(response, 200, { tier: "starter", status: "active", ...account.credits });
      if (kind === "conversation" && id === "get-signed-url") {
        const agentId = url.searchParams.get("agent_id") ?? "";
        if (!account.agents.has(agentId)) return answer(response, 404, { detail: { status: "agent_not_found" } });
        const token = randomUUID();
        signed.set(token, { agentId, key: String(request.headers["xi-api-key"]) });
        return answer(response, 200, { signed_url: `${origin}/convai?agent_id=${agentId}&token=${token}` });
      }
      if (request.method === "GET" && kind === "agents" && !id) {
        const all = [...account.agents].map(([agent_id, { name }]) => ({ agent_id, name }));
        const from = Number(url.searchParams.get("cursor") ?? 0), until = from + 2;
        return answer(response, 200, { agents: all.slice(from, until), has_more: until < all.length, next_cursor: until < all.length ? String(until) : null });
      }
      if (request.method === "POST" && kind === "agents" && id === "create") {
        const agent_id = `agent_${randomUUID()}`;
        account.agents.set(agent_id, await bodyOf(request));
        return answer(response, 200, { agent_id });
      }
      if (request.method === "POST" && kind === "tools") {
        const tool = `tool_${randomUUID()}`, body = await bodyOf(request);
        account.tools.set(tool, body);
        return answer(response, 200, { id: tool, ...body });
      }
      const shelf = kind === "agents" ? account.agents : kind === "tools" ? account.tools : undefined, found = id ? shelf?.get(id) : undefined;
      if (!shelf || !id || !found) return answer(response, 404, { detail: { status: "not_found" } });
      if (request.method === "PATCH") {
        const change = await bodyOf(request);
        // The shape of its published 422 answer (elevenlabs.io/docs/eleven-agents/api-reference/agents/update, read 2026-12-26).
        if (listedButRefused.has(change.conversation_config?.agent?.prompt?.llm)) return answer(response, 422, { detail: [{ type: "enum", loc: ["body", "conversation_config", "agent", "prompt", "llm"], msg: "Input should be a listed model" }] });
        shelf.set(id, { ...found, ...change });
        return answer(response, 200, change);
      }
      if (request.method !== "DELETE") return answer(response, 200, found);
      shelf.delete(id);
      answer(response, 200);
    },
    opens: (url) => url.pathname === "/convai",
    refuseAfterOpening: (ws) => ws.close(1002, QUOTA_SPENT),
    call: (ws, url) => {
      const { agentId } = signedIn(url)!, { agentsAvailable, credits } = account;
      if (!agentsAvailable || (credits !== "key-may-not-read-them" && credits.character_count >= credits.character_limit)) ws.close(3000, NOT_AVAILABLE);
      return new ElevenLabsStandInCall(ws, agentId, account.agents.get(agentId)!, account.files, script, listedButRefused);
    },
    env: ({ http, ws }) => {
      origin = ws;
      return { TAKO_ELEVENLABS_CALLS_API: `${http}/v1` };
    },
  });
  return { ...service, account };
}

export function addOwnAgent({ agents, tools }: StandInAccount, name: string, without?: "private" | "voice" | "instructions" | "job-tool" | "sound" | "speed" | "language"): string {
  const id = `own_${agents.size + 1}`, tool = `own_tool_${tools.size + 1}`;
  tools.set(tool, { tool_config: { type: "client", name: without === "job-tool" ? "look_up" : "delegate", expects_response: true } });
  agents.set(id, {
    name,
    conversation_config: {
      agent: { language: "en", prompt: { prompt: "Be helpful.", tool_ids: [tool] } },
      language_presets: { de: { overrides: {} }, "pt-br": { overrides: {} } },
      tts: { model_id: "eleven_flash_v2_5", agent_output_audio_format: without === "sound" ? "ulaw_8000" : "pcm_16000" },
      asr: { user_input_audio_format: "pcm_16000" },
    },
    platform_settings: {
      auth: { enable_auth: without !== "private" },
      overrides: { conversation_config_override: {
        agent: { language: without !== "language", prompt: { prompt: without !== "instructions" } },
        tts: { voice_id: without !== "voice", speed: without !== "speed" },
      } },
    },
  });
  return id;
}
