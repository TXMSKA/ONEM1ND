// Widgets in the chat: a widget is an HTML file an agent attached to a message. It runs in a sandboxed frame whose address the
// service gives once, and talks to the app only through messages. This module holds the frame, the message channel and the
// inline box a message shows; the floating windows and the detached ones build on the same frame and channel.
import { request } from "./api.mjs";
import { WIDGET_ICON_NAMES, element, hasIcon, icon, pathIcon } from "./components.mjs";
import { accessOf, createAccessStrip, declaredSites, onAccessChange, openWidgetActions } from "./widget-access.mjs";
import { createLine } from "./widget-queue.mjs";

export const READY_TIMEOUT_MS = 8000;
export const INLINE_MIN = 60;
export const INLINE_MAX = 800;
export const INLINE_DEFAULT = 160;
export const SEND_MAX = 2000;
export const BAR_MAX = 60;
export const CONTROL_TEXT_MAX = 24;
export const SEND_PER_SECOND = 1;
export const SEND_PER_MINUTE = 20;
export const MENU_ITEMS_MAX = 8;
export const MENU_TEXT_MAX = 40;
export const MENU_PER_SECOND = 1;

// The messages a widget may send, and the ones the app sends it. Anything else is dropped.
export const FROM_WIDGET = Object.freeze(["ready", "size", "send", "bar", "controls", "minimize", "restore", "detach", "attach", "close", "drag", "control-state", "menu", "escape"]);
export const TO_WIDGET = Object.freeze(["init", "look", "state", "control", "menu-select"]);

// The look the app gives a widget: each token the widget reads as --ow-<name> comes from the app's own variable.
export const LOOK_TOKENS = Object.freeze({
  bg: "--bg", panel: "--panel", card: "--card", card2: "--card2", line: "--line", line2: "--line2", text: "--text", body: "--body",
  mute: "--mute", accent: "--accent", "accent-soft": "--accent-soft", font: "--font",
});

const FRAME_ADDRESS = /^\/widget-frame\/[0-9a-f]{64}$/;
const PACKAGE_FRAME_ADDRESS = /^\/widget-frame\/[0-9a-f]{64}\/index\.html$/;
const CONTROL_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const PACKAGE_HASH = /^[0-9a-f]{64}$/;
const REPLY = "M10 8 5 12l5 4M5 12h10a4 4 0 0 1 4 4v2";

export function clampInline(height) {
  const value = Math.ceil(Number(height));
  if (!Number.isFinite(value)) return INLINE_DEFAULT;
  return Math.min(INLINE_MAX, Math.max(INLINE_MIN, value));
}

// The items a widget declared for its right-click menu, checked again: at most eight, each with an id of the control pattern and a
// text of 1 to 40 characters once trimmed. An icon is kept only when it is one of the host's; an item outside the limits is dropped.
export function checkedMenuItems(list) {
  if (!Array.isArray(list)) return [];
  const items = [];
  for (const item of list) {
    if (items.length >= MENU_ITEMS_MAX) break;
    if (!item || typeof item !== "object" || typeof item.id !== "string" || !CONTROL_ID.test(item.id) || typeof item.text !== "string") continue;
    const label = item.text.trim();
    if (!label || label.length > MENU_TEXT_MAX) continue;
    items.push({ id: item.id, text: label, ...(typeof item.icon === "string" && WIDGET_ICON_NAMES.includes(item.icon) && hasIcon(item.icon) ? { icon: item.icon } : {}) });
  }
  return items;
}

// The frame of a widget: the service mints its address for a widget a message of the chat shows. A single-file widget's address
// is good once; a package's answers its files for hours. An address that is not a frame address of this origin is refused.
// The whole answer comes back: { url, package, hash, permissions: { network, networkReason }, granted, decided }, with the url resolved against
// this origin. `hash` is the SHA-256 of the package file (null for a single file). `networkReason` is the author's sentence, or one sentence per language; null when there is none. `decided` is whether
// the person has answered the request for the internet.
export async function mintFrame(api, chatId, assetId) {
  const result = await request(api, "POST", "/chats/:chatId/widgets/:assetId/frame", { params: { chatId, assetId }, body: {} });
  const answer = result?.data;
  const address = answer?.url;
  const packaged = answer?.package === true;
  if (typeof address !== "string" || !(packaged ? PACKAGE_FRAME_ADDRESS : FRAME_ADDRESS).test(address)) {
    throw Object.assign(new Error("The frame address is not valid."), { code: "invalid_frame" });
  }
  const origin = api.location.origin;
  const resolved = new URL(address, `${origin}/`);
  if (resolved.origin !== origin) throw Object.assign(new Error("The frame address is not local."), { code: "invalid_frame" });
  const sites = (list) => (Array.isArray(list) ? list.filter((site) => typeof site === "string") : []);
  const reason = answer?.permissions?.networkReason;
  const hash = packaged && typeof answer?.hash === "string" && PACKAGE_HASH.test(answer.hash) ? answer.hash : null;
  const networkReason = typeof reason === "string" ? reason
    : reason && typeof reason === "object" && !Array.isArray(reason) ? Object.fromEntries(Object.entries(reason).filter(([, sentence]) => typeof sentence === "string")) : null;
  return {
    url: resolved.href, package: packaged, hash, permissions: { network: sites(answer?.permissions?.network), networkReason }, granted: sites(answer?.granted), decided: answer?.decided === true,
  };
}

// The frame, exactly as the plan has it: scripts only, no referrer, no permissions, and never allow-same-origin.
export function createWidgetFrame(document, { url, title }) {
  const frame = element(document, "iframe", {
    class: "w-frame", src: url, sandbox: "allow-scripts", referrerpolicy: "no-referrer", allow: "", title: String(title ?? ""),
  });
  // The kit's document says color-scheme: dark; a frame of another scheme than its document is painted opaque, so it says the same.
  Object.assign(frame.style, { border: "0", background: "transparent", display: "block", width: "100%", colorScheme: "dark" });
  return frame;
}

// The tokens a widget needs, read from the computed style of the app's root.
export function readLook(window) {
  const look = {};
  let style;
  try { style = window.getComputedStyle(window.document.documentElement); } catch { return look; }
  for (const [name, variable] of Object.entries(LOOK_TOKENS)) {
    const value = String(style.getPropertyValue(variable) ?? "").trim();
    if (value) look[name] = value;
  }
  return look;
}

// The channel between the app and one widget frame. Only a message from this frame's own window, shaped as the plan says and
// of a known type, is taken; the rest is dropped without an answer. `handlers` receive what a widget asks for.
export function connectWidget(window, iframe, handlers = {}) {
  const sends = [];
  let lastMenu = null;
  let disposed = false;
  let sentInit = false;
  let settled = false;
  let timer = null;
  let menuTimer = null;
  let observer = null;
  let lastLook = "";
  const now = () => (typeof handlers.now === "function" ? handlers.now() : Date.now());
  const config = () => ({ display: "inline", state: "expanded", detached: false, language: "en", ...(typeof handlers.config === "function" ? handlers.config() : handlers.config ?? {}) });

  const post = (message) => {
    if (disposed) return false;
    const target = iframe.contentWindow;
    if (!target || typeof target.postMessage !== "function") return false;
    try {
      // The widget runs in an opaque origin, so the only target it can be addressed at is "*". The message carries no secret.
      target.postMessage({ onem1nd: 1, ...message }, "*");
      return true;
    } catch { return false; }
  };

  const sendInit = () => {
    if (disposed) return;
    sentInit = true;
    const settings = config();
    const look = readLook(window);
    lastLook = JSON.stringify(look);
    post({
      type: "init", look, display: settings.display, state: settings.state, detached: settings.detached === true, language: settings.language,
      ...(settings.chrome ? { chrome: settings.chrome } : {}),
    });
  };

  const refreshLook = () => {
    if (disposed || !sentInit) return;
    const look = readLook(window);
    const key = JSON.stringify(look);
    if (key === lastLook) return;
    lastLook = key;
    post({ type: "look", look });
  };

  const settle = () => {
    settled = true;
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
  };
  const fail = (reason) => {
    if (disposed || settled) return;
    settle();
    handlers.failed?.(reason);
  };

  // The person's own action inside the frame: the page has focus and the frame is its active element, and no more than one
  // answer a second and twenty a minute. The host sees no click inside a frame, so focus is what proves a person is there.
  const active = () => {
    const document = iframe.ownerDocument;
    return Boolean(document) && typeof document.hasFocus === "function" && document.hasFocus() === true && document.activeElement === iframe;
  };
  const allowSend = (text) => {
    if (typeof text !== "string") return null;
    const clean = text.trim();
    if (!clean || clean.length > SEND_MAX) return null;
    if (!active()) return null;
    const at = now();
    while (sends.length && at - sends[0] >= 60_000) sends.shift();
    if (sends.length >= SEND_PER_MINUTE) return null;
    if (sends.some((time) => at - time < 1000)) return null;
    sends.push(at);
    return clean;
  };

  // A right-click inside the frame: taken under the same condition as a send (the person is in the widget), at most once a second
  // (the message counts, not a retry), at a point kept inside the frame's box, with the items the widget declared checked again.
  const MENU_RETRY_MS = 50;
  const wellFormed = (data) => typeof data.x === "number" && typeof data.y === "number" && Number.isFinite(data.x) && Number.isFinite(data.y);
  const menuPoint = (data) => {
    const box = iframe.getBoundingClientRect?.();
    const inside = (value, size) => Math.min(Math.max(0, value), Number.isFinite(size) && size > 0 ? size : Infinity);
    return { x: inside(data.x, box?.width), y: inside(data.y, box?.height), items: checkedMenuItems(data.items) };
  };
  const allowMenu = (data) => {
    if (!wellFormed(data)) return;
    const at = now();
    if (lastMenu !== null && at - lastMenu < 1000 / MENU_PER_SECOND) return;
    lastMenu = at;
    if (active()) { handlers.menu?.(menuPoint(data)); return; }
    // The frame may be taking the focus as the message arrives: look once more a moment later, and open the menu then if it has it.
    if (menuTimer !== null) window.clearTimeout(menuTimer);
    menuTimer = window.setTimeout(() => {
      menuTimer = null;
      if (!disposed && active()) handlers.menu?.(menuPoint(data));
    }, MENU_RETRY_MS);
  };

  const onMessage = (event) => {
    if (disposed) return;
    const source = iframe.contentWindow;
    if (!source || event.source !== source) return;
    const data = event.data;
    if (!data || typeof data !== "object" || data.onem1nd !== 1 || typeof data.type !== "string" || !FROM_WIDGET.includes(data.type)) return;
    switch (data.type) {
      case "ready":
        settle();
        if (!sentInit) sendInit();
        handlers.ready?.();
        break;
      case "size": {
        if (typeof data.height !== "number") break;
        const height = Math.ceil(data.height);
        if (!Number.isFinite(height) || height < 0) break;
        handlers.size?.(config().display === "inline" ? clampInline(height) : height);
        break;
      }
      case "send": {
        const clean = allowSend(data.text);
        if (clean !== null) handlers.send?.(clean);
        break;
      }
      case "bar":
        if (typeof data.text === "string") handlers.bar?.(data.text.slice(0, BAR_MAX));
        break;
      case "controls":
        handlers.controls?.({ minimize: data.minimize === true, close: data.close === true, detach: data.detach === true });
        break;
      case "drag":
        if (["start", "move", "end"].includes(data.phase) && Number.isFinite(data.screenX) && Number.isFinite(data.screenY)) {
          handlers.drag?.({ phase: data.phase, screenX: data.screenX, screenY: data.screenY });
        }
        break;
      case "control-state":
        if (typeof data.id === "string" && CONTROL_ID.test(data.id)) {
          handlers.controlState?.({ id: data.id, selected: data.selected === true, text: typeof data.text === "string" ? data.text.slice(0, CONTROL_TEXT_MAX) : "" });
        }
        break;
      case "menu":
        allowMenu(data);
        break;
      // Escape pressed inside the frame never reaches the page, so the kit relays it; it counts only under the condition the menu has.
      case "escape":
        if (active()) handlers.escape?.();
        break;
      default:
        handlers[data.type]?.();
    }
  };

  const onLoad = () => sendInit();
  const onError = () => fail("error");
  window.addEventListener("message", onMessage);
  iframe.addEventListener("load", onLoad);
  iframe.addEventListener("error", onError);
  if (handlers.timeout !== null) timer = window.setTimeout(() => { timer = null; fail("timeout"); }, handlers.timeout ?? READY_TIMEOUT_MS);
  const Observer = window.MutationObserver;
  if (typeof Observer === "function" && window.document?.documentElement) {
    observer = new Observer(refreshLook);
    observer.observe(window.document.documentElement, { attributes: true, attributeFilter: ["data-look", "style", "class", "lang"] });
  }

  return {
    post,
    // The widget's own item the person chose in the menu the app drew.
    selectMenu: (id) => (typeof id === "string" && CONTROL_ID.test(id) ? post({ type: "menu-select", id }) : false),
    dispose() {
      if (disposed) return;
      disposed = true;
      settle();
      if (menuTimer !== null) window.clearTimeout(menuTimer);
      menuTimer = null;
      window.removeEventListener("message", onMessage);
      iframe.removeEventListener?.("load", onLoad);
      iframe.removeEventListener?.("error", onError);
      observer?.disconnect?.();
    },
  };
}

// ---- the box a message shows for an inline widget

const connected = (node) => Boolean(node) && node.isConnected !== false;

function placeholder(document, t) {
  const bars = [92, 74, 58].map((share) => { const bar = element(document, "i"); bar.style.width = `${share}%`; return bar; });
  return element(document, "div", { class: "w-load", role: "status", "data-widget-state": "loading" },
    element(document, "span", { class: "w-load-t" }, element(document, "span", { class: "w-spin", "aria-hidden": "true" }), t("widgetLoading")), ...bars);
}

function failedLine(document, t) {
  return element(document, "p", { class: "w-fail", role: "status", "data-widget-state": "failed" }, icon(document, "alert"), t("widgetFailed"));
}

function clear(node) {
  node.textContent = "";
}

const HIDDEN = { position: "absolute", left: "10px", right: "10px", top: "10px", visibility: "hidden", pointerEvents: "none" };
const SHOWN = { position: "", left: "", right: "", top: "", visibility: "", pointerEvents: "", display: "block" };

function showSlot(entry) {
  Object.assign(entry.slot.style, entry.state === "ready" ? SHOWN : HIDDEN);
}

function addSlot(entry) {
  const slot = element(entry.document, "div", { class: "w-slot", "data-widget-slot": entry.key });
  entry.slot = slot;
  showSlot(entry);
  entry.box.append(slot);
  // The frame goes into its slot once the box is in the page; during a redraw the box is not, and restoreWidgets does it.
  if (connected(entry.box) && !entry.parked) place(entry);
  syncStrip(entry);
}

// ---- the strip under the frame: the request for the internet, or the line that says it runs without

const sameSet = (left, right) => left.length === right.length && left.every((site) => right.includes(site));
const readOnlyOf = (host) => (typeof host.readOnly === "function" ? host.readOnly() === true : host.readOnly === true);
const lastChild = (node) => node.lastChild ?? node.children?.at?.(-1) ?? null;

// What the widget's strip shows is drawn when the answer changes, not on every draw of the box; the strip's node moves into each new
// box, below the slot, and only while the widget is shown.
function syncStrip(entry) {
  const { box, item } = entry;
  const wanted = Boolean(box) && entry.state === "ready" && Boolean(item.hash) && Boolean(entry.access) && accessOf(entry.access) !== "none";
  if (!wanted) {
    entry.strip?.node.remove?.();
    return;
  }
  if (!entry.strip) {
    entry.strip = createAccessStrip(entry.document, {
      api: () => entry.host.api, name: () => entry.item.label || entry.item.id, hash: () => entry.item.hash,
      language: () => entry.host.language, readOnly: () => readOnlyOf(entry.host),
    });
    entry.strip.update(entry.access, { settled: true });
  } else entry.strip.sync();
  // With nothing to say (the person allowed the sites) the strip is not in the box at all.
  if (!entry.strip.shown()) {
    entry.strip.node.remove?.();
    return;
  }
  if (entry.strip.node.parentNode !== box || lastChild(box) !== entry.strip.node) box.append(entry.strip.node);
}

function holdsFile(entry, assetId) {
  return !entry.disposed && entry.host.entries.get(entry.key) === entry && entry.item.assetId === assetId;
}

// A missing record yields to a mint applied since the read was sent. A stored decision wins that tie.
function applyAccess(entry, change, mark) {
  if (!entry.applied || !entry.item.hash) {
    entry.owed = { change, mark };
    return false;
  }
  if (!entry.access || (!change.decided && entry.applied > mark)) return false;
  const declared = declaredSites(entry.access);
  const granted = change.network.filter((site) => declared.includes(site));
  const moved = !sameSet(granted, entry.minted);
  if (entry.minted.some((site) => !granted.includes(site))) dropFrame(entry);
  if (!change.decided && moved) return true;
  const decided = change.decided;
  const settled = moved || decided !== entry.access.decided || !sameSet(granted, entry.access.granted);
  entry.access = { ...entry.access, decided, granted };
  entry.strip?.update(entry.access, { settled });
  syncStrip(entry);
  return moved;
}

function accessChanged(entry, assetId, change, mark) {
  entry.line.push("access", (op) => {
    if (!op.live || !holdsFile(entry, assetId) || change.hash !== entry.item.hash) return;
    if (applyAccess(entry, change, mark)) return start(entry, op, true);
  });
}

// What the menu and its dialogs need to know about this widget.
function subjectOf(entry) {
  return entry.subject ??= {
    get document() { return entry.document; },
    get api() { return entry.host.api; },
    get chatId() { return entry.host.chatId; },
    get assetId() { return entry.item.assetId; },
    get label() { return entry.item.label || entry.item.id; },
    get name() { return entry.item.label || entry.item.id; },
    get hash() { return entry.item.hash; },
    language: () => entry.host.language,
    readOnly: () => readOnlyOf(entry.host),
    desktop: () => entry.host.desktop?.() ?? null,
    line: entry.line,
    holdsFile: (assetId) => holdsFile(entry, assetId),
    mint: (op) => op.wait((entry.host.mint ?? mintFrame)(entry.host.api, entry.host.chatId, entry.item.assetId)),
    access: (assetId) => assetId === undefined || assetId === entry.accessAssetId ? entry.access : null,
    select: (id) => entry.connection?.selectMenu(id),
  };
}

function closeMenu(entry) {
  try { entry.menu?.close?.(false); } catch { /* The menu is already gone. */ }
  entry.menu = null;
}

// The menu opens where the person clicked: the frame's place on the page plus the point inside the frame.
function openMenu(entry, point) {
  const box = entry.iframe?.getBoundingClientRect?.();
  if (!box) return;
  closeMenu(entry);
  entry.menu = openWidgetActions(subjectOf(entry), { x: box.left + point.x, y: box.top + point.y, items: point.items });
}

// Draws the entry's state into its current box. A new box is built whole; a box already built is updated where it stands, so
// the frame inside it is never taken out and put back.
function paint(entry) {
  const { box } = entry;
  if (!box) return;
  box.setAttribute("data-widget-state", entry.state);
  if (entry.state === "failed") {
    clear(box);
    entry.holder = null;
    entry.slot = null;
    entry.painted = box;
    entry.strip?.node.remove?.();
    box.append(failedLine(entry.document, entry.host.t));
    return;
  }
  if (entry.painted !== box) {
    clear(box);
    entry.holder = null;
    entry.slot = null;
    entry.painted = box;
    if (entry.state === "loading") {
      entry.holder = placeholder(entry.document, entry.host.t);
      box.append(entry.holder);
    }
    if (entry.iframe) addSlot(entry);
  } else {
    if (entry.state === "ready" && entry.holder) {
      entry.holder.remove();
      entry.holder = null;
    }
    if (entry.iframe && !entry.slot) addSlot(entry);
    else if (entry.slot) showSlot(entry);
  }
  syncFrame(entry);
  syncStrip(entry);
}

function syncFrame(entry) {
  if (!entry.iframe) return;
  entry.iframe.style.height = `${entry.height}px`;
}

// Moves the frame into its slot. A frame moved with moveBefore keeps its document, so the widget keeps its state; where that
// does not exist the frame is put in with append, which loads it again, and a loaded-again frame needs a new address.
function place(entry) {
  const { iframe, slot } = entry;
  if (!iframe || !slot || iframe.parentNode === slot) return;
  if (!entry.mounted) {
    slot.append(iframe);
    entry.mounted = true;
    return;
  }
  if (typeof slot.moveBefore === "function" && connected(iframe) && iframe.parentNode) {
    try {
      slot.moveBefore(iframe, null);
      return;
    } catch { /* Falls through to a fresh frame. */ }
  }
  reload(entry);
}

function stopLoadTimer(entry) {
  if (entry.loadTimer === null || entry.loadTimer === undefined) return;
  try { entry.host.window.clearTimeout(entry.loadTimer); } catch { /* The page is gone. */ }
  entry.loadTimer = null;
}

function failEntry(entry) {
  if (entry.disposed) return;
  stopLoadTimer(entry);
  entry.state = "failed";
  closeMenu(entry);
  entry.connection?.dispose();
  entry.connection = null;
  entry.iframe?.remove?.();
  entry.iframe = null;
  paint(entry);
}

function dropFrame(entry) {
  closeMenu(entry);
  entry.connection?.dispose();
  entry.connection = null;
  entry.iframe?.remove?.();
  entry.iframe = null;
  entry.mounted = false;
  entry.parked = false;
}

// Mints a new address, builds the frame and connects it. Used the first time and again when a frame had to be loaded again.
async function start(entry, op, keepFrame = false) {
  const { host, item } = entry;
  const { assetId } = item;
  if (!op.live || !holdsFile(entry, assetId)) return;
  const previous = keepFrame ? entry.iframe : null;
  if (previous) entry.connection?.dispose();
  else {
    dropFrame(entry);
    entry.painted = null;
  }
  entry.state = "loading";
  entry.height = clampInline(item.height);
  paint(entry);

  let iframe = previous;
  const currentFrame = () => holdsFile(entry, assetId) && entry.iframe === iframe;
  // One deadline covers both the address and the mounted frame's ready message.
  stopLoadTimer(entry);
  const deadline = new Promise((resolve) => {
    entry.loadTimer = host.window.setTimeout(() => {
      if (entry.state === "loading" && currentFrame() && (iframe || op.live)) failEntry(entry);
      resolve();
    }, host.timeout ?? READY_TIMEOUT_MS);
  });
  try {
    const address = (host.mint ?? mintFrame)(host.api, host.chatId, assetId);
    const minted = await op.wait(Promise.race([address, deadline]));
    if (!op.live || !holdsFile(entry, assetId) || entry.state !== "loading") return;
    if (previous) {
      dropFrame(entry);
      entry.painted = null;
    }
    const url = typeof minted === "string" ? minted : minted.url;
    entry.access = typeof minted === "string" ? null : minted;
    entry.accessAssetId = assetId;
    entry.minted = entry.access ? [...entry.access.granted] : null;
    entry.applied += 1;
    // A Permissions dialog whose own mint failed with no answer for this file is asked again now that the entry has one.
    const owedDialog = entry.subject?.owedDialog;
    if (owedDialog) { entry.subject.owedDialog = null; entry.line.push("dialog", owedDialog); }
    entry.strip?.update(entry.access, { settled: true });
    if (entry.owed) {
      const { change, mark } = entry.owed;
      entry.owed = null;
      if (applyAccess(entry, change, mark)) return start(entry, op);
    }
    iframe = createWidgetFrame(entry.document, { url, title: item.label || item.id });
    entry.iframe = iframe;
    entry.connection = connectWidget(host.window, iframe, {
      config: () => ({ display: "inline", state: "expanded", detached: false, language: entry.host.language }),
      now: host.now,
      timeout: null,
      ready: () => {
        if (!currentFrame()) return;
        stopLoadTimer(entry);
        entry.state = "ready";
        paint(entry);
      },
      failed: () => { if (currentFrame()) failEntry(entry); },
      size: (height) => {
        if (!currentFrame()) return;
        entry.height = height;
        syncFrame(entry);
      },
      send: (text) => { if (currentFrame()) entry.host.onSend?.(text, entry.item); },
      menu: (point) => { if (currentFrame()) openMenu(entry, point); },
    });
    paint(entry);
  } catch {
    if (op.live && holdsFile(entry, assetId)) failEntry(entry);
  }
}

function reload(entry) {
  entry.line.push("start", (op) => start(entry, op));
}

// One inline widget of a message: the box, with the placeholder until the widget says it is ready and the one failed line when
// it cannot be shown. The frame is kept per message and widget in `host.entries`, so a redraw of the chat gives the same one.
export function inlineWidget(document, host, message, item) {
  const key = `${message.id}:${item.id}`;
  let entry = host.entries.get(key);
  if (!entry) {
    entry = {
      key, document, host, item, state: "loading", iframe: null, connection: null, box: null, slot: null, holder: null, painted: null, height: clampInline(item.height),
      line: createLine(), applied: 0, owed: null, loadTimer: null, mounted: false, parked: false, disposed: false, pass: host.pass, access: null, minted: null, strip: null, menu: null, subject: null, unsubscribe: null,
    };
    host.entries.set(key, entry);
    if (item.hash) {
      const { assetId } = item;
      entry.unsubscribe = onAccessChange(item.hash, (change, mark) => accessChanged(entry, assetId, change, mark), () => entry.applied);
    }
    reload(entry);
  }
  entry.host = host;
  entry.item = item;
  entry.document = document;
  entry.pass = host.pass;
  entry.box = element(document, "div", { class: "w-inline", "data-widget": item.id, "data-widget-message": message.id, "data-widget-state": entry.state });
  paint(entry);
  return entry.box;
}

// The frames sit in the old page when the shell is drawn again, and replacing the page would destroy them. Before the swap each
// one is parked on the body, which keeps its document; after the swap it moves into its new slot. This runs around the swap.
export function parkWidgets(document, maps) {
  const body = document.body;
  for (const map of maps) {
    for (const entry of map.values()) {
      const frame = entry.iframe;
      if (!frame || !entry.mounted) continue;
      if (typeof body?.moveBefore === "function" && connected(frame)) {
        try {
          body.moveBefore(frame, null);
          entry.parked = true;
          continue;
        } catch { /* The frame will be loaded again. */ }
      }
      entry.parked = false;
    }
  }
}

// After the swap: frames of messages drawn again go into their slots, the rest are let go.
export function restoreWidgets(maps, pass) {
  for (const map of maps) {
    for (const [key, entry] of [...map]) {
      if (entry.pass !== pass || !connected(entry.box)) {
        disposeWidget(entry);
        map.delete(key);
        continue;
      }
      entry.parked = false;
      if (entry.iframe) place(entry);
    }
  }
}

export function disposeWidget(entry) {
  stopLoadTimer(entry);
  entry.disposed = true;
  entry.line.end();
  closeMenu(entry);
  entry.unsubscribe?.();
  entry.unsubscribe = null;
  entry.strip?.dispose();
  entry.strip = null;
  entry.connection?.dispose();
  entry.connection = null;
  entry.iframe?.remove?.();
  entry.iframe = null;
  entry.slot = null;
  entry.holder = null;
  entry.box = null;
}

export function disposeWidgets(maps) {
  for (const map of maps) {
    for (const entry of map.values()) disposeWidget(entry);
    map.clear();
  }
}

// The line under a person's message that a widget sent.
export function sentFromWidget(document, t) {
  return element(document, "p", { class: "w-from", "data-widget-answer": "true" }, pathIcon(document, REPLY), t("widgetFromWidget"));
}
