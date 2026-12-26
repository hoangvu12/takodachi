import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { StoreChange } from "../store.ts";
import { callEndedNote, createAfterCall } from "./after-call.ts";

describe("what the bot reads when a call ended", () => {
  it("quotes the last six things the person said, newest first, and nothing when a job took them all", () => {
    const note = callEndedNote(["one", "two", "three", "four", "five", "six", "seven"]);
    expect(note.match(/"(one|two|three|four|five|six|seven)"/g)).toEqual(['"seven"', '"six"', '"five"', '"four"', '"three"', '"two"']);
    expect(callEndedNote([])).not.toContain("also said");
  });
});

describe("waking the bot after a call", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("waits until the bot is done with its work, and wakes it once", async () => {
    let busy = true, changed: (change: StoreChange) => void = () => {};
    const woken: string[] = [];
    const afterCall = createAfterCall({
      store: { onChange: (listener) => { changed = listener; return () => {}; } },
      busy: () => busy, log: () => {},
      start: async (botId, threadId) => { woken.push(`${botId} ${threadId}`); },
    });
    afterCall.ended({ botId: "bot1", threadId: "t1", saidSinceTask: [] });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(woken).toEqual([]);
    busy = false;
    changed({ type: "bot", botId: "bot1" });
    changed({ type: "bot", botId: "bot1" });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(woken).toEqual(["bot1 t1"]);
  });
});
