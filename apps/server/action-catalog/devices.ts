import { z } from "zod";

import { ADVANCED_FEATURE_KEYS } from "../../../packages/shared/advanced-features.ts";
import { LOOKS_PER_DAY } from "../../../packages/shared/check-in.ts";
import { SPOKEN_PROGRESS } from "../../../packages/shared/spoken-progress.ts";
import { SYNCED_UI_PREFS } from "../../../packages/shared/synced-prefs.ts";
import { action, type Action } from "./action.ts";

const EVERYDAY_FEATURES = z.strictObject({
  quickUpdates: z.boolean().optional(),
  compactIdleChats: z.boolean().optional(),
  skillAuthoring: z.boolean().optional(),
  advancedMode: z.boolean().optional(),
  acpPlanLines: z.boolean().optional(),
  threadSteps: z.boolean().optional(),
  ...Object.fromEntries(ADVANCED_FEATURE_KEYS.map((key) => [key, z.boolean().optional()])),
});

export const DEVICES: readonly Action[] = [
  action("device.set-name", "PATCH /api/devices/:id", "Rename a device", { name: z.string() }, { kind: "small-change", otherDevice: true }),
  action("device.set-always-on", "PATCH /api/devices/:id", "Mark a device always on", { alwaysOn: z.boolean() }, { kind: "app-upkeep", otherDevice: true }),
  action("home.set", "PUT /api/home", "Choose which device is Home", { home: z.string() }, { kind: "other-device", otherDevice: true }),
  action("home.plan", "GET /api/home/plan", "See what the main bots would leave behind if a device became Home", { home: z.string() }, { kind: "look", otherDevice: true }),
  action("device.engines", "GET /api/engines", "See which AI engines a device has installed, enabled and signed in, asked live", {}, { kind: "look" }),
  action("device.engine-models", "GET /api/engines/:id/models", "See the model ids one of a device's AI engines offers, default first, asked live", {}, { kind: "look" }),
  action("home.get", "GET /api/home", "See whether Home can be reached", {}, { kind: "look" }),
  action("events.get-instant", "GET /api/instant-events", "See whether connected apps can tell bots right away, at which public address, and what is missing for it", {}, { kind: "look" }),
  action("events.set-instant", "PUT /api/instant-events", "Turn instant events on or off: a public address on Home where connected apps tell bots right away", { on: z.boolean() }, { kind: "connection" }),
  action("check-in.get", "GET /api/check-in", "See whether the main bot's check-in is on, its recent looks and what they cost, and what the person said to tell them about", {}, { kind: "look" }),
  action("check-in.set", "PATCH /api/check-in", "Turn the check-in on or off (the main bot looks at what is new and writes first when something matters), or choose how often it looks", { enabled: z.boolean().optional(), looksPerDay: z.union(LOOKS_PER_DAY.map((count) => z.literal(count))).optional() }, { kind: "access-setting" }),
  action("tell-me.remove", "DELETE /api/check-in/tell-me", "Remove a line from What to tell me about (Tell me about or Never tell me about), or clear the quiet hours", { rule: z.enum(["tell", "never", "quiet"]), text: z.string().optional() }, { kind: "access-setting" }),
  action("device-move.status", "GET /api/device-moves/:botId", "See a bot's move to another device", {}, { kind: "look" }),
  action("bot.create-on-device", "POST /api/bots", "Create a bot on another device", { onDevice: z.string(), name: z.string(), title: z.string().optional(), description: z.string().optional(), soul: z.string().optional(), color: z.string().optional(), section: z.string().optional(), modelSelection: z.unknown().optional() }, { kind: "other-device", otherDevice: true, query: ["onDevice"], writesInstructions: (input) => input.soul !== undefined }),
  action("session.list", "GET /api/auth/sessions", "See signed-in devices", {}, { kind: "look" }),
  action("session.revoke", "DELETE /api/auth/sessions/:id", "Sign a device out", {}, { kind: "connection" }),
  action("cloud-send.preview", "GET /api/cloud-send", "See what of a bot would move to a server of yours", { bot: z.string(), item: z.string().optional() }, { kind: "look" }),
  action("cloud-send.manifest", "GET /api/cloud-send/manifest", "See the manifest of a bot's move to a server of yours", { bot: z.string() }, { kind: "look" }),
  action("updates.check", "GET /api/updates/check", "Check for server updates", {}, { kind: "look" }),
  action("updates.changelog", "GET /api/updates/changelog", "Read what's new", {}, { kind: "look" }),
  action("updates.digest", "GET /api/updates/digest", "See the updated line", {}, { kind: "look" }),
  action("updates.digest-seen", "POST /api/updates/digest/seen", "Dismiss the updated line", {}, { kind: "small-change" }),
  action("config.set-profile", "PATCH /api/config", "Edit my profile", { profile: z.unknown() }, { kind: "small-change" }),
  action("ui.set", "PUT /api/settings-sync/ui", "Change a synced screen preference", { name: z.enum(SYNCED_UI_PREFS), value: z.string().nullable(), at: z.number().default(() => Date.now()) }, { kind: "small-change" }),
  action("kept.list", "GET /api/kept-values", "See what other devices had for settings, contacts and mailboxes where a later change won", {}, { kind: "look" }),
  action("kept.use", "POST /api/kept-values/:id/use", "Use another device's earlier version of a setting, contact or mailbox", {}, { kind: "app-upkeep" }),
  action("kept.remove", "DELETE /api/kept-values/:id", "Remove another device's earlier version of a setting, contact or mailbox", {}, { kind: "delete-data", cannotUndo: true }),
  action("config.set-talking-style", "PATCH /api/config", "Change the talking style", { talkingStyle: z.string() }, { kind: "small-change" }),
  action("config.set-spoken-progress", "PATCH /api/config", "Choose what a call says while a bot works", { spokenProgress: z.enum(SPOKEN_PROGRESS) }, { kind: "small-change" }),
  action("config.set-language", "PATCH /api/config", "Set the language the server writes in", { language: z.string() }, { kind: "small-change" }),
  action("config.set-features", "PATCH /api/config", "Change quick updates, compact idle chats, learn skills and advanced mode", { features: EVERYDAY_FEATURES }, { kind: "small-change" }),
  action("setup-import.scan", "GET /api/setup-import", "Look for things to bring in from other apps", {}, { kind: "look" }),
  action("setup-import.bots", "GET /api/setup-import/bots", "Look for bots to bring in", {}, { kind: "look" }),
  action("setup-import.grok", "GET /api/setup-import/grok", "Look for a Grok export to bring in", { downloads: z.string().optional() }, { kind: "look" }),
  action("setup-import.apply", "POST /api/setup-import", "Bring in instructions or memory", { instructions: z.unknown().optional(), memory: z.unknown().optional(), memoryBot: z.string().optional(), sources: z.unknown().optional() }, { kind: "bring-in", writesInstructions: (input) => input.instructions !== undefined }),
  action("setup-import.channels", "POST /api/setup-import/channels", "Reconnect a moved bot to its Telegram or Discord", { ref: z.string(), botId: z.string() }, { kind: "connection" }),
  action("setup-import.notes", "GET /api/setup-import/notes", "Pick up notes another AI saved", { since: z.string() }, { kind: "look" }),
];
