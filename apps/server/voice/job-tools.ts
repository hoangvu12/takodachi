import type { OpenCall, SayUpdate } from "./contract.ts";
import { languageBrief } from "./languages.ts";

export const DELEGATE = {
  name: "delegate",
  description: "Give a job to your own work, the side of you that has the computer, files, web, apps and memory. Also for a change to a running job, a stop, and the user's answer to a question from your work. Not for talk you can hold yourself. Returns at once; the result reaches you later.",
  parameters: {
    type: "object",
    properties: {
      request: {
        type: "string",
        description: "The job in your own words, in the user's language, for a reader who did not hear the call: what to do or find out, and what to come back with. Keep every limit and every \"do not\" the user gave. At most 8000 characters. To stop the work, only the word stop. For an answer, only the answer, and an option exactly as it was listed.",
      },
    },
    required: ["request"],
  },
} as const;
export const END_CALL = {
  name: "end_call",
  description: "End the call. Only when the user clearly asks to hang up.",
  parameters: { type: "object", properties: {} },
} as const;

const TYPED = "[Typed in the chat]";
export const HOW_TO_DELEGATE = [
  "To delegate, say one short sentence that names the job and call the function delegate right after it: only the call starts the work. To hang up when the user asks for it, call the function end_call.",
  "Your work does not hear the call. All it gets is the request you write, so write the job itself, in the user's language: what to do or find out, what to come back with, every name, number and detail it needs, and every limit the user set. Write what the user means, not the sentence as it came in. Use their exact words only where the wording is part of the job: a name, a search phrase, a message to send. No recap of the conversation, and no steps nobody asked for.",
  "A correction or a new detail for a running job goes through delegate too. It is the same job, changed: never say that something new started. When the user wants the work stopped, the request is only the word stop.",
  `A message that starts with ${TYPED} is what the user typed in the chat during the call. Your work has it already, so do not delegate it again unless the user asks for something out loud that needs it; then put the text or link into the request letter for letter. When it brings a file or picture, say that it came in and delegate to have it looked at. Never read a link aloud.`,
].join("\n");
export const MAX_TASK_CHARS = 8_000;
export const TOO_LONG = `Nothing was started: the request is over ${MAX_TASK_CHARS} characters. Say the same job more briefly, keep every limit the user set, and call delegate again now.`;
export const RECEIPT = "It is under way. The result is not known yet. Tell the user so in a few words if you have not, and go on with the conversation.";
export const ENDING = "The call ends now.";

const REPORT = "[Report from your own work]";
const HOW_TO_REPORT = `A message that starts with ${REPORT} is never the user talking: it is what your own work brought back. Do what it says, in the language of the conversation, without mentioning the message.`;

const REPORT_KIND: Readonly<Record<SayUpdate["kind"], string>> = {
  result: "Tell the user this result now, in your own words and briefly:",
  question: "Ask the user this now and wait for the answer:",
  approval: "Ask the user for this permission now, clearly, and wait for a yes or no:",
  line: "Say this to the user now:",
};

export const reportOf = ({ kind, full }: Pick<SayUpdate, "kind" | "full">): string => `${REPORT} ${REPORT_KIND[kind]} ${full}`;
export const noteOf = (text: string): string => `[Note to yourself, not the user talking: do not answer it] ${text}`;

const MAX_TYPED_CHARS_FOR_VOICE = 8_000;
const ATTACHMENT = /<attached-(file|image|zip)\b[^>]*\/>/g;
export const typedForVoice = (text: string): string => text
  .replace(ATTACHMENT, (_tag, kind) => kind === "image" ? "(a picture that you cannot see)" : "(a file that you cannot open)")
  .slice(0, MAX_TYPED_CHARS_FOR_VOICE);
export const typedOf = (text: string): string => `${TYPED} ${text}`;
export const isOurOwnMessageEchoed = (text: string): boolean => [REPORT, TYPED].some((mark) => text.trimStart().startsWith(mark));

const PACE = { slower: "Speak slowly.", normal: "", faster: "Speak fast." } as const;

export function briefOf({ instructions, history, language, likely, speed }: Pick<OpenCall, "instructions" | "history" | "language" | "likely" | "speed">, { functions = true }: { functions?: boolean } = {}): string {
  return [
    instructions,
    ...(functions ? [HOW_TO_DELEGATE, HOW_TO_REPORT] : []),
    ...languageBrief({ language, likely }),
    ...(typeof speed === "string" && PACE[speed] ? [PACE[speed]] : []),
    ...(history.length ? ["", "The chat before this call:", ...history.map(({ who, text }) => `${who === "person" ? "User" : "You"}: ${text}`)] : []),
  ].join("\n");
}

export function requestIn(args: unknown): string | undefined {
  let parsed = args;
  if (typeof args === "string") {
    try { parsed = JSON.parse(args); }
    catch { return undefined; }
  }
  const request = parsed && typeof parsed === "object" ? (parsed as { request?: unknown }).request : undefined;
  return typeof request === "string" && request.trim() ? request.trim() : undefined;
}
