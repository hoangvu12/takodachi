// Privacy invariants: the helper model is unset by default, never replaces an engine that can write the job itself, and
// never writes for a bot whose own engine is disallowed or whose helperModel switch is anything but absent or true.
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { helperModelAllowed } from "../../packages/shared/wire.ts";
import type { ProviderInstance, SmallModelFallback, TextGenerationOptions } from "./contracts.ts";
import { refusesModel } from "./quick-model-fallback.ts";
import { fastModelFor } from "./turn-route.ts";
import type { UsageRow, UsageTrigger } from "./usage-ledger.ts";

/** config.json `helper`: a connected instance and optionally one of its models. Stored config only, so a settings
 * request cannot set it; a mistyped entry reads as no helper rather than costing the whole config. */
export const helperStoredShape = {
  helper: z.object({
    instanceId: z.string().trim().max(200).optional(),
    model: z.string().trim().max(500).optional(),
  }).optional().catch(undefined),
};
export interface HelperConfig {
  helper?: { instanceId?: string; model?: string };
}

/** Goes into a CLI's argv: never a leading dash, no space or control character. */
const HELPER_MODEL_ID = /^[A-Za-z0-9][\x21-\x7e]*$/;

/** TAKO_HELPER_INSTANCE / TAKO_HELPER_MODEL win over the file; an empty TAKO_HELPER_INSTANCE switches a saved helper off.
 * An invalid model switches the helper off rather than writing with a model the person did not name. */
export function helperSelection(cfg: HelperConfig, env: Record<string, string | undefined> = process.env): { instanceId: string; model?: string } | null {
  const instanceId = (env.TAKO_HELPER_INSTANCE ?? cfg.helper?.instanceId)?.trim();
  if (!instanceId) return null;
  const model = (env.TAKO_HELPER_MODEL ?? cfg.helper?.model)?.trim();
  if (!model) return { instanceId };
  return HELPER_MODEL_ID.test(model) ? { instanceId, model } : null;
}

/** "turn-beat": the short ack and progress lines sent while a turn works (turn-beats.ts), on the engine's quick model. */
/** "new-chat-greeting": the bot's first line in a chat the person opened (new-chat-greeting.ts), on the engine's quick model. */
/** "thread-title": a conversation's title from its first message, on the engine's quick model. */
export type SideJob = "compaction" | "setup-suggestions" | "status-reply" | "turn-beat" | "side-reply" | "new-chat-greeting" | "thread-title" | "import-schedule" | "call-gist" | "call-task";

export type SideJobInstance = Pick<ProviderInstance, "instanceId" | "driverKind" | "enabled" | "generateText" | "generateMemoryText" | "models" | "quickModelsUsable">;

export interface SideJobBot {
  id: string;
  name: string;
  threadId: string;
  modelSelection: { instanceId: string; model?: string };
  helperModel?: boolean;
}

export interface SideJobText {
  via: "engine" | "helper";
  generateText: (prompt: string, options?: Pick<TextGenerationOptions, "signal" | "timeoutMs" | "toolFree">) => Promise<string>;
}

export interface SideJobsDeps {
  bot: (botId: string) => SideJobBot | null | undefined;
  instance: (instanceId: string) => SideJobInstance | null | undefined;
  helper: () => { instanceId: string; model?: string } | null;
  /** Small models each engine instance refused, kept across restarts. */
  smallModels: { refused(instanceId: string): ReadonlySet<string>; remember(instanceId: string, model: string): void };
  book: (row: Omit<UsageRow, "at" | "costSource">, tokensReported: boolean) => void;
  log?: (line: string) => void;
}

export interface SideJobs {
  /** Null when nobody can write it and the job keeps its fallback. `at.instance`: the conversation's engine, for the summary. */
  text(job: SideJob, botId: string, at?: { instance?: SideJobInstance; conversationModel?: string }): SideJobText | null;
}

type TextCall = (prompt: string, options?: TextGenerationOptions) => Promise<string>;

const WAITED_ON_JOBS: ReadonlySet<SideJob> = new Set(["compaction", "setup-suggestions", "status-reply", "new-chat-greeting", "thread-title", "import-schedule", "call-gist", "call-task"]);

function ownCall(job: SideJob, instance: SideJobInstance): TextCall | undefined {
  const call = WAITED_ON_JOBS.has(job) ? instance.generateText : instance.generateText ?? instance.generateMemoryText;
  return call?.bind(instance);
}

export function createSideJobs(deps: SideJobsDeps): SideJobs {
  // Logged once per change, not once per call.
  let said: string | null = null;
  const say = (line: string | null) => {
    if (line && line !== said) deps.log?.(`helper model: ${line}`);
    said = line;
  };

  const ownFallback = (bot: SideJobBot, instance: SideJobInstance): SmallModelFallback => ({
    ...(bot.modelSelection.instanceId === instance.instanceId && bot.modelSelection.model ? { model: bot.modelSelection.model } : {}),
    refused: deps.smallModels.refused(instance.instanceId),
    onRefused: (model) => {
      deps.log?.(`small model ${model} refused on ${instance.instanceId}: background text runs on the bot's own model`);
      deps.smallModels.remember(instance.instanceId, model);
    },
  });

  /** The engine's fastest model by the quick-turn rule. Not for Claude: its one-off call already runs its own small model,
   * without thinking. */
  const quickModel = (bot: SideJobBot, own: SideJobInstance): { model?: string } => {
    if (own.driverKind === "claudeAgent" || own.quickModelsUsable?.() === false) return {};
    const current = bot.modelSelection.instanceId === own.instanceId && bot.modelSelection.model ? bot.modelSelection.model : own.models.default;
    const model = fastModelFor(own.models, current, deps.smallModels.refused(own.instanceId));
    return model ? { model } : {};
  };

  /** A refused quick model is remembered, so the next card skips it; there is no time left to retry this one. */
  const rememberRefusal = (write: SideJobText["generateText"], own: SideJobInstance, model: string): SideJobText["generateText"] =>
    async (prompt, options) => {
      try {
        return await write(prompt, options);
      } catch (error) {
        if (refusesModel(error instanceof Error ? error.message : String(error), model)) deps.smallModels.remember(own.instanceId, model);
        throw error;
      }
    };

  const booked = (job: SideJob, bot: SideJobBot, instance: SideJobInstance, call: TextCall, trigger: UsageTrigger, fixed: () => TextGenerationOptions): SideJobText["generateText"] =>
    async (prompt, options) => {
      const threadId = `${job}-${randomUUID()}`;
      return call(prompt, {
        ...options,
        ...fixed(),
        onUsage: (usage) => deps.book({
          botId: bot.id,
          botName: bot.name,
          threadId,
          instanceId: instance.instanceId,
          driverKind: instance.driverKind,
          model: usage.model,
          input: usage.input ?? 0,
          output: usage.output ?? 0,
          ...(usage.cachedInput !== undefined ? { cachedInput: usage.cachedInput } : {}),
          costUsd: usage.costUsd ?? null,
          trigger,
        }, usage.input !== undefined && usage.output !== undefined),
      });
    };

  /** Whatever the lookup throws reads as no helper: a helper never fails a job or the turn waiting on one. */
  function usableHelper(): { instance: SideJobInstance; call: TextCall; model?: string } | null {
    try {
      return findHelper();
    } catch (error) {
      // A JSON error can quote the text it failed on.
      const why = error instanceof SyntaxError ? "invalid JSON" : error instanceof Error ? error.message : "unknown";
      say(`the helper could not be looked up (${why}), so bots whose engine has no one-off text call keep their fallback`);
      return null;
    }
  }

  function findHelper(): { instance: SideJobInstance; call: TextCall; model?: string } | null {
    const helper = deps.helper();
    if (!helper) {
      say(null);
      return null;
    }
    const name = JSON.stringify(helper.instanceId);
    const unused = (why: string) => {
      say(`${why}, so bots whose engine has no one-off text call keep their fallback`);
      return null;
    };
    const instance = deps.instance(helper.instanceId);
    if (!instance) return unused(`the helper instance ${name} is not connected`);
    if (!instance.enabled) return unused(`the helper instance ${name} is switched off`);
    if (!instance.generateText) return unused(`the helper instance ${name} cannot make a one-off text call`);
    say(`small writing jobs for bots whose engine has no one-off text call are written by ${name}${helper.model ? ` (${helper.model})` : ""}`);
    return { instance, call: instance.generateText.bind(instance), ...(helper.model ? { model: helper.model } : {}) };
  }

  return {
    text(job, botId, at = {}) {
      const bot = deps.bot(botId);
      const own = at.instance ?? (bot ? deps.instance(bot.modelSelection.instanceId) : null);
      if (!bot || !own) return null;
      const call = ownCall(job, own);
      if (job === "side-reply") {
        const model = at.conversationModel || (bot.modelSelection.instanceId === own.instanceId ? bot.modelSelection.model : undefined) || own.models.default;
        if (!call || !model) return null;
        return { via: "engine", generateText: booked(job, bot, own, call, { kind: "upkeep", botId: bot.id, job }, () => ({ model })) };
      }
      if (call) {
        if (job === "compaction") return { via: "engine", generateText: booked(job, bot, own, call, { kind: "upkeep", botId: bot.id, job }, () => ({})) };
        if (job === "setup-suggestions" || job === "turn-beat" || job === "new-chat-greeting" || job === "thread-title" || job === "import-schedule" || job === "call-gist" || job === "call-task") {
          const quick = quickModel(bot, own);
          const write = booked(job, bot, own, call, { kind: "upkeep", botId: bot.id, job }, () => ({ fallback: ownFallback(bot, own), ...quick }));
          return { via: "engine", generateText: quick.model ? rememberRefusal(write, own, quick.model) : write };
        }
        return { via: "engine", generateText: booked(job, bot, own, call, { kind: "upkeep", botId: bot.id, job }, () => ({ fallback: ownFallback(bot, own) })) };
      }
      const helper = helperModelAllowed(bot) ? usableHelper() : null;
      if (helper) return { via: "helper", generateText: booked(job, bot, helper.instance, helper.call, { kind: "helper", botId: bot.id, job }, () => (helper.model ? { model: helper.model } : {})) };
      const compactionOnOwnEngine = job === "compaction" ? own.generateMemoryText?.bind(own) : undefined;
      if (compactionOnOwnEngine) return { via: "engine", generateText: booked(job, bot, own, compactionOnOwnEngine, { kind: "upkeep", botId: bot.id, job }, () => ({ fallback: ownFallback(bot, own) })) };
      return null;
    },
  };
}
