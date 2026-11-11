import os from "node:os";
import { lstat, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createWizardServer } from "./server.mjs";
import { defaultMind } from '../engine/service/paths.mjs';
import { startConfiguredViewer } from '../engine/service/install.mjs';
import { createEmbeddedApps } from './app-bridge.mjs';
import { secureWebPreferences } from './electron-preferences.mjs';

export { secureWebPreferences } from './electron-preferences.mjs';

export function parseElectronOptions(argv, homeDir, env = process.env) {
  const options = {
    homeDir,
    hostname: os.hostname(),
    resume: true,
  };
  let hasMindPath = false;
  const valueFlags = new Map([
    ["--kit-path", "kitPath"],
    ["--mind-path", "mindPath"],
    ["--home-dir", "homeDir"],
    ["--hostname", "hostname"],
    ["--language", "language"],
    ["--user-data-dir", "userDataDir"],
    ["--capture-dir", "captureDir"],
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    const equals = token.startsWith("--user-data-dir=") ? token.slice("--user-data-dir=".length) : undefined;
    if (equals !== undefined) {
      if (!equals) throw new Error("--user-data-dir requires a value.");
      options.userDataDir = path.resolve(equals);
      continue;
    }
    if (token === "--hidden") { options.hidden = true; continue; }
    const key = valueFlags.get(token);
    if (!key) continue;
    const value = argv[index + 1];
    if (!value || value.startsWith("-")) throw new Error(`${argv[index]} requires a value.`);
    options[key] = ["kitPath", "mindPath", "homeDir", "userDataDir", "captureDir"].includes(key) ? path.resolve(value) : value;
    if (key === "mindPath") hasMindPath = true;
    index += 1;
  }
  if (options.captureDir && !options.hidden) throw new Error("--capture-dir requires --hidden.");
  if (options.language && !["en", "es"].includes(options.language)) throw new Error("--language must be en or es.");
  if (!hasMindPath) options.mindPath = defaultMind({ platform: process.platform, env, home: options.homeDir });
  return options;
}

export function electronCliArgs(argv, { isPackaged = false, kitPath, platform = process.platform } = {}) {
  if (!Array.isArray(argv) || typeof kitPath !== 'string') return null;
  const args = argv.slice(isPackaged ? 1 : 2);
  const paths = platform === 'win32' ? path.win32 : path.posix;
  if (typeof args[0] !== 'string' || !paths.isAbsolute(args[0]) || !paths.isAbsolute(kitPath)) return null;
  const normalize = value => platform === 'win32' ? paths.resolve(value).toLowerCase() : paths.resolve(value);
  if (normalize(args[0]) !== normalize(paths.join(kitPath, 'cli', 'index.mjs'))) return null;
  return args.slice(1);
}

export function createWindowOptions(icon, preload, hidden = false) {
  return {
    width: 1440,
    height: 900,
    minWidth: 720,
    minHeight: 600,
    useContentSize: true,
    resizable: true,
    maximizable: true,
    fullscreenable: false,
    backgroundColor: "#191c19",
    show: false,
    ...(hidden ? { focusable: false } : {}),
    title: "ONEM1ND setup",
    ...(icon ? { icon } : {}),
    autoHideMenuBar: true,
    webPreferences: { ...secureWebPreferences, ...(preload ? { preload } : {}) },
  };
}

// Only a plain http or https address of bounded length, without credentials, may leave the app for the system browser.
export function externalLink(value) {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const target = new URL(value);
    if (!["http:", "https:"].includes(target.protocol) || target.username || target.password) return null;
    return target.href;
  } catch {
    return null;
  }
}

export async function startElectronApp(electron, argv = process.argv.slice(2), dependencies = {}) {
  const { app, BrowserWindow, WebContentsView, dialog, ipcMain, session, shell } = electron;
  const launchOptions = parseElectronOptions(argv, app.getPath("home"));
  const hidden = launchOptions.hidden === true; // Test mode: no window or native view is ever shown or focused.
  launchOptions.kitPath ??= app.getAppPath();
  if (launchOptions.userDataDir) app.setPath("userData", launchOptions.userDataDir);
  else if (app.setPath) {
    for (const directory of ['HIVEM1ND', 'hivem1nd']) { // Compatibility: retain an existing Electron profile and its stored viewer preferences.
      const candidate = path.join(app.getPath('appData'), directory);
      const state = await lstat(candidate).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
      if (!state?.isDirectory() || state.isSymbolicLink()) continue;
      app.setPath('userData', candidate);
      break;
    }
  }
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  if (dependencies.upgrade) {
    const migrated = await dependencies.upgrade(launchOptions);
    for (const key of ['mindPath', 'kitPath']) {
      if (!launchOptions[key]) continue;
      const target = path.resolve(launchOptions[key]);
      for (const move of migrated?.relocatedPaths ?? []) {
        const relative = path.relative(path.resolve(move.source), target);
        if (relative !== '' && (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))) continue;
        launchOptions[key] = path.join(move.destination, relative);
        break;
      }
    }
  }

  let wizard;
  let window;
  let closing = false;
  let viewerTarget;
  let viewerHost;
  let embeddedApps;

  const viewerFrame = event => {
    if (!viewerTarget || !window || window.isDestroyed() || event.sender !== window.webContents
        || !event.senderFrame || event.senderFrame !== window.webContents.mainFrame) throw new Error('The verified local Map is required.');
    const target = new URL(event.senderFrame.url);
    if (target.origin !== viewerTarget.origin || target.pathname !== viewerTarget.pathname || target.username || target.password) throw new Error('The verified local Map is required.');
  };

  const closeWizard = async () => {
    if (closing || !wizard) return;
    closing = true;
    try {
      await wizard.close();
      await viewerHost?.stop();
    } finally {
      wizard = undefined;
    }
  };

  const createWindow = async () => {
    if (window && !window.isDestroyed()) {
      if (!hidden) window.focus();
      return window;
    }
    if (!wizard) {
      const { userDataDir: _userDataDir, ...sessionOptions } = launchOptions;
      sessionOptions.kitPath ??= app.getAppPath();
      sessionOptions.serviceSetup = true;
      sessionOptions.serviceDryRun = false;
      sessionOptions.shortcuts = true;
      sessionOptions.serviceStart = async config => {
        const started = await (dependencies.startConfiguredViewer ?? startConfiguredViewer)(config, {
          homeDir: launchOptions.homeDir, hostname: launchOptions.hostname,
        });
        const target = new URL(started.viewerUrl);
        if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1' || target.username || target.password
          || !/^\/gui\/(?:viewer|[0-9a-f-]{36})\/?$/.test(target.pathname)) throw new Error('The local Map URL could not be verified.');
        viewerTarget = { origin: target.origin, pathname: target.pathname };
        viewerHost = started.recovery;
        return started;
      };
      wizard = await (dependencies.createWizardServer ?? createWizardServer)({
        sessionOptions,
        async openCompletedViewer(url) {
          const target = new URL(url);
          if (!viewerTarget || target.origin !== viewerTarget.origin || target.pathname !== viewerTarget.pathname
            || target.username || target.password || !window || window.isDestroyed()) {
            throw new Error('The local Map window is unavailable.');
          }
          await window.loadURL(url);
        },
      });
    }

    const createdWindow = new BrowserWindow(createWindowOptions(
      path.join(launchOptions.kitPath, "assets", "installer.ico"),
      path.join(launchOptions.kitPath, "gui", "preload.cjs"),
      hidden,
    ));
    window = createdWindow;
    if (WebContentsView) embeddedApps = createEmbeddedApps({
      window: createdWindow, WebContentsView, session, shell, dialog, secureWebPreferences,
      preload: path.join(launchOptions.kitPath, 'gui', 'app-preload.cjs'),
      serviceOrigin: () => viewerTarget?.origin, hostVersion: app.getVersion(), hidden,
      ...(dependencies.fetchImpl ? { fetchImpl: dependencies.fetchImpl } : {}),
    });
    const allowedOrigin = wizard.origin;
    // A link the verified Map follows, such as one in a Void text, opens in the system browser; the window itself never leaves.
    const openOutside = (value) => {
      const link = externalLink(value);
      if (!link || !viewerTarget || createdWindow.isDestroyed()) return;
      try {
        const shown = new URL(createdWindow.webContents.mainFrame.url);
        if (shown.origin !== viewerTarget.origin || shown.pathname !== viewerTarget.pathname) return;
      } catch {
        return;
      }
      Promise.resolve(shell?.openExternal?.(link)).catch(() => {});
    };
    createdWindow.webContents.setWindowOpenHandler(({ url } = {}) => {
      openOutside(url);
      return { action: "deny" };
    });
    createdWindow.webContents.on("will-attach-webview", (event) => event.preventDefault());
    createdWindow.webContents.on('did-start-navigation', (_event, url, sameDocument, mainFrame) => {
      if (mainFrame === false) return;
      if (sameDocument && viewerTarget) {
        try {
          const target = new URL(url);
          if (target.origin === viewerTarget.origin && target.pathname === viewerTarget.pathname && !target.username && !target.password) return;
        } catch { /* An unverified navigation revokes the app credential. */ }
      }
      embeddedApps?.update({ app: null });
    });
    createdWindow.webContents.on("will-navigate", (event, targetUrl) => {
      try {
        const target = new URL(targetUrl);
        if (target.username || target.password) throw new Error('Invalid navigation target');
        if (target.origin === allowedOrigin && target.pathname === "/") return;
        if (viewerTarget && target.origin === viewerTarget.origin && target.pathname === viewerTarget.pathname) return;
      } catch {
        // Invalid navigation targets are blocked below.
      }
      event.preventDefault();
      openOutside(targetUrl);
    });
    if (!hidden) createdWindow.once("ready-to-show", () => createdWindow.show());
    let closeReady = false;
    createdWindow.on('close', event => {
      if (!embeddedApps || closeReady) return;
      event.preventDefault();
      void embeddedApps.saveBeforeClose().finally(() => {
        closeReady = true;
        if (!createdWindow.isDestroyed()) createdWindow.close();
      });
    });
    createdWindow.on("closed", () => {
      embeddedApps?.dispose();
      embeddedApps = undefined;
      if (window === createdWindow) window = undefined;
    });
    await createdWindow.loadURL(wizard.url);
    if (!hidden && !createdWindow.isDestroyed() && !createdWindow.isVisible()) createdWindow.show();
    return createdWindow;
  };

  ipcMain.handle("hivem1nd:browse-folder", async (event) => { // Compatibility: retain the preload IPC channel identity.
    const owner = BrowserWindow.fromWebContents(event.sender);
    const result = await dialog.showOpenDialog(owner, { properties: ["openDirectory"] });
    return result.canceled || !result.filePaths[0] ? null : result.filePaths[0];
  });
  ipcMain.handle('hivem1nd:service-status', async event => { // Compatibility: retain the preload IPC channel identity.
    viewerFrame(event);
    if (!viewerHost) throw new Error('Reopen ONEM1ND using its local launcher.');
    return viewerHost.serviceStatus();
  });
  ipcMain.handle('hivem1nd:recover-service', async event => { // Compatibility: retain the preload IPC channel identity.
    viewerFrame(event);
    if (!viewerHost) throw new Error('Reopen ONEM1ND using its local launcher.');
    return viewerHost.recover();
  });
  ipcMain.handle('hivem1nd:embedded-update', (event, state) => {
    viewerFrame(event);
    if (!embeddedApps) throw new Error('The app host is unavailable.');
    embeddedApps.update(state);
  });
  ipcMain.on?.('hivem1nd:embedded-event', (event, frame) => {
    try { viewerFrame(event); embeddedApps?.event(frame); } catch { /* Only the verified local viewer may relay service events. */ }
  });
  ipcMain.handle('cosmic:bridge-call', (event, method, params) => embeddedApps?.call(event, method, params) ?? { error: { code: 'denied' } });

  await app.whenReady();
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  await createWindow();

  app.on("second-instance", () => {
    if (hidden) return;
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on("activate", () => void createWindow());
  app.on("window-all-closed", () => app.quit());
  // Hidden mode: a PNG of the window and one of each embedded app view, saved as <name>-window.png and <name>-<app>.png.
  const capture = async (directory, name) => {
    if (!hidden || !window || window.isDestroyed()) throw new Error("Captures need the hidden mode and an open window.");
    const target = path.resolve(directory);
    await mkdir(target, { recursive: true });
    const files = [];
    const save = async (label, contents) => {
      const file = path.join(target, `${name}-${label}.png`);
      // A window that was never shown paints only while a capture keeps it awake and hidden.
      await writeFile(file, (await contents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG());
      files.push(file);
    };
    await save("window", window.webContents);
    for (const [label, contents] of embeddedApps?.contents() ?? []) await save(label, contents);
    return files;
  };
  if (launchOptions.captureDir) await capture(launchOptions.captureDir, "load").catch(error => console.error(`The load capture failed: ${error.message}`));
  app.on("before-quit", (event) => {
    if (!wizard || closing) return;
    event.preventDefault();
    void Promise.resolve(embeddedApps?.saveBeforeClose()).then(closeWizard).then(() => app.quit());
  });
  return { capture, embeddedApps: () => embeddedApps, window: () => window };
}
