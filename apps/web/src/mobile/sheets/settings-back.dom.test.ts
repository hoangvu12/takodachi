// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { BoxTroubleLine } from "@/components/voice/box/BoxTroubleLine";
import { t } from "@/lib/i18n";
import { PlatformContext, webPlatform } from "../platform";
import { closeTopSheet } from "../Sheet";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/state/store", async (original) => ({
  ...await original<typeof import("@/state/store")>(),
  useStore: () => ({
    state: { connected: true, notifications: [], bots: [], config: { profile: { name: "Karol" } } },
    dispatch: vi.fn(),
  }),
}));

import { SettingsSheet } from "./SettingsSheet";

let host: HTMLDivElement;
let root: Root;
let fetchSpy: ReturnType<typeof vi.spyOn>;

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const pageTitled = (title: string) => document.querySelector(`section[aria-label="${title}"]`);

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
});

afterEach(async () => {
  fetchSpy.mockRestore();
  act(() => root.unmount());
  await settle();
  host.remove();
});

const openSettings = async (page?: string) => {
  const onClose = vi.fn();
  await act(async () => {
    root.render(createElement(PlatformContext, { value: { ...webPlatform(), native: false, kind: "web" } },
      createElement("div", { className: "tako-mobile" },
        createElement(SettingsSheet, { sheet: { kind: "settings", page }, open: true, onClose, onOpenSheet: vi.fn(), onOpenChat: vi.fn() }))));
  });
  await settle();
  return onClose;
};
const press = async (label: string) => {
  const button = [...document.querySelectorAll("button")].findLast((candidate) => candidate.textContent?.includes(label));
  await act(async () => { button!.click(); });
  await settle();
};

describe("Android's back in Settings", () => {
  it("steps back from a page to the list, and only then closes Settings", async () => {
    const onClose = await openSettings();
    await press(t("mobile.settings.language"));
    expect(pageTitled(t("mobile.settings.language"))).not.toBeNull();

    await act(async () => { expect(closeTopSheet()).toBe(true); });
    await settle();
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => { expect(closeTopSheet()).toBe(true); });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("asks before it drops what was typed in About you", async () => {
    const onClose = await openSettings();
    await press("Karol");
    const name = pageTitled("About you")!.querySelector<HTMLInputElement>('input[autocomplete="name"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "Karol W");
      name.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await act(async () => { closeTopSheet(); });
    await press("Keep editing");
    expect(name.value).toBe("Karol W");
    expect(pageTitled("About you")).not.toBeNull();

    await act(async () => { closeTopSheet(); });
    await press("Discard");
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => { closeTopSheet(); });
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("Check the key, pressed on the phone under a take the service refused", () => {
  afterEach(() => { delete document.documentElement.dataset.mobileApp; });

  it("opens Voice settings on that service's own page, where the phone replaces the key", async () => {
    document.documentElement.dataset.mobileApp = "android";
    const answers: Record<string, unknown> = {
      "/api/voice/services": { services: [{ id: "deepgram", calls: true, dictation: true, configured: true, last4: "1234", models: ["answering", "hearing"], acts: { pause: true, wordsInCalls: true, wordsInDictation: true } }] },
      "/api/voice/services/deepgram/models/answering": { models: [{ id: "claude-haiku-5-5", name: "Claude Haiku 5.5" }], recommended: "claude-haiku-5-5", picked: null, inUse: "claude-haiku-5-5" },
      "/api/voice/services/deepgram/models/hearing": { models: [{ id: "nova-3", name: "Nova-3" }], recommended: "nova-3", picked: null, inUse: "nova-3" },
      "/api/voice/local": { available: false, model: { phase: "missing" }, size: 0, speeds: { kind: "stops", stops: [1] }, voices: [], defaultVoice: "" },
    };
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) => new Response(JSON.stringify(answers[new URL(String(input), "http://tako.test").pathname] ?? {}), { status: 200 }));
    await act(async () => { root.render(createElement(BoxTroubleLine, { problem: { why: "refused", service: "deepgram" }, onLeave: vi.fn() })); });
    await press(t("call.trouble.checkKey"));

    await openSettings("voice");
    expect([...document.querySelectorAll("button")].map((button) => button.textContent)).toContain(t("settings.voice.keyReplace"));
    await vi.waitFor(async () => {
      await settle();
      expect(document.body.textContent).toContain("Claude Haiku 5.5");
      expect(document.body.textContent).toContain("Nova-3");
    });
  });
});
