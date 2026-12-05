// The container a widget lives in, drawn the same way in the app window (widget-windows.mjs) and in a window over the desktop
// (widget-window.mjs): the title bar and the minimized bar, the controls of the widget, the buttons, the placeholder states, the
// size of the whole and the tooltip. Nothing here knows about the layer, the channel or the desktop.
import { WIDGET_ICON_NAMES, element, hasIcon, icon } from "./components.mjs";
import { CONTROL_TEXT_MAX } from "./widgets.mjs";

// The default container: its minimized bar, the title bar, the border and the padding around the frame.
export const BAR_WIDTH = 330;
export const BAR_HEIGHT = 40;
export const TITLE_HEIGHT = 40;
export const FRAME_PADDING = 12;
export const FRAME_BORDER = 1;
export const TIP_GAP = 12;
export const TIP_EDGE = 4;
export const CONTROLS_WAIT_MS = 3000;
export const DRAG_SLOP = 4;
export const CONTROLS_MAX = 6;

const WIDGET_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const KINDS = ["button", "toggle", "select"];
const ICON_NAMES = new Set(WIDGET_ICON_NAMES);

export function words(id) {
  const text = String(id).replace(/-/g, " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// The controls of a default title bar as the service stored them, checked again: the view never trusts what it is given.
export function checkedControls(list) {
  if (!Array.isArray(list)) return [];
  const known = new Set();
  const controls = [];
  for (const item of list) {
    if (controls.length >= CONTROLS_MAX) break;
    if (!item || typeof item !== "object" || typeof item.id !== "string" || !WIDGET_ID.test(item.id) || known.has(item.id) || !KINDS.includes(item.kind)) continue;
    const glyph = typeof item.icon === "string" && ICON_NAMES.has(item.icon) && hasIcon(item.icon) ? item.icon : null;
    const label = typeof item.text === "string" ? item.text.slice(0, CONTROL_TEXT_MAX) : "";
    const options = item.kind === "select" && Array.isArray(item.options) ? item.options.filter((value) => typeof value === "string" && value && value.length <= 40).slice(0, 8) : [];
    if (item.kind === "select" && !options.length) continue;
    if (item.kind !== "select" && !glyph && !label) continue;
    known.add(item.id);
    controls.push({ id: item.id, kind: item.kind, icon: glyph, text: label, selected: item.selected === true, options });
  }
  return controls;
}

// What a control shows before the widget changes it: a select its first option unless its text names one.
export function controlStates(controls) {
  const states = new Map();
  for (const control of controls) {
    const text = control.kind === "select" ? (control.options.includes(control.text) ? control.text : control.options[0]) : control.text;
    states.set(control.id, { selected: control.selected, text });
  }
  return states;
}

export function clear(node) {
  node.textContent = "";
}

export function toggleClass(node, name, on) {
  const names = String(node.className ?? "").split(/\s+/).filter(Boolean).filter((item) => item !== name);
  if (on) names.push(name);
  node.className = names.join(" ");
}

// The size of the whole container. `own` is a widget that draws all of it; `fallback` is one that did not declare its buttons in
// time, so the container is drawn around its frame at the frame's size. `extra` is the height of the strip under the frame (the
// request for the internet): the window grows by it and the frame keeps its size. A minimized window has no strip.
export function containerSize({ chrome, minimized, fallback, framed, width, height, barWidth, barHeight, extra = 0 }) {
  const own = chrome === "own" && !fallback;
  if (own) return minimized ? { width: barWidth, height: barHeight } : { width, height: height + extra };
  if (minimized) return { width: BAR_WIDTH, height: BAR_HEIGHT };
  if (fallback && framed) return { width: width + 2 * (FRAME_PADDING + FRAME_BORDER), height: height + TITLE_HEIGHT + 2 * (FRAME_PADDING + FRAME_BORDER) + extra };
  return { width, height: height + extra };
}

// The frame's box in its container. A widget with its own chrome, or one wrapped by the fallback, has the frame at its size.
// `fixed` is the size in pixels a default container gives the frame when the window is smaller than its container: the frame keeps the
// size the widget declared and the body scrolls.
export function layoutFrame(frame, { own, fallback, minimized, ready, widget, fixed = null }) {
  if (!frame) return;
  const { style } = frame;
  style.visibility = ready ? "" : "hidden";
  if (own || fallback) {
    const small = own && minimized;
    Object.assign(style, { position: "static", left: "", top: "", width: `${small ? widget.barWidth : widget.width}px`, height: `${small ? widget.barHeight : widget.height}px` });
  } else if (fixed) {
    Object.assign(style, { position: "absolute", left: `${FRAME_PADDING}px`, top: `${FRAME_PADDING}px`, width: `${fixed.width}px`, height: `${fixed.height}px` });
  } else {
    Object.assign(style, { position: "absolute", left: `${FRAME_PADDING}px`, top: `${FRAME_PADDING}px`, width: `calc(100% - ${2 * FRAME_PADDING}px)`, height: `calc(100% - ${2 * FRAME_PADDING}px)` });
  }
}

// The loading placeholder or the failed line that fills the body of a default container; null when the widget is shown.
export function bodyHolder(document, t, state) {
  if (state === "loading") {
    const bars = [92, 74, 58].map((share) => { const bar = element(document, "i"); bar.style.width = `${share}%`; return bar; });
    return element(document, "div", { class: "w-load", role: "status", "data-widget-state": "loading" },
      element(document, "span", { class: "w-load-t" }, element(document, "span", { class: "w-spin", "aria-hidden": "true" }), t("widgetLoading")), ...bars);
  }
  if (state === "failed") return element(document, "p", { class: "w-fail", role: "status", "data-widget-state": "failed" }, icon(document, "alert"), t("widgetFailed"));
  return null;
}

// ---- the tooltip: a short label by a button, over everything else, never taking the pointer

// Below the button when it fits in `bounds`, else above it, else beside it, as far inside as the bounds allow.
export function tipPlace(anchor, size, bounds) {
  const fits = (x, y) => x >= TIP_EDGE && y >= TIP_EDGE && x + size.width <= bounds.width - TIP_EDGE && y + size.height <= bounds.height - TIP_EDGE;
  const middle = anchor.left + anchor.width / 2 - size.width / 2;
  const clampX = (x) => Math.max(TIP_EDGE, Math.min(bounds.width - size.width - TIP_EDGE, x));
  const candidates = [
    [clampX(middle), anchor.top + anchor.height + TIP_GAP],
    [clampX(middle), anchor.top - TIP_GAP - size.height],
    [anchor.left - 8 - size.width, anchor.top + anchor.height / 2 - size.height / 2],
    [anchor.left + anchor.width + 8, anchor.top + anchor.height / 2 - size.height / 2],
  ];
  const found = candidates.find(([x, y]) => fits(x, y)) ?? candidates[0];
  return { x: Math.round(Math.max(0, found[0])), y: Math.round(Math.max(0, found[1])) };
}

export function createTip(document, parent, bounds) {
  let node = null;
  const hide = () => {
    node?.remove?.();
    node = null;
  };
  return {
    hide,
    node: () => node,
    show(anchor, label) {
      hide();
      node = element(document, "span", { class: "w-tip", role: "tooltip", "data-name": "Tooltip", text: label });
      parent.append(node);
      const box = anchor.getBoundingClientRect?.();
      const size = node.getBoundingClientRect?.();
      if (!box || !size || !size.width) return;
      const spot = tipPlace({ left: box.left, top: box.top, width: box.width, height: box.height }, { width: size.width, height: size.height }, bounds());
      Object.assign(node.style, { left: `${spot.x}px`, top: `${spot.y}px` });
    },
  };
}

// ---- buttons and controls

// A button of the title bar or the minimized bar. With a `tip`, the label shows in the tooltip and not in the browser's own.
export function windowButton(document, { name, label, glyph, action, tip }, tipper) {
  const button = element(document, "button", {
    type: "button", class: "w-wb", "aria-label": label, ...(tip ? {} : { title: label }), "data-widget-action": name,
    onclick: (event) => { tipper?.hide(); return action(event); },
  }, icon(document, glyph));
  if (tip && tipper) {
    button.addEventListener("pointerenter", () => tipper.show(button, tip));
    button.addEventListener("focus", () => tipper.show(button, tip));
    button.addEventListener("pointerleave", () => tipper.hide());
    button.addEventListener("blur", () => tipper.hide());
  }
  return button;
}

function controlNode(document, control, states, repaint, post) {
  const state = states.get(control.id);
  const label = state.text || control.text || words(control.id);
  if (control.kind === "select") {
    const wrap = element(document, "label", { class: "w-cb txt sel", "data-widget-control": control.id, "data-kind": "select" });
    if (control.icon) wrap.append(icon(document, control.icon));
    wrap.append(element(document, "span", { text: state.text }));
    // The list of choices is the browser's own select, laid over the control and drawn invisible.
    const select = element(document, "select", {
      class: "w-sel", "aria-label": control.text || words(control.id),
      onchange: (event) => {
        const value = String(event?.target?.value ?? select.value ?? "");
        if (!control.options.includes(value)) return;
        state.text = value;
        repaint();
        post({ type: "control", id: control.id, value });
      },
    });
    for (const option of control.options) select.append(element(document, "option", { value: option, text: option }));
    select.value = state.text;
    wrap.append(select);
    return wrap;
  }
  const toggle = control.kind === "toggle";
  const button = element(document, "button", {
    type: "button", class: `w-cb${state.text ? " txt" : ""}${toggle && state.selected ? " sel" : ""}`, "aria-label": label, title: label,
    "data-widget-control": control.id, "data-kind": control.kind, ...(toggle ? { "aria-pressed": String(state.selected) } : {}),
    onclick: () => {
      if (toggle) {
        state.selected = !state.selected;
        repaint();
        post({ type: "control", id: control.id, value: state.selected });
      } else post({ type: "control", id: control.id, value: true });
    },
  });
  if (control.icon) button.append(icon(document, control.icon));
  if (state.text) button.append(element(document, "span", { text: state.text }));
  return button;
}

// The widget's own controls in the middle of the title bar. A press changes what is drawn and tells the widget.
export function paintControls(document, holder, controls, states, post) {
  clear(holder);
  const repaint = () => paintControls(document, holder, controls, states, post);
  for (const control of controls) holder.append(controlNode(document, control, states, repaint, post));
}

// The title bar, or the minimized bar, inside `host`. `buttons` are the specs of the window buttons in order; `post` sends a message
// to the widget. Returns the title bar and the holder of the controls (null for a bar).
export function paintHead(document, host, { key, label, minimized, barText, controls, states, post, buttons, tipper }) {
  const glyph = icon(document, "widget");
  const name = element(document, "span", { class: "w-name", text: label });
  const space = element(document, "span", { class: "w-sp" });
  const wc = element(document, "span", { class: "w-wc" }, ...buttons.map((spec) => windowButton(document, spec, tipper)));
  if (minimized) {
    host.append(glyph, name, ...(barText ? [element(document, "span", { class: "w-bar-t", text: barText })] : []), space, wc);
    return { titleBar: null, ctl: null };
  }
  const ctl = element(document, "span", { class: "w-ctl", "data-name": "Controls of the widget" });
  paintControls(document, ctl, controls, states, post);
  const titleBar = element(document, "div", { class: "w-tb", "data-widget-title": key }, glyph, name, space, ctl, wc);
  host.append(titleBar);
  return { titleBar, ctl };
}
