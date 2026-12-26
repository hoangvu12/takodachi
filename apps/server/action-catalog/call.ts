import { z } from "zod";

import { ON_DEVICE_PARAM } from "../../../packages/shared/device-link.ts";
import type { RouteCall } from "../answer-as.ts";
import { doneInWords, type PlaceReader } from "../app-places.ts";
import { serverLine } from "../server-lines.ts";
import type { Action } from "./action.ts";
import { asksToday } from "./asks-today.ts";
import { ACTION_CATALOG } from "./index.ts";
import { ACTION_LABELS, type ActionLabel, type ActionLabels, type Control, type Label } from "./labels.ts";

const MAX_FOUND = 15;

interface Found { action: Action; choices: readonly string[] }
interface Score { hits: number; close: number }

const wordsOf = (text: string) => [...new Set(text.toLowerCase().split(/[^\p{L}\p{M}\p{N}-]+/u).filter(Boolean))];

const labelText = (label: Label, language?: string) =>
  [label].flat().map((key) => serverLine(language, key as ActionLabel).replace(/\{\w+\}/g, " ")).join(" ");

function scoreOf(wanted: readonly string[], texts: readonly string[]): Score {
  const all = texts.join("\n").toLowerCase();
  const share = (text: string) => {
    const words = wordsOf(text);
    return words.filter((word) => wanted.includes(word)).length / Math.max(words.length, 1);
  };
  return { hits: wanted.filter((word) => all.includes(word)).length, close: Math.max(0, ...texts.map(share)) };
}

const byScore = (a: Score, b: Score) => b.hits - a.hits || b.close - a.close;

export function searchActions(words: string, language?: string, labels: ActionLabels = ACTION_LABELS): Found[] {
  const exact = ACTION_CATALOG.find((action) => action.id === words.trim());
  if (exact) return [{ action: exact, choices: [] }];
  const wanted = wordsOf(words);
  const shown = (control: Control) => ("noControl" in control ? [] : control.flatMap((label) => [labelText(label), labelText(label, language)]));
  const found = ACTION_CATALOG.map((action) => {
    const own = `${action.id} ${action.title}`;
    const entry = labels[action.id] ?? [];
    if (!("choices" in entry)) return { action, choices: [], ...scoreOf(wanted, [own, ...shown(entry)]) };
    const scored = Object.entries(entry.choices).map(([choice, control]) => {
      const texts = [...shown(control), choice];
      return { line: texts.length > 1 ? `"${texts[1]!.trim()}": ${choice}` : choice, texts, ...scoreOf(wanted, texts) };
    }).sort(byScore);
    const best = scored.filter((one) => byScore(one, scored[0]!) === 0 && one.hits > 0);
    return { action, choices: best.map(({ line }) => line), ...scoreOf(wanted, [own, ...best.flatMap(({ texts }) => texts)]) };
  });
  return found.filter(({ hits }) => hits > 0).sort(byScore).slice(0, MAX_FOUND).map(({ action, choices }) => ({ action, choices }));
}

function choices(field: z.ZodType): readonly unknown[] | undefined {
  let inner = field;
  while (inner instanceof z.ZodOptional || inner instanceof z.ZodNullable) inner = inner.unwrap() as z.ZodType;
  return inner instanceof z.ZodEnum ? inner.options : undefined;
}

export const requiredFields = (input: z.ZodObject): ReadonlySet<PropertyKey> => new Set(input.safeParse({}).error?.issues.map(({ path }) => path[0]!));

export function describeAction(action: Action, reader: PlaceReader = { language: undefined, botName: "the bot" }, chosen: readonly string[] = []): string {
  const shape = action.input.shape as Record<string, z.ZodType>;
  const required = requiredFields(action.input);
  const fields = Object.entries(shape).map(([name, field]) => {
    const options = choices(field);
    return `${name}${required.has(name) ? "" : "?"}${options ? ` = ${options.join("|")}` : ""}`;
  });
  const whoDecides = action.personOnly ? `the person's to do, in ${doneInWords(action.personOnly.doneIn, reader)}` : asksToday(action.kind) ? `asks the person first${action.asksFirst({}) ? "" : " when it widens access"}` : "applies at once";
  return `${action.id}: ${action.title} (${whoDecides}; input: ${fields.join(", ") || "none"})${chosen.length ? `. For what you searched: ${chosen.join(", ")}` : ""}`;
}

export function routeCall(action: Action, input: Record<string, unknown>, device?: string): RouteCall {
  const used = new Set<string>();
  const path = action.path.replace(/:(\w+)/g, (_, name: string) => {
    used.add(name);
    return encodeURIComponent(String(input[name]));
  });
  const query = new URLSearchParams();
  for (const name of action.queryFields) {
    used.add(name);
    const value = input[name];
    if (value !== undefined) query.set(name, typeof value === "string" ? value : JSON.stringify(value));
  }
  if (device) query.set(ON_DEVICE_PARAM, device);
  const search = query.size ? `?${query}` : "";
  if (action.method === "GET") return { method: "GET", path: `${path}${search}` };
  const fields = Object.fromEntries(Object.entries(input).filter(([name]) => !used.has(name)));
  const body = action.body === "base64-field"
    ? { bytes: Buffer.from(String(fields.base64), "base64"), type: String(fields.type ?? "application/octet-stream") }
    : { bytes: Buffer.from(JSON.stringify(action.body === "document-field" ? fields.document : fields)), type: "application/json" };
  return { method: action.method, path: `${path}${search}`, body };
}
