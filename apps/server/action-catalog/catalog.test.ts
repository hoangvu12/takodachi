import { describe, expect, it } from "vite-plus/test";

import { TAKO_BODY_IDS, TAKO_LOOK_IDS } from "../../../packages/shared/tako-looks.ts";
import { samplePath, serverRoutes } from "../testing/server-routes.ts";
import { describeAction } from "./call.ts";
import { ACTION_CATALOG, findAction } from "./index.ts";

describe("the Action catalog", () => {
  const routes = serverRoutes();
  const handled = (path: string) => routes.some((route) => route.matches.test(samplePath(path)));

  it("names only routes the server has", () => {
    const missing = ACTION_CATALOG.filter((action) => !handled(action.path)).map((action) => `${action.id}: ${action.method} ${action.path}`);
    expect(missing).toEqual([]);
  });

  it("keeps answering approval cards, typing secrets, confirming purchases and live screen control for the person", () => {
    const personOnly = (method: string, path: string) =>
      ACTION_CATALOG.filter((action) => action.method === method && action.path === path).every((action) => action.personOnly !== null);
    expect(personOnly("POST", "/api/threads/:id/respond")).toBe(true);
    expect(personOnly("POST", "/api/bots/:id/respond")).toBe(true);
    expect(personOnly("POST", "/api/bots/:id/secret-cards/:messageId/save")).toBe(true);
    expect(personOnly("POST", "/api/logins")).toBe(true);
    expect(personOnly("POST", "/api/computers")).toBe(true);
    expect(personOnly("POST", "/api/bots/:id/computer/control")).toBe(true);
    expect(personOnly("POST", "/api/bots/:id/computer/join")).toBe(true);
    expect(personOnly("POST", "/api/bots/:id/browser/action")).toBe(true);
    expect(findAction("card.respond")?.personOnly?.doneIn).toBeTruthy();
  });

  it("sends the person to a place in the app by its link and what to press there", () => {
    expect(describeAction(findAction("login.add")!)).toContain("(the person's to do, in [Settings › Vault](tako://settings/add-login), then New item › Add login;");
    expect(describeAction(findAction("bot.set-outbound")!)).toContain("[the bot › Advanced › Permissions](tako://settings/bot-permissions)");
    expect(describeAction(findAction("card.respond")!)).toContain("(the person's to do, in Approval card in the chat;");
  });

  it("refuses a key typed into a settings change that isn't Person-only", () => {
    expect(findAction("config.set-key")!.input.safeParse({ xai: { key: "xai-secret" } }).success).toBe(true);
    expect(findAction("config.remove-key")!.input.safeParse({ xai: { key: "" } }).success).toBe(true);
    expect(findAction("config.remove-key")!.input.safeParse({ xai: { key: "xai-secret" } }).success).toBe(false);
  });

  it("takes no field an entry doesn't name, so an everyday entry can't carry a risky change", () => {
    const pin = findAction("bot.set-pinned")!;
    expect(pin.input.safeParse({ id: "b1", pinned: true }).success).toBe(true);
    expect(pin.input.safeParse({ id: "b1", pinned: true, approvalMode: "full" }).success).toBe(false);
    const features = findAction("config.set-features")!;
    expect(features.input.safeParse({ features: { quickUpdates: true } }).success).toBe(true);
    expect(features.input.safeParse({ features: { quickUpdates: true, browser: true } }).success).toBe(false);
  });

  it("offers a bot only the looks, faces and colours a mascot draws, and names them in the search result", () => {
    const look = findAction("bot.set-look")!;
    for (const id of TAKO_LOOK_IDS) expect(look.input.safeParse({ id: "b1", look: id }).success, id).toBe(true);
    expect(look.input.safeParse({ id: "b1", look: "shark-hood", mascotExpression: "drowsy" }).success).toBe(true);
    for (const unknown of ["pumpkin", "top-hat"]) expect(look.input.safeParse({ id: "b1", look: unknown }).success, unknown).toBe(false);
    expect(look.input.safeParse({ id: "b1", takoBody: "tall" }).success).toBe(true);
    expect(look.input.safeParse({ id: "b1", takoBody: "melty" }).success).toBe(false);
    expect(ACTION_CATALOG.filter((action) => "mascotBody" in action.input.shape).map((action) => action.id)).toEqual([]);
    expect(findAction("bot.set-color")!.input.safeParse({ id: "b1", color: "plaid" }).success).toBe(false);
    expect(describeAction(look)).toContain(`look? = ${TAKO_LOOK_IDS.join("|")}`);
    expect(describeAction(look)).toContain("mascotExpression? = idle|happy");
    expect(describeAction(look)).toContain(`takoBody? = ${TAKO_BODY_IDS.join("|")}`);
  });

  it("asks first to turn a browser or X research on, and turns them off at once", () => {
    const asks = (id: string, input: Record<string, unknown>) => findAction(id)!.asksFirst(input);
    expect([asks("bot.set-browser", { browser: true }), asks("bot.set-browser", { browser: false })]).toEqual([true, false]);
    expect([asks("bot.set-x-research", { xResearch: true }), asks("bot.set-x-research", { xResearch: false })]).toEqual([true, false]);
    expect([asks("config.set-browser-feature", { features: { browser: true } }), asks("config.set-browser-feature", { features: { browser: false } })]).toEqual([true, false]);
    expect(asks("bot.set-cwd", { cwd: "/tmp" })).toBe(true);
    expect(asks("thread.set-title", { title: "x" })).toBe(false);
  });

  it("gives every entry a unique id", () => {
    const ids = ACTION_CATALOG.map((action) => action.id);
    expect(ids.length).toBe(new Set(ids).size);
  });
});
