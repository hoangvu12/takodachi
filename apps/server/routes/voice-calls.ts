import type { IncomingMessage } from "node:http";
import { z } from "zod";

import type { CallStartRefusal, CallTurn } from "../../../packages/shared/voice-call.ts";
import { VOICE_LANGUAGE_CODES } from "../../../packages/shared/voice-chat.ts";
import { DICTATION_SERVICE_IDS, VOICE_SERVICE_IDS, MODEL_USES, type ElevenLabsAgent, type KeyVerdict, type Voice, type VoiceModels, type VoiceServiceId, type VoiceServiceStatus, type VoiceSettings } from "../../../packages/shared/voice-services.ts";
import type { CardSealer } from "../card-seal.ts";
import type { RequestAuth } from "../request-auth.ts";
import { unsealFields } from "../sealed-fields.ts";
import { modelPickChangesSchema, pauseSchema, wordsSchema } from "../voice/config.ts";
import type { CallService } from "../voice/contract.ts";
import { CallBusyError, CallSignedOutError, CallTroubleError } from "../voice/call-errors.ts";
import type { CallController } from "../voice/controller.ts";
import type { DictationService } from "../voice/dictation/contract.ts";
import { modelsOn, shelfOf, troubleIn, type Shelves } from "../voice/models.ts";
import { PASS, type RouteContext, type RouteHandler } from "./table.ts";

const SERVICE_ANSWER_MS = 10_000;
const MAX_OFFER_BYTES = 64 * 1024;

export interface VoiceCallRouteDeps extends Shelves {
  calls: Pick<CallController, "start" | "end" | "current" | "deviceRevoked">;
  resolveTarget(botId: string, threadId: string | undefined): { botId: string; botName: string; threadId: string } | null;
  services: readonly CallService[];
  dictation: readonly DictationService[];
  serviceStatus(admin: boolean): VoiceServiceStatus[];
  ownAgent(id: VoiceServiceId): ElevenLabsAgent | null;
  saveSettings(patch: VoiceSettingsPatch): Promise<VoiceSettings>;
  words(place: { threadId: string; callId: string }): CallTurn[];
  /** Security: a bot's shell reaches this server too, and what was said on a call is for people only. */
  byPerson(auth: RequestAuth, req: IncomingMessage): boolean;
  sealer: CardSealer;
}

const id = z.string().regex(/^[\w-]{1,120}$/);
const verbatimOffer = z.string().min(1).refine((offer) => Buffer.byteLength(offer) <= MAX_OFFER_BYTES);
const startBody = z.object({
  botId: id,
  threadId: id.optional(),
  client: z.enum(["desktop", "web", "ios", "android"]),
  offer: verbatimOffer.optional(),
  callId: id.optional(),
}).strict();
const endBody = z.object({ callId: id }).strict();
const settingsBody = z.object({
  callService: z.enum([...VOICE_SERVICE_IDS, "local"]),
  dictationService: z.enum(DICTATION_SERVICE_IDS),
  language: z.enum(VOICE_LANGUAGE_CODES),
  readTypedReplies: z.boolean(),
  idleMinutes: z.number().int().min(1).max(60),
  models: modelPickChangesSchema,
  pause: pauseSchema,
  words: wordsSchema,
}).partial().strict();
export type VoiceSettingsPatch = z.output<typeof settingsBody>;
const checkBody = z.object({ key: z.string().trim().min(1).max(4_096).optional() }).strict();

const DEVICE_ID = /^[\w-]{1,128}$/;
const VOICES = /^\/api\/voice\/services\/([\w-]+)\/voices$/;
const MODELS = /^\/api\/voice\/services\/([\w-]+)\/models\/(\w+)$/;
const CHECK = /^\/api\/voice\/services\/([\w-]+)\/check$/;
const WORDS = /^\/api\/voice\/call\/([\w-]{1,120})\/words$/;

/** The companion sends its own id for the phone that authenticated, never one the phone chose. */
function companionDevice(req: IncomingMessage): string | undefined {
  if (req.headers["x-tako-companion"] !== "1") return undefined;
  const device = req.headers["x-tako-companion-device"];
  return typeof device === "string" && DEVICE_ID.test(device) ? device : undefined;
}

async function bodyOf(req: IncomingMessage, readBody: RouteContext["readBody"]): Promise<unknown> {
  try { return await readBody(req); }
  catch { return undefined; }
}

async function voicesOf(service: CallService, key: string): Promise<{ voices: readonly Voice[] } | { trouble: "key" | "network" | "service" }> {
  try { return { voices: await service.voices(key, AbortSignal.timeout(SERVICE_ANSWER_MS)) }; }
  catch (error) { return { trouble: troubleIn(error) }; }
}

export function createVoiceCallRoutes(deps: VoiceCallRouteDeps): RouteHandler {
  return async ({ req, res, path, url, method, auth, json, readBody }) => {
    if (method === "POST" && path === "/api/voice/call/start") {
      const parsed = startBody.safeParse(await bodyOf(req, readBody));
      if (!parsed.success) return json(res, 400, { error: "The call request was not valid." });
      const { client, offer, callId } = parsed.data;
      const target = deps.resolveTarget(parsed.data.botId, parsed.data.threadId);
      if (!target) return json(res, 404, { error: "That bot or chat does not exist." });
      try {
        const device = companionDevice(req);
        const started = await deps.calls.start({ auth, ...(device ? { device } : {}), ...target, client, ...(offer ? { offer } : {}), ...(callId ? { callId } : {}) });
        return json(res, "next" in started ? 200 : 201, started);
      } catch (error) {
        if (error instanceof CallBusyError) return json(res, 409, { error: error.message, trouble: "busy", activeCall: error.call });
        if (error instanceof CallTroubleError) {
          const { message, trouble, service, language, refusedModel } = error;
          const refusal: CallStartRefusal = { error: message, trouble, ...(service ? { service } : {}), ...(language ? { language } : {}), ...(refusedModel ? { refusedModel } : {}) };
          return json(res, trouble === "nothing-set-up" ? 409 : 502, refusal);
        }
        if (error instanceof CallSignedOutError) return json(res, 401, { error: error.message });
        throw error;
      }
    }

    if (method === "GET" && path === "/api/voice/call") return json(res, 200, { call: deps.calls.current() });

    if (method === "POST" && path === "/api/voice/call/end") {
      const parsed = endBody.safeParse(await bodyOf(req, readBody));
      if (!parsed.success) return json(res, 400, { error: "The request was not valid." });
      const call = deps.calls.end(parsed.data.callId);
      return call ? json(res, 200, { call }) : json(res, 404, { error: "That call is not running." });
    }

    const callId = method === "GET" ? WORDS.exec(path)?.[1] : undefined;
    if (callId) {
      const threadId = id.safeParse(url.searchParams.get("threadId"));
      if (!threadId.success) return json(res, 400, { error: "The request was not valid." });
      if (!deps.byPerson(auth, req)) return json(res, 403, { error: "What was said on a call is for people only." });
      return json(res, 200, { turns: deps.words({ threadId: threadId.data, callId }) });
    }

    if (method === "POST" && path === "/api/voice/device-revoked") {
      if (req.headers["x-tako-companion"] !== "1") return json(res, 403, { error: "Only the phone companion can report an unpaired phone." });
      const device = companionDevice(req);
      if (!device) return json(res, 400, { error: "The unpaired phone was not named." });
      return json(res, 200, { call: deps.calls.deviceRevoked(device) });
    }

    if (method === "PATCH" && path === "/api/voice/settings") {
      const parsed = settingsBody.safeParse(await bodyOf(req, readBody));
      if (!parsed.success) return json(res, 400, { error: "Those voice settings are not valid." });
      if (!Object.keys(parsed.data).length) return json(res, 400, { error: "nothing to save" });
      return json(res, 200, { voice: await deps.saveSettings(parsed.data) });
    }

    if (method === "GET" && path === "/api/voice/services") return json(res, 200, { services: deps.serviceStatus(auth.scopes.includes("admin")) });

    const serviceNamed = (name: string) => deps.services.find((one) => one.id === name);
    const voicesFor = method === "GET" ? VOICES.exec(path)?.[1] : undefined;
    if (voicesFor) {
      const service = serviceNamed(voicesFor);
      if (!service) return json(res, 404, { error: "There is no such call service." });
      const key = deps.key(service.id);
      return key ? json(res, 200, await voicesOf(service, key)) : json(res, 409, { error: "No key is saved for this service.", trouble: "nothing-set-up" });
    }
    const [, modelsFor, useNamed] = method === "GET" ? MODELS.exec(path) ?? [] : [];
    if (modelsFor) {
      const service = serviceNamed(modelsFor), use = MODEL_USES.find((one) => one === useNamed);
      const shelf = use && shelfOf(deps, modelsFor, use);
      if (!service || !use || !shelf) return json(res, 404, { error: "There are no such models to pick from." });
      const setInAgent = use === "hearing" ? null : deps.ownAgent(service.id);
      if (setInAgent) return json(res, 200, { setInAgent } satisfies VoiceModels);
      const key = deps.key(service.id);
      if (!key) return json(res, 409, { error: "No key is saved for this service.", trouble: "nothing-set-up" });
      return json(res, 200, await modelsOn(shelf, deps.picks(service.id)[use], key, AbortSignal.timeout(SERVICE_ANSWER_MS)));
    }
    const checked = method === "POST" ? CHECK.exec(path)?.[1] : undefined;
    if (checked) {
      const service = serviceNamed(checked);
      if (!service) return json(res, 404, { error: "There is no such call service." });
      const body = z.record(z.string(), z.unknown()).safeParse(await bodyOf(req, readBody));
      const opened = await unsealFields(body.data ?? {}, { auth, sealer: deps.sealer, purpose: "key.test", target: ["voice", service.id], fields: ["key"] });
      if (!opened.ok) return json(res, opened.status, opened.body);
      const parsed = checkBody.safeParse(opened.body);
      const key = parsed.success ? parsed.data.key ?? deps.key(service.id) : "";
      if (!key) return json(res, 400, { error: "Paste a key to check." });
      const verdict: KeyVerdict = await service.checkKey(key, AbortSignal.timeout(SERVICE_ANSWER_MS));
      return json(res, 200, verdict);
    }
    return PASS;
  };
}
