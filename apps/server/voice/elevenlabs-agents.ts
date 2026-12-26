import type { ElevenLabsAgent, ElevenLabsAgentNeed, ElevenLabsAgentRefusal, ElevenLabsAgentState } from "../../../packages/shared/voice-services.ts";
import type { VoiceConfig } from "./config.ts";
import { ELEVENLABS_ANSWERS_WITH, ELEVENLABS_VOICE } from "./elevenlabs-models.ts";
import { DELEGATE, END_CALL } from "./job-tools.ts";
import { ELEVENLABS_LANGUAGES } from "./languages.ts";

export const AGENT_NAME = "Tako";
/** elevenlabs.io/docs/eleven-agents/customization/voice/speed-control, read 2026-12-26: v3, v4 and v4 Turbo take no speed. */
const TAKES_SPEED = /^eleven_flash_/;
const ANSWER_MS = 10_000;
const LONGEST_CALL_S = 7_200;
const PAGE_SIZE = 100;
const MAX_PAGES = 10;

type Trouble = Exclude<ElevenLabsAgentRefusal["reason"], "not-ready">;

export class AgentTrouble extends Error {
  readonly why: Trouble;
  /** Security: ElevenLabs' own words, never for a log. */
  readonly answer: string;
  constructor(why: Trouble, answer = "") {
    super(`ElevenLabs: ${why}`);
    this.name = "AgentTrouble";
    this.why = why;
    this.answer = answer;
  }
}

const troubleOf = (status: number, body: string): Trouble =>
  status === 401 ? /missing_permissions/.test(body) ? "no-access" : "key"
    : status === 403 ? "no-access"
      : status === 404 ? "gone"
        : status === 402 || status === 429 || /quota/i.test(body) ? "allowance"
          : "service";

interface AgentAnswer {
  name?: string;
  conversation_config?: {
    agent?: { language?: string; prompt?: { llm?: string; tool_ids?: string[] } };
    language_presets?: Record<string, object>;
    tts?: { model_id?: string; agent_output_audio_format?: string };
    asr?: { user_input_audio_format?: string; keywords?: string[] };
    turn?: { turn_eagerness?: string };
    conversation?: { file_input?: { enabled?: boolean } };
  };
  platform_settings?: {
    auth?: { enable_auth?: boolean };
    overrides?: { conversation_config_override?: { agent?: { language?: boolean; prompt?: { prompt?: boolean } }; tts?: { voice_id?: boolean; speed?: boolean } } };
  };
}

export interface AgentSetup { answering: string | undefined; voice: string | undefined; pause: string; words: readonly string[] }

export interface AgentFacts {
  name: string;
  needs: ElevenLabsAgentNeed[];
  setsSpeed: boolean;
  setsLanguage: boolean;
  callLanguages: readonly string[];
  setup: AgentSetup;
  toolIds: readonly string[];
  oldJobTool: string | undefined;
  takesFiles: boolean;
}

type Saved = Pick<VoiceConfig, "elevenLabsUses" | "elevenLabsTako" | "elevenLabsOwn">;

export interface ElevenLabsAgentsDeps {
  apiUrl: string;
  key(): string;
  saved(): Saved;
  save(patch: Saved): Promise<unknown>;
}

export interface AgentInUse { whose: "tako" | "own"; id: string; setsSpeed: boolean }

export function agentInUse({ elevenLabsUses, elevenLabsTako, elevenLabsOwn }: Saved): AgentInUse | null {
  if (elevenLabsUses === "tako" && elevenLabsTako) return { whose: "tako", id: elevenLabsTako.agentId, setsSpeed: false };
  if (elevenLabsUses === "own" && elevenLabsOwn) return { whose: "own", id: elevenLabsOwn.agentId, setsSpeed: elevenLabsOwn.setsSpeed };
  return null;
}

async function ask<Answer>(apiUrl: string, key: string, method: "GET" | "POST" | "PATCH" | "DELETE", path: string, { body, signal = AbortSignal.timeout(ANSWER_MS) }: { body?: object; signal?: AbortSignal } = {}): Promise<Answer> {
  let response: Response, text: string;
  try {
    response = await fetch(`${apiUrl}/convai${path}`, {
      method, redirect: "error", signal,
      headers: { "xi-api-key": key, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    text = await response.text();
  } catch {
    throw new AgentTrouble("network");
  }
  if (!response.ok) throw new AgentTrouble(troubleOf(response.status, text), text);
  try { return (text ? JSON.parse(text) : {}) as Answer; }
  catch { throw new AgentTrouble("service"); }
}

export async function signedAddress(apiUrl: string, key: string, agentId: string, signal: AbortSignal): Promise<string> {
  const { signed_url: address } = await ask<{ signed_url?: string }>(apiUrl, key, "GET", `/conversation/get-signed-url?agent_id=${encodeURIComponent(agentId)}`, { signal });
  if (!address) throw new AgentTrouble("service");
  return address;
}

export async function factsOf(apiUrl: string, key: string, agentId: string, signal?: AbortSignal): Promise<AgentFacts> {
  const { name = "", conversation_config: config, platform_settings: platform } = await ask<AgentAnswer>(apiUrl, key, "GET", `/agents/${encodeURIComponent(agentId)}`, { signal });
  const allows = platform?.overrides?.conversation_config_override;
  const toolIds = config?.agent?.prompt?.tool_ids ?? [];
  const jobTool = await jobToolOf(apiUrl, key, toolIds, signal);
  const formats = [config?.tts?.agent_output_audio_format, config?.asr?.user_input_audio_format];
  const needs: Array<ElevenLabsAgentNeed | false> = [
    platform?.auth?.enable_auth !== true && "private",
    allows?.tts?.voice_id !== true && "voice",
    allows?.agent?.prompt?.prompt !== true && "instructions",
    !jobTool && "job-tool",
    formats.some((format) => format?.startsWith("ulaw")) && "sound",
  ];
  const setsLanguage = allows?.agent?.language === true;
  return {
    name,
    needs: needs.filter((need) => need !== false),
    setsSpeed: allows?.tts?.speed === true && TAKES_SPEED.test(config?.tts?.model_id ?? ""),
    setsLanguage,
    callLanguages: [config?.agent?.language ?? "en", ...(setsLanguage ? Object.keys(config?.language_presets ?? {}) : [])],
    setup: { answering: config?.agent?.prompt?.llm, voice: config?.tts?.model_id, pause: config?.turn?.turn_eagerness ?? "normal", words: config?.asr?.keywords ?? [] },
    toolIds,
    oldJobTool: jobTool && jobTool.description !== DELEGATE.description ? jobTool.id : undefined,
    takesFiles: config?.conversation?.file_input?.enabled !== false,
  };
}

async function jobToolOf(apiUrl: string, key: string, toolIds: readonly string[], signal?: AbortSignal): Promise<{ id: string; description?: string } | undefined> {
  const tools = await Promise.all(toolIds.map(async (id) => ({
    id, ...(await ask<{ tool_config?: { type?: string; name?: string; description?: string; expects_response?: boolean } }>(apiUrl, key, "GET", `/tools/${encodeURIComponent(id)}`, { signal })).tool_config,
  })));
  return tools.find(({ type, name, expects_response: answers }) => type === "client" && name === DELEGATE.name && answers === true);
}

const clientTool = ({ name, description, parameters }: typeof DELEGATE | typeof END_CALL) => ({
  tool_config: { type: "client", name, description, parameters, expects_response: true, pre_tool_speech: "off" },
});

const AS_MADE: AgentSetup = { answering: ELEVENLABS_ANSWERS_WITH.id, voice: ELEVENLABS_VOICE.recommended.id, pause: "normal", words: [] };

const takoAgent = (toolIds: readonly string[], { answering, voice, pause, words }: AgentSetup) => ({
  name: AGENT_NAME,
  conversation_config: {
    agent: {
      first_message: "",
      language: "en",
      prompt: {
        prompt: "You take calls for the Tako app, which brings the instructions of each call with it.",
        llm: answering,
        tool_ids: toolIds,
        built_in_tools: { language_detection: { type: "system", name: "language_detection", description: "", params: { system_tool_type: "language_detection" } } },
      },
    },
    language_presets: Object.fromEntries(ELEVENLABS_LANGUAGES.filter((code) => code !== "en").map((code) => [code, { overrides: {} }])),
    tts: { model_id: voice, agent_output_audio_format: "pcm_24000" },
    asr: { user_input_audio_format: "pcm_16000", keywords: words },
    turn: { turn_eagerness: pause },
    conversation: {
      max_duration_seconds: LONGEST_CALL_S,
      client_events: ["conversation_initiation_metadata", "ping", "audio", "interruption", "user_transcript", "agent_response", "agent_response_correction", "agent_chat_response_part", "agent_response_complete", "client_tool_call", "vad_score"],
    },
  },
  platform_settings: {
    auth: { enable_auth: true },
    overrides: { conversation_config_override: { agent: { first_message: true, language: true, prompt: { prompt: true } }, tts: { voice_id: true } } },
    privacy: { record_voice: false, retention_days: 1 },
  },
});

export async function setUpTakoAgent(apiUrl: string, key: string, agentId: string, { toolIds }: AgentFacts, setup: AgentSetup, signal: AbortSignal): Promise<void> {
  await ask(apiUrl, key, "PATCH", `/agents/${encodeURIComponent(agentId)}`, { body: takoAgent(toolIds, setup), signal });
}

export async function addFile(apiUrl: string, key: string, conversation: string, file: File, signal: AbortSignal): Promise<string> {
  const body = new FormData();
  body.append("file", file);
  const response = await fetch(`${apiUrl}/convai/conversations/${encodeURIComponent(conversation)}/files`, { method: "POST", redirect: "error", signal, headers: { "xi-api-key": key }, body });
  const { file_id: id } = response.ok ? await response.json() as { file_id?: string } : {};
  if (!id) throw new AgentTrouble("service");
  return id;
}

export async function renewJobTool(apiUrl: string, key: string, toolId: string, signal: AbortSignal): Promise<void> {
  await ask(apiUrl, key, "PATCH", `/tools/${encodeURIComponent(toolId)}`, { body: clientTool(DELEGATE), signal });
}

export interface ElevenLabsAgents {
  list(): Promise<ElevenLabsAgent[]>;
  state(): Promise<ElevenLabsAgentState>;
  use(choice: { whose: "tako" } | { whose: "own"; id: string }): Promise<ElevenLabsAgentState>;
  stop(): Promise<ElevenLabsAgentState>;
  removeTako(): Promise<ElevenLabsAgentState>;
}

export function createElevenLabsAgents({ apiUrl, key, saved, save }: ElevenLabsAgentsDeps): ElevenLabsAgents {
  const facts = (agentId: string) => factsOf(apiUrl, key(), agentId);
  const notReady = (needs: readonly ElevenLabsAgentNeed[]): ElevenLabsAgentRefusal => ({ ok: false, reason: "not-ready", needs });
  const refusalIn = (error: unknown): ElevenLabsAgentRefusal => {
    if (error instanceof AgentTrouble) return { ok: false, reason: error.why };
    throw error;
  };
  let last: Promise<unknown> = Promise.resolve();
  const oneChangeAtATime = (change: () => Promise<ElevenLabsAgentRefusal | void>): Promise<ElevenLabsAgentState> => {
    const next = last.then(async () => {
      const refused = await change().catch(refusalIn);
      return { ...await state(), ...(refused ? { refused } : {}) };
    });
    last = next.catch(() => {});
    return next;
  };

  const drop = async (path: string) => {
    try { await ask(apiUrl, key(), "DELETE", path); }
    catch (error) { if (!(error instanceof AgentTrouble && error.why === "gone")) throw error; }
  };
  const dropTako = async ({ agentId, toolIds }: { agentId: string; toolIds: readonly string[] }) => {
    await drop(`/agents/${encodeURIComponent(agentId)}`);
    for (const id of toolIds) await drop(`/tools/${encodeURIComponent(id)}`);
  };

  const makeTako = async () => {
    const toolIds: string[] = [];
    try {
      for (const tool of [DELEGATE, END_CALL]) toolIds.push((await ask<{ id: string }>(apiUrl, key(), "POST", "/tools", { body: clientTool(tool) })).id);
      const { agent_id: agentId } = await ask<{ agent_id: string }>(apiUrl, key(), "POST", "/agents/create", { body: takoAgent(toolIds, AS_MADE) });
      return { agentId, toolIds };
    } catch (error) {
      await Promise.allSettled(toolIds.map((id) => drop(`/tools/${encodeURIComponent(id)}`)));
      throw error;
    }
  };

  const isUpToDate = ({ callLanguages }: AgentFacts): boolean => ELEVENLABS_LANGUAGES.every((code) => callLanguages.includes(code));
  const takoIsFine = async (agentId: string): Promise<boolean> => {
    try {
      const found = await facts(agentId);
      return !found.needs.length && isUpToDate(found);
    }
    catch (error) {
      if (error instanceof AgentTrouble && error.why === "gone") return false;
      throw error;
    }
  };

  const stillThere = async (agentId: string): Promise<boolean> => {
    try {
      await facts(agentId);
      return true;
    } catch (error) {
      return refusalIn(error).reason !== "gone";
    }
  };

  const state = async (): Promise<ElevenLabsAgentState> => {
    const now = saved(), used = agentInUse(now), made = now.elevenLabsTako;
    const takoUnused = async () => Boolean(made) && await stillThere(made!.agentId);
    if (!used) return { agent: null, takoAgent: await takoUnused() };
    const { whose, id } = used;
    const known = whose === "tako" ? AGENT_NAME : now.elevenLabsOwn!.name;
    let found: AgentFacts;
    try {
      found = await facts(id);
    } catch (error) {
      const check = refusalIn(error);
      return { agent: { whose, id, name: known }, check, takoAgent: whose === "tako" ? check.reason !== "gone" : await takoUnused() };
    }
    return { agent: { whose, id, name: found.name || known }, check: found.needs.length ? notReady(found.needs) : { ok: true }, ...(whose === "tako" && !isUpToDate(found) ? { outdated: true } : {}), takoAgent: whose === "tako" || await takoUnused() };
  };

  return {
    list: async () => {
      const agents: ElevenLabsAgent[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const query = new URLSearchParams({ page_size: String(PAGE_SIZE), archived: "false", ...(cursor ? { cursor } : {}) });
        const answer = await ask<{ agents?: Array<{ agent_id: string; name: string }>; has_more?: boolean; next_cursor?: string | null }>(apiUrl, key(), "GET", `/agents?${query}`);
        agents.push(...(answer.agents ?? []).map(({ agent_id: id, name }) => ({ id, name })));
        if (!answer.has_more || !answer.next_cursor) break;
        cursor = answer.next_cursor;
      }
      return agents.filter(({ id }) => id !== saved().elevenLabsTako?.agentId);
    },
    state,
    use: (choice) => oneChangeAtATime(async () => {
      if (choice.whose === "own") {
        const { name, needs, setsSpeed } = await facts(choice.id);
        if (needs.length) return notReady(needs);
        await save({ elevenLabsUses: "own", elevenLabsOwn: { agentId: choice.id, name: name.slice(0, 200), setsSpeed } });
        return;
      }
      const made = saved().elevenLabsTako;
      if (made && await takoIsFine(made.agentId)) {
        await save({ elevenLabsUses: "tako" });
        return;
      }
      if (made) await dropTako(made);
      const fresh = await makeTako();
      try { await save({ elevenLabsTako: fresh, elevenLabsUses: "tako" }); }
      catch (error) {
        await dropTako(fresh);
        throw error;
      }
    }),
    stop: () => oneChangeAtATime(async () => { await save({ elevenLabsUses: null, elevenLabsOwn: null }); }),
    removeTako: () => oneChangeAtATime(async () => {
      const { elevenLabsTako: made, elevenLabsUses } = saved();
      if (!made) return;
      await dropTako(made);
      await save({ elevenLabsTako: null, ...(elevenLabsUses === "tako" ? { elevenLabsUses: null } : {}) });
    }),
  };
}
