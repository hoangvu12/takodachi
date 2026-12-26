import { DESKTOP_APP_COMMANDS, type DesktopAppCommand } from "../desktop-app.ts";
import type { BotKind } from "../../../packages/shared/action-kinds.ts";
import { action, type Action } from "./action.ts";

const entry = (id: string, command: DesktopAppCommand, title: string, kind: BotKind, asksOnlyWhen?: (input: Record<string, unknown>) => boolean) =>
  action(id, `${command.method} ${command.path}`, title, command.fields, { kind, otherDevice: true, ...(asksOnlyWhen ? { asksOnlyWhen } : {}) });

const C = DESKTOP_APP_COMMANDS;

export const DESKTOP_APP: readonly Action[] = [
  entry("desktop.set-open-at-login", C.openAtLogin, "Open the desktop app at login", "small-change"),
  entry("desktop.set-app-menu-entry", C.appMenuEntry, "Show the desktop app in the Linux app menu", "small-change"),
  entry("desktop.set-island-and-dock", C.islandAndDock, "Island and bot dock: on or off, size and display", "small-change"),
  entry("desktop.set-talk-shortcut", C.talkShortcut, "Hold-to-talk shortcut and its key", "small-change"),
  entry("desktop.set-point-shortcut", C.pointShortcut, "Point-and-ask shortcut and its key, on Windows", "small-change"),
  entry("desktop.phone-access", C.phoneAccess, "See whether phones can reach this computer, and which are paired", "look"),
  entry("desktop.phone-access-on", C.phoneAccessOn, "Turn on phones' remote access to this computer", "connection"),
  entry("desktop.phone-access-off", C.phoneAccessOff, "Turn off phones' remote access to this computer", "small-change"),
  entry("desktop.set-phone-rights", C.phoneMay, "Choose whether a paired phone can see this computer and control its browser", "connection", (input) => input.seeComputer === true || input.controlBrowser === true),
  entry("desktop.remove-phone", C.phoneRemove, "Remove a phone paired with this computer", "connection"),
  entry("desktop.set-phone-keep-awake", C.phoneKeepAwake, "Keep the computer awake for the phone", "small-change"),
  entry("desktop.set-keep-awake", C.keepAwake, "Keep the computer awake before routines or while plugged in", "small-change"),
  entry("desktop.app-update.download", C.appUpdateDownload, "Check for and download a desktop app update", "small-change"),
  entry("desktop.app-update.restart", C.appUpdateRestart, "Restart the desktop app to install its update", "app-upkeep"),
  entry("desktop.firewall.check", C.firewallCheck, "See whether Windows Firewall keeps other devices from reaching this PC", "look"),
  entry("desktop.firewall.fix", C.firewallFix, "Let other devices through Windows Firewall to this PC, after one Windows admin prompt", "connection"),
  entry("desktop.set-outputs-here", C.sharedFilesOutputs, "Send bots' outputs to this computer", "small-change"),
  entry("desktop.answer-cloud-deletes", C.sharedFilesDeletes, "Answer files deleted on the server: remove here too, or keep", "delete-data"),
  entry("desktop.list-workspaces", C.workspaceList, "List the desktop app's workspaces, with their ids", "look"),
  entry("desktop.add-workspace", C.workspaceAdd, "Connect the desktop app to a server by address or pairing link; the app asks the person before it connects", "small-change"),
  entry("desktop.recolor-workspace", C.workspaceRecolor, "Set the colour of any workspace in the desktop app's list", "small-change"),
  entry("desktop.open-workspace", C.workspaceOpen, "Switch the desktop app to another workspace", "small-change"),
  entry("desktop.remove-workspace", C.workspaceRemove, "Remove a server from the desktop app's workspaces", "connection"),
  entry("desktop.set-workspace-color", C.workspaceColor, "Set the colour of the workspace the desktop app shows", "small-change"),
];
