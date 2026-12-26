import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { NOTICES } from "../../apps/web/src/lib/notices.ts";
import { launchVerificationServer, type VerificationServer } from "../control-tako.ts";
import { openGalleryTab, type GalleryTab } from "./chat-gallery/cdp.ts";
import { ensureUiBrowser } from "./control-tako-ui.ts";
import { fixtureApi, mountPreview, NO_HOT_RELOAD_IN_A_PREVIEW, type MountedPreview } from "./preview-fixture.ts";

const enabled = process.env.TAKO_UI_E2E === "1";
if (!enabled) console.log("skipping the call bar: set TAKO_UI_E2E=1 for isolated browser qualification");

const IN_THE_NAME = `[data-call-seat="top"]`;
const ON_THE_MESSAGE_BOX = `[data-call-seat="dock"]`;
const hangUpOf = (bar: string) => `${bar} button[aria-label="Hang up"]`;
const WHAT_WAS_SAID = `${IN_THE_NAME} button[aria-label="What was said"]`;
const NAME = "[data-chathead-pill]";
const SIDE_HIDE = "[data-side-hide]";
const SAID = "[data-call-turns]";
const LINE = `[data-testid="call-record"]`;
const SMOOTH_STEP_PX = 8;
const GLIDING_LINE_STEP_PX = 16;
const A_SECOND_OF_THE_CALLS_CLOCK_MS = 1_300;

interface Frame { message: number; bar: number | null }

const IN_THE_PAGE = `
  window.lastMessage = () => [...document.querySelectorAll("[data-message-row]")].at(-1);
  window.chatScroller = () => {
    for (let at = window.lastMessage().parentElement; at; at = at.parentElement) {
      if (/auto|scroll/.test(getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight) return at;
    }
    return null;
  };
  window.middleOf = (selector) => {
    const box = document.querySelector(selector)?.getBoundingClientRect();
    return box ? box.top + box.height / 2 : null;
  };
  window.watchFrames = (ms, bar) => new Promise((done) => {
    const message = window.lastMessage(), frames = [], from = performance.now();
    const asPainted = (read) => {
      const laidOut = new ResizeObserver(() => { laidOut.disconnect(); read(); });
      laidOut.observe(document.body);
    };
    const frame = () => asPainted(() => {
      frames.push({ message: message.getBoundingClientRect().top, bar: window.middleOf(bar + " [data-call-shape]") });
      if (performance.now() - from < ms) requestAnimationFrame(frame); else done(frames);
    });
    requestAnimationFrame(frame);
  });
  true`;

(enabled ? describe : describe.skip)("the call bar, pressed and scrolled with a real mouse", () => {
  let fixture: VerificationServer;
  let preview: MountedPreview;
  let tab: GalleryTab;
  let api: ReturnType<typeof fixtureApi>;
  let bot: { id: string; threadId: string };
  let newest: string | null = null;
  let calls = 0;
  const errors: string[] = [];

  beforeAll(async () => {
    const tools = await ensureUiBrowser();
    if (!tools.chrome) throw new Error("needs the pinned Chrome for Testing");
    fixture = await launchVerificationServer(process.env);
    api = fixtureApi(fixture.info.url);
    await api("PATCH", "/api/config", { language: "en" });
    const { bots } = await api("GET", "/api/bots");
    bot = bots.find((one: { hidden?: boolean }) => !one.hidden);
    await api("PATCH", `/api/bots/${bot.id}`, { welcomed: true });
    preview = await mountPreview(fixture, { entry: "/scripts/testing/call-bar-preview.tsx", route: "/__call-bar.html", title: "The call bar", logLevel: "warn", hmr: false });
    tab = await openGalleryTab(tools.chrome, join(fixture.info.dataDir, "chrome"), fixture.info.dataDir, NOTICES);
    tab.on((method, params) => {
      const said = method === "Runtime.exceptionThrown" ? params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text : "";
      if (said && !said.includes(NO_HOT_RELOAD_IN_A_PREVIEW)) errors.push(said);
    });
    await tab.request("Emulation.setDeviceMetricsOverride", { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
  }, 240_000);

  afterAll(async () => {
    await tab?.close();
    await preview?.close();
    await fixture?.close();
  });

  const js = (value: unknown) => JSON.stringify(value);
  const isShown = (selector: string) => tab.evaluate(`Boolean(document.querySelector(${js(selector)}))`);
  const middleOf = (selector: string): Promise<{ x: number; y: number }> =>
    tab.evaluate(`(() => { const { x, y, width, height } = document.querySelector(${js(selector)}).getBoundingClientRect(); return { x: x + width / 2, y: y + height / 2 }; })()`);
  const pressWithTheMouse = async (selector: string) => {
    const at = await middleOf(selector);
    await tab.request("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
    await tab.request("Input.dispatchMouseEvent", { type: "mousePressed", ...at, button: "left", clickCount: 1 });
    await tab.request("Input.dispatchMouseEvent", { type: "mouseReleased", ...at, button: "left", clickCount: 1 });
  };
  const turnTheWheelOver = async (selector: string, deltaY: number) =>
    tab.request("Input.dispatchMouseEvent", { type: "mouseWheel", ...await middleOf(selector), deltaX: 0, deltaY });
  const motion = (value: "no-preference" | "reduce") => tab.request("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value }] });
  const atRest = () => expect.poll(() => tab.evaluate(`document.getAnimations().some((one) => one.timeline === document.timeline && one.playState === "running" && one.effect?.getComputedTiming().iterations !== Infinity)`), { timeout: 15_000 }).toBe(false);
  const arrives = (message: { id: string }) => `window.callBar.dispatch({ type: "messageAdded", threadId: ${js(bot.threadId)}, message: { ...${js({ ...message, parentId: newest })}, at: Date.now() } })`;
  const lineOf = (callId: string) => {
    const message = { id: `line-${callId}`, role: "bot", kind: "call", text: "call · 12s", call: { callId, botId: bot.id, client: "desktop", startedAt: Date.now() - 12_000, endedAt: Date.now(), seconds: 12, endReason: "hung-up" } };
    const script = arrives(message);
    newest = message.id;
    return script;
  };
  const call = (does: string) => tab.evaluate(`window.call.${does}; true`);
  const startACall = async () => {
    const callId = `call-${++calls}`;
    await tab.evaluate(`window.call = window.callBar.openStandInCall(${js({ botId: bot.id, threadId: bot.threadId, service: "deepgram" })}); true`);
    await call(`show(${js({ phase: "quiet", callId, startedAt: Date.now() - 12_000 })})`);
    return callId;
  };
  const openAFullChat = async () => {
    newest = (await api("GET", `/api/threads/${bot.threadId}/messages?limit=50`)).activeLeafId ?? null;
    await tab.request("Page.navigate", { url: preview.previewUrl });
    await expect.poll(() => isShown(`[data-sidebar-bot-row="${bot.id}"]`), { timeout: 60_000 }).toBe(true);
    await tab.evaluate(`document.querySelector('[data-sidebar-bot-row="${bot.id}"]').click()`);
    await expect.poll(() => isShown(".composer-pill textarea"), { timeout: 30_000 }).toBe(true);
    await tab.evaluate(IN_THE_PAGE);
    for (let nr = 1; nr <= 16; nr++) {
      const message = { id: `said-${nr}`, role: nr % 2 ? "user" : "bot", kind: "text", text: nr % 2 ? `And step ${nr}?` : `Step ${nr} is done: the cache key follows the packages only, and the build log shows it was used.` };
      await tab.evaluate(`${arrives(message)}; true`);
      newest = message.id;
    }
    await expect.poll(() => tab.evaluate(`document.querySelectorAll("[data-message-row]").length`), { message: "the chat's messages" }).toBeGreaterThanOrEqual(16);
    await tab.evaluate("document.fonts.ready.then(() => true)");
    await atRest();
    await tab.evaluate("(() => { const chat = window.chatScroller(); chat.scrollTop = chat.scrollHeight; return true; })()");
  };
  const chatRestsAtItsEnd = () => tab.evaluate("(() => { const chat = window.chatScroller(); return chat !== null && chat.scrollHeight - chat.clientHeight - chat.scrollTop < 2; })()");
  const stepsOf = (frames: Frame[]) => frames.slice(1).map((frame, at) => frame.message - frames[at]!.message);
  const strayedFromItsWayBy = (frames: Frame[]) => {
    const from = frames[0]!.message, to = frames.at(-1)!.message, tops = frames.map(({ message }) => message);
    return Math.max(Math.min(from, to) - Math.min(...tops), Math.max(...tops) - Math.max(from, to));
  };
  const watchFrames = (ms: number, bar: string) => `window.watchFrames(${ms}, ${js(bar)})`;
  const nameCanBePressed = () => tab.evaluate(`(() => { const name = document.querySelector(${js(NAME)}); return name !== null && name.closest("[inert]") === null && name.checkVisibility({ visibilityProperty: true }); })()`);
  const barMovedBy = (frames: Frame[]) => {
    const tops = frames.flatMap(({ bar }) => (bar === null ? [] : [bar]));
    return Math.max(...tops) - Math.min(...tops);
  };

  it("lets the person scroll back through what was said, and follows the newest line again once they are back at the bottom", async () => {
    await motion("no-preference");
    const lines = (count: number) => Array.from({ length: count }, (_, at) => ({ id: `turn-${at}`, who: at % 2 ? "bot" : "person", text: `Line ${at + 1} of the call, long enough to fill the width of what was said.`, final: true }));
    const said = (): Promise<{ top: number; fromNewest: number }> => tab.evaluate(`(() => { const list = document.querySelector(${js(SAID)}); return { top: list.scrollTop, fromNewest: list.scrollHeight - list.clientHeight - list.scrollTop }; })()`);
    const whereTheWheelLeavesIt = async () => {
      for (let was = -1; ;) {
        const { top } = await said();
        if (top === was) return top;
        was = top;
        await new Promise((done) => setTimeout(done, 150));
      }
    };

    await openAFullChat();
    await startACall();
    await expect.poll(() => isShown(IN_THE_NAME)).toBe(true);
    await call(`show(${js({ turns: lines(14) })})`);
    await atRest();
    expect(await isShown(SAID), "what was said waits for its button").toBe(false);
    await pressWithTheMouse(WHAT_WAS_SAID);
    await expect.poll(() => isShown(SAID), { message: "what was said opens under the bar" }).toBe(true);
    await atRest();
    expect((await said()).fromNewest, "opens at the newest line").toBeLessThan(2);

    await turnTheWheelOver(SAID, -160);
    await expect.poll(async () => (await said()).fromNewest, { message: "the wheel scrolls back" }).toBeGreaterThan(100);
    const whereThePersonPutIt = await whereTheWheelLeavesIt();
    await new Promise((done) => setTimeout(done, A_SECOND_OF_THE_CALLS_CLOCK_MS));
    expect((await said()).top, "stays there with nothing new said").toBe(whereThePersonPutIt);
    await call(`show(${js({ turns: lines(15) })})`);
    await atRest();
    expect((await said()).top, "stays there when a line is said").toBe(whereThePersonPutIt);

    await turnTheWheelOver(SAID, 2_000);
    await expect.poll(async () => (await said()).fromNewest, { message: "the wheel scrolls to the bottom" }).toBeLessThan(2);
    await call(`show(${js({ turns: lines(17) })})`);
    await expect.poll(async () => (await said()).top, { message: "follows the newest line again" }).toBeGreaterThan(whereThePersonPutIt + 100);
    expect((await said()).fromNewest, "rests at the newest line").toBeLessThan(2);
    await call("hangUp()");
    expect(errors).toEqual([]);
  }, 180_000);

  it.each([0, 150])("at hang-up folds the bar back into the bot's name where it is and moves the chat once, smoothly, to the call's line that arrives %i ms later", async (lineAfterMs) => {
    await motion("no-preference");
    await openAFullChat();
    const callId = await startACall();
    const hangUp = hangUpOf(IN_THE_NAME);
    await expect.poll(() => isShown(hangUp)).toBe(true);
    await atRest();
    expect(await nameCanBePressed(), "the bar stands in the name's place").toBe(false);
    expect(await chatRestsAtItsEnd(), "the chat rests at its end before hang-up").toBe(true);

    await tab.evaluate(`document.querySelector(${js(hangUp)}).addEventListener("click", () => setTimeout(() => ${lineOf(callId)}, ${lineAfterMs}), { once: true }); window.watched = ${watchFrames(1200, IN_THE_NAME)}; true`);
    await pressWithTheMouse(hangUp);
    const frames: Frame[] = await tab.evaluate("window.watched");
    const steps = stepsOf(frames);

    expect(await isShown(LINE), "the call's line is in the chat").toBe(true);
    expect(await tab.evaluate(`document.querySelector(${js(LINE)}).getAttribute("aria-expanded")`), "the call's line arrives closed").toBe("false");
    expect(frames.some(({ bar }) => bar !== null) && frames.at(-1)!.bar === null, "the bar was seen leaving").toBe(true);
    expect(barMovedBy(frames), "the bar stays where it is while it folds").toBeLessThan(0.5);
    expect(await nameCanBePressed(), "the name is back").toBe(true);
    expect(Math.max(...steps.map(Math.abs)), "the last message's biggest step between two frames (px)").toBeLessThanOrEqual(GLIDING_LINE_STEP_PX);
    expect(strayedFromItsWayBy(frames), "the last message goes from where it was to where it rests and nowhere else (px)").toBeLessThan(0.5);
    expect(await chatRestsAtItsEnd(), "the chat rests at its end after hang-up").toBe(true);
    expect(errors).toEqual([]);
  }, 180_000);

  it("with reduced motion, steps the chat once to the call's line and keeps the bar in place", async () => {
    await motion("reduce");
    await openAFullChat();
    const callId = await startACall();
    const hangUp = hangUpOf(IN_THE_NAME);
    await expect.poll(() => isShown(hangUp)).toBe(true);
    await atRest();

    await tab.evaluate(`document.querySelector(${js(hangUp)}).addEventListener("click", () => setTimeout(() => ${lineOf(callId)}, 150), { once: true }); window.watched = ${watchFrames(1200, IN_THE_NAME)}; true`);
    await pressWithTheMouse(hangUp);
    const frames: Frame[] = await tab.evaluate("window.watched");

    expect(await isShown(LINE), "the call's line is in the chat").toBe(true);
    expect(barMovedBy(frames), "the bar stays where it is while it goes").toBeLessThan(0.5);
    expect(await nameCanBePressed(), "the name is back").toBe(true);
    expect(stepsOf(frames).filter((step) => Math.abs(step) > 0.5).length, "the last message moves in one step at most").toBeLessThanOrEqual(1);
    expect(errors).toEqual([]);
  }, 180_000);

  it("glides the chat to the line of a call whose connection dropped, while the notice stays", async () => {
    await motion("no-preference");
    await openAFullChat();
    const callId = await startACall();
    await expect.poll(() => isShown(hangUpOf(IN_THE_NAME))).toBe(true);
    await call(`show(${js({ phase: "trouble", trouble: "network" })})`);
    await expect.poll(() => isShown(`${IN_THE_NAME} [data-call-trouble="network"]`)).toBe(true);
    await atRest();
    expect(await chatRestsAtItsEnd(), "the chat rests at its end before the line").toBe(true);

    await tab.evaluate(`window.watched = ${watchFrames(900, IN_THE_NAME)}; setTimeout(() => ${lineOf(callId)}, 100); true`);
    const frames: Frame[] = await tab.evaluate("window.watched");
    const steps = stepsOf(frames);

    expect(await isShown(LINE), "the call's line is in the chat").toBe(true);
    expect(frames.every(({ bar }) => bar !== null), "the notice stays").toBe(true);
    expect(barMovedBy(frames), "the notice stays where it is").toBeLessThan(0.5);
    expect(frames[0]!.message - frames.at(-1)!.message, "the last message made room for the line").toBeGreaterThan(30);
    expect(Math.max(...steps.map(Math.abs)), "the last message's biggest step between two frames (px)").toBeLessThanOrEqual(GLIDING_LINE_STEP_PX);
    await call("hangUp()");
    expect(errors).toEqual([]);
  }, 180_000);

  it("with a tab open beside the chat, fades the bar on the message box where it is at hang-up and moves the chat once, smoothly, to the call's line", async () => {
    await motion("no-preference");
    await openAFullChat();
    await tab.evaluate(`window.callBar.dispatch({ type: "showSide" }); true`);
    await expect.poll(() => isShown(SIDE_HIDE)).toBe(true);
    const callId = await startACall();
    const hangUp = hangUpOf(ON_THE_MESSAGE_BOX);
    await expect.poll(() => isShown(hangUp)).toBe(true);
    await atRest();
    await tab.evaluate("(() => { const chat = window.chatScroller(); chat.scrollTop = chat.scrollHeight; return true; })()");
    expect(await nameCanBePressed(), "the name stays").toBe(true);

    await tab.evaluate(`document.querySelector(${js(hangUp)}).addEventListener("click", () => setTimeout(() => ${lineOf(callId)}, 150), { once: true }); window.watched = ${watchFrames(1200, ON_THE_MESSAGE_BOX)}; true`);
    await pressWithTheMouse(hangUp);
    const frames: Frame[] = await tab.evaluate("window.watched");
    const steps = stepsOf(frames);
    await tab.evaluate(`window.callBar.dispatch({ type: "closeSide" }); true`);

    expect(await isShown(LINE), "the call's line is in the chat").toBe(true);
    expect(frames.some(({ bar }) => bar !== null) && frames.at(-1)!.bar === null, "the bar was seen leaving").toBe(true);
    expect(barMovedBy(frames), "the bar stays where it is while it fades").toBeLessThan(0.5);
    expect(Math.max(...steps.map(Math.abs)), "the last message's biggest step between two frames (px)").toBeLessThanOrEqual(SMOOTH_STEP_PX);
    expect(strayedFromItsWayBy(frames), "the last message goes from where it was to where it rests and nowhere else (px)").toBeLessThan(0.5);
    expect(await chatRestsAtItsEnd(), "the chat rests at its end after hang-up").toBe(true);
    expect(errors).toEqual([]);
  }, 180_000);
});
