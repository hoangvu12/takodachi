import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it } from "vite-plus/test";
import { launchVerificationServer, runControlTako } from "../control-tako.ts";
import { CHROME_PATH, openHeadlessChrome } from "./headless-chrome.ts";
import { fixtureApi, mountPreview, type MountedPreview } from "./preview-fixture.ts";

const enabled = process.env.TAKO_UI_E2E === "1" || existsSync(CHROME_PATH);
if (!enabled) console.info("skipping composer resize UI e2e: no Chrome at TAKO_CDP_CHROME");
const shots = process.env.TAKO_COMPOSER_RESIZE_SHOTS;
const FIELD = 'textarea[aria-label="Message Pepper"]';
const EDGE = '[role="separator"][data-composer-resize]';

(enabled ? it : it.skip)("makes the message field taller by dragging the composer's top edge", async () => {
  const fixture = await launchVerificationServer({ ...process.env, TAKO_TEST_PORTS: process.env.TAKO_TEST_PORTS ?? "19900-19990" });
  let ui: MountedPreview | undefined;
  const profile = mkdtempSync(join(tmpdir(), "tako-composer-resize-chrome-"));
  let page: Awaited<ReturnType<typeof openHeadlessChrome>> | undefined;
  try {
    const api = fixtureApi(fixture.info.url, { headers: { origin: fixture.info.url } });
    await runControlTako(["new-bot", "--name", "Pepper", "--url", fixture.info.url]);
    await api("PATCH", "/api/config", { language: "en" });
    const pepper = (await api("GET", "/api/bots?messages=0") as { bots: Array<{ id: string; name: string }> }).bots.find((bot) => bot.name === "Pepper")!.id;

    ui = await mountPreview(fixture, { entry: "/scripts/testing/sidebar-groups-preview.tsx", route: "/__sidebar-groups.html", title: "Isolated composer resize", logLevel: "warn" });
    page = await openHeadlessChrome(profile);
    const { send, evaluate, until } = page;
    await send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false });
    const open = async () => {
      await send("Page.navigate", { url: `${ui!.previewUrl}?skin=daylight` });
      await until(`document.querySelector('[data-sidebar-bot-row="${pepper}"]')`);
      await evaluate(`document.querySelector('[data-sidebar-bot-row="${pepper}"]').click()`);
      await until(`document.querySelector('${FIELD}')`);
      await delay(700);
    };
    await open();

    const field = () => evaluate(`document.querySelector('${FIELD}').getBoundingClientRect().height`) as Promise<number>;
    const box = (selector: string) => evaluate(`(() => { const box = document.querySelector('${selector}').getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2, top: box.top, height: box.height }; })()`) as Promise<{ x: number; y: number; top: number; height: number }>;
    const kept = () => evaluate(`localStorage.getItem("tako-composer-height")`) as Promise<string | null>;
    const mouse = (type: string, x: number, y: number, extra: Record<string, unknown> = {}) => send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" && !extra.buttons ? "none" : "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1, ...extra });
    const key = async (name: string, code: number) => {
      await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: name, code: name, windowsVirtualKeyCode: code });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key: name, code: name, windowsVirtualKeyCode: code });
    };
    const shot = async (suffix: string) => {
      if (!shots) return;
      const main = await evaluate(`(() => { const box = document.querySelector('[data-tour="composer"]').closest('main').getBoundingClientRect(); return { x: box.left, y: box.top, width: box.width, height: box.height }; })()`) as { x: number; y: number; width: number; height: number };
      writeFileSync(`${shots}-${suffix}.png`, await page!.capture(main));
    };

    await shot("rest");
    const rest = await field();
    const edge = await box(EDGE);
    expect(edge.height, "a strip over the composer's top edge").toBeGreaterThanOrEqual(10);
    expect(await evaluate(`getComputedStyle(document.querySelector('${EDGE}')).cursor`)).toBe("ns-resize");

    await mouse("mouseMoved", edge.x, edge.y);
    await delay(250);
    await shot("hover");

    await mouse("mousePressed", edge.x, edge.y);
    for (let step = 1; step <= 8; step++) { await mouse("mouseMoved", edge.x, edge.y - step * 20, { buttons: 1 }); await delay(24); }
    await expect.poll(field).toBeGreaterThan(rest + 120);
    expect(await kept(), "nothing kept until it is let go").toBeNull();
    await mouse("mouseReleased", edge.x, edge.y - 160);
    await expect.poll(async () => Number(await kept()) - Math.round(await field())).toBe(0);
    const dragged = await field();
    await shot("dragged");

    await open();
    expect(Math.round(await field())).toBe(Math.round(dragged));

    await evaluate(`document.querySelector('${EDGE}').focus()`);
    await key("ArrowUp", 38);
    await delay(100);
    expect(Math.round(await field())).toBe(Math.round(dragged) + 16);
    expect(Number(await evaluate(`document.querySelector('${EDGE}').getAttribute('aria-valuenow')`))).toBe(Math.round(dragged) + 16);

    const top = await box(EDGE);
    await mouse("mousePressed", top.x, top.y);
    for (let step = 1; step <= 10; step++) { await mouse("mouseMoved", top.x, top.y - step * 80, { buttons: 1 }); await delay(24); }
    await mouse("mouseReleased", top.x, Math.max(1, top.y - 800));
    await delay(250);
    const half = await evaluate(`(() => { const shell = document.querySelector('[data-tour="composer"]'); return { composer: shell.getBoundingClientRect().height, chat: shell.closest('main').clientHeight }; })()`) as { composer: number; chat: number };
    expect(half.composer).toBeLessThanOrEqual(half.chat / 2 + 1);
    expect(half.composer).toBeGreaterThan(half.chat / 2 - 40);
    await shot("max");

    await evaluate(`document.querySelector('${FIELD}').focus()`);
    await send("Input.insertText", { text: "A longer note" });
    expect(await evaluate(`document.querySelector('${FIELD}').value`)).toBe("A longer note");

    const again = await box(EDGE);
    await mouse("mousePressed", again.x, again.y, { clickCount: 1 });
    await mouse("mouseReleased", again.x, again.y, { clickCount: 1 });
    await mouse("mousePressed", again.x, again.y, { clickCount: 2 });
    await mouse("mouseReleased", again.x, again.y, { clickCount: 2 });
    await delay(500);
    expect(await kept()).toBeNull();
    expect(await field()).toBeLessThan(rest + 30);
  } finally {
    page?.close();
    await ui?.close();
    await fixture.close();
    await delay(300);
    rmSync(profile, { recursive: true, force: true });
  }
}, 300_000);
