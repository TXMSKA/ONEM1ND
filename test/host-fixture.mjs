import { EventEmitter } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { startElectronApp } from '../gui/electron.mjs';

// A fake Electron object for the host tests (the host takes it as a value, gui/electron.mjs:95). Nothing here touches a real
// profile: the user data path is a folder named under the temp folder, and nothing is written to it.
export const viewerUrl = 'http://127.0.0.1:41234/gui/viewer/';

export async function hostFixture(t, { argv = [], platform = 'win32', locale = 'en-US', withTray = true, language, openError = '' } = {}) {
  const handlers = new Map(), calls = { quit: 0, notifications: [], trays: [], menus: [], openPath: [], images: [], windows: [], userModelIds: [], destroyed: 0 };
  let window;
  class Window extends EventEmitter {
    constructor() {
      super(); window = this; calls.windows.push(this);
      this.sent = []; this.hides = 0; this.gone = false; this.shown = 0; this.focused = 0; this.restored = 0;
      this.webContents = Object.assign(new EventEmitter(), { mainFrame: { url: '' }, send: (...values) => this.sent.push(values), setWindowOpenHandler() {}, isDestroyed: () => false });
    }
    isDestroyed() { return this.gone; }
    hide() { this.hides += 1; }
    isVisible() { return this.shown > 0; }
    isMinimized() { return false; }
    isFocused() { return false; }
    restore() { this.restored += 1; }
    flashFrame() {}
    show() { this.shown += 1; }
    focus() { this.focused += 1; }
    async loadURL(url) { this.webContents.mainFrame.url = url; }
  }
  class Notification extends EventEmitter {
    static isSupported() { return true; }
    constructor(options) { super(); this.options = options; this.closed = 0; this.shownCount = 0; calls.notifications.push(this); }
    show() { this.shownCount += 1; }
    close() { this.closed += 1; }
  }
  class Tray extends EventEmitter {
    constructor(image) { super(); this.images = [image]; this.tips = []; this.menus = []; calls.trays.push(this); }
    setImage(image) { this.images.push(image); }
    setToolTip(tip) { this.tips.push(tip); }
    setContextMenu(menu) { this.menus.push(menu); }
  }
  const nativeImage = { createFromBitmap: (data, options) => { const image = { data, ...options }; calls.images.push(image); return image; } };
  const Menu = { buildFromTemplate: template => { calls.menus.push(template); return { template }; } };
  const user = path.join(os.tmpdir(), 'onem1nd-host-test-user-data');
  const app = Object.assign(new EventEmitter(), {
    getPath: () => user, getAppPath: () => path.resolve('.'), getLocale: () => locale, setPath() {}, setAppUserModelId: id => calls.userModelIds.push(id), getVersion: () => '1.0.0',
    requestSingleInstanceLock: () => true, async whenReady() {}, quit() { calls.quit += 1; },
  });
  const permissions = () => ({ setPermissionCheckHandler() {}, setPermissionRequestHandler() {} });
  const electron = { app, BrowserWindow: Window, ipcMain: { handle: (name, handler) => handlers.set(name, handler), on() {} },
    session: { defaultSession: permissions() }, shell: { openPath: async folder => { calls.openPath.push(folder); return openError; } }, dialog: {}, Notification, Menu,
    ...(withTray ? { Tray, nativeImage } : {}) };
  const args = ['--user-data-dir', user, ...(language ? ['--language', language] : []), ...argv];
  await startElectronApp(electron, args, {
    platform,
    async startConfiguredViewer() { return { viewerUrl }; },
    async createWizardServer({ sessionOptions }) { await sessionOptions.serviceStart({}); return { origin: 'http://127.0.0.1:41235', url: 'http://127.0.0.1:41235/', async close() {} }; },
  });
  t.after(() => window?.emit('closed'));
  await window.loadURL(viewerUrl);
  // The one caller the host trusts: the main frame of its own window, on the verified Map address.
  const viewer = () => ({ sender: window.webContents, senderFrame: window.webContents.mainFrame });
  const stranger = () => ({ sender: Object.assign(new EventEmitter(), { mainFrame: { url: viewerUrl } }), senderFrame: { url: viewerUrl } });
  const invoke = (name, event, ...values) => handlers.get(name)(event, ...values);
  return { app, calls, handlers, window: () => window, viewer, stranger, invoke };
}
