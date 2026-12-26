import { SEND_MESSAGE_TOOL } from "../../../packages/shared/turn-progress.ts";
import type { HarnessClient } from "./agents-client.ts";
import type { ToolCallResult } from "./agents-call.ts";

export const SEND_MESSAGE_MAX = 8_000;
export const SEND_MESSAGE_PATH = "/api/internal/send-message";

export async function callSendMessageTool(args: Record<string, unknown>, client: Pick<HarnessClient, "apiResponse">): Promise<ToolCallResult> {
  if (typeof args.end_turn !== "boolean") return { text: "Not sent: end_turn is required, true on your last bubble this turn and false otherwise.", isError: true };
  const { ok, body } = await client.apiResponse(SEND_MESSAGE_PATH, { method: "POST", body: JSON.stringify({ text: args.text, end_turn: args.end_turn, ...(args.to === undefined ? {} : { to: args.to }) }) });
  if (!ok) return { text: String(body.error ?? "Not sent: the chat did not answer."), isError: true };
  return { text: String(body.text ?? ""), ...(body.isError === true ? { isError: true } : {}) };
}

export const SEND_MESSAGE_TOOL_DEFINITION = {
  name: SEND_MESSAGE_TOOL,
  description: "Post one chat bubble to the person in this chat: the only way your words reach them here. Markdown, up to 8,000 characters.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      text: { type: "string", maxLength: SEND_MESSAGE_MAX, description: "Left out, with end_turn: true: the turn ends and the person sees nothing." },
      to: { type: "string", enum: ["call"], description: "Only on a voice call: the text is said aloud there and does not show in the chat." },
      end_turn: { type: "boolean", description: "true ends the turn right there, with no step after it: send it last, after any call it reports on. false while work or a result is still to come, so on an ack too, unless you only wait for what you already started." },
    },
    required: ["end_turn"],
  },
};
