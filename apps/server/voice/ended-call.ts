import type { CallFrame, CallTrouble } from "../../../packages/shared/voice-call.ts";
import type { LiveCallState, LiveEndReason } from "../../../packages/shared/wire.ts";
import type { CloseReason } from "./contract.ts";
import type { SoundCall, SoundPage } from "./sound-socket.ts";

export const END_OF: Record<CloseReason, { reason: LiveEndReason; trouble?: CallTrouble }> = {
  done: { reason: "hung-up" },
  refused: { reason: "error", trouble: "key" },
  allowance: { reason: "error", trouble: "allowance" },
  network: { reason: "connection-lost", trouble: "network" },
  expired: { reason: "expired" },
  service: { reason: "error", trouble: "service" },
};

export const endedFrame = ({ trouble, refusedModel }: LiveCallState): CallFrame => ({ type: "ended", ...(trouble ? { trouble } : {}), ...(refusedModel ? { refusedModel } : {}) });

export const soundOfEnded = (state: LiveCallState) => (page: SoundPage): SoundCall => {
  page.tell(endedFrame(state));
  page.close();
  return { sound: () => {}, heard: () => {}, pause: () => {}, gone: () => {} };
};
