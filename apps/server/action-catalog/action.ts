import { z } from "zod";

import { CONFIG_SECRET_MAPS, CONFIG_SECRET_PATHS, configSecrets } from "../../../packages/shared/saved-secrets.ts";
import type { DoneIn } from "../../../packages/shared/ways-in.ts";
import { BORDERLINE } from "./borderline.ts";

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
export type Risk = "everyday" | "approval";

export type ActionBody = "json" | "base64-field" | "document-field";

export interface Action {
  id: string;
  title: string;
  method: Method;
  path: string;
  input: z.ZodObject;
  queryFields: readonly string[];
  body: ActionBody;
  writesInstructions(input: Record<string, unknown>): boolean;
  risk: Risk;
  asksFirst(input: Record<string, unknown>): boolean;
  asksEvenWithFullAccess: boolean;
  cannotUndo: boolean;
  personOnly: { doneIn: DoneIn } | null;
  otherDevice: boolean;
  done: string | null;
}

interface Options {
  risk: Risk | "borderline";
  personOnly?: DoneIn;
  otherDevice?: true;
  query?: readonly string[];
  body?: ActionBody;
  writesInstructions?: true | ((input: Record<string, unknown>) => boolean);
  asksOnlyWhen?: (input: Record<string, unknown>) => boolean;
  asksEvenWithFullAccess?: true;
  cannotUndo?: true;
  done?: string;
}

const KEY_TYPED_BY_PERSON = "A key is typed by the person, in Settings, never sent by a bot.";

export function action(id: string, route: `${Method} /api/${string}`, title: string, fields: Record<string, z.ZodType>, options: Options): Action {
  const [method, path] = route.split(" ") as [Method, string];
  const risk = riskOf(id, options.risk);
  if (options.asksOnlyWhen && risk !== "approval") throw new Error(`${id} asks only for approval Actions`);
  if (options.asksEvenWithFullAccess && risk !== "approval") throw new Error(`${id} asks even with full access, so its risk is approval`);
  if (options.cannotUndo && risk !== "approval") throw new Error(`${id} can't be undone, so its risk is approval`);
  const params = Object.fromEntries([...path.matchAll(/:(\w+)/g)].map(([, name]) => [name!, z.string().min(1)]));
  const taken = Object.keys(fields).find((name) => name in params);
  if (taken) throw new Error(`${id} names ${taken} in its path and its fields, so the route would never get the field`);
  const strict = z.strictObject({ ...params, ...fields });
  const input = path === "/api/config" && !options.personOnly
    ? strict.refine((body) => configSecrets(body).size === 0, KEY_TYPED_BY_PERSON)
    : strict;
  return {
    id,
    title,
    method,
    path,
    input,
    queryFields: method === "GET" ? Object.keys(fields) : options.query ?? [],
    body: options.body ?? "json",
    writesInstructions: (input) => (typeof options.writesInstructions === "function" ? options.writesInstructions(input) : options.writesInstructions === true),
    risk,
    asksFirst: (input) => risk === "approval" && (options.asksOnlyWhen?.(input) ?? true),
    asksEvenWithFullAccess: options.asksEvenWithFullAccess ?? false,
    cannotUndo: options.cannotUndo ?? options.asksEvenWithFullAccess ?? false,
    personOnly: options.personOnly ? { doneIn: options.personOnly } : null,
    otherDevice: options.otherDevice ?? false,
    done: options.done ?? null,
  };
}

function riskOf(id: string, risk: Risk | "borderline"): Risk {
  const decided = Object.hasOwn(BORDERLINE, id) ? BORDERLINE[id as keyof typeof BORDERLINE] : undefined;
  if (risk !== "borderline") {
    if (decided) throw new Error(`${id} has a fixed risk, so take it out of BORDERLINE`);
    return risk;
  }
  if (!decided) throw new Error(`${id} is borderline: decide its risk in BORDERLINE`);
  return decided.risk;
}

function keyFields(value: z.ZodType): Record<string, z.ZodType> {
  const groups = new Map<string, Record<string, z.ZodType>>();
  const add = (path: string, field: z.ZodType) => {
    const [group, name] = path.split(".") as [string, string];
    groups.set(group, { ...groups.get(group), [name]: field.optional() });
  };
  for (const path of CONFIG_SECRET_PATHS) add(path, value);
  for (const path of CONFIG_SECRET_MAPS) add(path, z.record(z.string(), value));
  return Object.fromEntries([...groups].map(([group, shape]) => [group, z.strictObject(shape).optional()]));
}

export const SECRET_KEYS = keyFields(z.string().min(1));
export const REMOVED_KEYS = keyFields(z.literal(""));
