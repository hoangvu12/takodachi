// Electron loads trayTemplate@2x.png beside trayTemplate.png on its own.
export function trayIcon(nativeImage, resourcesDir, platform = process.platform) {
  // Electron 45 on Windows reads the size the display scale asks for only from an .ico; a .png gives its 1x picture, stretched: https://github.com/electron/electron/blob/v45.8.2/shell/common/api/electron_api_native_image.cc#L238-L256
  if (platform === "win32") return nativeImage.createFromPath(`${resourcesDir}/tray.ico`);
  if (platform !== "darwin") return nativeImage.createFromPath(`${resourcesDir}/tray.png`);
  const image = nativeImage.createFromPath(`${resourcesDir}/trayTemplate.png`);
  image.setTemplateImage(true);
  return image;
}

export const hasSystemTray = (platform = process.platform) => platform === "win32" || platform === "linux";

// GNOME shows StatusNotifierItem icons only with the AppIndicator extension, so a Linux window hidden on close could be unreachable.
export const closesToTray = (platform = process.platform) => platform === "win32";

// Retain the Windows notification-area identity across app restarts.
export function createSystemTray({ Tray, Menu, nativeImage, resourcesDir, platform, getWindow, onQuit }) {
  const tray = new Tray(trayIcon(nativeImage, resourcesDir, platform), "889af657-21b5-4ec9-b5d0-cb798cbdfd30");
  let hidden = false;
  const show = () => {
    const win = getWindow();
    if (!win || win.isDestroyed()) return false;
    hidden = false;
    win.setSkipTaskbar(false);
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    return true;
  };
  tray.setToolTip("Tako");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Open Tako", click: show },
    { type: "separator" },
    { label: "Quit Tako", click: onQuit },
  ]));
  tray.on("click", show);
  tray.on("double-click", show);
  return {
    show,
    hide(win) { hidden = true; win.setSkipTaskbar(true); win.hide(); },
    isHidden() { return hidden; },
    windowShown(win) { hidden = false; win.setSkipTaskbar(false); },
    destroy() { if (!tray.isDestroyed()) tray.destroy(); },
  };
}
