import type { Action } from "./action.ts";
import { BOTS } from "./bots.ts";
import { CHATS } from "./chats.ts";
import { COMPUTERS } from "./computers.ts";
import { DESKTOP_APP } from "./desktop-app.ts";
import { DEVICES } from "./devices.ts";
import { KEYS } from "./keys.ts";
import { MCP } from "./mcp.ts";
import { PEOPLE } from "./people.ts";

export type { Action, Method } from "./action.ts";

export const ACTION_CATALOG: readonly Action[] = [...BOTS, ...CHATS, ...COMPUTERS, ...DESKTOP_APP, ...DEVICES, ...KEYS, ...MCP, ...PEOPLE];

const BY_ID = new Map(ACTION_CATALOG.map((action) => [action.id, action]));

export function findAction(id: string): Action | undefined {
  return BY_ID.get(id);
}
