import type { ServerResponse } from "node:http";
import type { Design, DesignSummary } from "../../../packages/shared/design/design.ts";
import { TAKO_ACTION_CARD } from "../../../packages/shared/ask-first.ts";
import { inWrittenOrder } from "../../../packages/shared/design/canvas-order.ts";
import { redactSecretsInText } from "../../../packages/shared/redact.ts";
import { NOT_ALLOWED, type AskFirstOutcome, type AskFirstRequest } from "../ask-first.ts";
import { readChatFile, type ChatFiles } from "../designs/block-media.ts";
import type { Exporter } from "../designs/export/exporter.ts";
import { exportForBot, saveForBot } from "../designs/export/for-bots.ts";
import { orderIn } from "../designs/export/route.ts";
import type { createOtherBots } from "../designs/other-bots.ts";
import { nested, withNode } from "../designs/parts.ts";
import { NOT_FOR_OUTSIDE, refused, type createPassedOn, type DesignAnswer, type DesignCall } from "../designs/passed-on.ts";
import type { DesignStore } from "../designs/store.ts";
import type { Views } from "../designs/views.ts";
import type { DesignWriter } from "../designs/writer.ts";
import type { json as sendJson } from "../harness/http.ts";
import type { ActionDecision } from "../host/tako-actions.ts";
import { recordsText } from "../records-block.ts";
import { PASS, type RouteHandler } from "./table.ts";

const DESIGNS_INTERNAL = "/api/internal/designs";
const MASKED_NOTE = "\nSomething in the block read as a secret and was masked before it ran. Never put secrets in a Design.";

export interface DesignRouteDeps {
  store: DesignStore;
  writer: DesignWriter;
  otherBots: ReturnType<typeof createOtherBots>;
  views: Views;
  exporter: Exporter;
  passOn: ReturnType<typeof createPassedOn>["passOn"];
  bot(id: string): { name: string } | null;
  otherDeviceOf(botId: string): string | null;
  ownsChat(botId: string, threadId: string): boolean;
  fromOutside(threadId: string): boolean;
  decided(row: ActionDecision): void;
}

export interface DesignInternalContext extends ChatFiles {
  method: string;
  path: string;
  res: ServerResponse;
  json: typeof sendJson;
  botId: string;
  threadId: string;
  readBody: () => Promise<Record<string, unknown>>;
  active(): boolean;
  authored(messageId: string): void;
  ask(request: AskFirstRequest): Promise<AskFirstOutcome>;
}

const DELETED = { error: "This Design was deleted." };
const unknownTo = (designId: string | undefined) => `You have no Design with the id ${JSON.stringify(designId)}. Without design, read_design lists yours.`;
const folded = (name: string) => name.replace(/\s+/g, " ").trim().toLowerCase();
const meantBy = (wanted: string, designs: DesignSummary[]) => {
  const byId = designs.filter(({ id }) => id === wanted);
  return byId.length ? byId : designs.filter(({ name }) => folded(name) === folded(wanted));
};
const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value : undefined);
const answered = (body: Record<string, unknown>): DesignAnswer => ({ status: 200, body });
const counted = (screens: number) => `${screens} ${screens === 1 ? "Screen" : "Screens"}`;

const listLine = ({ id, name, screens, revision, updatedAt }: DesignSummary) =>
  `${id} | ${name} | ${counted(screens)} | revision ${revision} | changed ${new Date(updatedAt).toISOString()}`;

const COLUMNS = "(id | name | Screens | revision | changed):";

const SIZES_KEY = "id, type, name and text, then left,top in its Screen and width x height:";

function nodesIn(design: Design, node: string | undefined): { text: string } | { problem: string } {
  const found = node ? withNode(design, node) : design;
  if (!found) return { problem: `There is no node with the id ${JSON.stringify(node)} in ${JSON.stringify(design.name)}.` };
  const lines = (ids: readonly string[]) => ids.map((id) => JSON.stringify(nested(found, id, Infinity)));
  if (node) return { text: lines([node]).join("\n") };
  const { variables = {}, parts = [] } = design;
  return { text: [
    ...(Object.keys(variables).length ? [`variables: ${JSON.stringify(variables)}`] : []),
    ...(parts.length ? ["parts:", ...lines(parts), "canvas:"] : []),
    ...lines(inWrittenOrder(design)),
  ].join("\n") };
}

export function createDesignRoutes({ store, writer, otherBots, views, exporter, passOn, bot, otherDeviceOf, ownsChat, fromOutside, decided }: DesignRouteDeps) {
  async function act(call: DesignCall): Promise<DesignAnswer> {
    const { botId, threadId, body } = call;
    const designId = text(body.design);

    if (body.action === "read" || body.action === "export") {
      const order = body.action === "export" ? orderIn(body) : undefined;
      if (order && "problem" in order) return refused(400, order.problem);
      if (order && !designId) return refused(400, "design is the id or name of the Design to export. read_design lists them.");
      const asked = text(body.bot);
      const whose = asked ? await otherBots.readable(botId, asked) : { id: botId };
      if ("error" in whose) return refused(403, whose.error);
      const owner = "name" in whose && whose.id !== botId ? whose.name : null;
      const has = owner ? `${owner} has` : "You have";
      const shown = (words: string) => (owner && words ? recordsText(`${owner}'s Designs`, words, Infinity) : words);
      const all = store.list(whose.id);
      if (!designId) return answered({ text: all.length ? `${owner ? `Designs of ${owner}, newest` : "Newest"} first ${COLUMNS}\n${shown(all.map(listLine).join("\n"))}` : `${has} no Designs yet.` });
      const [meant, ...others] = meantBy(designId, all);
      if (!meant) return refused(404, `${has} no Design with the id or name ${JSON.stringify(designId)}. Without design, read_design lists ${owner ? "them" : "yours"}.`);
      if (others.length) return refused(409, `${has} ${others.length + 1} Designs named ${JSON.stringify(meant.name)}. Read the one you mean by its id ${COLUMNS}\n${[meant, ...others].map(listLine).join("\n")}`);
      const about = `${JSON.stringify(meant.name)} (${meant.id})${owner ? ` of ${owner}` : ""}, revision ${meant.revision}, ${counted(meant.screens)}`;
      if (order) return { ...answered({ text: `Exported ${about}:` }), exported: exportForBot(exporter, store.design(whose.id, meant.id)!, order) };
      const node = text(body.node);
      if (body.show === "picture") {
        const seen = await views.pictures(call, store.bytes(whose.id, meant.id)!, [node ?? null]);
        return answered({ text: `${about}\n${shown(seen.text)}`, images: seen.images });
      }
      const read = body.show === "sizes" ? await views.sizes(store.bytes(whose.id, meant.id)!, node) : nodesIn(store.design(whose.id, meant.id)!, node);
      if ("problem" in read) return refused(404, read.problem);
      return answered({ text: `${about}${body.show === "sizes" ? `; ${SIZES_KEY}` : ""}\n${shown(read.text)}` });
    }


    if (body.action === "delete") {
      const design = store.summary(botId, designId ?? "");
      if (!design) return refused(404, unknownTo(designId));
      const which = `${JSON.stringify(design.name)}, ${counted(design.screens)}`;
      const asked = await call.ask({ tool: TAKO_ACTION_CARD, kind: "delete-data", subject: "Delete a Design", change: which });
      if (asked === "deny") return refused(403, NOT_ALLOWED);
      if (!await writer.remove(botId, design.id)) return refused(404, unknownTo(designId));
      decided({ threadId, botId, botName: bot(botId)!.name, tool: "delete_design", summary: `Delete a Design: ${which}`, asked });
      return answered({ text: `${JSON.stringify(design.name)} is deleted. Its cards in the chat keep their pictures.` });
    }

    const written = text(body.code);
    if (!written) return refused(400, "code is the block of JavaScript to run.");
    const code = redactSecretsInText(written);
    const name = text(body.name);
    const copyId = text(body.copy);
    if (copyId && designId) return refused(400, "Give design to go on with one of your Designs, or copy to start a new one from a copy, not both.");
    const copyOf = copyId ? otherBots.toCopy(botId, copyId) : undefined;
    if (copyId && !copyOf) return refused(404, `There is no Design with the id ${JSON.stringify(copyId)} to copy. read_design lists yours, and with bot another bot's.`);
    const drawn = await writer.draw({ botId, threadId, helper: call.helper, designId, copyOf, name: name && redactSecretsInText(name), code, readFile: call.readFile, active: call.active });
    if (!drawn.ok) return refused(drawn.status, `${drawn.error}${code === written ? "" : MASKED_NOTE}`);
    if (drawn.card?.addedHere) call.authored(drawn.card.messageId);
    const what = `${JSON.stringify(drawn.name)} (${drawn.id}) ${drawn.card ? "is now at" : "wasn't changed and is still at"} revision ${drawn.revision}.`;
    const seen = await views.afterBlock(call, drawn);
    return answered({ text: `${what}${drawn.said && `\n${drawn.said}`}${code === written ? "" : MASKED_NOTE}${seen.text}`, images: seen.images });
  }

  const internal = async (ctx: DesignInternalContext): Promise<typeof PASS | void> => {
    if (ctx.method !== "POST" || ctx.path !== DESIGNS_INTERNAL) return PASS;
    const { botId, threadId, active, authored, ask } = ctx;
    const answerCall = async (): Promise<DesignAnswer> => {
      const call = { botId, threadId, body: await ctx.readBody(), readFile: (path: string) => readChatFile(path, ctx), active, authored, ask };
      if (!ownsChat(botId, threadId)) return refused(403, "source conversation does not belong to sender");
      if (fromOutside(threadId)) return refused(403, NOT_FOR_OUTSIDE);
      const holder = otherDeviceOf(botId);
      return holder ? passOn(call, holder) : act(call);
    };
    const { status, body, exported } = await answerCall();
    if (!exported) return ctx.json(ctx.res, status, body);
    const saved = await saveForBot(ctx, exported);
    return "problem" in saved ? ctx.json(ctx.res, 409, { error: saved.problem }) : ctx.json(ctx.res, status, { text: `${body.text as string}\n${saved.text}` });
  };

  const routes: RouteHandler = async ({ req, res, path, method, json, readBody }) => {
    const match = /^\/api\/bots\/([\w-]+)\/designs(?:\/pictures\/([\w.-]+)|\/(\w+))?$/.exec(path);
    if (!match) return PASS;
    const [, botId, file, designId] = match as unknown as [string, string, string | undefined, string | undefined];
    if (!bot(botId)) return json(res, 404, { error: "No such bot." });
    if (designId && method === "PATCH") {
      const { name } = await readBody(req) as { name?: unknown };
      const renamed = await writer.rename(botId, designId, text(name) ?? "");
      return renamed.ok ? json(res, 200, renamed.design) : json(res, renamed.status, { error: renamed.error });
    }
    if (designId && method === "DELETE") return await writer.remove(botId, designId) ? json(res, 200, { ok: true }) : json(res, 404, DELETED);
    if (method !== "GET") return PASS;
    if (file) {
      const picture = await store.picture(botId, file);
      if (!picture) return json(res, 404, { error: "This picture is gone." });
      res.writeHead(200, { "content-type": "image/png", "content-length": String(picture.length), "cache-control": "private, max-age=31536000, immutable", "x-content-type-options": "nosniff" });
      return void res.end(picture);
    }
    if (!designId) return json(res, 200, { designs: store.list(botId) });
    const design = store.design(botId, designId);
    return design ? json(res, 200, design) : json(res, 404, DELETED);
  };

  return { act, internal, routes };
}
