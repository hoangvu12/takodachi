import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { MODEL_USES } from "../../../packages/shared/voice-services.ts";
import en from "../../web/src/locales/en.json" with { type: "json" };
import "../server-line-packs.ts";
import { serverLine, type ServerLineKey } from "../server-lines.ts";
import { createDictationServices } from "../voice/dictation/registry.ts";
import type { LocalHearing } from "../voice/dictation/transcribers.ts";
import { createCallServices } from "../voice/registry.ts";
import { action, type Action } from "./action.ts";
import { describeAction, searchActions } from "./call.ts";
import { ACTION_CATALOG, findAction } from "./index.ts";
import { ACTION_LABELS, type ActionLabels, type Control } from "./labels.ts";

const LABELS_FILE = "apps/server/action-catalog/labels.ts";
const FIRST = 5;

const controlsOf = (labels: ActionLabels) => Object.entries(labels).flatMap(([id, entry]): { id: string; choice?: string; control: Control }[] =>
  "choices" in entry ? Object.entries(entry.choices).map(([choice, control]) => ({ id, choice, control })) : [{ id, control: entry }]);

function withoutLabelOrReason(catalog: readonly Action[], labels: ActionLabels): string[] {
  const empty = controlsOf(labels).filter(({ control }) => "noControl" in control ? !control.noControl.trim() : !control.length).map(({ id }) => id);
  return catalog.filter(({ id, method }) => method !== "GET" && (!Object.hasOwn(labels, id) || empty.includes(id)))
    .map(({ id }) => `${id} has no label: add the key of its button, switch or menu row to ${LABELS_FILE}, or { noControl: "why it has none" }`);
}

function withoutAction(catalog: readonly Action[], labels: ActionLabels): string[] {
  return Object.keys(labels).filter((id) => !catalog.some((one) => one.id === id)).map((id) => `${id} is no Action anymore: take it out of ${LABELS_FILE}`);
}

function goneLabels(labels: ActionLabels): string[] {
  return controlsOf(labels).flatMap(({ id, control }) => "noControl" in control ? [] : control.flat().filter((key) => !Object.hasOwn(en, key))
    .map((key) => `${id} names the label ${key}, which the app doesn't have anymore: put the control's key of today in ${LABELS_FILE}`));
}

function notFoundByLabel(labels: ActionLabels, language?: string): string[] {
  return controlsOf(labels).flatMap(({ id, choice, control }) => "noControl" in control ? [] : control.flatMap((label) => {
    const words = [label].flat().map((key) => serverLine(language, key as ServerLineKey).replace(/\{\w+\}/g, "")).join(" ");
    const hit = searchActions(words, language, labels).slice(0, FIRST).find((found) => found.action.id === id);
    if (!hit) return [`searching "${words}" doesn't show ${id} in the first ${FIRST}: in ${LABELS_FILE}, put what the screen says around the label in front of it, ["page title", "label"]`];
    return !choice || hit.choices.some((line) => line.endsWith(`: ${choice}`)) ? [] : [`searching "${words}" shows ${id} without ${choice}`];
  }));
}

describe("an Action's labels", () => {
  it("name the control of every Action that changes something, or say why it has none", () => {
    expect(withoutLabelOrReason(ACTION_CATALOG, ACTION_LABELS)).toEqual([]);
    expect(withoutAction(ACTION_CATALOG, ACTION_LABELS)).toEqual([]);
    expect(goneLabels(ACTION_LABELS)).toEqual([]);
  });

  it("name the switch of every feature the settings Action takes", () => {
    const features = findAction("config.set-features")!.input.shape.features as z.ZodObject;
    expect(Object.keys(ACTION_LABELS["config.set-features"].choices).sort()).toEqual(Object.keys(features.shape).map((name) => `features.${name}`).sort());
  });

  it("name the row of every setting the voice settings Action takes, and of every model it can pick", () => {
    const services = createCallServices({ elevenLabsAgent: () => null, env: {} });
    const dictation = createDictationServices({ ownServer: () => ({ url: "", model: "" }), hearing: {} as LocalHearing, env: {} });
    const settings = Object.keys(findAction("live.settings")!.input.shape).filter((name) => name !== "models");
    const models = services.flatMap(({ id, models: shelves }) => MODEL_USES.filter((use) => use === "hearing" ? dictation.find((one) => one.id === id)?.models : shelves[use]).map((use) => `models.${id}.${use}`));
    expect(Object.keys(ACTION_LABELS["live.settings"].choices).sort()).toEqual([...settings, ...models].sort());
  });

  it.each(["en", "de", "ja", "vi"])("find the Action in the first five by the words on its control (%s)", (language) => {
    expect(notFoundByLabel(ACTION_LABELS, language)).toEqual([]);
  }, 60_000);

  it.each(["upload avatar", "use this image as avatar", "profile picture"])("find the Action that sets a bot's picture by \"%s\"", (words) => {
    expect(searchActions(words).slice(0, FIRST).map(({ action }) => action.id)).toContain("bot.set-avatar");
  });

  it("tell the bot which preference a label stands for, in its conversation's language", () => {
    const found = (words: string, language?: string) => {
      const [first] = searchActions(words, language);
      return describeAction(first!.action, undefined, first!.choices);
    };
    expect(found("notification sound")).toMatch(/^ui\.set: .*"Notification sound": name = tako-notification-sound$/);
    expect(found("Mitteilungston", "de")).toMatch(/^ui\.set: .*"Mitteilungston": name = tako-notification-sound$/);
    expect(found("Pause before it answers")).toMatch(/^live\.settings: .*"Pause before it answers": pause$/);
    expect(found("Wichtige Wörter", "de")).toMatch(/^live\.settings: .*"Wichtige Wörter": words$/);
    expect(found("Quick updates while working")).toMatch(/^config\.set-features: .*"Quick updates while working": features\.quickUpdates$/);
  });
});

describe("the check of the labels", () => {
  it("stops a new changing Action without a label or a reason", () => {
    const sing = action("bot.sing", "POST /api/bots/:id/sing", "Let a bot sing", {}, { kind: "small-change" });
    const look = action("bot.songs", "GET /api/bots/:id/songs", "See a bot's songs", {}, { kind: "small-change" });
    const missing = [`bot.sing has no label: add the key of its button, switch or menu row to ${LABELS_FILE}, or { noControl: "why it has none" }`];
    expect(withoutLabelOrReason([...ACTION_CATALOG, sing, look], ACTION_LABELS)).toEqual(missing);
    expect(withoutLabelOrReason([...ACTION_CATALOG, sing], { ...ACTION_LABELS, "bot.sing": { noControl: "" } })).toEqual(missing);
    expect(withoutLabelOrReason([...ACTION_CATALOG, sing], { ...ACTION_LABELS, "bot.sing": { noControl: "no screen has it" } })).toEqual([]);
  });

  it("stops a label the app doesn't have anymore", () => {
    expect(goneLabels({ ...ACTION_LABELS, "bot.create": ["createBot.gone"] })).toEqual([`bot.create names the label createBot.gone, which the app doesn't have anymore: put the control's key of today in ${LABELS_FILE}`]);
  });

  it("stops a label so common that its Action isn't in the first five", () => {
    const deletes = ["bot.delete", "thread.delete", "section.delete", "login.delete", "webhook.delete", "design.delete"];
    const problems = notFoundByLabel({ ...ACTION_LABELS, ...Object.fromEntries(deletes.map((id) => [id, ["common.delete"]])) });
    expect(problems).toEqual([expect.stringMatching(/^searching "Delete" doesn't show \S+ in the first 5: in \S+, put what the screen says around the label in front of it/)]);
  });
});
