// The chat gallery's layout guard: every scenario in chat-gallery/fixtures.ts drawn by the real ChatView, on the
// desktop and phone widths and the skins that differ most, then checked by chat-gallery/layout-audit.ts. A row that
// paints over its neighbour, text cut off or run out of the window, a field that does not look like the others, a
// native checkbox or a control with no focus look fails the run. Contrast and small touch targets are listed for a
// person to judge. Screenshots go to TAKO_GALLERY_DIR (default .tako-scratch/verify-evidence/chat-gallery).
//
//   TAKO_UI_E2E=1 pnpm exec vp test run scripts/testing/chat-gallery.e2e.test.ts
//   TAKO_GALLERY_ONLY=cards-pending TAKO_GALLERY_SKINS=grok  narrows the run.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { launchVerificationServer, runControlTako, type VerificationServer } from "../control-tako.ts";
import { ensureUiBrowser } from "./control-tako-ui.ts";
import { encodePng } from "./png.ts";
import { fixtureApi, mountPreview, NO_HOT_RELOAD_IN_A_PREVIEW, REPO_ROOT, type MountedPreview } from "./preview-fixture.ts";
import { tripsPictureRoute } from "./chat-gallery/design-picture-route.ts";
import { GALLERY_IMAGE, GALLERY_WIDE_IMAGE, SCENARIOS } from "./chat-gallery/fixtures.ts";
import type { LayoutIssue } from "./chat-gallery/layout-audit.ts";
import { openGalleryTab, type GalleryTab } from "./chat-gallery/cdp.ts";
import { runLanes, uiLanes } from "./ui-lanes.ts";
import { NOTICES } from "../../apps/web/src/lib/notices.ts";

const enabled = process.env.TAKO_UI_E2E === "1";
if (!enabled) console.log("skipping the chat gallery: set TAKO_UI_E2E=1 for isolated browser qualification");

// "min" is the desktop window's smallest size (apps/desktop/window-state.cjs MIN_BOUNDS)
const ALL_VIEWPORTS = [
  { id: "desktop", width: 1100, height: 900, touch: false },
  { id: "min", width: 768, height: 520, touch: false },
  { id: "phone", width: 390, height: 844, touch: true },
] as const;
const VIEWPORT_IDS = (process.env.TAKO_GALLERY_VIEWPORTS ?? "desktop,phone").split(",");
const VIEWPORTS = ALL_VIEWPORTS.filter((one) => VIEWPORT_IDS.includes(one.id));
const SKINS = (process.env.TAKO_GALLERY_SKINS ?? "grok,grok-dark,midnight,atelier,pop").split(",");
const ONLY = process.env.TAKO_GALLERY_ONLY?.split(",");
const MODES = (process.env.TAKO_GALLERY_MODES ?? "still,arrive,churn").split(",");
const [PART, PARTS] = (process.env.TAKO_GALLERY_PART || "1/1").split("/").map(Number) as [number, number];

const photo = encodePng(240, 160, (x, y) => [80 + (x % 120), 120 + (y % 80), 200]);
const wide = encodePng(480, 120, (x, y) => [200, 100 + (x % 100), 80 + (y % 40)]);

(enabled ? it : it.skip)("draws every chat card without overlap, clipping or a stray field look", async () => {
  let fixture: VerificationServer | undefined;
  let preview: MountedPreview | undefined;
  const evidence = process.env.TAKO_GALLERY_DIR || join(process.env.TAKO_UI_EVIDENCE_DIR || join(REPO_ROOT, ".tako-scratch", "verify-evidence"), "chat-gallery");
  mkdirSync(evidence, { recursive: true });
  const report: Array<{ shot: string; issues: LayoutIssue[] }> = [];
  const tabs: GalleryTab[] = [];
  const errors: string[] = [];
  // arrivals are about motion and order, not colour: one skin is enough
  const shots = VIEWPORTS.flatMap((viewport) => SCENARIOS.filter((one) => !ONLY || ONLY.includes(one.id)).flatMap((scenario) => SKINS.flatMap((skin) => MODES
    .filter((mode) => mode === "still" || skin === SKINS[0])
    .map((mode) => ({ shot: `${scenario.id}-${viewport.id}-${skin}${mode === "still" ? "" : `-${mode}`}`, viewport, scenario, skin, mode })))))
    .filter((_, index) => index % PARTS === PART - 1);
  try {
    const tools = await ensureUiBrowser();
    if (!tools.chrome) throw new Error("the gallery needs the pinned Chrome for Testing");
    fixture = await launchVerificationServer(process.env);
    const api = fixtureApi(fixture.info.url);
    await api("PATCH", "/api/config", { language: "en" });
    const { bots } = await api("GET", "/api/bots");
    for (const bot of bots.filter((bot: { defaultBot?: unknown }) => bot.defaultBot)) await api("PATCH", `/api/bots/${bot.id}`, { welcomed: true });
    await runControlTako(["new-bot", "--name", "Pepper", "--url", fixture.info.url]);
    // one colour every run, so screenshots compare (scripts/testing/visual-baseline.ts); a new bot's colour is picked at random
    for (const one of (await api("GET", "/api/bots")).bots) await api("PATCH", `/api/bots/${one.id}`, { color: one.name === "Pepper" ? "orange" : "silver" });
    preview = await mountPreview(fixture, {
      entry: "/scripts/testing/chat-gallery-preview.tsx", route: "/__chat-gallery.html", title: "Chat gallery", logLevel: "warn", hmr: false,
      extraRoutes: [{ path: /^\/api\/attachments\/([^/?]+)/, method: "GET", handler: (_req, res, match) => {
        const name = decodeURIComponent(match![1]!);
        if (name !== GALLERY_IMAGE && name !== GALLERY_WIDE_IMAGE) { res.statusCode = 404; res.end(); return; }
        res.setHeader("content-type", "image/png");
        res.end(name === GALLERY_IMAGE ? photo : wide);
      } }, await tripsPictureRoute()],
    });
    const { previewUrl } = preview;
    const lanes = await Promise.all(Array.from({ length: Math.min(uiLanes(), shots.length) }, async (_, n) => {
      const tab = await openGalleryTab(tools.chrome!, join(fixture!.info.dataDir, `chrome-${n}`), fixture!.info.dataDir, NOTICES);
      tabs.push(tab);
      // TAKO_GALLERY_STEADY=1 (the visual baseline): code blocks settle their highlighting and scroll at different moments
      // run to run, so their text is left out of the picture; the block itself still shows
      if (process.env.TAKO_GALLERY_STEADY === "1") await tab.request("Page.addScriptToEvaluateOnNewDocument", { source: `addEventListener("DOMContentLoaded", () => { const style = document.createElement("style"); style.textContent = "pre, pre * { color: transparent !important; }"; document.head.append(style); });` });
      const lane = { ...tab, current: "", touch: false };
      // a card that throws falls back to plain text inside MessageBoundary: React's error log is how the run sees it
      tab.on((method, params) => {
        if (method === "Runtime.exceptionThrown") {
          const thrown = params.exceptionDetails?.exception?.description?.split("\n")[0] ?? params.exceptionDetails?.text;
          if (!thrown?.includes(NO_HOT_RELOAD_IN_A_PREVIEW)) errors.push(`${lane.current}: ${thrown}`);
        }
        if (method === "Runtime.consoleAPICalled" && params.type === "error") {
          const text = params.args?.map((arg: any) => arg.value ?? arg.description ?? "").join(" ") ?? "";
          if (/error occurred in|Maximum update depth|Each child in a list|Encountered two children/.test(text)) errors.push(`${lane.current}: ${text.split("\n")[0]}`);
        }
      });
      return lane;
    }));

    await runLanes(shots, lanes, async (lane, { shot, viewport, scenario, skin, mode }, index) => {
      const { request, evaluate } = lane;
      // a phone is touched: pointer-coarse sizes apply. Touch emulation swaps the pointer for good, and phones come last.
      if (viewport.touch && !lane.touch) { await request("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }); lane.touch = true; }
      lane.current = shot;
      await request("Emulation.setDeviceMetricsOverride", { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: viewport.touch });
      await request("Page.navigate", { url: `${previewUrl}?scenario=${scenario.id}&skin=${skin}${mode === "arrive" ? "&arrive=1" : mode === "churn" ? "&churn=1" : ""}` });
      // arrivals are checked while they land too: each step's rows must already sit clear of one another
      const during: LayoutIssue[] = [];
      await expect.poll(async () => {
        if (mode === "arrive") {
          const found = await evaluate(`window.__galleryAudit({ touch: false, scopeSelector: "[data-none]" })`) as LayoutIssue[];
          during.push(...found);
        }
        return evaluate(`Boolean(document.querySelector('[data-gallery-ready="${scenario.id}"] [data-simple-rows]'))`);
      }, { timeout: 120_000, interval: 300, message: `${shot} is ready` }).toBe(true);
      await evaluate(`document.fonts.ready.then(() => new Promise((done) => setTimeout(done, 600)))`);
      // the whole transcript in one frame: the window grows to the transcript's height
      const tall = await evaluate(`(() => { const s = document.querySelector('.glass-scroller'); return s ? Math.ceil(s.scrollHeight + (innerHeight - s.clientHeight)) : innerHeight; })()`);
      await request("Emulation.setDeviceMetricsOverride", { width: viewport.width, height: Math.min(Math.max(viewport.height, tall), 12_000), deviceScaleFactor: 1, mobile: viewport.touch });
      await evaluate(`new Promise((done) => setTimeout(done, 400))`);
      const issues: LayoutIssue[] = await evaluate(`window.__galleryAudit({ touch: ${viewport.touch}, focus: ${skin === SKINS[0]} })`);
      const { data } = await request("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(evidence, `${shot}.png`), Buffer.from(data, "base64"));
      // a link's hover card, on a pointer: the first link in the transcript, hovered until its preview is up
      if (!viewport.touch && mode === "still") {
        const spot = await evaluate(`(() => { const link = document.querySelector('.glass-scroller a[href^="http"]'); if (!link) return null; link.scrollIntoView({ block: "center" }); const r = link.getBoundingClientRect(); return { x: r.left + Math.min(12, r.width / 2), y: r.top + r.height / 2 }; })()`);
        if (spot) {
          await request("Input.dispatchMouseEvent", { type: "mouseMoved", x: spot.x, y: spot.y });
          await evaluate(`new Promise((done) => setTimeout(done, 1200))`);
          if (await evaluate(`Boolean(document.querySelector(".link-preview"))`)) writeFileSync(join(evidence, `${shot}-link-hover.png`), Buffer.from((await request("Page.captureScreenshot", { format: "png" })).data, "base64"));
          await request("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });
        }
      }
      report[index] = { shot, issues: [...issues, ...during.map((issue) => ({ ...issue, detail: `while arriving: ${issue.detail}` }))] };
    });
    writeFileSync(join(evidence, "report.json"), JSON.stringify(report.filter(Boolean), null, 2));
    const hard = report.flatMap(({ shot, issues }) => issues.filter((issue) => issue.hard).map((issue) => `${shot}: ${issue.kind} ${issue.where}: ${issue.detail}`));
    expect(errors).toEqual([]);
    expect(hard).toEqual([]);
  } finally {
    await Promise.all(tabs.map((tab) => tab.close()));
    await preview?.close();
    await fixture?.close();
  }
}, 900_000);
