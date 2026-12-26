// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { setLocale } from "@/lib/i18n";
import { StoreProvider, type Bot, type Message } from "@/state/store";
import { optionsCardRow } from "./OptionsCardRow";

let root: Root;
let answers: Array<{ path: string; body: unknown }>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("en");
  answers = [];
  vi.stubGlobal("fetch", (path: string, init?: RequestInit) => {
    if (init?.method !== "POST") return new Promise(() => {});
    answers.push({ path, body: JSON.parse(String(init.body)) });
    return Promise.resolve(Response.json({ ok: true }));
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const bots = [{ title: "Delete a bot", text: "bot: Old One" }, { title: "Delete a bot", text: "bot: Old Two" }];

function draw(extra: Partial<NonNullable<Message["card"]>>) {
  const message: Message = {
    id: "m1", at: 1, role: "bot", kind: "options",
    card: { title: "Pepper wants to do 2 things that can't be undone", subtitle: "1. Delete a bot\nbot: Old One\n\n2. Delete a bot\nbot: Old Two", options: ["Allow", "Deny"], waits: true, requestId: "r1", tool: "script_list", scriptList: { items: bots }, ...extra },
  };
  act(() => root.render(createElement(StoreProvider, null,
    optionsCardRow({ message, transcript: [message], botId: "b1", botName: "Pepper", threadId: "t1", asker: { id: "b1", name: "Pepper", color: "green" } as Bot }))));
}

it("asks for the whole list with one button that counts it, and nothing about email", async () => {
  draw({});
  expect(document.body.textContent).toContain("ants to do 2 things that can't be undone");
  expect(document.body.textContent).toContain("bot: Old Two");
  expect(document.body.textContent!.toLowerCase()).not.toContain("email");
  const button = [...document.body.querySelectorAll("button")].find((node) => node.textContent === "Allow all 2")!;
  await act(async () => { button.click(); await new Promise((resolve) => setTimeout(resolve, 0)); });
  expect(answers).toEqual([{ path: "/api/threads/t1/respond", body: expect.objectContaining({ requestId: "r1", behavior: "allow" }) }]);
});

it("shows what became of each after the yes", () => {
  draw({ answered: "allow", scriptList: { items: [{ ...bots[0]!, state: "done" }, { ...bots[1]!, state: "failed", error: "It is working." }] } });
  expect(document.body.textContent).toContain("1 of 2 done");
  expect(document.body.textContent).toContain("bot: Old TwoIt is working.");
});
