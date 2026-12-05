import os from "node:os";
import { randomBytes } from "node:crypto";
import { lstat, mkdir, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { createWizardServer } from "./server.mjs";
import { defaultMind } from '../engine/service/paths.mjs';
import { startConfiguredViewer } from '../engine/service/install.mjs';
import { createEmbeddedApps } from './app-bridge.mjs';
import { secureWebPreferences } from './electron-preferences.mjs';
import { WIDGET_CHANNEL, createWidgetFiles, createWidgetHost } from './widget-windows-host.mjs';
import { noticeText, trayTooltip } from './app/notices.mjs';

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

// ---- the icon of the tray (board 11-1a..d): the two nodes of the mark, with the questions waiting on the top right and the agents
// working on the bottom right. Windows draws no count of its own on a tray icon, so the counts are painted into the image.
const TRAY_SIZE = 32;
const TRAY_INK = [0x07, 0x0c, 0x06], TRAY_NODE = [0x7f, 0x8d, 0x6e], TRAY_ACCENT = [0x87, 0xa1, 0x7a], TRAY_WAITING = [0xb1, 0x8f, 0xb3], TRAY_WORKING = [0x05, 0xad, 0x93]; // the dark tokens of styles.css
const TRAY_HEXAGONS = [
  { color: TRAY_NODE, points: [[14, 2], [26, 9], [26, 23], [14, 30], [2, 23], [2, 9]] },
  { color: TRAY_ACCENT, points: [[30, 18], [42, 25], [42, 39], [30, 46], [18, 39], [18, 25]] },
];
const DIGITS = { // 5 wide, 7 high
  0: ['01110', '10001', '10011', '10101', '11001', '10001', '01110'], 1: ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  2: ['01110', '10001', '00001', '00010', '00100', '01000', '11111'], 3: ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  4: ['00010', '00110', '01010', '10010', '11111', '00010', '00010'], 5: ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  6: ['00110', '01000', '10000', '11110', '10001', '10001', '01110'], 7: ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  8: ['01110', '10001', '10001', '01110', '10001', '10001', '01110'], 9: ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
};
const insidePolygon = (x, y, points) => {
  let inside = false;
  for (let index = 0, last = points.length - 1; index < points.length; last = index++) {
    const [ax, ay] = points[index], [bx, by] = points[last];
    if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
  }
  return inside;
};
// The icon as a 32 by 32 bitmap of 4 bytes a pixel (blue, green, red, alpha), the order Electron's createFromBitmap reads.
export function trayIconBitmap({ working = 0, waiting = 0 } = {}) {
  const size = TRAY_SIZE, data = Buffer.alloc(size * size * 4);
  const put = (x, y, color) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const at = (y * size + x) * 4;
    data[at] = color[2]; data[at + 1] = color[1]; data[at + 2] = color[0]; data[at + 3] = 255;
  };
  const scale = 0.57, shift = 2;
  for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) {
    for (const hexagon of TRAY_HEXAGONS) {
      if (insidePolygon((x + 0.5) / scale, (y + 0.5 - shift) / scale, hexagon.points)) put(x, y, hexagon.color);
    }
  }
  const badge = (count, color, top) => {
    const value = Math.max(0, Math.min(99, Math.trunc(Number(count)) || 0));
    if (!value) return;
    const digits = String(value).split(''), width = digits.length * 6 - 1 + 4, left = size - width;
    for (let y = 0; y < 11; y += 1) for (let x = 0; x < width; x += 1) put(left + x, top + y, color);
    digits.forEach((digit, index) => DIGITS[digit].forEach((row, y) => [...row].forEach((bit, x) => { if (bit === '1') put(left + 2 + index * 6 + x, top + 2 + y, TRAY_INK); })));
  };
  badge(waiting, TRAY_WAITING, 0);
  badge(working, TRAY_WORKING, size - 11);
  return { width: size, height: size, data };
}

// The Windows application id of the app. Windows names a notification's source from it and needs it to show one for an app that
// is not installed. It is the appId of electron-builder.yml (line 1); the installer must keep using that same value.
export const APP_USER_MODEL_ID = 'com.txmska.hivem1nd';

const clampCount = value => Math.max(0, Math.min(999, Math.trunc(Number(value)) || 0));
const xmlText = value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character]);

// The notification as Windows draws it: a button on it needs the toast written out. Elsewhere Electron's own actions carry it.
export function noticeToastXml({ title, body, action }) {
  const lines = [`<text>${xmlText(title)}</text>`, ...(body ? [`<text>${xmlText(body)}</text>`] : [])].join('');
  const button = action ? `<actions><action content="${xmlText(action)}" arguments="open" activationType="foreground"/></actions>` : '';
  return `<toast launch="open" activationType="foreground"><visual><binding template="ToastGeneric">${lines}</binding></visual>${button}</toast>`;
}

// A folder the app may open or look into: an absolute path of a directory that exists, never a file. Null when it is anything else.
export async function usableFolder(value) {
  if (typeof value !== 'string' || !value || value.length > 4096 || value.includes('\0') || !path.isAbsolute(value)) return null;
  const state = await stat(value).catch(() => null);
  return state?.isDirectory() ? path.resolve(value) : null;
}

export async function startElectronApp(electron, argv = process.argv.slice(2), dependencies = {}) {
  const { app, BrowserWindow, WebContentsView, dialog, ipcMain, session, shell, Notification, screen, Menu, Tray, nativeImage } = electron;
  const platform = dependencies.platform ?? process.platform;
  if (platform === 'win32') app.setAppUserModelId?.(APP_USER_MODEL_ID);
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

  let wizard;
  let window;
  let closing = false;
  let quitting = false;
  let tray;
  let viewerTarget;
  let viewerHost;
  let embeddedApps;
  // The window whose Map has started to load, over whatever it was loading before.
  let mapWindow;

  const viewerFrame = event => {
    if (!viewerTarget || !window || window.isDestroyed() || event.sender !== window.webContents
        || !event.senderFrame || event.senderFrame !== window.webContents.mainFrame) throw new Error('The verified local Map is required.');
    const target = new URL(event.senderFrame.url);
    if (target.origin !== viewerTarget.origin || target.pathname !== viewerTarget.pathname || target.username || target.password) throw new Error('The verified local Map is required.');
  };

  // Widgets detached to the desktop: one window each, over everything, closed with the main window.
  const widgetHost = createWidgetHost({
    BrowserWindow, Menu, screen, secureWebPreferences, hidden,
    confirmMounts: true,
    enforceWithdrawal: true,
    preload: path.join(launchOptions.kitPath, 'gui', 'widget-window-preload.cjs'),
    origin: () => viewerTarget?.origin,
    mainWindow: () => window,
  });

  // Widget files the person exports go straight into Downloads, and Show in folder reaches only a file saved here.
  const widgetFiles = createWidgetFiles({
    downloads: () => app.getPath('downloads'),
    writeFile: (file, bytes, options) => (dependencies.writeFile ?? writeFile)(file, bytes, options),
    showItemInFolder: file => shell?.showItemInFolder?.(file),
    randomToken: () => randomBytes(16).toString('hex'),
  });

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
      if (!hidden) { window.show?.(); window.focus(); }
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
          mapWindow = window;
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
      hasContent: frame => frame.executeJavaScript('Boolean(document.body?.innerText.trim())'),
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
      // With a tray, closing the window hides it: the page keeps running, keeps feeding the tray and the notices, and Open in the
      // tray or a notice shows the same page again. Only Quit (before-quit sets `quitting`) really closes it.
      if (tray && !quitting) {
        event.preventDefault();
        createdWindow.hide?.();
        return;
      }
      widgetHost.closeAll();
      if (!embeddedApps || closeReady) return;
      event.preventDefault();
      void embeddedApps.saveBeforeClose().finally(() => {
        closeReady = true;
        if (!createdWindow.isDestroyed()) createdWindow.close();
      });
    });
    createdWindow.on("closed", () => {
      widgetHost.closeAll();
      embeddedApps?.dispose();
      embeddedApps = undefined;
      if (window === createdWindow) window = undefined;
    });
    try {
      await createdWindow.loadURL(wizard.url);
    } catch (error) {
      // A set-up computer opens the Map before its first screen has finished loading, and Electron then ends that first load.
      if (error?.errno !== -3 || mapWindow !== createdWindow) throw error;
    }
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
  // Something waits while the app is not in front (B21c, board 11-2a..d): one notification of the computer, from ONEM1ND, with an
  // Open button, the grouped one replacing the one before, and the count on the taskbar. A hidden test run never shows one.
  // Open, a click on the notification and the tray all bring the window back; Open and a click also name what the notice was about.
  const showWindow = () => {
    if (window && !window.isDestroyed()) {
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
      return true;
    }
    void createWindow().catch(() => {});
    return false;
  };
  let shownNotice = null;
  ipcMain.handle('hivem1nd:notify', (event, notice) => {
    viewerFrame(event);
    if (hidden || typeof Notification !== 'function' || Notification.isSupported?.() === false) return false;
    const title = String(notice?.title ?? '').slice(0, 200);
    const body = [notice?.body, ...(Array.isArray(notice?.lines) ? notice.lines : [])].filter(item => typeof item === 'string' && item).join(String.fromCharCode(10)).slice(0, 600);
    const action = typeof notice?.action === 'string' ? notice.action.slice(0, 60) : '';
    const target = typeof notice?.target === 'string' ? notice.target.slice(0, 200) : '';
    try { shownNotice?.close?.(); } catch { /* the one before is gone already */ }
    const options = { title, body };
    if (action && platform === 'win32') options.toastXml = noticeToastXml({ title, body, action });
    else if (action) options.actions = [{ type: 'button', text: action }];
    const created = new Notification(options);
    shownNotice = created;
    let opened = false;
    const open = () => {
      if (opened || shownNotice !== created) return;
      opened = true;
      if (showWindow() && target) { try { window.webContents.send('hivem1nd:notice-open', target); } catch { /* the window is going away */ } }
    };
    created.on?.('click', open);
    created.on?.('action', open);
    created.show();
    return true;
  });
  ipcMain.handle('hivem1nd:set-badge', (event, count) => {
    viewerFrame(event);
    const value = Math.max(0, Math.min(999, Math.trunc(Number(count)) || 0));
    if (hidden) return value;
    app.setBadgeCount?.(value);
    if (value && window && !window.isDestroyed() && !window.isFocused()) window.flashFrame(true);
    return value;
  });
  // The tray (board 11-1a..d): the icon with the two counts, and its menu Open, Working N, Questions waiting N, Quit. Without a tray
  // (a hidden run, or a host with none) a closed window ends the app as before.
  let trayState = { working: 0, waiting: 0, language: launchOptions.language };
  const trayLanguage = () => trayState.language ?? (String(app.getLocale?.() ?? '').toLowerCase().startsWith('es') ? 'es' : 'en');
  const drawTray = () => {
    if (!tray) return;
    const language = trayLanguage(), { working, waiting } = trayState;
    const bitmap = trayIconBitmap(trayState);
    tray.setImage(nativeImage.createFromBitmap(bitmap.data, { width: bitmap.width, height: bitmap.height, scaleFactor: 2 }));
    tray.setToolTip?.(`ONEM1ND\n${trayTooltip(language, { working, waiting })}`);
    tray.setContextMenu?.(Menu.buildFromTemplate([
      { label: noticeText(language, 'open'), click: () => { showWindow(); } },
      { type: 'separator' },
      { label: `${noticeText(language, 'trayWorking')} ${working}`, click: () => { showWindow(); } },
      { label: `${noticeText(language, 'trayWaiting')} ${waiting}`, click: () => { showWindow(); } },
      { type: 'separator' },
      { label: noticeText(language, 'trayQuit'), click: () => { app.quit(); } },
    ]));
  };
  ipcMain.handle('hivem1nd:set-tray', (event, counts) => {
    viewerFrame(event);
    trayState = { ...trayState, working: clampCount(counts?.working), waiting: clampCount(counts?.waiting),
      ...(counts?.language === 'en' || counts?.language === 'es' ? { language: counts.language } : {}) };
    drawTray();
    return { working: trayState.working, waiting: trayState.waiting };
  });
  // The folder chip's "Open in explorer" (board 4-02e): only an absolute path of a directory that exists, never a file.
  ipcMain.handle('hivem1nd:open-folder', async (event, folder) => {
    viewerFrame(event);
    const target = await usableFolder(folder);
    if (!target || typeof shell?.openPath !== 'function') return false;
    return (await shell.openPath(target)) === '';
  });
  // The New project dialog's "The folder is empty." (6-02c): the same checks; null when the path is not a folder it may look into.
  ipcMain.handle('hivem1nd:folder-is-empty', async (event, folder) => {
    viewerFrame(event);
    const target = await usableFolder(folder);
    if (!target) return null;
    const entries = await readdir(target).catch(() => null);
    return entries ? entries.length === 0 : null;
  });
  // Widgets detached to the desktop. The app window asks, and each widget window speaks only for itself.
  ipcMain.handle('hivem1nd:widget-detach', (event, spec) => { viewerFrame(event); return widgetHost.detach(spec); });
  ipcMain.handle('hivem1nd:widget-attach', (event, id, token) => { viewerFrame(event); return widgetHost.release(id, token); });
  ipcMain.handle('hivem1nd:widget-close', (event, id, token) => { viewerFrame(event); return widgetHost.release(id, token); });
  ipcMain.handle('hivem1nd:widget-save', (event, request) => { viewerFrame(event); return widgetFiles.save(request); });
  ipcMain.handle('hivem1nd:widget-reveal', (event, id) => { viewerFrame(event); return widgetFiles.reveal(id); });
  ipcMain.handle('hivem1nd:widget-reload', (event, request) => { viewerFrame(event); return widgetHost.reload(request); });
  ipcMain.on?.('hivem1nd:widget-held', (event, notice) => {
    try { viewerFrame(event); widgetHost.held(notice); } catch { /* Only the verified local viewer may tell the file an entry holds. */ }
  });
  ipcMain.handle(`${WIDGET_CHANNEL}menu`, (event, request) => widgetHost.menu(event, request));
  ipcMain.handle(`${WIDGET_CHANNEL}spec`, event => widgetHost.specFor(event));
  for (const name of ['attach', 'close', 'minimize', 'restore', 'send', 'bar', 'move', 'resize', 'hit', 'control-state', 'mounted']) {
    ipcMain.on?.(`${WIDGET_CHANNEL}${name}`, (event, ...values) => widgetHost.message(event, name, values));
  }
  ipcMain.handle('cosmic:bridge-call', (event, method, params) => embeddedApps?.call(event, method, params) ?? { error: { code: 'denied' } });

  await app.whenReady();
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  await createWindow();
  // The app stays in the tray when its window closes (board 11-1a: "ONEM1ND with its window closed"). Quit in the tray menu ends it.
  if (!hidden && typeof Tray === 'function' && nativeImage?.createFromBitmap && Menu?.buildFromTemplate) {
    try {
      const first = trayIconBitmap(trayState);
      tray = new Tray(nativeImage.createFromBitmap(first.data, { width: first.width, height: first.height, scaleFactor: 2 }));
      tray.on?.('click', () => { showWindow(); });
      drawTray();
    } catch { tray = undefined; /* no tray here: a closed window ends the app, as before */ }
  }

  app.on("second-instance", () => {
    if (hidden) return;
    if (window?.isMinimized()) window.restore();
    window?.show?.(); // a window hidden to the tray comes back
    window?.focus();
  });
  app.on("activate", () => void createWindow());
  app.on("window-all-closed", () => { if (!tray || quitting) app.quit(); });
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
    quitting = true;
    if (!wizard || closing) return;
    event.preventDefault();
    widgetHost.closeAll();
    void Promise.resolve(embeddedApps?.saveBeforeClose()).then(closeWizard).then(() => app.quit());
  });
  return { capture, embeddedApps: () => embeddedApps, window: () => window };
}
