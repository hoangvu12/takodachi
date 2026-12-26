/** GPT-Live caps each append at 500 tokens. A 500 UTF-8 byte budget is
 * conservative even for emoji/CJK, unlike a prose-only character estimate.
 * Byte-level tokenization cannot produce more tokens than input bytes. */
const APPEND_BYTE_LIMIT = 500;
const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(text).length;

/** Standard UTF-8 accounting; stop at a complete code point, not a surrogate. */
function bytePrefix(text: string, budget: number): string {
  return new TextDecoder().decode(encoder.encode(text).subarray(0, budget), { stream: true });
}
const MAX_SPOKEN_CHUNKS = 3;
export const FULL_ANSWER_IN_CHAT = "The full answer is in the chat.";

/** Group speakable utterances (from /api/tts/prepare) into appends. Long
 * answers are cut at a sentence boundary with a pointer to the chat, because
 * a voice reading four minutes of a report is not a conversation. */
export function commentaryChunks(utterances: string[]): string[] {
  const chunks: string[] = [];
  let current = "";
  let truncated = false;
  for (const raw of utterances) {
    const utterance = raw.replace(/\s+/g, " ").trim();
    if (!utterance) continue;
    const pieces = bytes(utterance) > APPEND_BYTE_LIMIT ? splitLong(utterance) : [utterance];
    for (const piece of pieces) {
      if (current && bytes(current) + 1 + bytes(piece) > APPEND_BYTE_LIMIT) {
        chunks.push(current);
        current = "";
      }
      if (chunks.length >= MAX_SPOKEN_CHUNKS) {
        truncated = true;
        break;
      }
      current = current ? `${current} ${piece}` : piece;
    }
    if (truncated) break;
  }
  if (current && chunks.length < MAX_SPOKEN_CHUNKS) chunks.push(current);
  else if (current) truncated = true;
  if (truncated && chunks.length) {
    const last = chunks[chunks.length - 1];
    chunks[chunks.length - 1] = bytes(last) + 1 + bytes(FULL_ANSWER_IN_CHAT) <= APPEND_BYTE_LIMIT
      ? `${last} ${FULL_ANSWER_IN_CHAT}`
      : `${bytePrefix(last, APPEND_BYTE_LIMIT - bytes(FULL_ANSWER_IN_CHAT) - 1).replace(/\s+\S*$/, "")} ${FULL_ANSWER_IN_CHAT}`;
  }
  return chunks;
}

export const appendsOf = (text: string, bytesKeptFree: number): string[] => splitLong(text.replace(/\s+/g, " ").trim(), APPEND_BYTE_LIMIT - bytesKeptFree);

function splitLong(text: string, limit = APPEND_BYTE_LIMIT): string[] {
  const out: string[] = [];
  let rest = text;
  while (bytes(rest) > limit) {
    const window = bytePrefix(rest, limit);
    const sentence = Math.max(window.lastIndexOf(". "), window.lastIndexOf("! "), window.lastIndexOf("? "));
    const space = window.lastIndexOf(" ");
    const cut = sentence > window.length / 2 ? sentence + 1 : space > 0 ? space : window.length;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/** Keep appended content inside the per-append limit. */
export function clampAppend(content: string): string {
  const text = content.replace(/\s+/g, " ").trim();
  return bytes(text) <= APPEND_BYTE_LIMIT ? text : `${bytePrefix(text, APPEND_BYTE_LIMIT - bytes("…")).replace(/\s+\S*$/, "")}…`;
}

/** A call's length as a clock: m:ss under an hour ("0:07", "1:42"),
 * h:mm:ss from an hour on ("1:02:05"). Whole seconds; a value that is not a
 * length reads as 0:00. */
export function formatCallDuration(seconds: number): string {
  const total = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const hours = Math.floor(total / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  const rest = String(total % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

/** A Live call row's text: what a client that does not know kind "call"
 * shows as a plain line ("Call with Ada · 1:42"). */
export function liveCallRowText(botName: string, seconds: number): string {
  return `Call with ${botName} · ${formatCallDuration(seconds)}`;
}
