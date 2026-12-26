import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { launchVerificationServer, runControlTako, type VerificationServer } from "../control-tako.ts";
import { ensureUiBrowser } from "./control-tako-ui.ts";
import { encodePng } from "./png.ts";
import { fixtureApi, mountPreview, REPO_ROOT, type MountedPreview } from "./preview-fixture.ts";
import { GALLERY_IMAGE, GALLERY_WIDE_IMAGE, SCENARIOS } from "./chat-gallery/fixtures.ts";
import { crawlDeadClicks, type CrawlPage, type CrawlReport, type DeadClick } from "./dead-clicks/crawl.ts";
import { lanePool, uiLanes } from "./ui-lanes.ts";
import { openChrome, type ChromeTab } from "./dead-clicks/chrome.ts";
import { NOTICES } from "../../apps/web/src/lib/notices.ts";

const enabled = process.env.TAKO_UI_E2E === "1";
if (!enabled) console.log("skipping the dead-click guard: set TAKO_UI_E2E=1 for isolated browser qualification");
const ONLY = process.env.TAKO_DEAD_CLICKS_ONLY;
const [PART, PARTS] = (process.env.TAKO_GALLERY_PART || "1/1").split("/").map(Number) as [number, number];
const started = Date.now();
const log = (line: string) => console.log(`[dead-clicks ${Math.round((Date.now() - started) / 1000)}s] ${line}`);

const ALLOWED: Record<string, string> = {
  "gallery cards-settled button:Manage#": "opens the Connect apps window, not mounted in the gallery",
  "gallery cards-settled button:manage#": "opens the Connect apps window, not mounted in the gallery",
  "gallery connect-connected button:Manage#": "opens the Connect apps window, not mounted in the gallery",
  "gallery connect-long button:Connect#": "an app the catalogue does not list opens its page in the Connect apps window, not mounted in the gallery",
};
const allowed = (dead: DeadClick) => Object.keys(ALLOWED).some((pattern) => `${dead.surface} ${dead.key}`.includes(pattern));

const photo = encodePng(240, 160, (x, y) => [80 + (x % 120), 120 + (y % 80), 200]);
const wide = encodePng(480, 120, (x, y) => [200, 100 + (x % 100), 80 + (y % 40)]);

interface Lane { fixture: VerificationServer; tab?: ChromeTab; gallery?: MountedPreview; app?: MountedPreview }

const quiet = `try { for (const notice of ${JSON.stringify(NOTICES)}) localStorage.setItem(notice, "1"); localStorage.setItem("tako-email-gate", "skipped"); } catch {}`;

async function openLane(chrome: string, n: number, lanes: Lane[]): Promise<Lane> {
  const lane: Lane = { fixture: await launchVerificationServer(process.env) };
  lanes.push(lane);
  const api = fixtureApi(lane.fixture.info.url);
  await api("PATCH", "/api/config", { language: "en", onboarding: { completedAt: new Date().toISOString(), version: 999 } });
  const { bots } = await api("GET", "/api/bots");
  for (const bot of bots.filter((bot: { defaultBot?: unknown }) => bot.defaultBot)) await api("PATCH", `/api/bots/${bot.id}`, { welcomed: true });
  await runControlTako(["new-bot", "--name", "Pepper", "--url", lane.fixture.info.url]);
  lane.tab = await openChrome(chrome, lane.fixture.info.dataDir);
  await lane.tab.viewport(1100, 900);
  // a preview per lane: two Vite optimizers sharing one cache swap files under each other's pages
  if (!ONLY || ONLY === "gallery") lane.gallery = await mountPreview(lane.fixture, {
    entry: "/scripts/testing/chat-gallery-preview.tsx", route: `/__chat-gallery-${n}.html`, title: "Chat gallery", logLevel: "warn", hmr: false,
    extraRoutes: [{ path: /^\/api\/attachments\/([^/?]+)/, method: "GET", handler: (_req, res, match) => {
      const name = decodeURIComponent(match![1]!);
      if (name !== GALLERY_IMAGE && name !== GALLERY_WIDE_IMAGE) { res.statusCode = 404; res.end(); return; }
      res.setHeader("content-type", "image/png");
      res.end(name === GALLERY_IMAGE ? photo : wide);
    } }],
  });
  if (!ONLY || ONLY === "app") lane.app = await mountPreview(lane.fixture, { entry: "/apps/web/src/main.tsx", route: `/__app-${n}.html`, title: "Tako", logLevel: "warn", hmr: false });
  return lane;
}

const crawlPage = (tab: ChromeTab, url: string, ready: string): CrawlPage => ({
  evaluate: (expression) => tab.evaluate(expression),
  open: async () => { await tab.evaluate(quiet).catch(() => undefined); await tab.navigate(url, ready, 120_000); },
});

(enabled ? it : it.skip)("every control in the chat cards and the app does something when pressed", async () => {
  const lanes: Lane[] = [];
  const evidence = process.env.TAKO_DEAD_CLICKS_DIR || join(process.env.TAKO_UI_EVIDENCE_DIR || join(REPO_ROOT, ".tako-scratch", "verify-evidence"), "dead-clicks");
  mkdirSync(evidence, { recursive: true });
  const reports: CrawlReport[] = [];
  try {
    const tools = await ensureUiBrowser();
    if (!tools.chrome) throw new Error("the dead-click guard needs the pinned Chrome for Testing");
    await Promise.all(Array.from({ length: uiLanes() }, (_, n) => openLane(tools.chrome!, n, lanes)));
    log(`${lanes.length} lanes ready`);

    const pool = lanePool(lanes);
    const only = process.env.TAKO_DEAD_CLICKS_SCENARIOS?.split(",");
    const scenarios = !ONLY || ONLY === "gallery" ? SCENARIOS.filter((one) => !only || only.includes(one.id)).filter((_, index) => index % PARTS === PART - 1) : [];
    const crawls = await Promise.allSettled([
      ...(!ONLY || ONLY === "app" ? [crawlDeadClicks(pool, (lane) => crawlPage(lane.tab!, lane.app!.previewUrl, "[data-tour=composer] textarea"),
        { name: "app", budget: Number(process.env.TAKO_DEAD_CLICKS_BUDGET) || 25, log })] : []),
      ...scenarios.map((scenario) => crawlDeadClicks(pool,
        (lane) => crawlPage(lane.tab!, `${lane.gallery!.previewUrl}?scenario=${scenario.id}&skin=grok`, `[data-gallery-ready="${scenario.id}"] [data-simple-rows]`),
        { name: `gallery ${scenario.id}`, scope: "[data-gallery-ready]", budget: 6, depth: 1, states: false, log })),
    ]);
    for (const crawl of crawls) {
      if (crawl.status === "rejected") throw crawl.reason;
      reports.push(crawl.value);
    }

    const dialogs = lanes.flatMap((lane) => lane.tab?.dialogs ?? []);
    if (dialogs.length) log(`native dialogs cancelled: ${dialogs.join(" | ")}`);
    writeFileSync(join(evidence, "report.json"), JSON.stringify(reports, null, 2));
    const dead = reports.flatMap((report) => report.dead).filter((one) => !allowed(one)).map((one) => `${one.surface}: ${one.key} ${one.html}`);
    expect(reports.reduce((sum, report) => sum + report.pressed, 0)).toBeGreaterThan(0);
    expect(dead).toEqual([]);
  } finally {
    await Promise.all(lanes.map(async (lane) => {
      await lane.tab?.close();
      await lane.gallery?.close();
      await lane.app?.close();
      await lane.fixture.close();
    }));
  }
}, 2_400_000);
