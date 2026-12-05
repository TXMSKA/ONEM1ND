// The page of a widget detached to the desktop. The desktop app opens a transparent window over everything else, 24 px larger than the
// container on every side, and loads this page in it. The page draws the container the app draws (or none, for a widget with its own
// chrome) with Attach where the app has Detach, mounts the widget's frame, and speaks to the main process only through the window's
// preload. It holds no credential and never calls the API: the frame address in its spec is the one-time address the app minted.
import { text } from "./i18n.mjs";
import {
  CONTROLS_WAIT_MS, DRAG_SLOP, bodyHolder, checkedControls, clear, containerSize, controlStates, createTip, layoutFrame, paintHead, toggleClass,
} from "./widget-chrome.mjs";
import { BAR_MAX, LOOK_TOKENS, connectWidget, createWidgetFrame } from "./widgets.mjs";

export const MARGIN = 24;

const whole = (value, fallback, min, max) => (Number.isInteger(value) && value >= min && value <= max ? value : fallback);

// `bridge` is what the window's preload exposes as `onem1ndWidgetWindow`; `options` are for tests (a different wait for the buttons).
export function createWidgetPage(document, bridge, options = {}) {
  const window = options.window ?? document.defaultView;
  const root = document.getElementById("widget-root");
  let disposed = false;
  let page = null;
  let unframe = null;
  let undrop = null;

  function stopFrames() {
    try { unframe?.(); } catch { /* The bridge is gone with the page. */ }
    unframe = null;
    try { undrop?.(); } catch { /* The bridge is gone with the page. */ }
    undrop = null;
  }

  function newerFrame(frame, current) {
    if (current?.addressAt == null) return true;
    // A reload without stamps can change a numbered record's URL at its existing stamp.
    if (frame.addressAt === current.addressAt) return frame.frameUrl !== current.frameUrl;
    return frame.addressAt > current.addressAt;
  }

  async function start() {
    if (disposed) return null;
    let latest;
    const pending = new Map();
    let dropBefore = 0;
    const allowed = frame => !dropBefore || frame.addressAt >= dropBefore;
    const drop = (before) => {
      if (disposed || !Number.isSafeInteger(before) || before <= dropBefore) return;
      dropBefore = before;
      if (page?.entry.iframe && latest && allowed(latest)) return;
      page?.dropFrame();
    };
    const receive = (frame) => {
      if (disposed || typeof frame?.frameUrl !== "string" || !Number.isSafeInteger(frame.load) || frame.load < 1 || !allowed(frame)) return;
      if (!page) {
        if (newerFrame(frame, pending.get(frame.load))) pending.set(frame.load, frame);
        return;
      }
      if (frame.load !== page.spec.load || !newerFrame(frame, latest)) return;
      latest = frame;
      page.mount(frame.frameUrl, frame.addressAt);
    };
    if (typeof bridge.onFrame === "function") unframe = bridge.onFrame(receive);
    if (typeof bridge.onDrop === "function") undrop = bridge.onDrop(drop);
    let spec;
    try { spec = await bridge.spec(); } catch { /* The window may have closed. */ }
    if (disposed || !spec || typeof spec !== "object") {
      stopFrames();
      return null;
    }
    page = build(spec);
    if (Number.isSafeInteger(spec.dropBefore)) dropBefore = Math.max(dropBefore, spec.dropBefore);
    const early = pending.get(spec.load);
    pending.clear();
    latest = early && spec.addressAt != null && newerFrame(early, spec) ? early : spec;
    if (allowed(latest)) page.mount(latest.frameUrl, latest.addressAt);
    else page.dropFrame();
    // Without stamps the spec mounts first. Its one-time URL may already include the early reload.
    if (early && spec.addressAt == null && early.frameUrl !== spec.frameUrl) receive(early);
    return page;
  }

  function build(spec) {
    let seq = 0;
    function report(address) {
      if (!Number.isSafeInteger(spec.load)) return;
      const mark = { load: spec.load, seq: ++seq };
      if (address !== undefined) mark.address = address;
      try { bridge.mounted?.(mark); } catch { /* The window is going away. */ }
    }

    const margin = whole(spec.margin, MARGIN, 0, 200);
    const t = (key) => text(spec.language === "es" ? "es" : "en", key);
    document.documentElement.lang = spec.language === "es" ? "es" : "en";
    // The look of the app, so the container and the widget match the window it came from.
    for (const [name, variable] of Object.entries(LOOK_TOKENS)) {
      const value = spec.look?.[name];
      if (typeof value === "string" && value) document.documentElement.style.setProperty(variable, value);
    }
    const widget = {
      chrome: spec.chrome === "own" ? "own" : "default",
      width: spec.width, height: spec.height, barWidth: spec.barWidth, barHeight: spec.barHeight,
      controls: spec.chrome === "own" ? [] : checkedControls(spec.controls),
    };
    const entry = {
      key: `${spec.chatId}:${spec.id}`, label: String(spec.label || spec.id).slice(0, 60), widget, minimized: spec.minimized === true,
      barText: typeof spec.barText === "string" ? spec.barText.slice(0, BAR_MAX) : "", fallback: false, declared: false, waited: false, state: "loading",
      iframe: null, connection: null, holder: null, timer: null, states: controlStates(widget.controls),
    };
    const node = document.createElement("div");
    const headHost = document.createElement("div");
    const body = document.createElement("div");
    headHost.className = "w-headhost";
    body.className = "w-body";
    node.append(headHost, body);
    node.setAttribute("tabindex", "-1");
    clear(root);
    root.append(node);
    const tipper = createTip(document, root, () => ({ width: Number(window.innerWidth) || 0, height: Number(window.innerHeight) || 0 }));

    const own = () => entry.widget.chrome === "own" && !entry.fallback;
    const sizeNow = () => containerSize({ chrome: widget.chrome, minimized: entry.minimized, fallback: entry.fallback, framed: Boolean(entry.iframe), ...widget });

    // ---- what the main process is told about the pointer: over the container, the window takes it; over the margin, it does not
    let inside = false;
    const hit = (value) => {
      if (value === inside) return;
      inside = value;
      try { bridge.hit(value); } catch { /* The window is going away. */ }
    };
    node.addEventListener("pointerenter", () => hit(true));
    node.addEventListener("pointerleave", () => { if (!drag) hit(false); });
    // The frame takes the pointer while it is over the widget, so the page also checks where the pointer is whenever it sees it.
    document.addEventListener("pointermove", (event) => {
      const box = node.getBoundingClientRect?.();
      if (!box || !Number.isFinite(event.clientX)) return;
      hit(drag ? true : event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom);
    });

    // ---- drawing, as the layer in the app draws a window
    function place() {
      const size = sizeNow();
      Object.assign(node.style, { left: `${margin}px`, top: `${margin}px`, width: `${size.width}px`, height: `${size.height}px` });
    }

    function windowButtons() {
      const buttons = [];
      if (entry.minimized) buttons.push({ name: "restore", label: t("widgetRestore"), glyph: "restore", action: () => restore() });
      else buttons.push({ name: "minimize", label: t("widgetMinimize"), glyph: "minimize", action: () => minimize() });
      buttons.push({ name: "attach", label: t("widgetAttach"), glyph: "attach", tip: t("widgetAttachApp"), action: () => attach() });
      buttons.push({ name: "close", label: t("widgetClose"), glyph: "close", action: () => close() });
      return buttons;
    }

    function drawHead() {
      tipper.hide();
      clear(headHost);
      entry.ctl = null;
      entry.titleBar = null;
      if (own()) return;
      const { titleBar, ctl } = paintHead(document, headHost, {
        key: entry.key, label: entry.label, minimized: entry.minimized, barText: entry.barText, controls: widget.controls, states: entry.states,
        post: (message) => entry.connection?.post(message), buttons: windowButtons(), tipper,
      });
      entry.titleBar = titleBar;
      entry.ctl = ctl;
    }

    function drawBody() {
      entry.holder?.remove?.();
      entry.holder = null;
      if (own()) return;
      entry.holder = bodyHolder(document, t, entry.state);
      if (entry.holder) body.append(entry.holder);
    }

    function render() {
      const ownNow = own();
      node.className = ownNow ? "w-win w-own" : entry.minimized ? "w-min" : "w-win";
      if (drag?.moved) toggleClass(node, "lift", true);
      node.setAttribute("data-widget-window", entry.key);
      node.setAttribute("data-state", entry.minimized ? "minimized" : "expanded");
      node.setAttribute("data-chrome", ownNow ? "own" : "default");
      node.setAttribute("data-widget-load", entry.state);
      node.setAttribute("role", "group");
      node.setAttribute("aria-label", entry.label);
      body.className = ownNow ? "w-body w-bare" : "w-body";
      drawHead();
      layoutFrame(entry.iframe, { own: ownNow, fallback: entry.fallback, minimized: entry.minimized, ready: entry.state === "ready", widget });
      drawBody();
      place();
    }

    // The window follows the container: when its size changes the main process sizes the window around it.
    function resizeWindow() {
      const size = sizeNow();
      try { bridge.resize(size.width, size.height); } catch { /* The window is going away. */ }
    }

    // ---- states
    function setState(minimized) {
      if (entry.minimized === minimized) return;
      entry.minimized = minimized;
      render();
      resizeWindow();
      try { if (minimized) bridge.minimize(); else bridge.restore(); } catch { /* The window is going away. */ }
      entry.connection?.post({ type: "state", state: minimized ? "minimized" : "expanded", detached: true });
    }
    function minimize() { setState(true); }
    function restore() { setState(false); }
    function attach() { try { bridge.attach(); } catch { /* The window is going away. */ } }
    function close() { try { bridge.close(); } catch { /* The window is going away. */ } }

    // ---- the frame
    function ready() {
      entry.state = "ready";
      render();
      // The wait starts at the first ready of a frame and is never restarted by another one.
      if (widget.chrome === "own" && !entry.fallback && !entry.declared && !entry.waited) {
        entry.waited = true;
        entry.timer = window.setTimeout(() => {
          entry.timer = null;
          if (!entry.declared && !disposed) fallback();
        }, options.controlsWait ?? CONTROLS_WAIT_MS);
      }
    }

    // No complete declaration of the buttons: the container is drawn around the widget, as in the app.
    function fallback() {
      if (entry.fallback) return;
      entry.fallback = true;
      render();
      resizeWindow();
    }

    function removeFrame() {
      window.clearTimeout(entry.timer);
      entry.timer = null;
      entry.connection?.dispose();
      entry.connection = null;
      entry.iframe?.remove?.();
      entry.iframe = null;
    }

    function dropFrame() {
      removeFrame();
      report();
    }

    function controlState(change) {
      const state = entry.states.get(change.id);
      const control = widget.controls.find((item) => item.id === change.id);
      if (!state || !control) return;
      if (control.kind === "toggle") state.selected = change.selected;
      if (control.kind === "select") { if (control.options.includes(change.text)) state.text = change.text; } else if (change.text) state.text = change.text;
      drawHead();
      try { bridge.controlState(change); } catch { /* The window is going away. */ }
    }

    // ---- moving the whole window: from the title bar or the bar, and from an own-chrome widget through its drag messages
    let drag = null;

    function beginDrag(point, via, pointerId = null) {
      drag = { via, startX: point.x, startY: point.y, lastX: point.x, lastY: point.y, moved: false, pointerId };
      hit(true);
      if (pointerId !== null) { try { node.setPointerCapture?.(pointerId); } catch { /* Moves still arrive while the pointer is over the page. */ } }
    }

    function moveDrag(point, via) {
      if (!drag || drag.via !== via) return;
      if (!drag.moved) {
        if (Math.hypot(point.x - drag.startX, point.y - drag.startY) < DRAG_SLOP) return;
        drag.moved = true;
        toggleClass(node, "lift", true);
      }
      const dx = point.x - drag.lastX;
      const dy = point.y - drag.lastY;
      drag.lastX = point.x;
      drag.lastY = point.y;
      if (dx || dy) { try { bridge.move(dx, dy); } catch { /* The window is going away. */ } }
    }

    function endDrag(commit) {
      if (!drag) return;
      const { moved, pointerId } = drag;
      drag = null;
      toggleClass(node, "lift", false);
      if (pointerId !== null) { try { node.releasePointerCapture?.(pointerId); } catch { /* Already released. */ } }
      // A press and release on the bar without moving restores it.
      if (commit && !moved && entry.minimized && !own()) restore();
    }

    function widgetDrag(move) {
      const point = { x: move.screenX, y: move.screenY };
      if (move.phase === "start") beginDrag(point, "message");
      else if (move.phase === "move") moveDrag(point, "message");
      else if (drag?.via === "message") endDrag(true);
    }

    const onControl = (target) => {
      for (let current = target; current && current !== node; current = current.parentNode) {
        if (["BUTTON", "SELECT", "INPUT", "A", "TEXTAREA", "OPTION", "LABEL"].includes(String(current.tagName ?? "").toUpperCase())) return true;
      }
      return false;
    };
    const inTitle = (target) => {
      for (let current = target; current && current !== node; current = current.parentNode) if (current === entry.titleBar) return true;
      return false;
    };

    node.addEventListener("pointerdown", (event) => {
      if (own()) return;
      if (event.button !== undefined && event.button !== 0) return;
      if (!(entry.minimized || inTitle(event.target)) || onControl(event.target)) return;
      beginDrag({ x: event.screenX, y: event.screenY }, "pointer", event.pointerId ?? null);
      event.preventDefault?.();
    }, true);
    node.addEventListener("pointermove", (event) => moveDrag({ x: event.screenX, y: event.screenY }, "pointer"));
    node.addEventListener("pointerup", () => endDrag(true));
    node.addEventListener("pointercancel", () => endDrag(false));
    node.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !entry.minimized) { event.preventDefault?.(); minimize(); }
    });

    // ---- mount the widget: the frame of the spec, and a new one when the app window says what the person allowed changed
    function mount(url, addressAt) {
      const wasFallback = entry.fallback;
      removeFrame();
      entry.state = "loading";
      entry.fallback = false;
      entry.declared = false;
      entry.waited = false;
      const frame = createWidgetFrame(document, { url, title: entry.label });
      entry.iframe = frame;
      entry.connection = connectWidget(window, frame, {
        config: () => ({ display: "floating", state: entry.minimized ? "minimized" : "expanded", detached: true, language: spec.language === "es" ? "es" : "en", chrome: widget.chrome }),
        now: options.now,
        timeout: options.timeout,
        ready: () => { if (!disposed) ready(); },
        failed: () => {
          if (disposed) return;
          dropFrame();
          attach();
        },
        // The window has the size it was given; the height the document reports is not used.
        size: () => {},
        send: (body) => { try { bridge.send(body); } catch { /* The window is going away. */ } },
        bar: (value) => {
          entry.barText = value;
          if (entry.minimized) drawHead();
          try { bridge.bar(value); } catch { /* The window is going away. */ }
        },
        // A detached widget was detachable, so it keeps its own design only when it declares detach (attach, here) with minimize and close.
        controls: (declared) => {
          if (!(declared.minimize && declared.close && declared.detach)) return;
          entry.declared = true;
          window.clearTimeout(entry.timer);
          entry.timer = null;
        },
        minimize: () => minimize(),
        restore: () => restore(),
        // Escape the widget did not use minimizes the window, whatever its design, as in the app's layer.
        escape: () => { if (!entry.minimized) minimize(); },
        close: () => close(),
        detach: () => {},
        attach: () => attach(),
        drag: (move) => widgetDrag(move),
        controlState: (change) => controlState(change),
        // The right-click menu is the main process's: a native menu on this window. A widget's own item comes back to the frame;
        // Permissions and Export are handed to the app window, which draws the dialog and saves the file.
        menu: async (point) => {
          if (typeof bridge.menu !== "function") return;
          let answer;
          try { answer = await bridge.menu({ items: point.items, labels: { permissions: t("widgetPermissions"), export: t("widgetExport") } }); } catch { return; }
          if (!disposed && answer?.kind === "item" && typeof answer.id === "string") entry.connection?.selectMenu(answer.id);
        },
      });
      body.append(frame);
      render();
      if (wasFallback) resizeWindow();
      if (Number.isSafeInteger(addressAt) && addressAt >= 0) report(addressAt);
    }
    render();

    return {
      entry, node, spec,
      minimize, restore, attach, close, mount, dropFrame,
      unframe: stopFrames,
      hit: () => inside,
      dragging: () => Boolean(drag),
    };
  }

  return {
    start,
    page: () => page,
    dispose() {
      disposed = true;
      stopFrames();
      page?.entry.connection?.dispose();
      window.clearTimeout(page?.entry.timer);
    },
  };
}

// In the window the desktop app opens, the preload has put the bridge on the page; elsewhere this module only exports.
if (typeof window !== "undefined" && window.onem1ndWidgetWindow && window.document?.getElementById?.("widget-root")) {
  void createWidgetPage(window.document, window.onem1ndWidgetWindow).start();
}
