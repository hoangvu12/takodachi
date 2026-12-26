import type { TurnImageInput } from "../contracts.ts";
import { extractTurnImages } from "../turn-images.ts";

const MAX_TYPED_CHARS = 40_000;
const MAX_KEPT_CHARS = 8_000;
const MAX_PICTURES = 2;
const ATTACHMENT = /<attached-(file|image|zip)\b[^>]*\/>/g;
const UNSEEN_PICTURE = "(a picture that you cannot see)";
const SEEN_PICTURE = "(a picture that you see)";
const TYPED = "[Typed in the chat]";

export interface TypedInChat {
  text: string;
  pictures: readonly TurnImageInput[];
}

export function typedForVoice(message: string, takesPictures: readonly string[]): TypedInChat {
  const { text, images } = extractTurnImages(message, { maxCount: Infinity, maxBytes: Infinity });
  const pictures = images.filter(({ mime }) => takesPictures.includes(mime)).slice(0, MAX_PICTURES);
  const words = text.replace(ATTACHMENT, (_tag, kind) => kind === "image" ? UNSEEN_PICTURE : "(a file that you cannot open)").trim().slice(0, MAX_TYPED_CHARS);
  return { text: linesOf([words, ...Array<string>(images.length - pictures.length).fill(UNSEEN_PICTURE)]), pictures };
}

export const inWords = ({ text, pictures }: TypedInChat, seesPictures = false): string =>
  linesOf([text, ...pictures.map(() => seesPictures ? SEEN_PICTURE : UNSEEN_PICTURE)]);
export const keptOf = (typed: TypedInChat): string => inWords(typed).slice(0, MAX_KEPT_CHARS);
export const typedOf = (typed: TypedInChat, seesPictures?: boolean): string => `${TYPED} ${inWords(typed, seesPictures)}`;

export const HOW_TO_TAKE_TYPED = `A message that starts with ${TYPED} is what the user typed in the chat during the call. Your work has it already, so do not delegate it again unless the user asks for something out loud that needs it; then put the text or link into the request letter for letter. When it brings a file or a picture that you cannot open or see, say that it came in and delegate to have it looked at. A picture that you see, look at yourself. Never read a link aloud.`;
export const isTypedInChat = (text: string): boolean => text.trimStart().startsWith(TYPED);

function linesOf(lines: readonly string[]): string {
  return lines.filter(Boolean).join("\n");
}
