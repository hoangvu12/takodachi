import { ACTION_KINDS, type ActionKind } from "../../../packages/shared/action-kinds.ts";

const UNASKED_UNTIL_THE_SECOND_AI: ReadonlySet<ActionKind> = new Set<ActionKind>(["make-bot", "own-work", "your-words"]);

export const asksToday = (kind: ActionKind): boolean => ACTION_KINDS[kind].asks !== "never" && !UNASKED_UNTIL_THE_SECOND_AI.has(kind);
