import type { OpenCall } from "./contract.ts";

const WRITE_MS = 8_000;
const TURNS = 16;
const CHARS = 6_000;

export async function writeMissingTask(said: OpenCall["history"], write: ((prompt: string, options: { timeoutMs: number }) => Promise<string>) | null): Promise<string | null> {
  if (!write) return null;
  const conversation = said.slice(-TURNS).map(({ who, text }) => `${who === "person" ? "User" : "Assistant"}: ${text}`).join("\n").slice(-CHARS);
  const task = await write([
    "Below is the end of a voice call between a user and their assistant. Write down the task the user gives at its very end, for someone who did not hear the call: what to do or find out and what to come back with, with every name, number, detail and limit from earlier that it needs, in the language the user speaks.",
    "The words were taken down by a machine, so write what the user means and not the misheard words. Leave out tasks the user gave before. When the user only wants the work stopped, write only the word stop.",
    "Answer with only the task.",
    "",
    conversation,
  ].join("\n"), { timeoutMs: WRITE_MS }).catch(() => "");
  return task.trim() || null;
}

export function withLastWords(said: OpenCall["history"], words: string): OpenCall["history"] {
  const kept = said.filter(({ who }) => who === "person").map(({ text }) => text).join(" ");
  return kept.includes(words) ? said : [...said, { who: "person", text: words }];
}
