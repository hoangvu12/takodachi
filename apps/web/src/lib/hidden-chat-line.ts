import type { Message } from "@/state/store";
import { isCancelledTranscriptRow } from "../../../../packages/shared/client-cancel";
import { isPureLeakedBotText } from "../../../../packages/shared/system-message-guard";
import { routineStartName } from "@/components/RoutineStartLine";

export const saidOnACall = ({ via }: Pick<Message, "via">): boolean => via === "call";

export function hiddenChatLine(message: Message): boolean {
  if (saidOnACall(message) || message.forModel || message.reaction || isCancelledTranscriptRow(message) || message.tool?.newSession) return true;
  if (message.kind === "digest" || (message.kind === "activity" && message.peerResume)) return true;
  if (message.role === "bot" && message.kind === "text" && !message.attachments?.length) return isPureLeakedBotText(message.text);
  return message.role === "user" && message.kind === "text" && routineStartName(message) !== null;
}
