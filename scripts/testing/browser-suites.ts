import { planShards } from "./duration-sequencer.ts";
import { endToEndTests, filesReachedFrom, sourceOf } from "./import-graph.ts";

const RUN_BY_THEMSELVES = [
  "scripts/testing/chat-gallery.e2e.test.ts",
  "scripts/testing/dead-clicks.e2e.test.ts",
  "scripts/testing/web-app-ui.e2e.test.ts",
];

const SECONDS: Record<string, number> = {
  "apps/web/src/components/designs/renderer.e2e.test.ts": 215,
  "apps/server/designs/export/pages.e2e.test.ts": 27,
  "scripts/testing/advanced-mode-live.e2e.test.ts": 30,
  "scripts/testing/advanced-mode-ui.e2e.test.ts": 146,
  "scripts/testing/bot-tools-ui.e2e.test.ts": 50,
  "scripts/testing/column-glide.e2e.test.ts": 34,
  "scripts/testing/control-tako-ui.e2e.test.ts": 66,
  "scripts/testing/design-canvas.e2e.test.ts": 108,
  "scripts/testing/design-export.e2e.test.ts": 53,
  "scripts/testing/design-live-card.e2e.test.ts": 106,
  "scripts/testing/design-picks.e2e.test.ts": 52,
  "scripts/testing/designs-tab.e2e.test.ts": 89,
  "scripts/testing/right-side.e2e.test.ts": 140,
  "scripts/testing/storage-ui.e2e.test.ts": 78,
  "scripts/testing/surface-gallery.e2e.test.ts": 257,
  "scripts/testing/trust-controls-ui.e2e.test.ts": 70,
  "scripts/testing/usage-details-ui.e2e.test.ts": 76,
  "scripts/testing/workspace-backup-ui.e2e.test.ts": 45,
};

const [part, parts] = process.argv[2]!.split("/").map(Number) as [number, number];
const readsTheSwitch = (file: string) => sourceOf(file).includes("process.env.TAKO_UI_E2E");
const files = endToEndTests().filter((file) => !RUN_BY_THEMSELVES.includes(file) && [...filesReachedFrom(file)].some(readsTheSwitch));
const { shardOf } = planShards(files, SECONDS, parts);
console.log(files.filter((_, index) => shardOf[index] === part - 1).join("\n"));
