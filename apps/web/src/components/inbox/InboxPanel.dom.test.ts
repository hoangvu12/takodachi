// @vitest-environment happy-dom
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const server = vi.hoisted(() => ({ calls: [] as Array<{ path: string; method: string; body?: unknown }>, view: null as null | { rows: Array<{ id: string; tab: string }> } }));
vi.mock("@/lib/use-owner-or-admin", () => ({ useOwnerOrAdmin: () => true }));
vi.mock("../../state/api", () => ({
  api: vi.fn(async (path: string, init?: RequestInit) => {
    server.calls.push({ path, method: init?.method ?? "GET", ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    const done = /^\/api\/inbox\/([\w-]+)\/done$/.exec(path);
    if (done && server.view) server.view = { ...server.view, rows: server.view.rows.map((row) => (row.id === done[1] ? { ...row, tab: "done", unread: false } : row)) };
    return server.view;
  }),
}));

import { initialState, StoreContext, type AppState, type Bot } from "@/state/store";
import { BOT_BUTTON } from "@/lib/bot-button";
import { readInboxLine, setInboxView, useInboxLoader } from "@/state/inbox";
import { approvalRow, inboxView, messageRow, questionRow, reportRow } from "@/testing/inbox-fixture";
import type { InboxView } from "../../../../../packages/shared/inbox";
import { InboxPanel } from "./InboxPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
const dispatch = vi.fn();
const mount = (child: ReactElement, bots: Bot[] = []) => act(async () => {
  root.render(createElement(StoreContext.Provider,
    { value: { state: { ...initialState, bots } as AppState, dispatch, flushBotPatches: vi.fn(), refreshInstances: vi.fn(), refreshModels: vi.fn() } as never }, child));
});
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const click = (selector: string) => act(async () => { document.querySelector<HTMLElement>(selector)!.click(); });
const shown = (view: InboxView) => { server.view = view; setInboxView(view); };

beforeEach(() => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  server.calls.length = 0;
  dispatch.mockClear();
  shown(inboxView());
});
afterEach(() => {
  act(() => root.unmount());
  readInboxLine(null);
  setInboxView(null);
  document.body.innerHTML = "";
});

describe("the inbox panel", () => {
  it("is one list, newest first, with a dot on what waits on the person and no tabs, and reads one line in full", async () => {
    await mount(createElement(InboxPanel));
    const listed = () => [...document.querySelectorAll<HTMLElement>("[data-inbox-row]")].map((row) => row.dataset.inboxRow);
    expect(listed()).toEqual([approvalRow.id, questionRow.id, messageRow.id, reportRow.id]);
    expect([...document.querySelectorAll<HTMLElement>("[data-inbox-row] [data-inbox-waits]")].map((dot) => dot.closest<HTMLElement>("[data-inbox-row]")!.dataset.inboxRow)).toEqual([approvalRow.id, questionRow.id]);
    expect(document.querySelector(`[data-inbox-row="${approvalRow.id}"]`)!.hasAttribute("data-unread")).toBe(true);
    await click(`[data-inbox-row="${messageRow.id}"] button`);
    expect(document.querySelector(`[data-inbox-reading="${messageRow.id}"]`)?.textContent).toContain("The launch moved to Friday.");
    expect(server.calls).toContainEqual({ path: `/api/inbox/${messageRow.id}/read`, method: "POST" });
    expect(document.querySelector("textarea"), "a message that waits on an answer takes a reply").not.toBeNull();
    await click('[aria-label="Back to the list"]');
    expect(listed()).toEqual([approvalRow.id, questionRow.id, messageRow.id, reportRow.id]);
  });

  it("answers an ask from its row as the chat's own buttons do, and marks news done", async () => {
    await mount(createElement(InboxPanel));
    await click(`[data-inbox-row="${approvalRow.id}"] [data-inbox-action="allow"]`);
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "decideRequest", threadId: "rep-main", requestId: "req-approval", behavior: "allow" }));
    await click(`[data-inbox-row="${questionRow.id}"] [data-inbox-action="close"]`);
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "decideRequest", threadId: "scout-main", requestId: "req-question", behavior: "answer" }));
    await click(`[data-inbox-row="${reportRow.id}"] [data-inbox-action="done"]`);
    expect(server.calls).toContainEqual({ path: `/api/inbox/${reportRow.id}/done`, method: "POST" });
    expect(document.querySelector(`[data-inbox-row="${reportRow.id}"]`), "it leaves the list at once").toBeNull();
  });
});

it.each([
  ["a command", {}, "Allow once"],
  ["a changed setting, which stays changed", { settingsChange: { rows: [{ setting: "computer", from: "off", to: undefined }], byBotId: "reporter" } }, "Allow"],
  ["a change a script repeats", { forScript: true as const }, "Allow for this script"],
  ["one of the person's computers", { computer: { deviceId: "d1", name: "Workshop" } }, "Allow for this chat"],
])("says on the row what a yes to %s gives", async (_what, asked, label) => {
  shown(inboxView([{ ...approvalRow, card: { ...approvalRow.card!, ...asked } }]));
  await mount(createElement(InboxPanel));
  expect(document.querySelector('[data-inbox-action="allow"]')?.getAttribute("aria-label")).toBe(label);
});

describe("answer buttons on an ask", () => {
  const reporter = { id: "reporter", name: "Reporter", color: "orange" } as Bot;
  const answer = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)].find((button) => !button.closest("[data-inbox-row]"))!;
  const ink = (selector: string) => {
    const button = answer(selector);
    expect(button.className.split(" ")).toContain("ui-button-primary");
    expect(button.className.split(" ")).not.toContain(BOT_BUTTON);
    expect(button.style.getPropertyValue("--bot-button")).toBe("");
  };

  it("paints Allow in ink like grok, even for a bot this app knows", async () => {
    await act(async () => { readInboxLine(approvalRow.id); });
    await mount(createElement(InboxPanel), [reporter]);
    ink('[data-inbox-reading] [data-inbox-action="allow"]');
  });

  it("keeps the plain primary for a reply", async () => {
    await act(async () => { readInboxLine(messageRow.id); });
    await mount(createElement(InboxPanel), [reporter]);
    const send = document.querySelector<HTMLElement>('[data-inbox-reading] button[type="submit"]')!;
    expect(send.className.split(" ")).not.toContain(BOT_BUTTON);
    expect(send.className.split(" ")).toContain("bg-accent");
  });
});

describe("keeping the list live", () => {
  function Loader({ version }: { version: string }) {
    useInboxLoader(version);
    return null;
  }

  it("reads the list again whenever what it depends on changes", async () => {
    await mount(createElement(Loader, { version: "one" }));
    await settle();
    const reads = () => server.calls.filter((call) => call.path === "/api/inbox").length;
    expect(reads()).toBe(1);
    await mount(createElement(Loader, { version: "one" }));
    await settle();
    expect(reads(), "the same version reads nothing").toBe(1);
    await mount(createElement(Loader, { version: "two" }));
    await settle();
    expect(reads()).toBe(2);
  });
});
