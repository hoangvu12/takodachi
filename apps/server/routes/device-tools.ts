import { z } from "zod";

import { RUN_COMMAND_TOOL } from "../../../packages/shared/ask-first.ts";
import type { AskFirstOutcome, AskFirstRequest } from "../ask-first.ts";
import { runCommandRoute, runOnDevice } from "../device-commands.ts";
import type { WireDevice } from "../../../packages/shared/device-link.ts";
import { offlineState, onlineDevice, type DeviceLink } from "../device-link/link.ts";
import { DeviceLinkError } from "../device-link/route.ts";
import { RUN_COMMAND_DEFAULT_SECONDS, RUN_COMMAND_MAX_SECONDS } from "../drivers/agents-device-tools.ts";
import type { CommandSecrets } from "../host/vault-placeholders.ts";
import { PLAIN_PLACEHOLDER_REFUSAL, plainPlaceholder } from "../placeholder-guard.ts";
import { scrubHeldSecrets } from "../redact.ts";
import { hasPlaceholder } from "../secret-placeholders.ts";
import { PASS, type RouteHandler } from "./table.ts";

const LINK_GRACE_MS = 15_000;

const body = z.object({
  device: z.string().trim().min(1),
  command: z.string().min(1),
  timeout_seconds: z.number().int().min(1).max(RUN_COMMAND_MAX_SECONDS).default(RUN_COMMAND_DEFAULT_SECONDS),
});

type Ran = z.output<typeof runCommandRoute.output>;

function resultText(device: string, seconds: number, ran: Ran): { text: string; isError?: true } {
  const lines = [ran.timedOut
    ? `Stopped on ${device}: the command ran past its ${seconds}-second limit, so it and everything it started were stopped.`
    : `Ran on ${device}: exit code ${ran.exitCode ?? "unknown"}`];
  if (ran.stdout) lines.push("--- stdout ---", ran.stdout.replace(/\s+$/, ""));
  if (ran.stderr) lines.push("--- stderr ---", ran.stderr.replace(/\s+$/, ""));
  if (!ran.stdout && !ran.stderr && !ran.timedOut) lines.push("(no output)");
  return { text: scrubHeldSecrets(lines.join("\n")), ...(ran.exitCode !== 0 || ran.timedOut ? { isError: true as const } : {}) };
}

const PLATFORM_NAMES: Record<string, string> = { darwin: "macOS", win32: "Windows", linux: "Linux" };

export function devicesText(devices: readonly WireDevice[], home: string | null): string {
  return devices.map((device) => {
    const marks = [device.platform && (PLATFORM_NAMES[device.platform] ?? device.platform), device.id === home && "Home", device.alwaysOn && "always on"].filter(Boolean);
    const state = device.self ? "online, the Device you run on" : device.online ? "online" : offlineState(device);
    return `- ${device.name}${marks.length ? ` (${marks.join(", ")})` : ""}: ${state}`;
  }).join("\n");
}

export function createDeviceToolRoutes(deps: {
  link: Pick<DeviceLink, "devices" | "call">;
  home(): string | null;
  refusal(deviceId: string): string | null;
  ask(request: AskFirstRequest): Promise<AskFirstOutcome>;
  secretsFor(command: string): Promise<{ error: string } | { secrets: CommandSecrets }>;
}): RouteHandler {
  return async ({ req, res, path, method, json, readBody }) => {
    if (method === "GET" && path === "/api/internal/devices") {
      const devices = deps.link.devices(), home = deps.home();
      return json(res, 200, { text: devicesText(devices, home), data: { devices: devices.map((device) => ({ ...device, home: device.id === home })) } });
    }
    if (method !== "POST" || path !== "/api/internal/run-command") return PASS;
    const parsed = body.safeParse(await readBody(req));
    if (!parsed.success) return json(res, 400, { error: z.prettifyError(parsed.error) });
    const { device: wanted, command, timeout_seconds: seconds } = parsed.data;
    if (plainPlaceholder(command)) return json(res, 400, { error: PLAIN_PLACEHOLDER_REFUSAL });
    const device = onlineDevice(deps.link, wanted);
    if (device instanceof DeviceLinkError) return json(res, device.status, { error: device.message });
    const refused = deps.refusal(device.id);
    if (refused) return json(res, 403, { error: refused });
    if (await deps.ask({ tool: RUN_COMMAND_TOOL, kind: "remote-command", subject: device.name, change: command, oncePerScript: `${RUN_COMMAND_TOOL}:${device.id}` }) === "deny") {
      return json(res, 403, { error: `The person did not allow running this on ${device.name}, so it did not run.` });
    }
    const resolved = hasPlaceholder(command) ? await deps.secretsFor(command) : null;
    if (resolved && "error" in resolved) return json(res, 400, { error: resolved.error });
    try {
      const ran = await runOnDevice(deps.link, device.id, { command, timeoutSeconds: seconds }, resolved?.secrets ?? null, seconds * 1000 + LINK_GRACE_MS);
      return json(res, 200, resultText(device.name, seconds, ran));
    } catch (error) {
      if (!(error instanceof DeviceLinkError)) throw error;
      return json(res, 502, { error: error.status === 504 ? `${device.name} did not answer, so whether the command ran is unknown.` : error.message });
    }
  };
}
