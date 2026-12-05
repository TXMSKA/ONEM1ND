// Floating widgets inside the app window. A widget an agent attaches to a message with display "floating" opens here as a window
// over the whole app, with the title bar the app draws (or none, when the widget draws its own), and stays until it is closed.
// The layer is built once and lives outside the shell, which the app draws again many times; the frames inside it are never moved,
// so a widget keeps its state. The frame and its message channel are the ones of widgets.mjs.
import { element } from "./components.mjs";
import {
  BAR_HEIGHT, BAR_WIDTH, CONTROLS_MAX, CONTROLS_WAIT_MS, DRAG_SLOP, FRAME_BORDER, FRAME_PADDING, TITLE_HEIGHT, bodyHolder, checkedControls, clear, containerSize,
  controlStates, createTip, layoutFrame, paintControls, paintHead, toggleClass,
} from "./widget-chrome.mjs";
import { BAR_MAX, connectWidget, createWidgetFrame, mintFrame, readLook } from "./widgets.mjs";
import { createLine } from "./widget-queue.mjs";
import { PACKAGE_EXT, accessOf, createAccessStrip, declaredSites, exportWidget, onAccessChange, onUnknownPackage, openWidgetActions, showPermissions } from "./widget-access.mjs";

export { BAR_HEIGHT, BAR_WIDTH, CONTROLS_MAX, CONTROLS_WAIT_MS, DRAG_SLOP, FRAME_BORDER, FRAME_PADDING, TITLE_HEIGHT };

export const STORAGE_KEY = "onem1nd.widgets.v1";
export const WIDTH_MIN = 200;
export const WIDTH_MAX = 1600;
export const HEIGHT_MIN = 120;
export const HEIGHT_MAX = 1200;
export const DEFAULT_WIDTH = 420;
export const DEFAULT_HEIGHT = 300;
export const BAR_WIDTH_MIN = 160;
export const BAR_WIDTH_MAX = 600;
export const BAR_HEIGHT_MIN = 32;
export const BAR_HEIGHT_MAX = 72;
export const OWN_BAR_WIDTH = 330;
export const OWN_BAR_HEIGHT = 48;
export const CASCADE_STEP = 32;
export const EDGE = 16;
export const WINDOWS_MAX = 60;
const SPEC_TRIES = 3;

const WIDGET_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const ASSET = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:html|m1w)$/i;
const HASH = /^[0-9a-f]{64}$/;
const sameSet = (left, right) => left.length === right.length && left.every((site) => right.includes(site));

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const whole = (value, min, max, fallback) => (Number.isInteger(value) ? clamp(value, min, max) : fallback);

// What the agent set for a floating widget, with the plan's defaults for what it left out.
export function floatingOptions(widget) {
  const given = widget && typeof widget === "object" ? widget : {};
  const own = given.chrome === "own";
  return {
    chrome: own ? "own" : "default",
    width: whole(given.width, WIDTH_MIN, WIDTH_MAX, DEFAULT_WIDTH),
    height: whole(given.height, HEIGHT_MIN, HEIGHT_MAX, DEFAULT_HEIGHT),
    detachable: given.detachable === true,
    controls: own ? [] : checkedControls(given.controls),
    barWidth: whole(given.barWidth, BAR_WIDTH_MIN, BAR_WIDTH_MAX, OWN_BAR_WIDTH),
    barHeight: whole(given.barHeight, BAR_HEIGHT_MIN, BAR_HEIGHT_MAX, OWN_BAR_HEIGHT),
  };
}

// The floating widgets of a message's parts (what `messageParts` returns). Only a message the stream brought while the app was open
// is given to the layer; a message read from history never is.
export function floatingParts(parts) {
  return Array.isArray(parts?.floating) ? parts.floating : [];
}

// A pointer that goes down on a button, a field or a link keeps its own click; it does not start a move.
function onControl(target, stop) {
  for (let node = target; node && node !== stop; node = node.parentNode) {
    if (["BUTTON", "SELECT", "INPUT", "A", "TEXTAREA", "OPTION", "LABEL"].includes(String(node.tagName ?? "").toUpperCase())) return true;
  }
  return false;
}

function inside(target, container, stop) {
  for (let node = target; node && node !== stop; node = node.parentNode) if (node === container) return true;
  return false;
}

// The layer. `host`: window, api, language() and t(key) for the labels, onSend(text, item) for what a widget says, workArea() for the
// place new windows open in, desktop() for the desktop app's `widgets` bridge (by default `window.hivem1nd.widgets`, null in a
// browser), and storage(), mint(), now(), timeout and controlsWait for tests.
export function createWidgetLayer(document, host) {
  const window = host.window ?? document.defaultView;
  const layer = element(document, "div", { class: "w-layer", "data-widget-layer": "true" });
  const entries = new Map();
  const clocks = new Map();
  let top = 0;
  let cascade = 0;
  let drag = null;
  let disposed = false;
  let language = host.language?.() ?? "en";

  const t = (key) => host.t(key);
  const view = () => ({ width: Number(window.innerWidth) || 0, height: Number(window.innerHeight) || 0 });
  const shown = () => [...entries.values()].filter((entry) => !entry.detached && entry.node);
  const desktop = () => {
    try { return (host.desktop ? host.desktop() : window.hivem1nd?.widgets) ?? null; } catch { return null; }
  };
  const canDetach = () => Boolean(desktop());
  const ownChrome = (entry) => entry.widget.chrome === "own" && !entry.fallback;
  const tipper = createTip(document, layer, view);

  // ---- geometry

  // The container's size. With the strip under the frame (the request for the internet) the window is that much taller; what is saved
  // and what the desktop is given leave the strip out.
  function sizeOf(entry, withStrip = true) {
    const { widget } = entry;
    return containerSize({ chrome: widget.chrome, minimized: entry.minimized, fallback: entry.fallback, framed: Boolean(entry.iframe), extra: withStrip ? entry.stripHeight : 0, ...widget });
  }

  // The window as the layer holds it: never larger than the layer. Smaller than its container, its body scrolls and the frame keeps the
  // size the widget declared.
  function fitOf(entry) {
    const declared = sizeOf(entry);
    const { width, height } = view();
    const size = { width: width ? Math.min(declared.width, width) : declared.width, height: height ? Math.min(declared.height, height) : declared.height };
    return { size, declared, capped: size.width < declared.width || size.height < declared.height };
  }

  function bounded(entry, x, y) {
    const { size } = fitOf(entry);
    const { width, height } = view();
    const maxX = width ? Math.max(0, width - size.width) : Infinity;
    const maxY = height ? Math.max(0, height - size.height) : Infinity;
    return { x: clamp(Math.round(x), 0, maxX), y: clamp(Math.round(y), 0, maxY) };
  }

  function placeNode(entry) {
    if (!entry.node) return;
    const { size, capped } = fitOf(entry);
    Object.assign(entry.node.style, { left: `${entry.x}px`, top: `${entry.y}px`, width: `${size.width}px`, height: `${size.height}px` });
    if (entry.body) entry.body.style.overflow = capped ? "auto" : "";
    layoutEntryFrame(entry);
  }

  function clampEntry(entry) {
    const next = bounded(entry, entry.x, entry.y);
    entry.x = next.x;
    entry.y = next.y;
    placeNode(entry);
  }

  // A new window opens at the top right of the work area, and each next one 32 px lower and to the left. When the cascade runs
  // out of the work area it starts again at the corner.
  function openingPlace(widget) {
    const area = host.workArea?.() ?? null;
    const { width, height } = view();
    const box = area && Number.isFinite(area.right) && Number.isFinite(area.top) ? area : { left: 0, top: 0, right: width, bottom: height };
    const at = (n) => ({ x: box.right - EDGE - widget.width - CASCADE_STEP * n, y: box.top + EDGE + CASCADE_STEP * n });
    let spot = at(cascade);
    if (cascade > 0 && (spot.x < box.left + EDGE || spot.y + widget.height > box.bottom - EDGE)) {
      cascade = 0;
      spot = at(0);
    }
    cascade += 1;
    return spot;
  }

  // ---- persistence: the open set, with places, sizes and states, kept in the browser

  function storage() {
    try { return host.storage ? host.storage() : window.localStorage ?? null; } catch { return null; }
  }

  function record(entry) {
    const { widget } = entry;
    return {
      key: entry.key, chatId: entry.chatId, assetId: entry.assetId, id: entry.id, label: entry.label,
      widget: { chrome: widget.chrome, width: widget.width, height: widget.height, detachable: widget.detachable, controls: widget.controls, barWidth: widget.barWidth, barHeight: widget.barHeight },
      x: entry.x, y: entry.y, w: sizeOf(entry, false).width, h: sizeOf(entry, false).height, minimized: entry.minimized, detached: entry.detached, barText: entry.barText,
      ...(entry.detached && entry.desk ? { desk: entry.desk } : {}),
    };
  }

  function persist() {
    if (disposed) return;
    try {
      const store = storage();
      if (!store) return;
      const items = [...entries.values()].sort((a, b) => a.z - b.z).map(record);
      store.setItem(STORAGE_KEY, JSON.stringify({ v: 1, items }));
    } catch { /* The app works without storage; the windows are just not kept. */ }
  }

  function stored() {
    try {
      const raw = storage()?.getItem(STORAGE_KEY);
      if (!raw) return [];
      const data = JSON.parse(raw);
      if (!data || data.v !== 1 || !Array.isArray(data.items)) return [];
      const items = [];
      for (const item of data.items.slice(0, WINDOWS_MAX)) {
        if (!item || typeof item !== "object" || typeof item.chatId !== "string" || !item.chatId || item.chatId.length > 200) continue;
        if (typeof item.assetId !== "string" || !ASSET.test(item.assetId) || typeof item.id !== "string" || !WIDGET_ID.test(item.id)) continue;
        if (!Number.isFinite(item.x) || !Number.isFinite(item.y)) continue;
        items.push({
          chatId: item.chatId, assetId: item.assetId, id: item.id, label: typeof item.label === "string" ? item.label.slice(0, 60) : "",
          widget: floatingOptions(item.widget), x: item.x, y: item.y, minimized: item.minimized === true, detached: item.detached === true,
          barText: typeof item.barText === "string" ? item.barText.slice(0, BAR_MAX) : "",
          desk: item.desk && Number.isFinite(item.desk.x) && Number.isFinite(item.desk.y) ? { x: item.desk.x, y: item.desk.y } : null,
        });
      }
      return items;
    } catch { return []; }
  }

  // ---- the container

  function drawControls(entry) {
    if (entry.ctl) paintControls(document, entry.ctl, entry.widget.controls, entry.states, (message) => entry.connection?.post(message));
  }

  function resetStates(entry) {
    entry.states = controlStates(entry.widget.controls);
  }

  // The buttons of the title bar or the bar, in order. Detach shows only on a widget the agent marked detachable, in the desktop app.
  function windowButtons(entry) {
    const buttons = [];
    if (entry.minimized) buttons.push({ name: "restore", label: t("widgetRestore"), glyph: "restore", action: () => restore(entry) });
    else buttons.push({ name: "minimize", label: t("widgetMinimize"), glyph: "minimize", action: () => minimize(entry) });
    if (entry.widget.detachable && canDetach()) buttons.push({ name: "detach", label: t("widgetDetach"), glyph: "detach", tip: t("widgetDetachDesktop"), action: () => { void detach(entry); } });
    buttons.push({ name: "close", label: t("widgetClose"), glyph: "close", action: () => close(entry) });
    return buttons;
  }

  // The title bar, or the minimized bar: everything but the body that holds the frame. They go into the head holder, which is
  // part of the layout of the window and not a box of its own, so the frame in the body is never moved.
  function drawHead(entry) {
    tipper.hide();
    clear(entry.headHost);
    entry.ctl = null;
    entry.titleBar = null;
    if (ownChrome(entry)) return;
    const { titleBar, ctl } = paintHead(document, entry.headHost, {
      key: entry.key, label: entry.label, minimized: entry.minimized, barText: entry.barText, controls: entry.widget.controls, states: entry.states,
      post: (message) => entry.connection?.post(message), buttons: windowButtons(entry), tipper,
    });
    entry.titleBar = titleBar;
    entry.ctl = ctl;
  }

  function layoutEntryFrame(entry) {
    const { declared, capped } = fitOf(entry);
    const margin = 2 * (FRAME_PADDING + FRAME_BORDER);
    const fixed = capped && !ownChrome(entry) && !entry.fallback && !entry.minimized
      ? { width: declared.width - margin, height: declared.height - entry.stripHeight - TITLE_HEIGHT - margin } : null;
    layoutFrame(entry.iframe, { own: ownChrome(entry), fallback: entry.fallback, minimized: entry.minimized, ready: entry.state === "ready", widget: entry.widget, fixed });
  }

  function paintBody(entry) {
    if (entry.holder) { entry.holder.remove?.(); entry.holder = null; }
    if (ownChrome(entry)) return;
    entry.holder = bodyHolder(document, t, entry.state);
    if (entry.holder) entry.body.append(entry.holder);
  }

  function render(entry) {
    const { node } = entry;
    if (!node) return;
    const own = ownChrome(entry);
    node.className = own ? "w-win w-own" : entry.minimized ? "w-min" : "w-win";
    if (drag?.entry === entry && drag.moved) toggleClass(node, "lift", true);
    node.setAttribute("data-widget-window", entry.key);
    node.setAttribute("data-widget-id", entry.id);
    node.setAttribute("data-state", entry.minimized ? "minimized" : "expanded");
    node.setAttribute("data-chrome", own ? "own" : "default");
    node.setAttribute("data-widget-load", entry.state);
    node.setAttribute("role", "group");
    node.setAttribute("aria-label", entry.label);
    entry.body.className = own ? "w-body w-bare" : "w-body";
    drawHead(entry);
    paintBody(entry);
    attachStrip(entry);
    placeNode(entry);
    node.style.zIndex = String(entry.z);
  }

  // ---- the strip under the frame: the request for the internet, or the line that says it runs without. It is part of the window, so
  // the window grows by its height; a minimized window or one still loading has none.

  function attachStrip(entry) {
    const strip = entry.strip;
    if (!strip || !entry.node) return;
    const before = entry.stripHeight;
    if (entry.minimized || entry.state !== "ready" || !strip.shown()) {
      strip.node.remove?.();
      entry.stripHeight = 0;
    } else {
      if (strip.node.parentNode !== entry.node) entry.node.append(strip.node);
      const box = strip.node.getBoundingClientRect?.();
      entry.stripHeight = box && Number.isFinite(box.height) ? Math.ceil(box.height) : entry.stripHeight;
    }
    if (entry.stripHeight !== before) {
      const next = bounded(entry, entry.x, entry.y);
      entry.x = next.x;
      entry.y = next.y;
    }
  }

  function ensureStrip(entry) {
    const wanted = Boolean(entry.hash) && Boolean(entry.access) && accessOf(entry.access) !== "none" && !entry.detached && Boolean(entry.node);
    if (!wanted) {
      if (entry.strip) { entry.strip.dispose(); entry.strip = null; entry.stripHeight = 0; if (entry.node) render(entry); }
      return;
    }
    if (!entry.strip) {
      entry.strip = createAccessStrip(document, {
        api: () => host.api, name: () => entry.label, hash: () => entry.hash, flat: true,
        language: () => host.language?.() ?? "en", readOnly: () => readOnlyNow(),
        onDraw: () => { if (entry.node && !entry.removed) render(entry); },
      });
    }
    entry.strip.update(entry.access, { settled: true });
  }

  const readOnlyNow = () => (typeof host.readOnly === "function" ? host.readOnly() === true : host.readOnly === true);

  // What the menu, the dialog and the export need to know about this widget.
  function subjectOf(entry) {
    return entry.subject ??= {
      document,
      get api() { return host.api; },
      get chatId() { return entry.chatId; },
      get assetId() { return entry.assetId; },
      get label() { return entry.label; },
      get name() { return entry.label; },
      get hash() { return entry.hash; },
      language: () => host.language?.() ?? "en",
      readOnly: readOnlyNow,
      desktop,
      line: entry.line,
      holdsFile: (assetId) => holdsFile(entry, assetId),
      mint: async (op) => (await mintAddress(entry, op, true))?.minted ?? null,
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

  function holdsFile(entry, assetId) {
    return !disposed && !entry.removed && entries.get(entry.key) === entry && entry.assetId === assetId;
  }

  function displayedFile(entry) {
    return entry.detached ? entry.shown : entry.node?.getAttribute("data-widget-asset");
  }

  function watch(entry, unknownMint = null) {
    if (!entry.unwatch) {
      const receive = (answer, mark) => access(entry, entry.assetId, answer, mark);
      const mark = () => entry.applied;
      entry.unwatch = entry.hash ? onAccessChange(entry.hash, receive, mark) : onUnknownPackage(receive, mark);
    }
    entry.unknownMint = unknownMint;
    entry.unwatch.setHash(entry.hash ?? (unknownMint ? null : undefined));
  }

  async function mintAddress(entry, op, interruptible) {
    const { assetId } = entry;
    if (!entry.hash && assetId.toLowerCase().endsWith(PACKAGE_EXT)) watch(entry, op);
    try {
      const addressAt = ++entry.clock.count;
      const address = (host.mint ?? mintFrame)(host.api, entry.chatId, assetId);
      const minted = interruptible ? await op.wait(address) : await address;
      if (!op.live || !holdsFile(entry, assetId)) return null;
      if (typeof minted?.hash === "string" && HASH.test(minted.hash) && entry.hash !== minted.hash) {
        entry.hash = minted.hash;
        watch(entry);
      }
      return { minted, addressAt };
    } finally {
      // An overtaking mint owns its own wait on the same listener.
      if (entry.unknownMint === op && entry.unwatch) watch(entry);
    }
  }

  function applyAccess(entry, answer, mark) {
    if (!entry.applied || !entry.hash || displayedFile(entry) !== entry.assetId) {
      entry.owed = { answer, mark };
      return false;
    }
    let change = answer;
    if (Array.isArray(answer)) {
      const record = answer.find((item) => item?.hash === entry.hash);
      change = { hash: entry.hash, decided: record !== undefined, network: Array.isArray(record?.network) ? record.network : [] };
    }
    if (change.hash !== entry.hash || !entry.access || (!change.decided && entry.applied > mark)) return false;
    const declared = declaredSites(entry.access);
    const granted = change.network.filter((site) => declared.includes(site));
    const target = entry.desktopWindow;
    const moved = !sameSet(granted, entry.minted);
    const grantChanged = target?.told ? advance(target, granted, entry.clock.count + 1) : moved;
    if (grantChanged) entry.clock.at.grant = ++entry.clock.count;
    if (moved && entry.minted.some((site) => !granted.includes(site))) dropFrame(entry);
    if (grantChanged) tellHost(entry);
    if (!change.decided && moved) return true;
    const settled = moved || change.decided !== entry.access.decided || !sameSet(granted, entry.access.granted);
    entry.access = { ...entry.access, decided: change.decided, granted };
    entry.strip?.update(entry.access, { settled });
    return moved || grantChanged;
  }

  function settled(entry) {
    return (entry.detached || entry.iframe) && displayedFile(entry) === entry.assetId
      && !entry.refreshPending && !entry.departedFiles?.has(entry.assetId) && !entry.owed
      && (!entry.access || sameSet(entry.minted, entry.access.granted));
  }

  function refresh(entry, op, keepFrame = false) {
    entry.refreshPending = true;
    entry.departedFiles?.clear();
    return entry.detached ? updateDesktop(entry, op) : start(entry, op, keepFrame);
  }

  function applyMint(entry, minted) {
    entry.access = typeof minted === "string" ? null : minted;
    entry.accessAssetId = entry.assetId;
    entry.minted = entry.access ? [...entry.access.granted] : null;
    entry.applied += 1;
    // A Permissions dialog whose own mint failed with no answer for this file is asked again now that the entry has one.
    const owedDialog = entry.subject?.owedDialog;
    if (owedDialog) { entry.subject.owedDialog = null; entry.line.push("dialog", owedDialog); }
    // An open or reload can finish after the entry left this file and came back.
    if (entry.departedFiles?.has(entry.assetId)) return false;
    entry.departedFiles?.clear();
    entry.refreshPending = false;
    if (!entry.owed) return false;
    const { answer, mark } = entry.owed;
    entry.owed = null;
    return applyAccess(entry, answer, mark);
  }

  function access(entry, assetId, answer, mark) {
    entry.line.push("access", (op) => {
      if (holdsFile(entry, assetId) && applyAccess(entry, answer, mark)) return refresh(entry, op, true);
      // A queued read can get the first turn after a newer file overtakes a ready answer.
      if (entry.detached && entry.desktopWindow?.told?.count && entry.shown !== entry.assetId) return refresh(entry, op);
      if ((entry.detached || entry.iframe) && entry.hash && displayedFile(entry) === entry.assetId
        && !entry.line.has("version") && !settled(entry)) return refresh(entry, op);
    });
  }

  // ---- the frame

  function queueStart(entry) {
    entry.line.push("start", (op) => {
      if (!entry.detached && !entry.iframe) return start(entry, op);
    });
  }

  async function start(entry, op, keepFrame = false) {
    const { assetId } = entry;
    entry.fallback = false;
    entry.declared = false;
    dropFrame(entry, keepFrame);
    entry.state = "loading";
    render(entry);
    try {
      const frame = await mintAddress(entry, op, true);
      if (!op.live || !holdsFile(entry, assetId)) return;
      if (entry.previousFrame) dropFrame(entry);
      const { minted, addressAt } = frame;
      const url = typeof minted === "string" ? minted : minted.url;
      const iframe = createWidgetFrame(document, { url, title: entry.label || entry.id });
      entry.node.setAttribute("data-widget-asset", assetId);
      entry.iframe = iframe;
      entry.clock.at.address = addressAt;
      if (applyMint(entry, minted)) return start(entry, op);
      const when = (fn) => (...args) => { if (entry.iframe === iframe) fn(...args); };
      entry.connection = connectWidget(window, iframe, {
        config: () => ({ display: "floating", state: entry.minimized ? "minimized" : "expanded", detached: false, language: host.language?.() ?? "en", chrome: entry.widget.chrome }),
        now: host.now,
        timeout: host.timeout,
        ready: when(() => ready(entry)),
        failed: when(() => fail(entry)),
        // A floating window has the size the agent gave it; the height the document reports is not used.
        size: () => {},
        send: when((body) => host.onSend?.(body, { assetId, id: entry.id, label: entry.label, chatId: entry.chatId })),
        bar: when((value) => { entry.barText = value; if (entry.minimized) drawHead(entry); persist(); }),
        controls: when((declared) => declare(entry, declared)),
        minimize: when(() => minimize(entry)),
        restore: when(() => restore(entry)),
        close: when(() => close(entry)),
        detach: when(() => { if (entry.widget.detachable && canDetach()) void detach(entry); }),
        attach: () => {},
        drag: when((move) => widgetDrag(entry, move)),
        controlState: when((change) => controlState(entry, change)),
        menu: when((point) => openMenu(entry, point)),
        // Escape pressed inside the frame, taken under the menu's own condition, is Escape on this window.
        escape: when(() => { if (!entry.minimized) minimize(entry); }),
      });
      entry.body.append(iframe);
      render(entry);
      ensureStrip(entry);
    } catch {
      if (op.live && holdsFile(entry, assetId)) fail(entry);
    }
  }

  function ready(entry) {
    entry.state = "ready";
    render(entry);
    // The wait starts at the first ready of a frame and is never restarted by another one.
    if (entry.widget.chrome === "own" && !entry.fallback && !entry.declared && !entry.waited) {
      entry.waited = true;
      entry.timer = window.setTimeout(() => {
        entry.timer = null;
        if (!entry.declared && !entry.removed && !disposed) fallback(entry);
      }, host.controlsWait ?? CONTROLS_WAIT_MS);
    }
  }

  // A widget with its own design keeps it only when it declares minimize and close, and detach when it is detachable.
  function declare(entry, declared) {
    if (!(declared.minimize && declared.close && (!entry.widget.detachable || declared.detach))) return;
    entry.declared = true;
    window.clearTimeout(entry.timer);
    entry.timer = null;
  }

  // No complete declaration of the buttons: the app draws its container around the widget.
  function fallback(entry) {
    if (entry.fallback) return;
    entry.fallback = true;
    clampEntry(entry);
    render(entry);
    persist();
  }

  function fail(entry) {
    entry.state = "failed";
    dropFrame(entry);
    entry.fallback = true;
    render(entry);
  }

  function dropFrame(entry, keepUntilMint = false) {
    closeMenu(entry);
    window.clearTimeout(entry.timer);
    entry.timer = null;
    entry.connection?.dispose();
    entry.connection = null;
    entry.previousFrame?.remove();
    // A new grant may keep the old document while its replacement address is being minted.
    entry.previousFrame = keepUntilMint ? entry.iframe : null;
    if (!keepUntilMint) entry.iframe?.remove?.();
    entry.iframe = null;
    entry.waited = false;
  }

  function controlState(entry, change) {
    const state = entry.states.get(change.id);
    const control = entry.widget.controls.find((item) => item.id === change.id);
    if (!state || !control) return;
    if (control.kind === "toggle") state.selected = change.selected;
    if (control.kind === "select") { if (control.options.includes(change.text)) state.text = change.text; } else if (change.text) state.text = change.text;
    drawControls(entry);
  }

  // ---- states

  function setState(entry, minimized) {
    if (entry.minimized === minimized || !entry.node) return;
    entry.minimized = minimized;
    const next = bounded(entry, entry.x, entry.y);
    entry.x = next.x;
    entry.y = next.y;
    render(entry);
    entry.connection?.post({ type: "state", state: minimized ? "minimized" : "expanded", detached: false });
    persist();
  }

  function minimize(entry) { setState(entry, true); }
  function restore(entry) { setState(entry, false); }

  // An open answer can arrive after a successor's. Only windows outstanding when the open
  // was sent can have been replaced by it. Neither pending opens nor closes are persisted.
  const unresolvedWindows = new Set();

  function finishWindow(target) {
    target.gone = true;
    unresolvedWindows.delete(target);
  }

  async function askClose(target) {
    target.retryOnEvent = false;
    try {
      // A saved window has no token. Once a tokened open is outstanding, a key-only
      // close could reach that window instead of the one this restore inherited.
      let token = target.token;
      if (token === undefined && [...unresolvedWindows].some((other) => other.key === target.key && other.token)) token = null;
      const beforeOpen = target.awaitingOpen;
      if (await target.api.close(target.key, token) === false && beforeOpen && !target.gone) {
        // The close found no record. A later open of this token still needs its own close.
        if (!target.awaitingOpen) {
          tellGone(target);
          return askClose(target);
        }
        target.missedOpen = true;
        return true;
      }
      finishWindow(target);
      return true;
    } catch {
      return false;
    }
  }

  async function retryClose(target) {
    const token = target.token;
    let closed = await askClose(target);
    // The identifying event can arrive while the key-only retry is awaiting its refusal.
    if (!closed && !target.gone && token === undefined && target.token) closed = await askClose(target);
    target.retryOnEvent = !closed;
  }

  async function closeDesktop(target, onRefusal) {
    if (target.gone || target.closing || (!target.token && !target.api?.close)) return true;
    target.closing = true;
    if (target.token) tellGone(target);
    unresolvedWindows.add(target);
    // Bridges that only implement detach replace the old window on the next open.
    if (!target.api?.close) { target.retryOnEvent = true; return true; }
    if (await askClose(target)) return true;
    // The refused move still falls back, even if its cleanup succeeds.
    onRefusal?.();
    if (!target.gone) await retryClose(target);
    return false;
  }

  function observedOpen(target) {
    if (!target.awaitingOpen || target.gone) return;
    target.awaitingOpen = false;
    if (target.missedOpen) {
      tellGone(target);
      void retryClose(target);
    }
  }

  function closeTarget(entry) {
    return entry.desktopWindow ??= { key: entry.key, api: desktop() };
  }

  function close(entry, fromDesktop = false) {
    if (entry.removed) return;
    entry.removed = true;
    entry.clock.at.file = ++entry.clock.count;
    if (entry.desktopWindow) entry.desktopWindow.goneAt = { ...entry.clock.at, grant: entry.desktopWindow.told?.grant ?? entry.clock.at.grant };
    entry.line.end();
    if (!fromDesktop) tellHost(entry);
    if (drag?.entry === entry) endDrag(false);
    tipper.hide();
    if (entry.detached && !fromDesktop) void closeDesktop(closeTarget(entry));
    dropFrame(entry);
    entry.unwatch?.();
    entry.unwatch = null;
    entry.strip?.dispose();
    entry.strip = null;
    entry.node?.remove?.();
    entry.node = null;
    entries.delete(entry.key);
    if (!shown().length) cascade = 0;
    persist();
  }

  // What the desktop needs to open the same widget: its place on this window, its size and its state.
  function snapshot(entry) {
    const size = sizeOf(entry, false);
    return {
      id: entry.id, chatId: entry.chatId, assetId: entry.assetId, label: entry.label, width: entry.widget.width, height: entry.widget.height,
      chrome: ownChrome(entry) ? "own" : "default", controls: entry.widget.controls, barText: entry.barText, minimized: entry.minimized,
      barWidth: entry.widget.barWidth, barHeight: entry.widget.barHeight, x: entry.x, y: entry.y, size,
    };
  }

  // Where the container of an entry is on the screen: the app window's place plus its place in the layer.
  function screenPlace(entry) {
    return { x: Math.round((Number(window.screenX) || 0) + entry.x), y: Math.round((Number(window.screenY) || 0) + entry.y) };
  }

  // What the desktop is given to open the widget in a window of its own: the snapshot, a fresh frame address (the one the app's
  // window holds is spent), the look, the language and where the container goes on the screen.
  function describe(entry, minted, place) {
    const frameUrl = typeof minted === "string" ? minted : minted.url;
    return { ...snapshot(entry), permissions: Boolean(entry.hash) && accessOf(minted) !== "none", frameUrl, look: readLook(window), language: host.language?.() ?? "en", x: place.x, y: place.y };
  }

  // A detach keeps its turn while it retries a mint for a file superseded in flight.
  async function detachCurrentFile(entry, op, api, place) {
    for (let tries = 0; tries < SPEC_TRIES; tries += 1) {
      const { assetId } = entry;
      let frame;
      try { frame = await mintAddress(entry, op, false); } catch (error) {
        if (holdsFile(entry, assetId)) throw error;
      }
      if (!op.live) return null;
      if (frame?.minted && holdsFile(entry, assetId)) return openDesktop(entry, op, api, frame, place, false);
    }
    throw new Error("The widget kept changing while its window was made.");
  }

  // The window leaves the layer: no node, no frame; the entry is remembered as detached and the desktop holds the widget.
  function leaveLayer(entry, place) {
    if (drag?.entry === entry) endDrag(false);
    tipper.hide();
    dropFrame(entry);
    entry.strip?.dispose();
    entry.strip = null;
    entry.stripHeight = 0;
    entry.node?.remove?.();
    entry.node = null;
    entry.headHost = null;
    entry.body = null;
    entry.ctl = null;
    entry.titleBar = null;
    entry.holder = null;
    entry.detached = true;
    entry.desk = place;
  }

  function advance(target, sites, at) {
    const { told } = target;
    if (at < told.grant || sameSet(told.sites, sites)) return false;
    if (told.sites.some((site) => !sites.includes(site))) told.cut = at;
    told.grant = at;
    told.sites = [...sites];
    return true;
  }

  async function sendDesktopFrame(entry, frame, kind, fields) {
    const target = entry.desktopWindow;
    const { minted, addressAt } = frame;
    const sites = minted.granted ?? [];
    entry.clock.at.address = addressAt;
    if (advance(target, sites, addressAt)) tellHost(entry);

    // The in-app frame can still be on screen while detach awaits its acknowledgement.
    const previous = entry.access;
    const updateAccess = Array.isArray(minted.granted) && previous && entry.accessAssetId === entry.assetId
      && addressAt >= entry.clock.at.grant;
    if (updateAccess && (entry.iframe || entry.previousFrame) && entry.minted.some((site) => !sites.includes(site))) {
      dropFrame(entry);
      entry.state = "loading";
      render(entry);
    }
    if (updateAccess) entry.access = minted;
    let accepted = false;
    try {
      const answer = await sendDesktop(target, kind, fields, entry.clock.at);
      accepted = answer !== false && answer?.existing !== true;
      return answer;
    } finally {
      if (!accepted && updateAccess && entry.access === minted) entry.access = previous;
    }
  }

  // Commit the move only after the open. A live entry may already hold a newer file; its queued version replaces this window.
  async function openDesktop(entry, op, api, frame, place, interruptible) {
    const spec = describe(entry, frame.minted, place);
    const token = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const earlier = [...unresolvedWindows].filter((target) => target.key === entry.key);
    const told = { sites: [...(frame.minted.granted ?? [])], grant: entry.clock.at.grant, cut: 0, count: 0 };
    const target = { key: entry.key, token, api, told };
    entry.desktopWindow = target;
    unresolvedWindows.add(target);
    let opened;
    try {
      opened = await sendDesktopFrame(entry, frame, "detach", spec);
      if (opened?.existing !== true) earlier.forEach(finishWindow);
    } finally {
      if (!target.closing) unresolvedWindows.delete(target);
    }
    if (!op.live || entry.desktopWindow !== target) {
      observedOpen(target);
      if (opened?.existing !== true) await closeDesktop(target);
      return;
    }
    if (opened?.existing === true) return { assetId: spec.assetId, frame };
    entry.shown = spec.assetId;
    if (!entry.detached) leaveLayer(entry, place);
    else entry.desk = place;
    const remint = holdsFile(entry, spec.assetId) && applyMint(entry, frame.minted);
    persist();
    if (remint) await updateDesktop(entry, op, interruptible);
  }

  function detach(entry) {
    return entry.line.push("detach", async (op) => {
      const api = desktop();
      if (entry.detached) return;
      try {
        if (!api) return;
        const place = screenPlace(entry);
        const existing = await detachCurrentFile(entry, op, api, place);
        if (!op.live || !existing) return;
        if (!await closeDesktop(closeTarget(entry))) return;
        if (!op.live) return;
        if (holdsFile(entry, existing.assetId)) await openDesktop(entry, op, api, existing.frame, place, false);
        else await detachCurrentFile(entry, op, api, place);
      } catch { /* A refused move leaves the in-app frame where it was. */ } finally {
        if (op.live && !entry.detached) {
          entry.desktopWindow = null;
          if (!entry.iframe && entry.state === "loading" && !entry.line.has("version")) queueStart(entry);
        }
      }
    });
  }

  async function updateDesktop(entry, op, interruptible = true) {
    const { assetId } = entry;
    const api = desktop();
    try {
      const frame = await mintAddress(entry, op, interruptible);
      if (!op.live || !holdsFile(entry, assetId)) return;
      if (entry.shown !== assetId) {
        const place = entry.desk ?? screenPlace(entry);
        const previous = closeTarget(entry);
        // A fresh token replaces the confirmed window in the host in one operation. A separate
        // close can be refused while that window is already showing the previous file.
        if (previous.told?.count) {
          unresolvedWindows.add(previous);
          const released = Promise.withResolvers();
          entry.replacement = { previous, release: released.resolve };
          try {
            const open = openDesktop(entry, op, api, frame, place, interruptible);
            const existing = await Promise.race([open, released.promise]);
            if (!existing) return;
          } finally {
            entry.replacement = null;
            if (!previous.gone) {
              if (op.live) {
                unresolvedWindows.delete(previous);
                entry.desktopWindow = previous;
              } else await closeDesktop(previous);
            }
          }
        }
        const closed = await closeDesktop(previous, () => {
          // A refused close retires the window even if the entry changed files while waiting.
          if (op.live) attachBack(entry);
        });
        if (!closed) return;
        if (!op.live) return;
        entry.shown = null;
        if (!holdsFile(entry, assetId)) return;
        const existing = await openDesktop(entry, op, api, frame, place, interruptible);
        if (existing) throw new Error("The old desktop window is still open.");
        return;
      }
      const { minted } = frame;
      const frameUrl = typeof minted === "string" ? minted : minted.url;
      const loaded = await sendDesktopFrame(entry, frame, "reload", { key: entry.key, frameUrl });
      if (!op.live || !holdsFile(entry, assetId)) return;
      if (loaded === false) throw new Error("The desktop has no window for the widget.");
      if (applyMint(entry, minted)) return updateDesktop(entry, op, interruptible);
    } catch {
      if (!op.live || !holdsFile(entry, assetId) || !entry.detached) return;
      const target = closeTarget(entry);
      attachBack(entry);
      await closeDesktop(target);
    }
  }

  // The widget comes back from the desktop: a window in the layer at its last place in the app, with a fresh frame.
  function attachBack(entry, state = {}) {
    if (!entry.detached || entry.removed || disposed) return;
    entry.detached = false;
    entry.desktopWindow = null;
    entry.shown = null;
    entry.desk = null;
    if (typeof state.minimized === "boolean") entry.minimized = state.minimized;
    if (typeof state.barText === "string") entry.barText = state.barText.slice(0, BAR_MAX);
    entry.fallback = false;
    entry.declared = false;
    resetStates(entry);
    build(entry);
    const next = bounded(entry, entry.x, entry.y);
    entry.x = next.x;
    entry.y = next.y;
    render(entry);
    touch(entry);
    persist();
    queueStart(entry);
  }

  // What the desktop tells the layer: the person attached or closed the window, answered from it, or moved or minimized it.
  function onDesktopEvent(event) {
    if (disposed || !event || typeof event !== "object" || typeof event.chatId !== "string" || typeof event.id !== "string") return;
    const key = `${event.chatId}:${event.id}`;
    const entry = entries.get(key);
    const previous = entry?.replacement?.previous;
    const fromPrevious = event.token && previous?.token === event.token && !previous.gone;
    if (event.closing || !entry || entry.removed || (event.token !== undefined && event.token !== entry.token && !fromPrevious)) {
      if (event.token) {
        for (const target of unresolvedWindows) {
          if (target.key !== key) continue;
          // After restore, the first unowned event identifies the window we still owe a close.
          target.token ??= event.token;
          if (target.token === event.token) {
            observedOpen(target);
            if (target.retryOnEvent) void retryClose(target);
          }
        }
      }
      return;
    }
    if (fromPrevious && (event.type === "close" || event.type === "attach")) {
      // The old window has ended. Its replacement may not even have reached the host yet.
      finishWindow(previous);
      const pending = entry.desktopWindow;
      entry.desktopWindow = null;
      pending.awaitingOpen = true;
      void closeDesktop(pending);
      entry.replacement.release();
      if (event.type === "close") close(entry, true);
      else attachBack(entry, event);
      return;
    }
    if (event.type === "ready") {
      if (event.token && Number.isSafeInteger(event.count) && event.count > 0) {
        const target = fromPrevious ? previous : entry.desktopWindow;
        const { told } = target;
        told.count = Math.max(told.count, event.count);
        sendHeld(target, entry.assetId, entry.clock.at);
      }
      return;
    }
    if (!entry.detached && !(event.token && entry.line.has("detach"))) return;
    if (event.type === "close") { close(entry, true); return; }
    if (event.type === "attach") {
      const released = entry.token;
      entry.line.push("attach", async () => {
        if (!entry.detached) return;
        const newer = entry.token && entry.token !== released ? entry.desktopWindow : null;
        attachBack(entry, event);
        if (newer) await closeDesktop(newer);
      });
      return;
    }
    if (event.type === "permissions") { void showPermissions(subjectOf(entry)); return; }
    if (event.type === "export") { void exportWidget(subjectOf(entry)); return; }
    if (event.type === "send") {
      // The answer names the file the window's own frame was opened for, which the desktop reports, never the file the entry holds now.
      const body = typeof event.text === "string" ? event.text.trim() : "";
      if (body && body.length <= 2000 && typeof event.assetId === "string" && ASSET.test(event.assetId)) {
        host.onSend?.(body, { assetId: event.assetId, id: entry.id, label: entry.label, chatId: entry.chatId });
      }
      return;
    }
    if (event.type === "state") {
      if (typeof event.minimized === "boolean") entry.minimized = event.minimized;
      if (typeof event.barText === "string") entry.barText = event.barText.slice(0, BAR_MAX);
      if (Number.isFinite(event.x) && Number.isFinite(event.y)) entry.desk = { x: Math.round(event.x), y: Math.round(event.y) };
      persist();
    }
  }

  // ---- order: the last window touched is on top

  function touch(entry) {
    if (!entry.node) return;
    top += 1;
    entry.z = top;
    entry.node.style.zIndex = String(top);
  }

  // ---- moving: from the title bar or the bar with the pointer, from an own-chrome widget through its drag messages

  function beginDrag(entry, point, via, pointerId = null) {
    if (drag) endDrag(false);
    touch(entry);
    const shield = element(document, "div", { class: "w-capture", "data-widget-capture": "true" });
    drag = { entry, via, startX: point.x, startY: point.y, originX: entry.x, originY: entry.y, moved: false, shield };
    shield.addEventListener("pointermove", (event) => moveDrag({ x: event.clientX, y: event.clientY }, "pointer"));
    shield.addEventListener("pointerup", () => endDrag(true));
    shield.addEventListener("pointercancel", () => endDrag(true));
    layer.append(shield);
    if (pointerId !== null) { try { shield.setPointerCapture?.(pointerId); } catch { /* The shield still covers the layer. */ } }
  }

  function moveDrag(point, via) {
    if (!drag || drag.via !== via) return;
    const dx = point.x - drag.startX;
    const dy = point.y - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_SLOP) return;
    const { entry } = drag;
    if (!drag.moved) { drag.moved = true; toggleClass(entry.node, "lift", true); }
    const next = bounded(entry, drag.originX + dx, drag.originY + dy);
    entry.x = next.x;
    entry.y = next.y;
    placeNode(entry);
  }

  function endDrag(commit) {
    if (!drag) return;
    const { entry, moved, shield } = drag;
    drag = null;
    shield.remove?.();
    if (entry.node) toggleClass(entry.node, "lift", false);
    if (!commit) return;
    // A press and release on the bar without moving restores the window.
    if (!moved && entry.minimized && !ownChrome(entry)) restore(entry);
    else persist();
  }

  function widgetDrag(entry, move) {
    const point = { x: move.screenX, y: move.screenY };
    if (move.phase === "start") beginDrag(entry, point, "message");
    else if (move.phase === "move") moveDrag(point, "message");
    else if (drag?.via === "message" && drag.entry === entry) endDrag(true);
  }

  function pointerDown(entry, event) {
    touch(entry);
    if (ownChrome(entry)) return;
    if (event.button !== undefined && event.button !== 0) return;
    const grabbed = entry.minimized || inside(event.target, entry.titleBar, entry.node);
    if (!grabbed || onControl(event.target, entry.node)) return;
    beginDrag(entry, { x: event.clientX, y: event.clientY }, "pointer", event.pointerId ?? null);
    event.preventDefault?.();
  }

  // ---- opening

  function build(entry) {
    const node = element(document, "div", { class: "w-win", tabindex: "-1" });
    entry.node = node;
    entry.headHost = element(document, "div", { class: "w-headhost" });
    entry.body = element(document, "div", { class: "w-body" });
    node.append(entry.headHost, entry.body);
    node.addEventListener("pointerdown", (event) => pointerDown(entry, event), true);
    node.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !entry.minimized) { event.preventDefault?.(); minimize(entry); }
    });
    layer.append(node);
  }

  function create(data, place) {
    const widget = floatingOptions(data.widget);
    const key = `${data.chatId}:${data.id}`;
    // A new entry for a closed key continues the same clock for this layer's lifetime.
    const clock = clocks.get(key) ?? { count: 0, at: { file: 0, grant: 0, address: 0 } };
    clocks.set(key, clock);
    clock.at.file = ++clock.count;
    const entry = {
      key, clock, chatId: data.chatId, assetId: data.assetId, id: data.id, label: String(data.label ?? "").slice(0, 60) || data.id, widget,
      x: 0, y: 0, minimized: data.minimized === true, detached: data.detached === true, barText: typeof data.barText === "string" ? data.barText : "",
      desk: data.desk ?? null, z: 0, state: "loading", fallback: false, declared: false, iframe: null, connection: null, node: null, body: null, headHost: null, ctl: null, titleBar: null,
      holder: null, timer: null, waited: false, removed: false, states: new Map(),
      hash: typeof data.hash === "string" && HASH.test(data.hash) ? data.hash : null, access: null, minted: null, strip: null, stripHeight: 0, menu: null, subject: null, unwatch: null,
      line: createLine(), applied: 0, owed: null, desktopWindow: null, shown: null,
      get token() { return this.desktopWindow?.closing ? null : this.desktopWindow?.token ?? null; },
    };
    resetStates(entry);
    watch(entry);
    top += 1;
    entry.z = top;
    entries.set(entry.key, entry);
    const spot = place ?? { x: data.x, y: data.y };
    if (entry.detached) { entry.x = spot.x; entry.y = spot.y; return entry; }
    build(entry);
    const next = bounded(entry, spot.x, spot.y);
    entry.x = next.x;
    entry.y = next.y;
    render(entry);
    queueStart(entry);
    return entry;
  }

  function sendDesktop(target, kind, fields, at) {
    const { api, token, told } = target;
    const message = { ...fields, token };
    if (typeof api?.held === "function") {
      message.at = { ...at, grant: at === target.goneAt ? at.grant : told?.grant ?? at.grant };
      if (told?.cut) message.dropBefore = told.cut;
      if (told?.count) message.count = told.count;
    }
    if (kind === "detach") return api.detach(message);
    if (kind === "reload") return api.reload(message);
    return api?.held?.(message);
  }

  function sendHeld(target, assetId, at) {
    try {
      const sent = sendDesktop(target, "held", { key: target.key, assetId }, at);
      if (typeof sent?.catch === "function") sent.catch(() => {});
    } catch { /* The address carries the ledger again if a notice is lost. */ }
  }

  function tellHost(entry) {
    if (entry.token) sendHeld(entry.desktopWindow, entry.removed ? null : entry.assetId, entry.clock.at);
  }

  // A window the layer starts taking down is shown no more, whatever the desktop answers to the close.
  function tellGone(target) {
    const clock = clocks.get(target.key);
    // A late open can be cleaned up after the same key has already reopened.
    if (!target.goneAt) {
      clock.at.file = ++clock.count;
      target.goneAt = { ...clock.at, grant: target.told?.grant ?? clock.at.grant };
    }
    sendHeld(target, null, target.goneAt);
  }

  function version(entry, item) {
    (entry.departedFiles ??= new Set()).add(entry.assetId);
    entry.assetId = item.assetId;
    entry.clock.at.file = ++entry.clock.count;
    tellHost(entry);
    entry.label = String(item.label ?? "").slice(0, 60) || entry.id;
    entry.widget = floatingOptions(item.widget);
    entry.hash = typeof item.hash === "string" && HASH.test(item.hash) ? item.hash : null;
    entry.strip?.dispose();
    entry.strip = null;
    entry.stripHeight = 0;
    watch(entry);
    entry.barText = "";
    entry.fallback = false;
    entry.declared = false;
    resetStates(entry);
    entry.line.push("version", (op) => {
      if (settled(entry)) return;
      entry.owed = null;
      if (!entry.detached) clampEntry(entry);
      return refresh(entry, op);
    });
  }

  // A floating widget of a message that arrived while the app is open. The same widget id in the same chat is the same window: its
  // frame loads the new file, and the window keeps its place and whether it is minimized.
  function arrive(chatId, items) {
    if (disposed || typeof chatId !== "string" || !chatId) return;
    for (const item of items ?? []) {
      if (!item || typeof item.assetId !== "string" || !ASSET.test(item.assetId) || typeof item.id !== "string" || !WIDGET_ID.test(item.id)) continue;
      const known = entries.get(`${chatId}:${item.id}`);
      if (known) {
        if (known.assetId !== item.assetId) version(known, item);
        touch(known);
        continue;
      }
      if (entries.size >= WINDOWS_MAX) continue;
      create({ chatId, assetId: item.assetId, id: item.id, label: item.label, widget: item.widget, hash: item.hash }, openingPlace(floatingOptions(item.widget)));
    }
    persist();
  }

  // A window kept by the last session does not carry its package's hash (the saved set does not change); the parts of the messages
  // the app reads do. A window whose widget turns up in one learns it, and from then on it can be asked about the internet.
  function know(chatId, items) {
    if (disposed || typeof chatId !== "string") return;
    for (const item of items ?? []) {
      if (!item || typeof item.hash !== "string" || !HASH.test(item.hash)) continue;
      const entry = entries.get(`${chatId}:${item.id}`);
      if (!entry || entry.removed || entry.assetId !== item.assetId) continue;
      if (entry.hash !== item.hash) {
        entry.hash = item.hash;
        watch(entry);
        if (displayedFile(entry) !== entry.assetId) continue;
        if (entry.access && !entry.detached) ensureStrip(entry);
        if (entry.owed) {
          const { answer, mark } = entry.owed;
          entry.owed = null;
          if (!entry.line.has("access")) access(entry, entry.assetId, answer, mark);
        }
      } else entry.strip?.sync();
    }
  }

  // The windows kept by the last session, drawn again. A detached widget is not drawn: in the desktop app it is taken to the desktop
  // again, and elsewhere it is only remembered.
  function restoreSaved() {
    for (const item of stored()) if (!entries.has(`${item.chatId}:${item.id}`)) create(item);
    cascade = shown().length;
    persist();
    if (desktop()) {
      for (const entry of entries.values()) {
        if (entry.detached) entry.line.push("restore", (op) => {
          if (entry.detached && !settled(entry)) return refresh(entry, op);
        });
      }
    }
  }

  function onResize() {
    for (const entry of shown()) clampEntry(entry);
    persist();
  }

  // Focus moving into a frame is the person using the widget: that window is the last touched. The page sees no click inside it.
  function onBlur() {
    const active = document.activeElement;
    if (!active) return;
    for (const entry of shown()) if (entry.iframe === active) touch(entry);
  }

  window.addEventListener("resize", onResize);
  window.addEventListener("blur", onBlur);
  let unsubscribe = null;
  try { unsubscribe = desktop()?.onEvent?.(onDesktopEvent) ?? null; } catch { unsubscribe = null; }

  return {
    element: layer,
    arrive,
    know,
    restore: restoreSaved,
    resize: onResize,
    // The labels are written when a bar is drawn; a change of language draws them again.
    relabel() {
      const now = host.language?.() ?? "en";
      // A strip is drawn again when the language or what the page may change is not what it was drawn with.
      for (const entry of shown()) entry.strip?.sync();
      if (now === language) return;
      language = now;
      for (const entry of shown()) { drawHead(entry); paintBody(entry); }
    },
    has: (key) => entries.has(key),
    entry: (key) => entries.get(key) ?? null,
    records: () => [...entries.values()].sort((a, b) => a.z - b.z).map(record),
    windows: () => shown(),
    close: (key) => { const entry = entries.get(key); if (entry) close(entry); },
    minimize: (key) => { const entry = entries.get(key); if (entry) minimize(entry); },
    restoreWindow: (key) => { const entry = entries.get(key); if (entry) restore(entry); },
    dispose() {
      if (disposed) return;
      disposed = true;
      try { unsubscribe?.(); } catch { /* The bridge is gone with the page. */ }
      tipper.hide();
      window.removeEventListener?.("resize", onResize);
      window.removeEventListener?.("blur", onBlur);
      for (const entry of entries.values()) { entry.removed = true; entry.line.end(); dropFrame(entry); entry.unwatch?.(); entry.unwatch = null; entry.strip?.dispose(); }
      entries.clear();
      layer.remove?.();
    },
  };
}
