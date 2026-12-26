import { failedTurnCause } from "../../packages/shared/failed-turn.ts";

type Row = { role: string; kind: string; at: number; text?: string; attachments?: readonly unknown[]; reaction?: unknown; autoSummary?: boolean;
  peerResume?: unknown; tool?: { name?: string; newSession?: unknown }; via?: string };

export function turnEndsUnread(turn: { shows: boolean; routineReportThread: string | null; ranInItsChat: boolean; quietInItsChat: boolean; internal: boolean; reviewAnswer: boolean }): boolean {
  if (!turn.shows) return false;
  if (turn.internal && !turn.reviewAnswer) return false;
  return !turn.routineReportThread || (turn.ranInItsChat && !turn.quietInItsChat);
}

export function turnShows(path: readonly Row[], startedAt: number | undefined, reply: string): boolean {
  const lastAsk = path.findLastIndex((row) => row.role === "user");
  const rows = startedAt === undefined ? path.slice(lastAsk + 1) : path.filter((row) => row.at >= startedAt && row.role !== "user");
  if (!rows.length) return reply.trim() !== "";
  return rows.some(shownRow);
}

function shownRow(row: Row): boolean {
  if (row.via === "call" || row.reaction || row.autoSummary || row.tool?.newSession) return false;
  if (row.kind === "digest" || row.kind === "screen" || row.kind === "compacted") return false;
  if (row.kind === "activity") return !row.peerResume && failedTurnCause(row.tool?.name ?? "") !== null;
  if (row.kind === "text" && !row.attachments?.length) return (row.text ?? "").trim() !== "";
  return true;
}
