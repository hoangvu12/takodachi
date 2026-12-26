import { z } from "zod";

import { VOICE_LANGUAGE_CODES } from "../../../packages/shared/voice-chat.ts";
import { DICTATION_SERVICE_IDS, VOICE_SERVICE_IDS } from "../../../packages/shared/voice-services.ts";
import { modelPickChangesSchema, pauseSchema, wordsSchema } from "../voice/config.ts";
import { action, type Action } from "./action.ts";
export const PEOPLE: readonly Action[] = [
  action("notification.list", "GET /api/notifications", "See notifications", {}, { kind: "look" }),
  action("inbox", "GET /api/inbox", "Open my inbox", {}, { kind: "look" }),
  action("inbox.count", "GET /api/inbox/count", "Count my inbox", {}, { kind: "look" }),
  action("inbox.read", "POST /api/inbox/:id/read", "Mark an inbox line read", {}, { kind: "small-change" }),
  action("inbox.done", "POST /api/inbox/:id/done", "Mark news done", {}, { kind: "small-change" }),
  action("needs-you", "GET /api/needs-you", "See what needs me now", {}, { kind: "look" }),
  action("today", "GET /api/today", "Read the today report", { since: z.number() }, { kind: "look" }),
  action("team-library.github", "POST /api/team-library/github", "Load a team from a GitHub link", { url: z.string() }, { kind: "bring-in" }),
  action("team-library.grok", "POST /api/team-library/grok", "Preview a Grok Bot from its marketplace link", { url: z.string() }, { kind: "bring-in" }),
  action("team.import-file", "POST /api/teams/import", "Import a team or bot package file", { mode: z.literal("add"), document: z.unknown() }, { kind: "bring-in", query: ["mode"], body: "document-field", writesInstructions: true }),
  action("team.scout", "GET /api/teams/scout", "Suggest a team for a project folder", { cwd: z.string() }, { kind: "look" }),
  action("team.scout-directory", "GET /api/teams/scout/directory", "List a project folder for team suggestions", { cwd: z.string() }, { kind: "look" }),
  action("team.import-project", "POST /api/teams/import", "Create the suggested project team", { mode: z.literal("project"), cwd: z.string(), document: z.unknown() }, { kind: "bring-in", query: ["mode", "cwd"], body: "document-field", writesInstructions: true }),
  action("team.export", "POST /api/teams/export", "Export the team as a template", { format: z.enum(["manifest", "package"]).optional(), botIds: z.array(z.string()).optional() }, { kind: "file" }),
  action("tts.voices", "GET /api/tts/voices", "Search voices", { q: z.string().optional(), current: z.string().optional() }, { kind: "look" }),
  action("tts.add-voice", "POST /api/tts/voices/add", "Add a Voice Library voice to My Voices", { publicOwnerId: z.string(), voiceId: z.string(), name: z.string() }, { kind: "app-change" }),
  action("config.set-tts-provider", "PUT /api/config", "Choose the voice provider and model", { tts: z.strictObject({ provider: z.string().optional(), model: z.string().optional(), fishModel: z.string().optional(), voice: z.string().optional() }) }, { kind: "small-change" }),
  action("config.set-tts-server", "PUT /api/config", "Set the speech server address", { tts: z.strictObject({ baseUrl: z.string(), model: z.string().optional() }) }, { kind: "app-upkeep" }),
  action("tts.prepare", "POST /api/tts/prepare", "Prepare a line to read aloud", { text: z.string(), voiceId: z.string().optional() }, { kind: "small-change" }),
  action("tts.speak", "POST /api/tts/speak", "Read a line aloud", { text: z.string(), voiceId: z.string().optional() }, { kind: "small-change" }),
  action("voice.local-speak", "POST /api/voice/local/speak", "Read a line aloud with the built-in voice", { text: z.string() }, { kind: "small-change" }),
  action("voice.local", "GET /api/voice/local", "See the built-in voice", {}, { kind: "look" }),
  action("voice.local-prepare", "POST /api/voice/local/prepare", "Set up the built-in voice", {}, { kind: "small-change" }),
  action("voice.local-cancel", "POST /api/voice/local/cancel", "Stop downloading the built-in voice", {}, { kind: "small-change" }),
  action("voice.local-remove", "DELETE /api/voice/local", "Remove the built-in voice", {}, { kind: "app-upkeep" }),
  action("live.end", "POST /api/voice/call/end", "End a live call", { callId: z.string() }, { kind: "call" }),
  action("live.call", "GET /api/voice/call", "See the live call", {}, { kind: "look" }),
  action("live.settings", "PATCH /api/voice/settings", "Choose which service calls and dictation use, its models, the language spoken, the names and words to hear right, and how calls behave", {
    callService: z.enum([...VOICE_SERVICE_IDS, "local"]).optional(), dictationService: z.enum(DICTATION_SERVICE_IDS).optional(), language: z.enum(VOICE_LANGUAGE_CODES).optional(),
    readTypedReplies: z.boolean().optional(), idleMinutes: z.number().optional(), models: modelPickChangesSchema.optional(), pause: pauseSchema.optional(), words: wordsSchema.optional(),
  }, { kind: "small-change" }),
  action("live.services", "GET /api/voice/services", "See the services calls and dictation can use", {}, { kind: "look" }),
  action("live.voices", "GET /api/voice/services/:id/voices", "See the voices a call service has", {}, { kind: "look" }),
  action("live.models", "GET /api/voice/services/:id/models/:use", "See the models a service has for one use: answering, voice or hearing", {}, { kind: "look" }),
  action("workspace.set-banner", "PUT /api/workspace/banner", "Set the workspace banner picture", { base64: z.string() }, { kind: "app-upkeep", body: "base64-field" }),
  action("workspace.remove-banner", "DELETE /api/workspace/banner", "Remove the workspace banner", {}, { kind: "app-upkeep" }),
];
