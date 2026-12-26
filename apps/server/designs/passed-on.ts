import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ACTION_KINDS, type ActionKind } from "../../../packages/shared/action-kinds.ts";
import { TAKO_ACTION_CARD } from "../../../packages/shared/ask-first.ts";
import type { AskFirstOutcome, AskFirstRequest } from "../ask-first.ts";
import type { DeviceLink } from "../device-link/link.ts";
import { DeviceLinkError, linkRoute } from "../device-link/route.ts";
import { livesOn, type MovedOutEntries } from "../device-move/moved-out.ts";
import type { McpImage } from "../drivers/agents-call.ts";
import type { Store } from "../store.ts";
import { NotCopied, type ReadFile } from "./block-media.ts";
import { carried, carriedExport, unpacked, type BotExport } from "./export/for-bots.ts";
import type { HelpersElsewhere } from "./helpers-elsewhere.ts";
import type { Caller, ViewsDeps } from "./views.ts";

const CALL_MS = 5 * 60_000;
const FILE_MS = 60_000;

const answerSchema = z.object({ status: z.number().int(), body: z.record(z.string(), z.unknown()), exported: carriedExport.optional() });
const kindNames = Object.keys(ACTION_KINDS) as [ActionKind, ...ActionKind[]];
const askSchema = z.object({ ask: z.object({ tool: z.literal(TAKO_ACTION_CARD), kind: z.enum(kindNames), subject: z.string(), change: z.string() }) });

const designCall = linkRoute("design-call",
  z.object({
    callId: z.string().min(1), botId: z.string().min(1), helper: z.string().min(1), threadId: z.string().min(1),
    body: z.record(z.string(), z.unknown()), asked: z.enum(["allow", "deny", "allowed-by-full-access", "always-allowed"]).optional(),
  }),
  z.union([answerSchema, askSchema]));

const designCallFile = linkRoute("design-call-file", z.object({ callId: z.string().min(1), path: z.string() }), z.object({ base64: z.string() }));

type CarriedAnswer = z.infer<typeof answerSchema>;
export interface DesignAnswer { status: number; body: Record<string, unknown>; exported?: BotExport }
type Answered = z.infer<typeof designCall.output>;

export interface DesignCall extends Caller {
  helper?: string;
  body: Record<string, unknown>;
  readFile: ReadFile;
  active(): boolean;
  authored(messageId: string): void;
  ask(request: AskFirstRequest): Promise<AskFirstOutcome>;
}

class AskThere extends Error {
  readonly request: AskFirstRequest;
  constructor(request: AskFirstRequest) {
    super(request.subject);
    this.request = request;
  }
}

export interface PassedOnDeps extends Pick<ViewsDeps, "fileUnlessSeen"> {
  link(): Pick<DeviceLink, "devices" | "call" | "handle">;
  helpers: Pick<HelpersElsewhere, "started" | "hostedAbove">;
  ownsChat(botId: string, threadId: string): boolean;
  fromOutside(threadId: string): boolean;
  store: Pick<Store, "ownBot">;
  movedOut: Pick<MovedOutEntries, "get">;
  during<T>(botId: string, work: () => Promise<T>): Promise<T>;
  act(call: DesignCall): Promise<DesignAnswer>;
}

export const refused = (status: number, error: string): Omit<DesignAnswer, "exported"> => ({ status, body: { error } });
export const NOT_FOR_OUTSIDE = "Designs aren't available for work that came in from outside. Answer in text.";

async function withFilesCarried({ exported, ...answer }: DesignAnswer): Promise<CarriedAnswer> {
  if (!exported) return answer;
  return carried(exported).then((files) => ({ ...answer, exported: files }), (error: Error) => refused(409, error.message));
}

export function createPassedOn({ link, helpers, store, movedOut, ownsChat, fromOutside, during, act, fileUnlessSeen }: PassedOnDeps) {
  const underWay = new Map<string, { to: string; readFile: ReadFile }>();
  const device = (id: string) => link().devices().find((one) => one.id === id);

  function whyNotHere(botId: string): string | null {
    if (store.ownBot(botId)) return null;
    const gone = movedOut.get(botId);
    return gone ? livesOn(gone, device(gone.to)?.name ?? gone.to) : "That bot is no longer on its device.";
  }

  async function pass(to: string, input: z.infer<typeof designCall.input>, readFile: ReadFile): Promise<Answered> {
    underWay.set(input.callId, { to, readFile });
    try {
      return await link().call(to, designCall, input, { timeoutMs: CALL_MS });
    } finally {
      underWay.delete(input.callId);
    }
  }

  async function readThere(deviceId: string, callId: string, path: string): Promise<Buffer> {
    try {
      return Buffer.from((await link().call(deviceId, designCallFile, { callId, path }, { timeoutMs: FILE_MS })).base64, "base64");
    } catch (error) {
      if (!(error instanceof DeviceLinkError)) throw error;
      throw new NotCopied(error.message.replace(/\.$/, ""));
    }
  }

  function withPicturesHere(caller: Caller, answer: CarriedAnswer): CarriedAnswer {
    const images = (answer.body.images ?? []) as McpImage[];
    const files = images.flatMap(({ data }, at) => {
      const file = fileUnlessSeen(caller, Buffer.from(data, "base64"));
      return file ? [`\nIf you can't see picture ${at + 1}, open ${file}`] : [];
    });
    return files.length ? { ...answer, body: { ...answer.body, text: `${answer.body.text as string}${files.join("")}` } } : answer;
  }

  return {
    async passOn({ botId, threadId, body, readFile, ask }: DesignCall, holder: string): Promise<DesignAnswer> {
      const helper = helpers.hostedAbove(threadId);
      if (!helper) return refused(409, `Your Designs are on ${holder}, and only a chat or thread there, or a thread started from one, can reach them. Put what you have in your answer instead.`);
      const input = { callId: randomUUID(), botId, helper: helper.threadId, threadId, body };
      try {
        let answer = await pass(helper.parentDeviceId, input, readFile);
        while ("ask" in answer) answer = await pass(helper.parentDeviceId, { ...input, asked: await ask(answer.ask) }, readFile);
        const { exported, ...said } = withPicturesHere({ botId, threadId }, answer);
        return exported ? { ...said, exported: unpacked(exported) } : said;
      } catch (error) {
        if (!(error instanceof DeviceLinkError)) throw error;
        return refused(502, error.status === 504
          ? `Your Designs are on ${holder}. ${error.message} It may have done this all the same, so look with read_design before you try again.`
          : `Not done: your Designs are on ${holder}. ${error.message} Put what you have in your result instead.`);
      }
    },
    serve(): void {
      link().handle(designCallFile, async ({ callId, path }, caller) => {
        const call = underWay.get(callId);
        if (call?.to !== caller.id) throw new DeviceLinkError(409, "that call is over");
        try {
          return { base64: (await call.readFile(path)).toString("base64") };
        } catch (error) {
          throw error instanceof NotCopied ? new DeviceLinkError(400, error.message) : error;
        }
      });
      link().handle(designCall, async (input, caller): Promise<Answered> => {
        const { callId, botId, helper, threadId, body, asked } = input;
        const started = helpers.started(helper);
        if (started?.deviceId !== caller.id) throw new DeviceLinkError(403, "This thread wasn't started from there.");
        const { parent } = started;
        if (fromOutside(parent.threadId)) return refused(403, NOT_FOR_OUTSIDE);
        const readFile: ReadFile = (path) => readThere(caller.id, callId, path);
        const next = helpers.hostedAbove(parent.threadId);
        const elsewhere = whyNotHere(botId);
        if (elsewhere && next) return pass(next.parentDeviceId, { ...input, helper: next.threadId }, readFile);
        if (elsewhere) throw new DeviceLinkError(409, elsewhere);
        if (!ownsChat(parent.botId, parent.threadId)) throw new DeviceLinkError(409, "The chat this thread was started from was deleted.");
        const ask: DesignCall["ask"] = async (request) => { if (asked) return asked; throw new AskThere(request); };
        try {
          return await during(parent.botId, () => during(botId, async () => withFilesCarried(await act({ botId, threadId, helper, body, readFile, active: () => true, authored: () => {}, ask }))));
        } catch (error) {
          if (error instanceof AskThere) return { ask: { ...error.request, tool: TAKO_ACTION_CARD } };
          throw error;
        }
      });
    },
  };
}
