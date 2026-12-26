import { dataDirFor, devAppName } from "./app-names.mjs";
import { app, autoUpdater, BrowserWindow, Tray, WebContentsView, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, net, Notification, powerMonitor, powerSaveBlocker, safeStorage, screen, session, shell, systemPreferences, utilityProcess, nativeTheme } from "electron";
import { createRequire } from "node:module";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildErrorPage, desktopViewerErrorPage, RENDERER_CRASHES, serverPageAction, serverProblemReportUrl, windowCrashedPage } from "./error-pages.mjs";
import { loadWithOneRetry, offerRestart } from "./recovery-prompts.mjs";
import { pickServerPort, strandedServerOn } from "./server-port.mjs";
import { finishSpeech, speechBusy, startSpeech, stopSpeech } from "./speech.mjs";
import { installTalk } from "./talk-main.mjs";
import { isTalkPanel } from "./talk-panel.mjs";
import { installVoiceInput } from "./voice-input-main.mjs";
import { installAmbient, isAmbientWindow } from "./ambient-main.mjs";
import { installPoint } from "./point/main.mjs";
import { isPointWindow } from "./point/windows.mjs";
import { addPhoneCommands } from "./phone-commands.mjs";
import { addWorkspaceCommands } from "./workspace-commands.mjs";
import { openBlankTerminal } from "./terminal-launch.mjs";
import { linuxDisablesGpu } from "./linux-gpu.mjs"; import { installGpuCrashFallback } from "./gpu-crash-fallback.mjs";
import { pasteMenuItem } from "./paste-menu-item.mjs";
import {
  appendDesktopCrashRecord,
  buildDiagnosticsReport,
  formatDesktopCrashRecord,
  installDesktopCrashListeners,
  readSafeLogTail,
} from "./diagnostics.mjs";
import { API_KEYS_SEALED_MESSAGE, apiKeyPatch, sealMessageFor, withoutApiKeys } from "./workspace-credentials.mjs";
import { evictStartupCacheOnce } from "./startup-cache-eviction.mjs";
import { bringToFront, windowToReveal } from "./single-instance.mjs";
import { createWindowPlacement, workAreasOf } from "./window-placement.mjs";
import { bootFailureMessage, listeningSignal, pollServerIdentity, SERVER_BOOT_TIMEOUT_MS, SERVER_LISTENING_GRACE_MS, SERVER_STARTING_GRACE_MS } from "./server-boot-probe.mjs";
import { createServerSupervisor } from "./server-supervisor.mjs";
import { createDesktopCommands } from "./desktop-commands.mjs"; import { addFirewallCommands } from "./windows-firewall.mjs"; import { addScreens } from "./screens/screens.mjs"; import { addComputerUse, agentDesktopEnv } from "./computer-use/computer-use.mjs"; import { isInUseBar } from "./computer-use/bar.mjs"; import { isBotMouse } from "./computer-use/mouse.mjs";
import { createBrowsersFlush, installSessionEndFlush } from "./browser-flush.mjs";
import { serverChildLaunch } from "./server-child-launch.mjs"; import { answerHarnessProxy } from "./harness-proxy.mjs";
import { waitForLocalStartup } from "./local-startup.mjs";
import { packageUrlFromCommandLine, packageUrlFromDeepLink } from "./package-link.mjs";
import { chatLinkFrom, chatLinkFromCommandLine } from "./chat-link.mjs"; import { installDesktopNotifications } from "./desktop-notifications.mjs";
import { windowBackground, windowChromeOptions } from "./window-chrome.mjs";
import { createAllWindowsClosedQuit } from "./window-all-closed.mjs";
import { createStartupScreen, expectedLoadMs, readStartupTheme, rememberLoad, startupDark } from "./startup-screen.mjs";
import { createStartupTrace } from "./startup-trace.mjs";
import { devUserDataDir } from "./dev-defaults.mjs";
import { createDevServerChild, devOwnServerWanted, devServerConflictMessage, watchServerSource } from "./dev-server-child.mjs"; import { desktopLogDir } from "./dev-log-dir.mjs";
import { closesToTray, createSystemTray, hasSystemTray } from "./system-tray.mjs";
let startupScreen = null;
const startupTrace = createStartupTrace({ log: line => slog(line), onMark: name => startupScreen?.progress(name) });
let desktopTray = null;
import { collisionFreeDownloadPath, openHtmlCopy, openLogsFolder, revealDownloadWhenDone, revealInFolder } from "./save-file.mjs";
import { desktopViewerPermissionAllowed } from "./desktop-viewer-permissions.mjs";
import { appPermissionHandlers, externalLinkUrl } from "./app-permissions.mjs";
import { appFrameNavigationAllowed } from "./app-frame-guard.mjs";
import { writeClipboardText } from "./clipboard-write.mjs";
import { createSecureCredentialState } from "./secure-credential-state.mjs";
import {
  createPhoneSecretSaveCoordinator,
  createPhoneSecretIdentity,
  decodePhoneSecretSaveRequest,
  phoneSecretPrivateKeyMessage,
  readPhoneSecretIdentity,
  withPhoneSecretIdentity,
} from "./phone-secret-identity.mjs";
import { ensureSavedSecretsKey, savedSecretsKeyMessage } from "./saved-secrets-key.mjs";
import { isKnownSkin, skinChrome, skinIsLight } from "./skin-overlay.cjs";
import { createCredentialFile } from "./secure-credentials.mjs";
import capabilitiesModule from "./capabilities.cjs";
import environmentsModule from "./environments.cjs";
import localOriginModule from "./local-origin.cjs"; import { createLocalOriginAnswer } from "./local-origin-answer.mjs";
import { aboutPanelOptions, buildApplicationMenu } from "./menu.mjs"; import { installDesktopBots } from "./desktop-bots.mjs"; import { installReloadKeys } from "./reload-keys.mjs"; import { createUpdateNotice } from "./update-notice.mjs"; import { createAppUpdater, developerIdSigned, macBundleId, quietNow, squirrelBytes, squirrelInstaller, justUpdated, updatePlace, setupIn, DOWNLOAD_PAGE, releaseLinkOrDownloadPage, releaseFileName } from "./app-update.mjs"; import { nsisInstaller, startAfterWindowsInstall, TRIED, windowsPlace } from "./app-update-windows.mjs"; import { appImageUpdates, swappedVersion } from "./app-update-linux.mjs"; import { createAppImageMenuEntry, installAppImageMenuEntry } from "./appimage-menu-entry.mjs"; import { quietSignals } from "./update-when-quiet-main.mjs";
import { acquireDataDirLease } from "./data-dir-lease.mjs";
import { offerMoveToApplications } from "./move-to-applications.mjs";
import { UTILITY_NAMES } from "./utility-names.mjs"; import { createStderrTail, exitCodeText } from "./process-exit.mjs";
import { colorDotIcons, placeKindIcons } from "./menu-icons.mjs";
import { DESKTOP_PORTS } from "./desktop-ports.mjs";
import { createDesktopPrefs, jsonFile, registerDesktopPrefs } from "./desktop-prefs.mjs";
import { createOpenAtLogin, installOpenAtLogin } from "./open-at-login.mjs";
import { createOwnServers, handSaved, watchSessions } from "./own-servers.mjs"; import { createLoginHandoffClient } from "./cloud-logins.mjs"; import { watchTyping } from "./last-input.mjs"; import { newServerReach, serverOpens } from "./saved-server.mjs"; import { installConnectorSyncMain } from "./connector-sync-main.mjs"; import { installVaultCopyMain } from "./vault-copy-main.mjs";
import { askForMicrophone, openPrivacySettings } from "./privacy-settings.mjs"; import { installUserPresence } from "./user-presence.mjs";
import { settledActive } from "./workspace-choice.mjs"; import { createWorkspaceReconnect, installWorkspaceReconnectIpc, proxyAnswersForDownServer, RECONNECT_PATH } from "./workspace-reconnect.mjs";
import { createWorkspaceSwitch, installWorkspaceSwitchIpc } from "./workspace-switch.mjs";
import { installCloudRail, railPlaces } from "./cloud-rail.mjs";  import { installPlaceLook } from "./place-look.mjs"; import { CHROME_RAIL_PATH, createChromeRail } from "./chrome-rail.mjs";
import { createWindowStateFile } from "./window-state-file.mjs";
import { bundleSource, createLocalUi, devSource, originOf, servedOrigins } from "./local-ui.mjs";
import { installBotsElsewhere, placesChosenStore, placesElsewhere, readBotCounts } from "./bots-elsewhere.mjs";
import { createEnvironmentsFile } from "./environments-file.mjs";
import { installOwnerResync, installServerSessions, reportOwnListeners } from "./server-session.mjs";

const { desktopCapabilities } = capabilitiesModule;
const require = createRequire(import.meta.url);
const { desktopViewerUrl, sameDesktopViewerOrigin } = require("./desktop-viewer.cjs");
const { createTrustedApprovalModeCoordinator } = require("./approval-trusted-mode.cjs");
const { DESKTOP_MUTATION_HEADER, desktopServerHeaders } = require("./desktop-server-auth.cjs");
const { MIN_BOUNDS, normalizeUnreadCount, resolveWindowState } = require("./window-state.cjs");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// vite binds IPv4; a bare "localhost" can resolve to ::1.
const DEV_URL = process.env.ELECTRON_START_URL ?? "http://127.0.0.1:5199";
let SERVER_PORT = !app.isPackaged && /^\d{2,5}$/.test(process.env.TAKO_PORT ?? "") ? Number(process.env.TAKO_PORT) : 8799; // dev: the TAKO_PORT server, never whatever holds 8799 (the installed app's)
const visitedPlaces = new Set();
const localUi = createLocalUi({
  source: app.isPackaged ? bundleSource(path.join(process.resourcesPath, "ui")) : devSource(DEV_URL),
  origins: () => {
    let saved = [];
    // module-level state below this line is not initialised until main has run once
    try {
      saved = environmentsState.environments.map((entry) => entry.origin);
    } catch {}
    return servedOrigins([...saved, ...visitedPlaces], [DEV_URL, rendererOrigin(), `http://127.0.0.1:${SERVER_PORT}`, `http://localhost:${SERVER_PORT}`]);
  },
  log: (line) => slog(line),
});
let devServer = null;
const APP_ICON = path.join(__dirname, "resources/app-icon.png");
let desktopViewerWindow = null;
let desktopViewerOwner = null;
let desktopViewerContextId = null;
function appWindows() {
  return BrowserWindow.getAllWindows().filter((win) => !isTalkPanel(win) && !isAmbientWindow(win) && !isPointWindow(win) && !isInUseBar(win) && !isBotMouse(win));
}
let pendingPackageInstallUrl = packageUrlFromCommandLine(process.argv);
let pendingChatLink = chatLinkFromCommandLine(process.argv);
let mainWindow = null;
const serverUnavailableWindows = new WeakSet();
let unreadCount = 0;
let unreadBadge = null;

const windowStateFile = createWindowStateFile({ file: () => path.join(app.getPath("userData"), "window-state.json"), log: message => slog(message) });

function applyUnreadBadge(win = mainWindow) {
  const count = normalizeUnreadCount(unreadCount);
  if (process.platform === "win32") {
    if (!win || win.isDestroyed()) return;
    win.setOverlayIcon(
      count > 0 && unreadBadge && !unreadBadge.isEmpty() ? unreadBadge : null,
      count > 0 ? `${count} unread conversation${count === 1 ? "" : "s"}` : "No unread conversations",
    );
    return;
  }
  if (process.platform === "darwin" || process.platform === "linux") app.setBadgeCount(count);
}

// GNOME groups the window with its desktop entry only when both identities match; set before ready.
if (process.platform === "linux") {
  if (linuxDisablesGpu()) app.disableHardwareAcceleration();
  app.setDesktopName("io.github.hoangvu12.tako.desktop");
}

// a dev run keeps its electron folder (and so its single-instance lock) apart from the installed app's, unless it names one
if (!app.isPackaged && !app.commandLine.hasSwitch("user-data-dir")) app.setPath("userData", devUserDataDir(app.getPath("userData")));

installGpuCrashFallback({ app, file: path.join(app.getPath("userData"), "gpu-crashes.json"), ending: () => appEnding(), log: line => slog(line) });

// macOS dev app: its own keychain key. electron names the key "<app.name> Safe Storage" once this file has run
// (electron_browser_main_parts.cc PostCreateMainMessageLoop), and the packaged app is "tako" too, so a key the dev
// build made had the packaged app ask for the login password. its folders stay where they are
if (!app.isPackaged && process.platform === "darwin") {
  const userData = app.getPath("userData"), logs = app.getPath("logs");
  app.setName(devAppName(app.getName()));
  app.setPath("userData", userData);
  app.setPath("logs", logs);
}

if (!app.requestSingleInstanceLock()) {
  console.log("[desktop] Tako is already running: focusing that window");
  process.exit(0);
}

const startedFresh = applyPendingDesktopStartFresh({ userData: app.getPath("userData"), dataDir: dataDirFor(process.env.TAKO_DATA_DIR, app.getPath("home")), log: line => console.log(`[desktop] ${line}`) });

function sendToPage(win, channel, value, drop = () => {}) {
  if (!win || win.isDestroyed() || win.webContents.isLoadingMainFrame()) return false;
  let shown = null, page = null;
  try { const at = new URL(win.webContents.getURL()); shown = at.origin; page = at.pathname; } catch {}
  if (shown !== rendererOrigin() || page === RECONNECT_PATH) {
    askToOpenLinkHere(win, drop);
    return false;
  }
  win.webContents.send(channel, value);
  return true;
}

let linkHomeAsk = null;
function askToOpenLinkHere(win, drop) {
  const active = activeEnvironment(environmentsState);
  if (!active) return;
  if (linkHomeAsk) return;
  linkHomeAsk = dialog.showMessageBox(win, { title: "Tako", type: "question", buttons: ["Open this computer", "Not now"], defaultId: 0, cancelId: 1, noLink: true,
    message: "Open this link on this computer?", detail: `The window shows ${active.name} now; it stays there unless you choose Open this computer.` })
    .then(({ response }) => {
      if (response === 0) return workspaceMenuAction(() => switchEnvironment(LOCAL_ID));
      drop();
    })
    .catch(() => {})
    .finally(() => { linkHomeAsk = null; });
}

function deliverPackageInstall(win = mainWindow) {
  if (pendingPackageInstallUrl && sendToPage(win, "package:install", pendingPackageInstallUrl, () => { pendingPackageInstallUrl = null; })) pendingPackageInstallUrl = null;
}

function deliverChatLink(win = mainWindow) {
  if (pendingChatLink && sendToPage(win, "chat:open", pendingChatLink, () => { pendingChatLink = null; })) pendingChatLink = null;
}

let openWindowForLink = null;

const windowPlacement = createWindowPlacement({ screen, windows: () => appWindows(), log: message => slog(message) });

/** A Dock click, a second launch or a link: the window in front, restored, unhidden, on screen and on this Space, even
 * while only the island or the dock is up. macOS open-url does not fire activate, so a link that finds none opens one. */
function revealForLink() {
  if (desktopTray?.show()) return;
  const target = windowToReveal({ splash: startupScreen?.window ?? null, main: mainWindow, others: appWindows() });
  if (bringToFront(target, { app, fit: win => windowPlacement.fit(win) })) return;
  openWindowForLink?.();
}

function queuePackageInstall(rawLink) {
  const packageUrl = packageUrlFromDeepLink(rawLink);
  if (!packageUrl) return false;
  pendingPackageInstallUrl = packageUrl;
  revealForLink();
  deliverPackageInstall();
  return true;
}

function queueChatLink(rawLink) {
  const link = chatLinkFrom(rawLink);
  if (!link) return false;
  pendingChatLink = link;
  revealForLink();
  deliverChatLink();
  return true;
}

app.on("open-url", (event, url) => {
  if (!queuePackageInstall(url) && !queueChatLink(url)) return;
  event.preventDefault();
});

app.on("second-instance", (_event, commandLine) => {
  const packageUrl = packageUrlFromCommandLine(commandLine);
  if (packageUrl) pendingPackageInstallUrl = packageUrl;
  const chatLink = chatLinkFromCommandLine(commandLine);
  if (chatLink) pendingChatLink = chatLink;
  revealForLink();
  deliverPackageInstall();
  deliverChatLink();
});

let serverProc = null;
let serverReady = !app.isPackaged;
let localRuntimeStarting = null;
let secureCredentials = {};
let secureCredentialState = null;
let desktopDataDirLease = null;
let desktopPrefs = null;
const utilityServerExits = new WeakMap();
const UTILITY_SERVER_STOP_TIMEOUT_MS = 6_500;
const UTILITY_SERVER_BOOT_STOP_TIMEOUT_MS = 30_000;
const trustedApprovalMode = createTrustedApprovalModeCoordinator({ randomId: randomUUID });
const desktopMutationToken = randomBytes(32).toString("base64url");
const desktopLaunchId = randomUUID();
const companionMutationToken = randomBytes(32).toString("base64url");
const browsersFlush = createBrowsersFlush({ server: () => serverProc, randomId: randomUUID });
const desktopCommands = createDesktopCommands({ isCurrent: proc => proc === serverProc || serverSupervisor.isCurrent(proc) });
const serverSupervisor = createServerSupervisor({
  restart: () => startServerOn(SERVER_PORT),
  stop: stopUtilityServer,
  onReady(proc) {
    serverProc = proc;
    serverReady = true;
    ownOriginSettled();
    slog(`server ready pid=${proc.pid} port=${SERVER_PORT}`);
    railChanged(); ambientSurfaces.refresh();
    reportOwnListeners(proc);
    routineWake.start();
    for (const win of appWindows()) {
      if (!serverUnavailableWindows.has(win) || activeEnvironment(environmentsState)) continue;
      void win.loadURL(`http://127.0.0.1:${SERVER_PORT}`).then(() => {
        serverUnavailableWindows.delete(win);
      }).catch((error) => {
        slog(`recovered server window failed to load: ${error?.message ?? error}`);
      });
    }
  },
  onStopped() { slog("server process stopped by itself (exit 0); starting it again"); },
  onUnavailable() {
    serverReady = false;
    serverProc = null;
    ownOriginSettled();
    routineWake.stop();
  },
  onExhausted() {
    slog("server recovery paused after repeated failures; quit and reopen to retry");
    serverFailure = "crashed";
    if (app.isPackaged && showsLocalPage(mainWindow)) return void serverFailurePage(mainWindow);
    void offerRestart({ dialog, app });
  },
  log: slog,
});

function desktopDataDir() {
  // An empty TAKO_DATA_DIR falls back here too; apps/server/config.ts would not, so the child gets this path.
  return dataDirFor(process.env.TAKO_DATA_DIR, app.getPath("home"));
}

async function stopUtilityServer(proc, timeoutMs = UTILITY_SERVER_STOP_TIMEOUT_MS) {
  if (!proc) return true;
  const exited = utilityServerExits.get(proc);
  if (!exited) return false;
  proc.kill();
  let timer;
  return Promise.race([
    exited.then(() => true),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
      timer.unref?.();
    }),
  ]).finally(() => clearTimeout(timer));
}
let phoneSecretIdentity = null;
let savedSecretsKey = null;

const CREDENTIALS_FILE = path.join(app.getPath("userData"), "credentials.bin");

const credentialFile = createCredentialFile({ file: CREDENTIALS_FILE, safeStorage, log: (line) => slog(line) });

// Finder/Explorer launches have no usable stdio, so the server child's output goes to server.log here.
const LOG_DIR = desktopLogDir({ packaged: app.isPackaged, logs: app.getPath("logs"), userDataDir: app.commandLine.getSwitchValue("user-data-dir") || null, home: os.userInfo().homedir }); if (!app.isPackaged) process.env.TAKO_LOG_DIR = LOG_DIR;
const TRAIL_CAP = app.isPackaged ? TRAIL_CAP_BYTES.packaged : TRAIL_CAP_BYTES.dev;
process.env.TAKO_TRAIL_DIR = LOG_DIR;
process.env.TAKO_TRAIL_CAP = String(Math.floor(TRAIL_CAP / 2));
const trailWriter = configureTrail({ src: "main", writer: createTrailWriter({ dir: LOG_DIR, prefix: "trail", capBytes: Math.floor(TRAIL_CAP / 2) }) });
trail("app.start", { version: app.getVersion(), packaged: app.isPackaged, platform: process.platform });
const DESKTOP_CRASH_LOG = path.join(LOG_DIR, "desktop-crashes.log");
const DESKTOP_CRASH_LOG_MAX_BYTES = 512 * 1024;
let logStream = null;
let desktopShutdownStarted = false;
const appEnding = () => desktopShutdownStarted || windowsSessionEnding;
import {
  companionEnabledAtRest,
  companionPairing,
  companionRefreshTailscale,
  companionCloudDesktopAccess,
  companionBrowserControlAccess,
  companionRevoke,
  companionRunning,
  companionState,
  rememberCompanionEnabled,
  rememberCompanionKeepAwake,
  setCompanionLifecycleListener,
  startCompanion,
  stopCompanion,
} from "./companion.mjs";
import { autoStartCompanion } from "./companion-autostart.mjs";
import { createCompanionWakeHold } from "./companion-wake.mjs";
import { createRoutineWakeHold, rememberRoutineWake, routineWakePatch, routineWakeSettings } from "./routine-wake.mjs"; import { createSystemAwake } from "./system-awake.mjs";
import { createCappedLog } from "./capped-log.mjs";
import { TRAIL_CAP_BYTES, configureTrail, createTrailWriter, trail } from "./trail.mjs";
import { installTrailMain } from "./trail-main.mjs";
import { applyPendingDesktopStartFresh, createStartFresh, markDesktopStartFresh } from "./start-fresh.mjs";
import { createLoopbackRelay } from "./auth-loopback-relay.mjs";

/** Second wall after preload's reduced bridge: computer-controlling IPC answers only the local server's UI.
 * Declared before any handler registration (temporal dead zone). */
const { isLocalSender: senderIsLocal, localOnly, setLocalOrigin } = localOriginModule;
const companionWake = createCompanionWakeHold({ blocker: powerSaveBlocker, isOnBattery: () => app.isReady() && powerMonitor.isOnBatteryPower(), log: (line) => slog(line) });

const routineWake = createRoutineWakeHold({
  fetchStatus: () => (serverReady
    ? fetch(`http://127.0.0.1:${SERVER_PORT}/api/routines/wake`, { signal: AbortSignal.timeout(5_000), redirect: "error", credentials: "omit" })
      .then((response) => (response.ok ? response.json() : null))
    : Promise.resolve(null)),
  isOnBattery: () => {
    try {
      return powerMonitor.isOnBatteryPower();
    } catch {
      return false;
    }
  },
  blocker: powerSaveBlocker,
  settings: () => routineWakeSettings(app.getPath("userData")),
  log: (line) => slog(line),
  powerMonitor, isOnline: () => net.isOnline(), systemAwake: createSystemAwake({ log: (line) => slog(line) }),
  notify: (event) => localServerRequest("/api/routines/wake", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ event }) }).then((response) => { if (!response.ok) throw new Error(`HTTP ${response.status}`); }),
});

const windowFetch = (...args) => session.defaultSession.fetch(...args);

function slog(line) {
  try {
    logStream ??= createCappedLog({ file: path.join(LOG_DIR, "server.log") });
    logStream.write(`[${new Date().toISOString()}] ${line}\n`);
  } catch {
  }
}

// a closed terminal or a parent that quit leaves stdout as a dead pipe; logging must never crash the app
for (const stream of [process.stdout, process.stderr]) stream?.on?.("error", (error) => { if (error?.code !== "EPIPE") slog(`stdio error: ${error?.message ?? error}`); });

// Synchronous: a fatal exception can end Electron before an async write flushes.
// uncaughtExceptionMonitor observes Node's fatal path without handling it, so the process still exits.
installDesktopCrashListeners({
  appTarget: app,
  processTarget: process,
  record: (event) => appendDesktopCrashRecord(DESKTOP_CRASH_LOG, DESKTOP_CRASH_LOG_MAX_BYTES, formatDesktopCrashRecord(event)),
  isShuttingDown: () => desktopShutdownStarted,
  mainWebContents: () => mainWindow?.webContents ?? null,
});

async function updateSecureCredentialDocument(derive, afterPersist) {
  if (!secureCredentialState) throw new Error("Secure credentials are not ready");
  try {
    return await secureCredentialState.update(derive, afterPersist);
  } finally {
    secureCredentials = secureCredentialState.read();
  }
}

async function ensurePhoneSecretIdentity() {
  const existing = readPhoneSecretIdentity(secureCredentialState?.read() ?? secureCredentials);
  if (existing) {
    phoneSecretIdentity = existing;
    return existing;
  }
  try {
    const created = await createPhoneSecretIdentity();
    await updateSecureCredentialDocument((credentials) =>
      withPhoneSecretIdentity(credentials, created),
    );
    phoneSecretIdentity = created;
    return created;
  } catch (error) {
    phoneSecretIdentity = null;
    slog(`phone credential key unavailable: ${error?.message ?? error}`);
    return null;
  }
}

function decorateDesktopCompanionState(state) {
  companionWake.sync(state.enabled && !state.error, state.keepAwake === true);
  return state;
}

async function desktopCompanionState() {
  return decorateDesktopCompanionState(await companionState());
}

function companionLaunchOptions() {
  return {
    resourcesPath: process.resourcesPath,
    harnessPort: SERVER_PORT,
    mutationToken: companionMutationToken,
    // Only an embedded server receives the private half; a dev server must not advertise the public key.
    secretPublicKey: app.isPackaged && serverProc ? phoneSecretIdentity?.publicKey ?? null : null,
    log: slog,
  };
}

async function startDesktopCompanion({ remember = true } = {}) {
  const localState = await startCompanion(companionLaunchOptions());
  if (!localState.enabled || localState.error) return desktopCompanionState();
  if (remember) rememberCompanionEnabled(true);
  return desktopCompanionState();
}

async function stopDesktopCompanion({ remember = true } = {}) {
  if (remember) rememberCompanionEnabled(false);
  companionWake.sync(false, false);
  await stopCompanion();
  return desktopCompanionState();
}

async function refreshDesktopCompanionTailscale() {
  if (!companionRunning()) {
    const started = await startDesktopCompanion();
    if (!started.enabled || started.error) return started;
  }
  return decorateDesktopCompanionState(await companionRefreshTailscale());
}

setCompanionLifecycleListener(({ expected, pid, code }) => {
  if (expected || appEnding()) return;
  slog(`owned companion exited unexpectedly pid=${pid ?? "unknown"} code=${code}`);
  companionWake.sync(false, false);
});

// Everything the bug-report bundle needs: config is booleans only and the log is redacted, since it is pasted into public issues.
async function gatherLogs(usageLog) {
  const serverStatus = await fetch(`http://127.0.0.1:${SERVER_PORT}/api/config`, {
    signal: AbortSignal.timeout(3_000),
  })
    .then((res) => (res.ok ? res.json() : null))
    .catch(() => null);
  const logPath = path.join(LOG_DIR, "server.log");
  const log = readSafeLogTail(logPath);
  const desktopLog = readSafeLogTail(DESKTOP_CRASH_LOG);
  return buildDiagnosticsReport({
    appInfo: {
      version: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      electron: process.versions.electron,
      node: process.versions.node,
      packaged: app.isPackaged,
      uptimeSeconds: Math.round(process.uptime()),
    },
    configSummary: serverStatus ?? {},
    desktopLogTail: desktopLog?.tail ?? "",
    logTail: log?.tail ?? "",
    usageLog,
  });
}

let serverFailure = "timeout"; let lastServerExit = null;
let serverRestarting = null;

function showsLocalPage(win) {
  if (!win || win.isDestroyed()) return false;
  try { return new URL(win.webContents.getURL()).origin === rendererOrigin(); } catch { return false; }
}

function serverFailurePage(win, { starting = false } = {}) {
  if (!win || win.isDestroyed()) return;
  serverUnavailableWindows.add(win);
  void win.loadURL(buildErrorPage({ reason: serverFailure, logDir: LOG_DIR, starting, dark: appIsDark() })).catch(() => {});
}

function restartLocalServer(win) {
  if (serverRestarting || serverReady || !app.isPackaged) return serverRestarting;
  serverFailurePage(win, { starting: true });
  serverRestarting = startServerPackaged().catch((error) => {
    slog(`server restart failed: ${error?.message ?? error}`);
    return false;
  }).then((ok) => {
    serverRestarting = null;
    if (!ok) serverFailurePage(win);
    return ok;
  });
  return serverRestarting;
}

function runServerPageAction(action, win) {
  if (action === "retry") return void restartLocalServer(win);
  void shell.openExternal(serverProblemReportUrl({ reason: serverFailure, version: app.getVersion(), platform: process.platform, arch: process.arch, exit: lastServerExit })).catch(() => {});
}

function receiveApiKeysSealed(message) {
  if (message?.type !== API_KEYS_SEALED_MESSAGE) return false;
  void updateSecureCredentialDocument(withoutApiKeys).catch((error) => slog(`API keys the server sealed are still kept here: ${error?.message ?? error}`));
  return true;
}

function syncSavedSecretsKey(proc) {
  try {
    const keys = sealMessageFor(secureCredentials);
    if (keys) proc.postMessage(keys);
    proc.postMessage(savedSecretsKeyMessage(savedSecretsKey));
  } catch (error) {
    slog(`saved secrets key sync failed: ${error?.message ?? error}`);
  }
}

function syncPhoneSecretKey(proc) {
  const message = phoneSecretPrivateKeyMessage(phoneSecretIdentity);
  if (!message) return;
  try {
    proc.postMessage(message);
  } catch (error) {
    slog(`phone credential key sync failed: ${error?.message ?? error}`);
  }
}


const placeColorDot = colorDotIcons(nativeImage);
const placeKindIcon = placeKindIcons(nativeImage, path.join(__dirname, "resources"), process.platform);

function syncDesktopMutationToken(proc) {
  try {
    proc.postMessage({
      type: "tako:desktop-mutation-token",
      token: desktopMutationToken,
      companionToken: companionMutationToken,
    });
  } catch (error) {
    slog(`desktop mutation capability sync failed: ${error?.message ?? error}`);
  }
}

const savePhoneSecretOnce = createPhoneSecretSaveCoordinator(saveApiKey);

/** The harness asks for the Mac companion's addresses when a phone signed in to this account links: only while the
 * companion already runs and policy allows remote access. Security: a remote request never starts it. */
function receiveCompanionEndpoints(proc, rawMessage) {
  if (!rawMessage || typeof rawMessage !== "object" || rawMessage.type !== "tako:companion-endpoints") return false;
  const requestId = typeof rawMessage.requestId === "string" ? rawMessage.requestId.slice(0, 64) : null;
  if (!requestId) return true;
  const answer = async () => {
    if (!companionRunning()) return null;
    const state = await desktopCompanionState();
    return state.enabled && !state.error && Array.isArray(state.endpoints) && state.endpoints.length ? state.endpoints : null;
  };
  void answer().catch(() => null).then((endpoints) => {
    try { proc.postMessage({ type: "tako:companion-endpoints-result", requestId, endpoints }); } catch {}
  });
  return true;
}

function receivePhoneSecretSave(proc, rawMessage) {
  const request = decodePhoneSecretSaveRequest(rawMessage);
  if (!request) return false;
  void savePhoneSecretOnce(request).then((result) => {
    try {
      proc.postMessage(result);
    } catch (error) {
      slog(`phone credential save result failed: ${error?.message ?? error}`);
    }
  });
  return true;
}

async function startServerOn(port) {
  if (desktopShutdownStarted) return { proc: null, abort: true };
  const { entry, compileCacheDir } = serverChildLaunch({
    resourcesPath: process.resourcesPath,
    userData: app.getPath("userData"),
  });
  const childEnv = {
    ...process.env,
    // The parent owns the data-dir lease; a child only validates it, so fallback-port children never replace it.
    ...desktopDataDirLease.utilityServerLeaseEnvironment(),
    TAKO_DATA_DIR: desktopDataDir(),
    // Fail-closed until this process sends the private connection; never a descriptor inherited from the shell.
    TAKO_DESKTOP_PARENT: "1",
    TAKO_DESKTOP_LAUNCH_ID: desktopLaunchId,
    TAKO_STATIC_DIR: path.join(process.resourcesPath, "ui"),
    TAKO_RESOURCES_PATH: process.resourcesPath,
    TAKO_SKILLS_DIR: path.join(process.resourcesPath, "skills"),
    TAKO_PORT: String(port),
    TAKO_APP_VERSION: app.getVersion(),
    TAKO_USER_DATA: app.getPath("userData"),
    TAKO_CREDENTIAL_STORE: credentialFile.unavailable() ? "unavailable" : "ok",
    ...agentDesktopEnv,
  };
  delete childEnv.TAKO_SERVER_COMPILE_CACHE;
  if (compileCacheDir) childEnv.TAKO_SERVER_COMPILE_CACHE = compileCacheDir;
  slog(`fork ${entry} port=${port}`);
  const proc = utilityProcess.fork(entry, [], {
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
    serviceName: UTILITY_NAMES.server,
  });
  let resolveServerExit;
  utilityServerExits.set(proc, new Promise((resolve) => {
    resolveServerExit = resolve;
  }));
  const listening = listeningSignal();
  proc.stdout?.on("data", (d) => {
    listening.hear(String(d));
    slog(`[out] ${String(d).trimEnd()}`);
  });
  const stderrTail = createStderrTail(); proc.stderr?.on("data", (d) => { stderrTail.push(d); slog(`[err] ${String(d).trimEnd()}`); });
  proc.on("message", (message) => {
    if (!serverSupervisor.isCurrent(proc)) return;
    try {
      if (trustedApprovalMode.receive(proc, message) || desktopCommands.receive(proc, message)) return;
      if (browsersFlush.receive(message)) return;
      if (receiveApiKeysSealed(message) || receivePhoneSecretSave(proc, message) || receiveCompanionEndpoints(proc, message) || answerHarnessProxy(proc, message, session) || loginHandoff.receive(proc, message)) return;
    } catch (error) {
      slog(`desktop private sync rejected: ${error?.message ?? error}`);
    }
  });
  proc.once("spawn", () => {
    slog(`spawned pid=${proc.pid}`);
    if (!serverSupervisor.isCurrent(proc)) return;
    syncDesktopMutationToken(proc);
    syncPhoneSecretKey(proc); syncSavedSecretsKey(proc);
  });
  let exited = null;
  proc.once("exit", (code) => {
    exited = { code, problem: stderrTail.problem() }; lastServerExit = exited;
    trustedApprovalMode.rejectProcess(proc); computerUse.serverExited();
    resolveServerExit();
    slog(`exited code=${exitCodeText(code)}${exited.problem ? `: ${exited.problem}` : ""}`);
  });
  serverSupervisor.watch(proc);
  const identity = await pollServerIdentity({
    port,
    pid: () => proc.pid,
    bootTimeoutMs: SERVER_BOOT_TIMEOUT_MS,
    isExited: () => Boolean(exited) || desktopShutdownStarted,
    isListening: listening.heard,
    listeningGraceMs: SERVER_LISTENING_GRACE_MS,
    isStarting: listening.spoke,
    startingGraceMs: SERVER_STARTING_GRACE_MS,
  });
  if (identity.outcome === "ready" && serverSupervisor.isCurrent(proc)) return { proc };
  slog(bootFailureMessage(port, identity));
  // a loaded Windows PC may take longer than a quit's wait to end the child; giving up here would end every attempt
  const stopped = await stopUtilityServer(proc, UTILITY_SERVER_BOOT_STOP_TIMEOUT_MS);
  if (!stopped) {
    slog(`child on port ${port} did not exit after termination; refusing to start a sibling server`);
  }
  return { proc: null, reason: stopped ? identity.outcome : "stuck-child", abort: !stopped };
}

const SERVER_START_TRIES = 4;

async function startServerPackaged() {
  const skipped = new Set();
  let told = false;
  for (let attempt = 0; attempt < SERVER_START_TRIES; attempt++) {
    if (desktopShutdownStarted) return false;
    const { port, busy } = await pickServerPort(DESKTOP_PORTS.filter((candidate) => !skipped.has(candidate)), {
      stranded: (candidate) => strandedServerOn(candidate, { execPath: process.execPath }),
      log: slog,
    });
    if (busy.length && !told) { told = true; startupScreen?.status("Another app is using Tako's port, so it's opening on a free one"); }
    for (const taken of busy) skipped.add(taken);
    const started = await startServerOn(port);
    if (started.proc) {
      SERVER_PORT = port;
      if (serverSupervisor.ready(started.proc)) return true;
    }
    if (started.abort) return false;
    skipped.add(port);
    serverFailure = started.reason === "timeout" ? "timeout" : started.reason === "foreign-owner" ? "ports" : "stopped";
    if (started.reason === "timeout") return false;
  }
  return false;
}

async function startDevServer() {
  const root = app.getAppPath();
  devServer = createDevServerChild({
    fork: (entry, args, options) => utilityProcess.fork(entry, args, options),
    entry: path.join(root, "apps", "server", "dev-server.ts"),
    env: { ...process.env, TAKO_PORT: String(SERVER_PORT), TAKO_DATA_DIR: desktopDataDir(), ...agentDesktopEnv },
    port: SERVER_PORT,
    connectToApp: (proc) => { serverProc = proc; if (!proc.__takoDevWired) { proc.__takoDevWired = true; proc.once("exit", computerUse.serverExited); proc.on("message", (message) => { if (serverProc !== proc) return; try { if (trustedApprovalMode.receive(proc, message) || desktopCommands.receive(proc, message) || receiveApiKeysSealed(message) || receivePhoneSecretSave(proc, message) || receiveCompanionEndpoints(proc, message) || answerHarnessProxy(proc, message, session)) return; loginHandoff.receive(proc, message); } catch (error) { slog(`desktop private sync rejected: ${error?.message ?? error}`); } }); } syncDesktopMutationToken(proc); syncSavedSecretsKey(proc); },
    conflict: (port) => {
      const message = devServerConflictMessage(port);
      console.error(`[dev-server] ${message}`);
      dialog.showErrorBox("The dev server port is taken", message);
    },
    gaveUp: (times) => {
      console.error(`[dev-server] stopped after ${times} quick exits; save a server file to try again`);
      dialog.showErrorBox("The dev server keeps stopping", `It exited ${times} times right after starting. See the terminal running \`pnpm dev:app\`, then save a server file or restart.`);
    },
    log: (line) => console.log(`[dev-server] ${line}`),
  });
  if (!(await devServer.start())) return false;
  if (process.env.TAKO_DEV_SERVER_WATCH !== "0") {
    const unwatch = watchServerSource({ watch: fs.watch, dirs: [path.join(root, "apps", "server"), path.join(root, "packages", "shared")], restart: () => {
      console.log("[dev-server] source changed, restarting");
      devServer.restart();
    } });
    app.once("will-quit", unwatch);
  }
  return true;
}

function rendererOrigin() {
  return new URL(app.isPackaged ? `http://127.0.0.1:${SERVER_PORT}` : DEV_URL).origin;
}

function confirmedRendererOrigin() {
  return app.isPackaged && !serverReady ? null : rendererOrigin();
}

const localOriginAnswer = createLocalOriginAnswer({ confirmed: confirmedRendererOrigin, expected: rendererOrigin }); ipcMain.on("desktop:local-origin", event => localOriginAnswer.answer(event)); function ownOriginSettled() { setLocalOrigin(confirmedRendererOrigin()); localOriginAnswer.settled(); }

function notifyDesktopViewer(open) {
  if (!desktopViewerOwner?.isDestroyed()) {
    desktopViewerOwner.send("desktop-viewer:state", {
      open,
      contextId: desktopViewerContextId,
    });
  }
}

function openDesktopViewer(owner, rawUrl, rawTitle, contextId) {
  if (!owner || owner.isDestroyed()) throw new Error("The Tako window is unavailable");
  const url = desktopViewerUrl(rawUrl);
  const titleCandidate = Object.prototype.toString.call(rawTitle) === "[object String]" ? rawTitle.trim() : "";
  const title = titleCandidate ? titleCandidate.slice(0, 80) : "Live desktop";

  const nextContextId =
    Object.prototype.toString.call(contextId) === "[object String]" ? contextId.slice(0, 120) : null;

  // Clear the ref first so the stale window's close handler no-ops; a token-bearing URL is never retained.
  if (desktopViewerWindow && !desktopViewerWindow.isDestroyed()) {
    const previous = desktopViewerWindow;
    const previousOwner = desktopViewerOwner;
    const previousContextId = desktopViewerContextId;
    desktopViewerWindow = null;
    previous.close();
    if (previousContextId !== nextContextId && previousOwner && !previousOwner.isDestroyed()) {
      previousOwner.send("desktop-viewer:state", { open: false, contextId: previousContextId });
    }
  }
  desktopViewerOwner = owner.webContents;
  desktopViewerContextId = nextContextId;

  const viewer = new BrowserWindow({
    width: 1220,
    height: 820,
    minWidth: 760,
    minHeight: 520,
    parent: owner,
    modal: false,
    show: false,
    title,
    icon: APP_ICON,
    backgroundColor: windowBackground(nativeTheme.shouldUseDarkColors),
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      // Non-persistent partition: provider cookies stay out of the app renderer and die on exit.
      partition: "tako-desktop-viewer",
    },
  });
  desktopViewerWindow = viewer;
  const viewerOrigin = url.origin;

  viewer.webContents.session.setPermissionCheckHandler((_webContents, permission, requestingOrigin) =>
    desktopViewerPermissionAllowed(permission, requestingOrigin, viewerOrigin),
  );
  viewer.webContents.session.setPermissionRequestHandler((webContents, permission, callback, details) =>
    callback(desktopViewerPermissionAllowed(permission, details?.requestingUrl || webContents.getURL(), viewerOrigin)),
  );

  // A child window gets keystrokes only once focused; unfocused, typing lands in the app's composer.
  viewer.once("ready-to-show", () => {
    if (viewer.isDestroyed()) return;
    viewer.show();
    viewer.focus();
    viewer.webContents.focus();
  });
  viewer.on("closed", () => {
    if (desktopViewerWindow !== viewer) return;
    desktopViewerWindow = null;
    notifyDesktopViewer(false);
    desktopViewerOwner = null;
    desktopViewerContextId = null;
  });
  viewer.on("page-title-updated", (event) => {
    event.preventDefault();
    viewer.setTitle(title);
  });
  viewer.webContents.setWindowOpenHandler(({ url: target }) => {
    try {
      const external = desktopViewerUrl(target);
      void shell.openExternal(external.toString());
    } catch {
    }
    return { action: "deny" };
  });
  viewer.webContents.on("will-navigate", (event, target) => {
    if (sameDesktopViewerOrigin(target, viewerOrigin)) return;
    event.preventDefault();
    try {
      void shell.openExternal(desktopViewerUrl(target).toString());
    } catch {
    }
  });
  notifyDesktopViewer(true);
  loadWithOneRetry(viewer, url.toString(), (retryUrl) => desktopViewerErrorPage(retryUrl, appIsDark()), (line) => slog(`desktop viewer: ${line}`));
  return true;
}

ipcMain.on("desktop:unread-count", (event, value, badgePng) => {
  const sender = BrowserWindow.fromWebContents(event.sender);
  if (!sender || sender !== mainWindow || sender.isDestroyed()) return;
  unreadCount = normalizeUnreadCount(value);
  unreadBadge = typeof badgePng === "string" && badgePng.startsWith("data:image/png;base64,") ? nativeImage.createFromDataURL(badgePng) : null;
  applyUnreadBadge(sender);
});

const { LOCAL_ID, activeEnvironment, allowedOrigins, isThisAppsServer, parseHostedWorkspaceLink, savedPlace, withActive, withEnvironment, withMicrophone, withPlaceColor, withoutEnvironment, workspaceMenuTemplate, workspaceNavigationAllowed, workspaceSenderAllowed, workspaceSummary, workspaceWindowTitle } = environmentsModule;
let environmentsState = { environments: [], activeId: LOCAL_ID };
const appImageMenuEntry = createAppImageMenuEntry({ home: os.homedir(), file: path.join(app.getPath("userData"), "app-menu-entry.json"), iconSource: path.join(process.resourcesPath, "icon.svg"), log: slog }); const loginItem = createOpenAtLogin({ app, file: path.join(app.getPath("userData"), "open-at-login.json"), home: os.homedir() });
const setOpenAtLogin = installOpenAtLogin({ ipcMain, guard: localOnly, loginItem, changed: (state) => { refreshApplicationMenu(); mainWindow?.webContents.send("open-at-login:changed", state); } });
desktopCommands.add("open-at-login", ({ on }) => setOpenAtLogin(on));
const setAppMenuEntry = installAppImageMenuEntry({ ipcMain, guard: localOnly, entry: appImageMenuEntry });
if (process.platform === "linux") desktopCommands.add("app-menu-entry", ({ on }) => setAppMenuEntry(on));
let hiddenStart = false;

function environmentsFile() {
  return path.join(app.getPath("userData"), "environments.json");
}

const environmentsStore = createEnvironmentsFile({ file: environmentsFile, fs, path, log: slog });

function activeOrigin() {
  return activeEnvironment(environmentsState)?.origin ?? rendererOrigin();
}

let trailMain = null;
function saveLogsFromMenu() {
  void trailMain?.saveLogs(mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined).catch((error) => { dialog.showErrorBox("Save logs", error?.message ?? String(error)); });
}

function refreshApplicationMenu() {
  Menu.setApplicationMenu(
    buildApplicationMenu({
      environments: environmentsState.environments,
      activeId: environmentsState.activeId,
      onSwitch: (id) => void workspaceMenuAction(() => switchEnvironment(id)),
      onAddFromClipboard: () => void addServerFromClipboard(),
      onConnect: () => void workspaceMenuAction(openWorkspaceSettings),
      onForget: (id) => void workspaceMenuAction(() => forgetEnvironment(id)),
      onOpenSettings: () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("app:open-settings"); },
      openAtLogin: loginItem.available() ? { checked: loginItem.chosen(), onToggle: setOpenAtLogin } : null,
      onQuit: fromKeys => desktopBots.quit(fromKeys), onStop: all => desktopBots.stop(all),
      onSaveLogs: saveLogsFromMenu,
    }),
  );
}

function persistEnvironments(next, why = null) {
  const before = environmentsState;
  const settled = settledActive(before, next, why);
  if (settled.activeId !== next.activeId) slog("workspace: a switch nobody chose was refused; the chosen workspace stays");
  next = settled;
  if (next.activeId !== before.activeId) workspaceReconnect.stop();
  for (const entry of before.environments) if (!next.environments.some(kept => kept.id === entry.id)) workspaceReconnect.forget(entry.id);
  environmentsStore.write(next);
  environmentsState = next;
  refreshApplicationMenu();
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setTitle(workspaceWindowTitle(environmentsState));
  try { ownServers.refresh(); railChanged(); } catch {}
}

const workspaceReconnect = createWorkspaceReconnect({ fetch: windowFetch, store: jsonFile(path.join(app.getPath("userData"), "workspace-frames.json")),
  window: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null), localOrigin: rendererOrigin, localReady: () => serverReady,
  active: () => activeEnvironment(environmentsState), keeps: entry => handSaved(entry),
  places: () => [{ id: LOCAL_ID, name: "This computer", local: true }, ...environmentsState.environments.map(entry => ({ id: entry.id, name: entry.name }))],
  choose: id => workspaceMenuAction(() => switchEnvironment(id)), remove: id => workspaceMenuAction(() => forgetEnvironment(id)), log: slog,
  publish: view => { if (mainWindow && !mainWindow.isDestroyed() && senderIsLocal({ sender: mainWindow.webContents })) mainWindow.webContents.send("workspace-reconnect:changed", view); } });
installWorkspaceReconnectIpc({ ipcMain, reconnect: workspaceReconnect });

async function workspaceMenuAction(action) {
  try { return await action(); } catch (error) {
    await dialog.showMessageBox({ title: "Tako", type: "error", message: "Could not update servers", detail: error.message });
    return false;
  }
}

function servePlaceFrom(url) {
  const origin = originOf(url);
  if (origin && origin !== rendererOrigin()) visitedPlaces.add(origin);
  return localUi.refresh();
}

const mainWindowAlive = () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null);

const workspaceSwitch = createWorkspaceSwitch({ window: mainWindowAlive, log: slog });
installWorkspaceSwitchIpc({ ipcMain, workspaceSwitch, window: mainWindowAlive });

function navigateMainWindow(url) {
  if (!mainWindow || mainWindow.isDestroyed()) return Promise.resolve(false); if (localPageNeedsServer(url)) return openLocalPageWhenServed(url);
  return servePlaceFrom(url).then(() => (mainWindow && !mainWindow.isDestroyed() ? mainWindow.loadURL(url).then(() => true, () => false) : false));
}

/** A page at this computer's address while its server isn't up: whatever else answers there (another install on the
 * same port) or nothing at all would stand in for it. */
function localPageNeedsServer(url) {
  if (!app.isPackaged || serverReady) return false;
  try { return new URL(url).origin === rendererOrigin(); } catch { return false; }
}

async function openLocalPageWhenServed(url) {
  const { pathname, search, hash } = new URL(url);
  const starting = localRuntimeStarting ?? serverRestarting;
  if (starting) await Promise.resolve(starting).catch(() => {});
  if (serverReady) return navigateMainWindow(`${rendererOrigin()}${pathname}${search}${hash}`);
  const win = mainWindowAlive();
  if (win && !win.webContents.getURL().startsWith("data:")) serverFailurePage(win);
  return false;
}

const placesChosen = placesChosenStore(jsonFile(path.join(app.getPath("userData"), "places-chosen.json")));

async function switchEnvironment(id) {
  if ((id === environmentsState.activeId) || (id !== LOCAL_ID && !environmentsState.environments.some((entry) => entry.id === id))) return;
  return workspaceSwitch.around(() => switchEnvironmentNow(id));
}

async function switchEnvironmentNow(id) {
  placesChosen.choose();
  const entry = environmentsState.environments.find((candidate) => candidate.id === id);
  if (localRuntimeStarting && id === LOCAL_ID) await waitForLocalStartup(localRuntimeStarting);
  if (entry && handSaved(entry) && !(await serverOpens(entry, { fetch: windowFetch, dialog, forget: (gone) => forgetEnvironment(gone, true) }))) return false;
  persistEnvironments(withActive(environmentsState, id), "chosen"); return navigateMainWindow(activeOrigin());
}

function openWorkspaceSettings(computerId) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const id = typeof computerId === "string" ? computerId : null;
  if (senderIsLocal({ sender: mainWindow.webContents })) {
    mainWindow.webContents.send("workspaces:open-settings", id);
  } else {
    persistEnvironments(withActive(environmentsState, LOCAL_ID), "chosen");
    navigateMainWindow(`${rendererOrigin()}/?desktop-settings=workspaces${id ? `&share-computer=${encodeURIComponent(id)}` : ""}`);
  }
}

async function addServerFromClipboard() {
  try {
    return await connectHostedWorkspace(await clipboard.readText());
  } catch (error) {
    await dialog.showMessageBox({ title: "Tako", type: "info", message: "Could not connect to the server", detail: `${error.message}\nYou can also choose Connect to a server… to enter an address in Settings.` });
    return false;
  }
}

async function connectHostedWorkspace(input, name) {
  const link = parseHostedWorkspaceLink(input);
  if (!link) {
    throw new Error("Enter an HTTPS server address or a full pairing link. Keep the pairing code after #, not in the URL query.");
  }
  if (isThisAppsServer(link.origin, SERVER_PORT)) {
    throw new Error("That link is this computer's own Tako; on your computer run ssh -N -L 8790:127.0.0.1:8799 you@your-server, then paste http://127.0.0.1:8790 with the code.");
  }
  const host = new URL(link.origin).host;
  const { response } = await dialog.showMessageBox({
    title: "Tako", type: "question",
    buttons: ["Connect", "Cancel"],
    defaultId: 0,
    cancelId: 1,
    message: `Connect to ${host}?`,
    detail: link.code
      ? "The pairing code in the link is used once, then this app stays signed in to that server."
      : "The link has no pairing code; the server will ask for one.",
  });
  if (response !== 0) return false;
  const reach = await newServerReach(link, { fetch: windowFetch, dialog });
  if (reach === "cancel") return false;
  let next = withEnvironment(environmentsState, { origin: link.origin, name }, () => randomUUID());
  const added = next.environments.find((e) => e.origin === link.origin);
  if (reach === "keep") { persistEnvironments(next); return true; }
  next = withActive(next, added.id);
  persistEnvironments(next, "joined");
  navigateMainWindow(link.url);
  return true;
}

// Per-server microphone consent; "Don't Allow" holds until quit or forget, so a page cannot keep re-asking.
const remoteMicrophoneAsks = new Map();
const remoteMicrophoneRefused = new Set();
function askRemoteMicrophone(origin) {
  const env = activeEnvironment(environmentsState);
  if (!env || env.origin !== origin || env.microphone === true || remoteMicrophoneRefused.has(origin)) return null;
  if (!remoteMicrophoneAsks.has(origin)) {
    const ask = (async () => {
      const options = {
        title: "Tako", type: "question",
        buttons: ["Allow", "Don’t allow"],
        defaultId: 1,
        cancelId: 1,
        message: `Allow “${env.name}” to use the microphone?`,
        detail: `${new URL(origin).host} wants to hear you for a Live call. Allow only a server you trust; this app remembers your answer for this server until you forget it.`,
      };
      const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
      const { response } = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
      if (response !== 0) return void remoteMicrophoneRefused.add(origin);
      if (environmentsState.environments.some((e) => e.id === env.id && e.origin === origin)) persistEnvironments(withMicrophone(environmentsState, env.id));
    })().finally(() => remoteMicrophoneAsks.delete(origin));
    remoteMicrophoneAsks.set(origin, ask);
  }
  return remoteMicrophoneAsks.get(origin);
}

async function forgetEnvironment(id, confirmed = false) {
  const env = environmentsState.environments.find((e) => e.id === id);
  if (!env) return;
  if (!confirmed) {
    const { response } = await dialog.showMessageBox({
      title: "Tako", type: "warning",
      buttons: ["Forget", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      message: `Forget “${env.name}”?`,
      detail: "This app signs out of that server. The server keeps its own session list; revoke it there too if the device is gone.",
    });
    if (response !== 0) return;
  }
  remoteMicrophoneRefused.delete(env.origin);
  const wasActive = environmentsState.activeId === id;
  persistEnvironments(withoutEnvironment(environmentsState, id));
  if (wasActive) navigateMainWindow(activeOrigin());
  try {
    // Revoke the session on the server while the cookie is still here.
    const response = await windowFetch(`${env.origin}/api/auth/logout`, { method: "POST", credentials: "include", headers: { origin: env.origin }, signal: AbortSignal.timeout(5_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  } catch (error) {
    slog(`forget server: logout skipped (${error?.message ?? error})`);
    await dialog.showMessageBox({ title: "Tako", type: "warning", message: "Connection forgotten; server sign-out could not be confirmed", detail: "Revoke this desktop’s session on that server when it is reachable again." });
  }
  try {
    // Not cookies: Chromium's cookie storage is host-wide, not port-scoped, so other saved servers would sign out.
    await session.defaultSession.clearStorageData({ origin: env.origin, storages: ["localstorage", "indexdb", "serviceworkers", "cachestorage"] });
  } catch (error) {
    slog(`forget server: storage clear failed: ${error?.message ?? error}`);
  }
  return { ok: true };
}

async function showContextMenu(win, params) {
  if (!params.isEditable && !params.linkURL && !params.misspelledWord && !params.selectionText) return;
  const menuItems = [];
  if (params.misspelledWord) {
    for (const suggestion of params.dictionarySuggestions.slice(0, 5)) {
      menuItems.push({
        label: suggestion,
        click: () => win.webContents.replaceMisspelling(suggestion),
      });
    }
    if (menuItems.length) menuItems.push({ type: "separator" });
  }
  if (params.linkURL) {
    menuItems.push(
      { label: "Copy Link", click: () => writeClipboardText(clipboard, params.linkURL) },
      { type: "separator" },
    );
  }
  menuItems.push(
    { label: "Undo", role: "undo", enabled: params.editFlags.canUndo },
    { label: "Redo", role: "redo", enabled: params.editFlags.canRedo },
    { type: "separator" },
    { label: "Cut", role: "cut", enabled: params.editFlags.canCut },
    { label: "Copy", role: "copy", enabled: params.editFlags.canCopy },
    await pasteMenuItem(params, clipboard, win.webContents),
    { label: "Paste and match style", role: "pasteAndMatchStyle", enabled: params.editFlags.canPaste },
    { type: "separator" },
    { label: "Select all", role: "selectAll", enabled: params.editFlags.canSelectAll },
  );
  Menu.buildFromTemplate(menuItems).popup({ window: win, frame: params.frame });
}

let preparedMainWindow = null;
function prepareMainWindow() { if (startupScreen && !mainWindow && !preparedMainWindow) { preparedMainWindow = newMainWindow(restoredWindowState()); startupTrace.mark("window-made"); } }
function discardPreparedMainWindow() { if (preparedMainWindow?.isDestroyed() === false) preparedMainWindow.destroy(); preparedMainWindow = null; }
const restoredWindowState = () => resolveWindowState(windowStateFile.read(), workAreasOf(screen));
function newMainWindow(restored) {
  return new BrowserWindow({
    ...restored.bounds,
    minWidth: MIN_BOUNDS.width,
    minHeight: MIN_BOUNDS.height,
    show: process.platform !== "win32" && !startupScreen,
    icon: APP_ICON,
    backgroundColor: windowBackground(nativeTheme.shouldUseDarkColors),
    autoHideMenuBar: process.platform !== "darwin",
    ...windowChromeOptions(process.platform),
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      preload: path.join(__dirname, "preload.cjs"),
      additionalArguments: [`--tako-local-origin=${rendererOrigin()}`,
        "--tako-current-local-origin=1",
        `--tako-app-version=${app.getVersion()}`],
    },
  });
}
function createWindow() {
  const waitsForSkinSync = process.platform === "win32";
  const restored = restoredWindowState(), prepared = preparedMainWindow?.isDestroyed() === false ? preparedMainWindow : null;
  preparedMainWindow = null; const win = prepared ?? newMainWindow(restored);
  mainWindow = win; hiddenStart = false; chromeRail.attach(win);
  const localUiReady = Promise.race([localUi.attach(win.webContents), new Promise((resolve) => setTimeout(resolve, 2_000).unref?.())]);
  startupTrace.mark("window");
  win.webContents.once("did-finish-load", () => startupTrace.mark("loaded"));
  win.once("show", () => startupTrace.finish("shown"));
  win.on("show", () => {
    desktopTray?.windowShown(win);
    applyUnreadBadge(win);
  });
  win.on("close", (event) => {
    if (closesToTray() && !desktopShutdownStarted && desktopTray) {
      event.preventDefault();
      desktopTray.hide(win);
    }
  });
  const title = () => workspaceWindowTitle(environmentsState);
  win.setTitle(title());
  win.webContents.on("page-title-updated", event => {
    if (!activeEnvironment(environmentsState)) return;
    event.preventDefault();
    win.setTitle(title());
  });
  if (startupScreen) startupScreen.attach(win, { maximized: restored.maximized });
  else if (waitsForSkinSync) {
    const skinSyncFallback = setTimeout(() => {
      if (!win.isDestroyed() && !win.isVisible()) win.show();
    }, 5_000);
    skinSyncFallback.unref?.();
    const clearSkinSyncFallback = () => clearTimeout(skinSyncFallback);
    win.once("show", clearSkinSyncFallback);
    win.once("closed", clearSkinSyncFallback);
  }
  windowStateFile.install(win);
  if (restored.maximized && !startupScreen) win.maximize();
  if (prepared && !startupScreen && !waitsForSkinSync) win.show();
  win.once("closed", () => {
    if (mainWindow === win) mainWindow = null;
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      void shell.openExternal(externalLinkUrl(url)).catch(() => {
        console.warn("The external web link could not be opened");
      });
    } catch {
    }
    return { action: "deny" };
  });
  const guardNavigation = (event, url) => {
    let origin = null;
    try {
      origin = new URL(url).origin;
    } catch {}
    // only this app's own data: page carries these buttons; a page at any server's origin can't reach them
    const action = serverPageAction(url);
    if (action) {
      event.preventDefault();
      if (win.webContents.getURL().startsWith("data:")) runServerPageAction(action, win);
      return;
    }
    if (workspaceNavigationAllowed(url, environmentsState, rendererOrigin())) return;
    event.preventDefault();
    slog(`blocked navigation to ${origin ?? "an invalid address"}`);
  };
  win.webContents.on("will-navigate", guardNavigation);
  win.webContents.on("render-process-gone", (_event, details) => {
    if (!RENDERER_CRASHES.has(details?.reason) || win.isDestroyed()) return;
    const shown = win.webContents.getURL();
    if (shown.startsWith("data:")) return;
    slog(`main window page ${details.reason}; showing the reopen page`);
    void win.loadURL(windowCrashedPage(shown || rendererOrigin(), appIsDark())).catch(() => {});
  });
  win.webContents.on("will-redirect", guardNavigation);
  // No page may embed the local server, or any saved server, in this preload-bearing window.
  win.webContents.on("will-frame-navigate", (details) => {
    if (details.isMainFrame) return;
    if (!appFrameNavigationAllowed(details)) return void details.preventDefault();
    let target = null;
    let page = null;
    try {
      target = new URL(details.url).origin;
      page = new URL(win.webContents.getURL()).origin;
    } catch {}
    if (!target || !page || target === page) return;
    if (target === rendererOrigin() || allowedOrigins(environmentsState, rendererOrigin()).has(target)) {
      details.preventDefault();
      slog(`blocked subframe navigation to ${details.url}`);
    }
  });
  win.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return; // -3: aborted by a newer navigation
    const remote = activeEnvironment(environmentsState);
    if (!remote) return;
    let origin = null;
    try {
      origin = new URL(validatedURL).origin;
    } catch {}
    if (origin !== remote.origin) return;
    slog(`remote server unreachable (${errorDescription}); it stays chosen while it is looked at again`);
    workspaceReconnect.lost(remote);
  });
  win.webContents.on("did-navigate", (_event, url, code) => {
    const remote = activeEnvironment(environmentsState);
    let origin = null;
    try { origin = new URL(url).origin; } catch {}
    if (remote && proxyAnswersForDownServer(code) && origin === remote.origin) return void workspaceReconnect.lost(remote);
    workspaceReconnect.loaded(url);
  });
  // Not did-finish-load: Electron still reports the main frame as loading then.
  win.webContents.on("did-stop-loading", () => {
    deliverPackageInstall(win);
    deliverChatLink(win); desktopNotifications.arrived();
  });

  // Electron has no default context menu.
  win.webContents.on("context-menu", (_event, params) => {
    showContextMenu(win, params);
  });

  if (process.env.TAKO_SMOKE_TEST === "1") {
    win.webContents.once("did-finish-load", async () => {
      try {
        const result = await win.webContents.executeJavaScript(`
          (async () => {
            if (!window.takoDesktop?.getCapabilities) throw new Error("desktop preload bridge is unavailable");
            const [capabilities, healthResponse, ownerMutationResponse] = await Promise.all([
              window.takoDesktop.getCapabilities(),
              fetch("/api/health"),
              fetch("/api/auth/stream-ticket", { method: "POST" }),
            ]);
            if (!healthResponse.ok) {
              throw new Error(\`health request failed: \${healthResponse.status} \${healthResponse.statusText}\`);
            }
            const health = await healthResponse.json();
            if (!ownerMutationResponse.ok) {
              throw new Error(
                \`desktop mutation capability failed: \${ownerMutationResponse.status} \${ownerMutationResponse.statusText}\`,
              );
            }
            return {
              capabilities,
              health,
              location: window.location.href,
              title: document.title,
            };
          })()
        `);
        const expectedLocation = `http://127.0.0.1:${SERVER_PORT}/`;
        if (result.location !== expectedLocation) {
          throw new Error(
            `unexpected packaged renderer URL: ${result.location} (expected ${expectedLocation})`,
          );
        }
        result.hardwareAccelerationEnabled = app.isHardwareAccelerationEnabled();
        console.log(`[smoke] renderer-ready ${JSON.stringify(result)}`);
      } catch (error) {
        console.error(`[smoke] renderer-failed ${error?.stack ?? error}`);
      } finally {
        if (process.env.TAKO_SMOKE_KEEP_OPEN !== "1") win.close();
      }
    });
  }

  const remote = activeEnvironment(environmentsState);
  if (!serverReady && app.isPackaged && !remote) serverUnavailableWindows.add(win);
  if (remote) {
    void localUiReady.then(() => win.loadURL(remote.origin)).catch(() => {});
  } else if (app.isPackaged) {
    win.loadURL(serverReady ? `http://127.0.0.1:${SERVER_PORT}` : buildErrorPage({ reason: serverFailure, logDir: LOG_DIR, dark: appIsDark() }));
  } else {
    win.loadURL(DEV_URL);
  }
  return win;
}

// Renderer-controlled text must never become a process argument: the user reviews and pastes it.
ipcMain.handle("engine:open-terminal", localOnly("engine:open-terminal", async (_event, command) => {
  if (typeof command !== "string" || !command.trim()) return false;
  await clipboard.writeText(command);
  return openBlankTerminal();
}));

ipcMain.handle("clipboard:write-text", localOnly("clipboard:write-text", (_event, text) => writeClipboardText(clipboard, text)));

ipcMain.handle("desktop:pick-folder", localOnly("desktop:pick-folder", async (event, current) => {
  const win = BrowserWindow.fromWebContents(event.sender) ?? undefined;
  const result = await dialog.showOpenDialog(win, {
    title: "Choose a working folder",
    properties: ["openDirectory", "createDirectory"],
    ...(typeof current === "string" && current ? { defaultPath: current } : {}),
  });
  return result.canceled ? null : (result.filePaths[0] ?? null);
}));

ipcMain.handle("desktop:export-diagnostics", localOnly("desktop:export-diagnostics", (event) => trailMain.saveLogs(BrowserWindow.fromWebContents(event.sender) ?? undefined)));

ipcMain.handle("desktop:reveal-file", localOnly("desktop:reveal-file", async (_event, rawPath) => revealInFolder(rawPath, { reveal: (target) => shell.showItemInFolder(target) })));
ipcMain.handle("desktop:open-html", localOnly("desktop:open-html", (_event, source, name) => openHtmlCopy(source, name, { dir: path.join(app.getPath("userData"), "open-html"), open: (file) => shell.openPath(file) })));
ipcMain.handle("desktop:open-logs", localOnly("desktop:open-logs", () => openLogsFolder(LOG_DIR, { open: (folder) => shell.openPath(folder) })));
const startupThemeFile = () => path.join(app.getPath("userData"), "startup-theme.json");
function appIsDark() {
  return startupDark({ systemDark: nativeTheme.shouldUseDarkColors, saved: readStartupTheme(startupThemeFile()) });
}
let startupThemeSaved = null;
function rememberStartupTheme(light) {
  const next = JSON.stringify({ light, systemDark: nativeTheme.shouldUseDarkColors });
  if (next === startupThemeSaved) return;
  startupThemeSaved = next;
  fs.promises.writeFile(startupThemeFile(), next).catch(() => {});
}
const startupLoadsFile = () => path.join(app.getPath("userData"), "startup-loads.json");
function readStartupLoads() {
  try { return JSON.parse(fs.readFileSync(startupLoadsFile(), "utf8"))?.loads ?? []; } catch { return []; }
}
function rememberStartupLoad(ms) {
  fs.promises.writeFile(startupLoadsFile(), JSON.stringify({ loads: rememberLoad(readStartupLoads(), ms) })).catch(() => {});
}
ipcMain.handle("desktop:skin", (event, skin) => {
  if (!isKnownSkin(skin)) return false;
  if (chromeRail.owns(event)) return true;
  try {
    talk.skin(skin); const { color } = skinChrome(skin);
    if (mainWindow && event.sender === mainWindow.webContents) { rememberStartupTheme(skinIsLight(skin)); isSkinDark = !skinIsLight(skin); }
    const win = BrowserWindow.fromWebContents(event.sender) ?? mainWindow;
    if (win && !win.isDestroyed()) {
      try { win.setBackgroundColor(color); } catch {}
    }
    if (mainWindow && event.sender === mainWindow.webContents) chromeRail.send("rail:skin", skin);
  } catch {}
  return true;
});

for (const [channel, act] of [
  ["window:minimize", (win) => win.minimize()],
  ["window:toggle-maximize", (win) => (win.isMaximized() ? win.unmaximize() : win.maximize())],
  ["window:close", (win) => win.close()],
]) {
  ipcMain.handle(channel, (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? mainWindow;
    if (!win || win.isDestroyed()) return false;
    act(win);
    return true;
  });
}
ipcMain.handle("window:state", (event) => {
  const win = BrowserWindow.fromWebContents(event.sender) ?? mainWindow;
  return { maximized: Boolean(win && !win.isDestroyed() && win.isMaximized()) };
});

ipcMain.handle("desktop:focus-window", localOnly("desktop:focus-window", (event) => {
  const win = BrowserWindow.fromWebContents(event.sender) ?? mainWindow;
  if (!win || win.isDestroyed()) return false;
  if (win.isMinimized()) win.restore();
  win.show();
  app.focus({ steal: true });
  win.focus();
  return true;
}));
// Links resolved after Chromium's click gesture ended would be blocked as popups via window.open.
ipcMain.handle("desktop:open-external", localOnly("desktop:open-external", async (_event, rawUrl) => {
  await shell.openExternal(externalLinkUrl(rawUrl));
  return true;
}));

// A provider's browser sign-in for a remote workspace returns here; the page relays it over the workspace link.
const authLoopbackRelay = createLoopbackRelay();
ipcMain.handle("auth-relay:open", localOnly("auth-relay:open", (_event, port, path) => authLoopbackRelay.open(Number(port), String(path ?? ""))));
ipcMain.handle("auth-relay:next", localOnly("auth-relay:next", (_event, port) => authLoopbackRelay.next(Number(port))));
ipcMain.handle("auth-relay:done", localOnly("auth-relay:done", (_event, port, result) => {
  authLoopbackRelay.done(Number(port), { ok: result?.ok === true, location: typeof result?.location === "string" ? result.location : null });
  return true;
}));
ipcMain.handle("auth-relay:close", localOnly("auth-relay:close", (_event, port) => { authLoopbackRelay.close(Number(port)); return true; }));
app.on("will-quit", () => authLoopbackRelay.closeAll());

ipcMain.handle("desktop-viewer:open", localOnly("desktop-viewer:open", (event, rawUrl, title, contextId) => {
  const owner = BrowserWindow.fromWebContents(event.sender);
  return openDesktopViewer(owner, rawUrl, title, contextId);
}));

// Only the owner of the current viewer may close it.
ipcMain.handle("desktop-viewer:close", localOnly("desktop-viewer:close", (_event, contextId) => {
  const scoped = Object.prototype.toString.call(contextId) === "[object String]" ? contextId : null;
  if (scoped !== desktopViewerContextId) return false;
  if (desktopViewerWindow && !desktopViewerWindow.isDestroyed()) desktopViewerWindow.close();
  return true;
}));

ipcMain.handle("desktop-viewer:state-now", localOnly("desktop-viewer:state-now", () => ({
  open: Boolean(desktopViewerWindow && !desktopViewerWindow.isDestroyed()),
  contextId: desktopViewerContextId,
})));

let appPermissions = null;
ipcMain.handle("perm:status", (event) => ({
  mic:
    process.platform === "darwin"
      ? systemPreferences.getMediaAccessStatus?.("microphone") ?? "unknown"
      : "unsupported",
  pageMic: appPermissions?.pageMicrophone(event) ?? "refused",
}));
ipcMain.handle("perm:request-mic", localOnly("perm:request-mic", () => askForMicrophone({ available: process.platform === "darwin", systemPreferences })));
ipcMain.handle("perm:open-settings", localOnly("perm:open-settings", (_event, pane) => openPrivacySettings(pane, { available: process.platform === "darwin", windows: process.platform === "win32", openExternal: url => shell.openExternal(url) })));

ipcMain.handle("desktop:relaunch", localOnly("desktop:relaunch", (event) => {
  requireMainWindowSender(event);
  relaunchApp();
  return true;
}));

const talk = installTalk({ ipcMain, localOnly, placePage: event => Boolean(activePageOrigin(event)), BrowserWindow, appleSpeech: process.platform === "darwin",
  speech: { start: startSpeech, stop: stopSpeech, finish: finishSpeech, busy: speechBusy }, packaged: app.isPackaged, devUrl: DEV_URL, nativeImage, iconPath: APP_ICON, openLink: queueChatLink, reveal: revealForLink, log: slog });
installVoiceInput({ ipcMain, localOnly, placePage: event => Boolean(activePageOrigin(event)),
  readCredentials: () => secureCredentialState?.read() ?? secureCredentials,
  updateCredentials: derive => updateSecureCredentialDocument(derive), prefsFile: jsonFile(path.join(app.getPath("userData"), "voice-input-prefs.json")), log: slog });
const ambientSurfaces = installAmbient({ ipcMain, BrowserWindow, page: () => mainWindow?.webContents ?? null, origin: confirmedRendererOrigin, file: jsonFile(path.join(app.getPath("userData"), "ambient-prefs.json")),
  openChat: (botId, threadId, origin) => origin && desktopNotifications.openAt(origin, { botId, threadId }), reveal: revealForLink, log: slog,
  activity: { app, powerMonitor, focused: () => Boolean(BrowserWindow.getFocusedWindow()) } });
let isSkinDark = false;
const pointAndChat = installPoint({ ipcMain, BrowserWindow, ambient: ambientSurfaces, page: () => mainWindow?.webContents ?? null, origin: confirmedRendererOrigin, window: () => mainWindow,
  reveal: revealForLink, openLink: async url => { try { await shell.openExternal(externalLinkUrl(url)); } catch {} }, isPackaged: app.isPackaged, isDark: () => isSkinDark, log: slog });
desktopCommands.add("island-and-dock", change => ambientSurfaces.setPrefs(change));
if (process.platform === "darwin") desktopCommands.add("talk-shortcut", change => talk.setShortcut(change));
if (process.platform === "win32") desktopCommands.add("point-shortcut", change => pointAndChat.setShortcut(change));
installReloadKeys({ app, fromContents: contents => BrowserWindow.fromWebContents(contents) });
const desktopBots = installDesktopBots({ ipcMain, app, window: () => mainWindow, isLocal: contents => senderIsLocal({ sender: contents }) });

ipcMain.handle("companion:state", localOnly("companion:state", () => desktopCompanionState()));
ipcMain.handle("companion:start", localOnly("companion:start", () => startDesktopCompanion()));
ipcMain.handle("companion:stop", localOnly("companion:stop", () => stopDesktopCompanion()));
const setPhoneKeepAwake = on => {
  rememberCompanionKeepAwake(on);
  return desktopCompanionState();
};
ipcMain.handle("companion:keep-awake", localOnly("companion:keep-awake", (_event, enabled) => setPhoneKeepAwake(Boolean(enabled))));
addPhoneCommands(desktopCommands, { state: desktopCompanionState, start: startDesktopCompanion, stop: stopDesktopCompanion, setKeepAwake: setPhoneKeepAwake,
  revoke: companionRevoke, allowComputer: companionCloudDesktopAccess, allowBrowser: companionBrowserControlAccess });
ipcMain.handle("routines:wake-state", localOnly("routines:wake-state", () => routineWake.poll()));
const setRoutineWake = patch => {
  rememberRoutineWake(app.getPath("userData"), routineWakePatch(patch));
  return routineWake.poll();
};
ipcMain.handle("routines:keep-awake", localOnly("routines:keep-awake", (_event, patch) => setRoutineWake(patch)));
desktopCommands.add("keep-awake", setRoutineWake);
ipcMain.handle("companion:refresh-tailscale", localOnly("companion:refresh-tailscale", () => refreshDesktopCompanionTailscale()));
ipcMain.handle("companion:pairing", localOnly("companion:pairing", (_event, open, expectedToken) =>
  companionPairing(Boolean(open), expectedToken).then(decorateDesktopCompanionState)));
ipcMain.handle("companion:cloud-desktop", localOnly("companion:cloud-desktop", (_event, deviceId, allowed) =>
  companionCloudDesktopAccess(deviceId, Boolean(allowed)).then(() => desktopCompanionState()),
));
ipcMain.handle("companion:browser-control", localOnly("companion:browser-control", (_event, deviceId, allowed) =>
  companionBrowserControlAccess(deviceId, Boolean(allowed)).then(() => desktopCompanionState()),
));
ipcMain.handle("companion:revoke", localOnly("companion:revoke", (_event, deviceId) =>
  companionRevoke(deviceId).then(() => desktopCompanionState()),
));

function requireMainWindowSender(event) {
  const sender = BrowserWindow.fromWebContents(event.sender);
  if (!sender || sender !== mainWindow || sender.isDestroyed() ||
      !event.senderFrame || event.senderFrame !== event.sender.mainFrame) {
    throw new Error("The desktop client window is unavailable");
  }
}

function relaunchApp() {
  if (desktopShutdownStarted) return;
  desktopShutdownStarted = true;
  const timer = setTimeout(() => {
    // Electron's default relaunch reuses the native argv, which still holds the consumed one-shot action.
    const args = process.argv.slice(1);
    // pnpm dev:app owns Vite and this process; app.relaunch would orphan the new window, so ask the runner to restart it
    const devRunnerFile = app.isPackaged ? "" : process.env.TAKO_DEV_RELAUNCH_FILE;
    if (devRunnerFile) fs.writeFileSync(devRunnerFile, JSON.stringify(args));
    else app.relaunch({ args });
    app.quit();
  }, 250);
  timer.unref?.();
}

const workspaceOnly = (handler) => (event, ...args) => {
  if (!workspaceSenderAllowed(event, mainWindow?.webContents, environmentsState, rendererOrigin(), [RECONNECT_PATH])) throw new Error("These controls are only available in the main desktop window");
  return handler(event, ...args);
};
const localWorkspaceOnly = (channel, handler) => localOnly(channel, workspaceOnly(handler));

const mainContents = () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null);
const ownPageAsking = event => senderIsLocal(event) && workspaceSenderAllowed(event, mainContents(), environmentsState, rendererOrigin(), [RECONNECT_PATH]);
const activePageOrigin = event => { const origin = activeEnvironment(environmentsState)?.origin; return origin && workspaceSenderAllowed(event, mainContents(), environmentsState, rendererOrigin()) ? origin : null; };

const localServerRequest = async (route, init = {}) => {
  if (localRuntimeStarting && !serverReady) await waitForLocalStartup(localRuntimeStarting);
  if (!(serverProc || !app.isPackaged) || !serverReady) throw new Error("This computer's background server is unavailable. Restart the app and try again.");
  return fetch(`http://127.0.0.1:${SERVER_PORT}${route}`, { ...init, redirect: "error", credentials: "omit", headers: { ...init.headers, [DESKTOP_MUTATION_HEADER]: desktopMutationToken } });
};
const loginHandoff = createLoginHandoffClient();
const handoff = what => loginHandoff.request(serverProc, what);
const lastInput = watchTyping(() => mainWindow);
const ownServers = createOwnServers({ fetch: windowFetch, environments: () => environmentsState.environments, log: slog });
const placeSync = { localRequest: localServerRequest, handoff, fetch: windowFetch, environments: () => environmentsState.environments, ownServers, log: slog };
installConnectorSyncMain(placeSync);
installVaultCopyMain({ ...placeSync, ipcMain, isLocal: event => senderIsLocal(event), pageOrigin: activePageOrigin });
trailMain = installTrailMain({ ipcMain, app, dialog, shell, powerMonitor, logDir: LOG_DIR, writer: trailWriter, report: gatherLogs,
  accept: event => senderIsLocal(event) || Boolean(activePageOrigin(event)) });
const railList = () => railPlaces({ saved: environmentsState });
const chromeRail = createChromeRail({ createView: options => new WebContentsView(options), preload: path.join(__dirname, "preload.cjs"), log: slog,
  args: () => [`--tako-local-origin=${rendererOrigin()}`, "--tako-current-local-origin=1", `--tako-app-version=${app.getVersion()}`],
  url: () => `${rendererOrigin()}${CHROME_RAIL_PATH}` });
chromeRail.install(ipcMain);
function railChanged() { chromeRail.refresh(); rail.changed(); void localUi.refresh(); }

const startFresh = createStartFresh({
  async removeAiKeys() {
    for (const name of fs.readdirSync(path.dirname(CREDENTIALS_FILE)).filter(name => name === "credentials.bin" || name.startsWith("credentials.bin.unreadable-"))) {
      await fs.promises.rm(path.join(path.dirname(CREDENTIALS_FILE), name), { force: true });
    }
  },
  markLocal: () => markDesktopStartFresh(app.getPath("userData")),
  relaunch: relaunchApp,
  changed: view => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("start-fresh:changed", view); },
  log: slog,
});
const startFreshPage = (channel, handler) => (event, ...args) => {
  if (!ownPageAsking(event)) throw new Error(`${channel} is only available in this app's window`);
  return handler(...args);
};
ipcMain.handle("start-fresh:available", ownPageAsking);
ipcMain.handle("start-fresh:preview", startFreshPage("start-fresh:preview", () => startFresh.preview()));
ipcMain.handle("start-fresh:run", startFreshPage("start-fresh:run", typed => startFresh.run(typeof typed === "string" ? typed : "")));
ipcMain.handle("start-fresh:retry", startFreshPage("start-fresh:retry", () => startFresh.retry()));
ipcMain.handle("start-fresh:finish", startFreshPage("start-fresh:finish", () => startFresh.finish()));
const rail = installCloudRail({ ipcMain,
  guard: handler => (event, ...args) => (chromeRail.owns(event) ? handler(event, ...args) : workspaceOnly(handler)(event, ...args)),
  trusted: event => chromeRail.owns(event) || senderIsLocal(event),
  targets: () => [mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null, { send: channel => chromeRail.send(channel), isDestroyed: () => false }],
  places: railList, open: id => workspaceMenuAction(() => switchEnvironment(id)), forget: id => forgetEnvironment(id, true),
  add: (choice, link) => (choice === "link" ? (link ? connectHostedWorkspace(link) : addServerFromClipboard()) : openWorkspaceSettings()) });
const desktopNotifications = installDesktopNotifications({ ipcMain, Notification, nativeImage, fetch: windowFetch, window: () => mainWindow, mayNotify: (contents, url) => appPermissions?.check(contents, "notifications", url, { isMainFrame: true }) === true, reveal: revealForLink, powerMonitor, openPlace: origin => workspaceMenuAction(() => switchEnvironment(origin === rendererOrigin() ? LOCAL_ID : environmentsState.environments.find(entry => entry.origin === origin)?.id)) });
installBotsElsewhere({ ipcMain, guard: localWorkspaceOnly, places: () => placesElsewhere(environmentsState.environments),
  open: id => workspaceMenuAction(() => switchEnvironment(id)), chosen: placesChosen, log: slog,
  counts: () => readBotCounts({ places: environmentsState.environments, fetch: windowFetch }) });
const placeLook = installPlaceLook({ ipcMain, guard: workspaceOnly, place: () => savedPlace(environmentsState), save: (id, color) => persistEnvironments(withPlaceColor(environmentsState, id, color)),
  rail: { owns: event => chromeRail.owns(event), places: railList, saved: id => savedPlace(environmentsState, id) } });
desktopCommands.add("workspaces/color", ({ swatch }) => placeLook.color(swatch));
addWorkspaceCommands(desktopCommands, { saved: () => environmentsState, place: id => savedPlace(environmentsState, id), open: switchEnvironment,
  remove: id => forgetEnvironment(id, true), connect: connectHostedWorkspace, recolor: placeLook.recolorSaved });

installUserPresence({ ipcMain, guard: workspaceOnly, dialog, systemPreferences, log: slog, window: () => mainWindow, trusted: senderIsLocal });
// window.confirm() has no parent window, so (tiling) window managers cannot center it over the app.
ipcMain.handle("dialog:confirm", localWorkspaceOnly("dialog:confirm", async (_event, message) => {
  if (typeof message !== "string" || !message.trim() || message.length > 4096 || !mainWindow || mainWindow.isDestroyed()) return false;
  const { response } = await dialog.showMessageBox(mainWindow, {
    title: "Tako", type: "warning",
    message,
    buttons: ["OK", "Cancel"],
    defaultId: 1,
    cancelId: 1,
  });
  return response === 0;
}));

ipcMain.handle("workspaces:state", workspaceOnly(() => workspaceSummary(environmentsState)));
let workspaceMenuOpen = false;
ipcMain.handle("workspaces:menu", workspaceOnly(async () => {
  if (workspaceMenuOpen) return;
  workspaceMenuOpen = true;
  try {
    const template = workspaceMenuTemplate(environmentsState, {
      onSwitch: (id) => void workspaceMenuAction(() => switchEnvironment(id)), onConnect: () => void workspaceMenuAction(openWorkspaceSettings), onForget: (id) => void workspaceMenuAction(() => forgetEnvironment(id)),
      iconFor: placeColorDot, kindIcon: placeKindIcon, platform: process.platform,
    });
    if (!template.length) return;
    const menu = Menu.buildFromTemplate(template);
    await new Promise((resolve) => menu.popup({ window: mainWindow, callback: resolve }));
  } finally {
    workspaceMenuOpen = false;
  }
}));

ipcMain.handle("desktop:capabilities", (event) =>
  desktopCapabilities({
    remote: !senderIsLocal(event),
    placeSpeech: Boolean(activePageOrigin(event)),
    platform: process.platform,
    env: process.env,
    packaged: app.isPackaged,
  }),
);

async function saveApiKey(name, value) {
  if (typeof value !== "string") throw new Error("Unsupported credential");
  if (app.isPackaged && !serverReady) throw new Error("The embedded bot server is unavailable");
  const response = await fetch(`http://127.0.0.1:${SERVER_PORT}/api/config`, {
    method: "PUT",
    headers: desktopServerHeaders({ "content-type": "application/json" }, { packaged: app.isPackaged, token: desktopMutationToken }),
    body: JSON.stringify(apiKeyPatch(name, value.trim())),
  });
  if (!response.ok) throw new Error((await response.json().catch(() => null))?.error || `Could not save credential (HTTP ${response.status})`);
}

ipcMain.handle("approvals:set-trusted-mode", localOnly("approvals:set-trusted-mode", (_event, botId, mode, options) => {
  // A separately launched dev server is outside this trust path: never degrade this grant to loopback HTTP.
  if (!app.isPackaged || !serverProc) {
    throw new Error("Full and Custom approval modes require the embedded desktop server");
  }
  return trustedApprovalMode.request(serverProc, botId, mode, options);
}));

app.whenReady().then(async () => {
  if (await offerMoveToApplications({ app, ask: options => dialog.showMessageBox(options), memory: jsonFile(path.join(app.getPath("userData"), "move-to-applications.json")), home: os.homedir(), execPath: process.execPath,
    automated: process.env.TAKO_SMOKE_TEST === "1" || app.commandLine.hasSwitch("remote-debugging-port"), atLogin: loginItem.startedHidden(), log: slog })) return;
  if (startedFresh) await session.defaultSession.clearStorageData().catch(error => slog(`start fresh: window storage not cleared (${error?.message ?? error})`));
  app.setAboutPanelOptions(aboutPanelOptions(app.getVersion()));
  startupTrace.mark("ready");
  windowPlacement.install();
  if (hasSystemTray()) {
    try {
      desktopTray = createSystemTray({
        Tray, Menu, nativeImage, resourcesDir: path.join(__dirname, "resources"),
        getWindow: () => startupScreen?.window ?? mainWindow ?? (openWindowForLink?.(), mainWindow),
        onQuit: () => app.quit(),
      });
    } catch (error) {
      slog(`system tray unavailable: ${error?.message ?? error}`);
    }
  }
  hiddenStart = loginItem.startedHidden();
  startupScreen = hiddenStart ? null : createStartupScreen({
    BrowserWindow, iconPath: APP_ICON, isQuitting: () => desktopShutdownStarted,
    onQuit: () => app.quit(),
    onRetry: () => { app.relaunch(); app.quit(); },
    onHide: desktopTray ? (win) => desktopTray.hide(win) : undefined,
    isHidden: () => desktopTray?.isHidden() ?? false,
    onShow: (win) => desktopTray?.windowShown(win),
    onFinished: () => { startupScreen = null; },
    dark: appIsDark(),
    expectedMs: expectedLoadMs(readStartupLoads()),
    onLoaded: rememberStartupLoad,
  });
  // the splash is a data: page and paints on its own, so nothing waits for it
  void startupScreen?.ready.then(() => startupTrace.mark("splash"));
  if (process.platform === "win32" && app.isPackaged && !await startAfterWindowsInstall({ dir: path.join(app.getPath("userData"), "app-update"), resourcesPath: process.resourcesPath,
    current: app.getVersion(), screen: startupScreen, Notification, isQuitting: () => desktopShutdownStarted, log: slog })) return void app.quit();
  secureCredentials = (await Promise.all([evictStartupCacheOnce({ userData: app.getPath("userData"), currentVersion: app.getVersion(), clearCache: () => session.defaultSession.clearCache(), log: slog }), credentialFile.load()]))[1];
  if (desktopShutdownStarted) return;
  session.defaultSession.on("will-download", (_event, item) => {
    item.setSavePath(collisionFreeDownloadPath(app.getPath("downloads"), item.getFilename()));
    revealDownloadWhenDone(item, (filePath) => shell.showItemInFolder(filePath));
  });
  environmentsState = environmentsStore.read();
  ownServers.refresh();
  watchSessions(session.defaultSession.cookies, ownServers.sessionChanged);
  if (app.isPackaged) {
    try {
      // Acquire before either plaintext credential migration touches config.json.
      desktopDataDirLease = acquireDataDirLease(desktopDataDir());
    } catch (error) {
      dialog.showErrorBox(
        "Tako could not start safely",
        error?.message ?? "Another process is using this Tako data folder.",
      );
      app.quit();
      return;
    }
  }
  installServerSessions({ app, defaultSession: session.defaultSession, serverPort: () => SERVER_PORT,
    ownerToken: () => (!app.isPackaged || serverReady ? desktopMutationToken : null),
    // in development the page is Vite's, which proxies /api to the server child that holds this same token
    uiPort: () => (app.isPackaged ? null : Number(new URL(DEV_URL).port) || null) }); installOwnerResync({ ipcMain, localOnly, requireMainWindowSender, ready: () => (serverReady && serverProc ? serverProc : null), resync: syncDesktopMutationToken, log: slog });
  if (app.isPackaged) app.setAsDefaultProtocolClient("tako");
  // a packaged app keeps its bundle icon in the Dock, which macOS 26+ redraws for the dark, tinted and clear icon styles
  if (process.platform === "darwin" && !app.isPackaged) app.dock.setIcon(APP_ICON);
  // From here on every credential writer must go through this serialized state.
  secureCredentialState = createSecureCredentialState(secureCredentials, credentialFile.save, {
    writable: !credentialFile.unavailable(),
  });
  secureCredentials = secureCredentialState.read();
  if (app.isPackaged) await ensurePhoneSecretIdentity();
  savedSecretsKey = await ensureSavedSecretsKey(() => secureCredentialState?.read() ?? secureCredentials, (derive) => updateSecureCredentialDocument(derive));
  startupTrace.mark("credentials");
  desktopPrefs = createDesktopPrefs(jsonFile(path.join(app.getPath("userData"), "desktop-prefs.json")));
  registerDesktopPrefs({ ipcMain, prefs: desktopPrefs,
    languageChanged: (language, sender) => {
      for (const win of appWindows()) if (!win.isDestroyed() && win.webContents !== sender) win.webContents.send("desktop-language:changed", language);
      chromeRail.send("desktop-language:changed", language);
    },
    page: event => senderIsLocal(event) ? "local" : activePageOrigin(event) ? "server" : null });
  talk.start({ globalShortcut, screen, prefs: desktopPrefs, starting: () => !serverReady, localRequest: localServerRequest, dataDir: desktopDataDir });
  ambientSurfaces.start(screen);
  pointAndChat.start({ screen, globalShortcut, powerMonitor, prefs: desktopPrefs });
  ownOriginSettled();
  appPermissions = appPermissionHandlers({
    rendererOrigin: confirmedRendererOrigin,
    mainContents: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null),
    activeRemoteOrigin: () => activeEnvironment(environmentsState)?.origin ?? null,
    activeRemoteMicrophone: () => activeEnvironment(environmentsState)?.microphone === true,
    askRemoteMicrophone,
  }); if (app.isPackaged) appImageMenuEntry.sync(); if (app.isPackaged) startAppUpdates(createUpdateNotice({ request: localServerRequest, open: url => void shell.openExternal(url), memory: jsonFile(path.join(app.getPath("userData"), "update-notice.json")), log: slog, notify: ({ title, body, click }) => { if (!Notification.isSupported()) return; const note = new Notification({ title, body }); note.on("click", click); note.show(); } }));
  session.defaultSession.setPermissionRequestHandler(appPermissions.request);
  session.defaultSession.setPermissionCheckHandler(appPermissions.check);
  if (app.isPackaged) prepareMainWindow();
  if (devOwnServerWanted(process.env, app.isPackaged)) {
    if (!(await startDevServer())) {
      app.quit();
      return;
    }
  } else if (app.isPackaged) {
    localRuntimeStarting = startServerPackaged();
    try { await localRuntimeStarting; }
    finally { localRuntimeStarting = null; }
  }
  startupTrace.mark(serverReady ? "server" : "server-failed");
  if (desktopShutdownStarted) return;
  if (serverReady && companionEnabledAtRest()) {
    const wanted = () => !desktopShutdownStarted && companionEnabledAtRest() && !companionRunning();
    void autoStartCompanion({ start:() => startDesktopCompanion({ remember: false }), wanted, log: slog });
  }
  ownOriginSettled();
  if (loginItem.settle()) refreshApplicationMenu();
  if (!hiddenStart) createWindow();
  refreshApplicationMenu();
  openWindowForLink = () => {
    if (!mainWindow || mainWindow.isDestroyed()) createWindow();
  };
  app.on("activate", () => revealForLink());
}).catch((error) => {
  slog(`startup failed: ${error?.stack ?? error}`);
  if (!startupScreen) throw error;
  startupScreen.fail(error);
}).finally(() => { discardPreparedMainWindow(); allWindowsClosedQuit.settleStartup(); });

const allWindowsClosedQuit = createAllWindowsClosedQuit({
  app,
  allWindows: () => appWindows(), stayOpen: () => hiddenStart,
});

const COMPANION_STOP_TIMEOUT_MS = 2500;
let cleanedUp = false;
let signalQuitRequested = false;

// Linux package managers and watchdogs stop apps with SIGTERM/SIGINT: the first becomes a normal quit,
// a second keeps Node's default force-quit (`once` listeners).
const requestSignalQuit = () => {
  if (signalQuitRequested) return;
  signalQuitRequested = true;
  app.quit();
};
process.once("SIGINT", requestSignalQuit);
process.once("SIGTERM", requestSignalQuit);

let appUpdater = null, appUpdatedTo = null, appUpdateMode = app.isPackaged ? "notice" : "dev", windowsInstaller = null, windowsSessionEnding = false;
const appUpdateState = () => ({ ...(appUpdater?.state() ?? { ready: null, available: null, progress: null }), mode: appUpdateMode, updated: appUpdatedTo });
const appUpdatePage = event => Boolean(activePageOrigin(event)), localOrAppPage = (channel, handler) => (event, ...args) => (appUpdatePage(event) ? handler : localOnly(channel, handler))(event, ...args); const tellAppUpdate = () => { const page = mainWindow && !mainWindow.isDestroyed() ? { sender: mainWindow.webContents, senderFrame: mainWindow.webContents.mainFrame } : null; if (page && (senderIsLocal(page) || appUpdatePage(page))) page.sender.send("app-update:changed", appUpdateState()); };
function startAppUpdates(notice) {
  const updateDir = path.join(app.getPath("userData"), "app-update");
  const installedHere = () => (process.env.APPIMAGE ? swappedVersion(updateDir) === app.getVersion() : fs.existsSync(path.join(updateDir, releaseFileName(process.platform === "win32" ? `${app.getVersion()}-setup.exe` : `${app.getVersion()}-${process.arch}.zip`))));
  if (justUpdated(jsonFile(path.join(app.getPath("userData"), "app-version.json")), app.getVersion(), installedHere)) {
    appUpdatedTo = app.getVersion();
  }
  const signals = quietSignals({ focused: () => Boolean(BrowserWindow.getFocusedWindow()), powerMonitor, window: () => mainWindow, lastInput, local: localServerRequest, busy: () => (speechBusy() ? "dictation" : null) });
  if (process.platform === "win32") windowsInstaller = nsisInstaller({ dir: updateDir, current: app.getVersion(), quit: () => app.quit(), log: slog });
  const own = windowsInstaller ? { platform: "win32", signed: async () => true, blocked: async () => windowsPlace(app.getPath("exe")), asset: setupIn, keep: [TRIED], installer: windowsInstaller } : process.platform === "linux" && process.env.APPIMAGE ? appImageUpdates({ app, dir: updateDir, log: slog }) : null;
  if (own) {
    appUpdateMode = "self";
    appUpdater = createAppUpdater({ current: app.getVersion(), arch: process.arch, dir: updateDir, ...own, quiet: (o) => quietNow(signals, undefined, o), fallback: notice, log: slog, onState: tellAppUpdate });
    appUpdater.start();
    powerMonitor.on("resume", () => appUpdater?.soon?.());
    return;
  }
  if (process.platform !== "darwin") {
    notice.start();
    appUpdater = createAppUpdater({ current: app.getVersion(), arch: process.arch, dir: updateDir, installs: false, platform: process.platform, appImage: Boolean(process.env.APPIMAGE), fallback: { check: async () => null }, log: slog, onState: tellAppUpdate });
    appUpdater.start();
    return;
  }
  const bundle = path.resolve(path.dirname(app.getPath("exe")), "..", ".."), bundleId = macBundleId(bundle);
  appUpdateMode = "self";
  appUpdater = createAppUpdater({ current: app.getVersion(), arch: process.arch, dir: updateDir, signed: () => developerIdSigned(bundle), blocked: async () => updatePlace(bundle),
    installer: squirrelInstaller({ autoUpdater, unpacked: since => squirrelBytes(os.tmpdir(), bundleId, since) }), awake: () => { const id = powerSaveBlocker.start("prevent-app-suspension"); return () => { if (powerSaveBlocker.isStarted(id)) powerSaveBlocker.stop(id); }; }, quiet: (o) => quietNow(signals, undefined, o), fallback: notice, log: slog, onState: tellAppUpdate });
  appUpdater.start();
  powerMonitor.on("resume", () => appUpdater?.soon?.());
}
ipcMain.handle("app-update:state", localOrAppPage("app-update:state", appUpdateState));
const restartToUpdate = () => appUpdater?.restart() ?? false;
const downloadUpdate = () => appUpdater?.check({ again: true }) ?? null;
ipcMain.handle("app-update:restart", localOrAppPage("app-update:restart", restartToUpdate));
ipcMain.handle("app-update:download", localOrAppPage("app-update:download", downloadUpdate));
desktopCommands.add("app-update/restart", restartToUpdate);
desktopCommands.add("app-update/download", downloadUpdate);
if (process.platform === "win32" && app.isPackaged) addFirewallCommands(desktopCommands);
if (process.platform === "win32") addScreens(desktopCommands, { prefs: () => desktopPrefs, log: slog }); const computerUse = addComputerUse(desktopCommands, { prefs: () => desktopPrefs, server: () => serverProc, log: slog });
ipcMain.handle("app-update:open", localOrAppPage("app-update:open", () => { void shell.openExternal(releaseLinkOrDownloadPage(appUpdater?.state().manual?.url)); return true; }));
ipcMain.handle("app-update:move", localOrAppPage("app-update:move", () => { try { return app.moveToApplicationsFolder(); } catch (error) { slog(`app update: could not move to Applications (${error instanceof Error ? error.message : String(error)})`); void shell.openExternal(DOWNLOAD_PAGE); return false; } }));
ipcMain.handle("app-update:seen", localOrAppPage("app-update:seen", () => { if (appUpdatedTo) { appUpdatedTo = null; tellAppUpdate(); } }));

// powerMonitor is usable only once the app is ready.
void app.whenReady().then(() => { companionWake.watchPower(powerMonitor); });
void app.whenReady().then(() => installSessionEndFlush({ app, windows: () => BrowserWindow.getAllWindows(), powerMonitor, flusher: browsersFlush, quit: () => app.quit(), log: slog, onSessionEnd: () => { windowsSessionEnding = true; } }));
app.on("before-quit", (e) => {
  talk.close(); pointAndChat.close(); ambientSurfaces.close(); computerUse.appQuits();
  desktopShutdownStarted = true;
  startupScreen?.dispose();
  ownServers.close();
  if (cleanedUp) return;
  e.preventDefault();
  // Cancel a scheduled recovery before yielding.
  const browsersQuit = process.platform === "win32" ? browsersFlush.flush() : Promise.resolve(true);
  const stoppingServer = browsersQuit.then(() => Promise.all([serverSupervisor.shutdown(), devServer?.stop() ?? true])).then((all) => all.every(Boolean));
  companionWake.stop();
  routineWake.stop();
  stopSpeech();
  const companionStopped = Promise.race([
    stopDesktopCompanion({ remember: false }).catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, COMPANION_STOP_TIMEOUT_MS).unref()),
  ]);
  const cleanup = Promise.all([
    companionStopped,
    app.isReady() && session.defaultSession.cookies.flushStore().catch((error) => slog(`sign-ins not saved before quitting: ${error?.message ?? error}`)),
    stoppingServer.then((stopped) => {
      if (!stopped) slog("server child did not stop before desktop exit; retaining the data-directory lease");
    }),
  ]);
  cleanup.then(() => {
    cleanedUp = true;
    app.quit();
  });
});

function releaseDesktopDataDirLease() {
  if (!desktopDataDirLease) return;
  try {
    desktopDataDirLease.release();
    desktopDataDirLease = null;
  } catch (error) {
    // Never print the private child capability.
    slog(`data-directory lease release failed: ${error?.message ?? error}`);
  }
}

// before-quit is too early (this app defers it); will-quit is Electron's last boundary, and the process hook covers app.exit().
app.on("will-quit", releaseDesktopDataDirLease);
app.on("will-quit", () => desktopTray?.destroy());
// after the app's own shutdown (before-quit waits for its server and helpers), so the installer finds nothing to close
app.on("will-quit", () => { windowsInstaller?.quitting({ ending: windowsSessionEnding }); });
process.once("exit", releaseDesktopDataDirLease);
