import { text } from "./i18n.mjs";

const restoredOffsets = new WeakMap();

// Setting scrollTop during a repaint queues the same scroll event as moving the scrollbar.
export function restoreScrollTop(node, top) {
  if (node.scrollTop === top) return;
  const before = node.scrollTop;
  node.scrollTop = top;
  if (node.scrollTop === before) return;
  if (!restoredOffsets.has(node)) {
    node.addEventListener('scroll', () => restoredOffsets.delete(node), { once: true });
  }
  restoredOffsets.set(node, { top: node.scrollTop, left: node.scrollLeft });
}

export function isRestoredScroll(node) {
  const saved = restoredOffsets.get(node);
  return Boolean(saved && saved.top === node.scrollTop && saved.left === node.scrollLeft);
}

const LAMP = "M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9V16h7v-2.1A6 6 0 0 0 12 3z";

const ICONS = {
  map: "M9 4 3 6v14l6-2 6 2 6-2V4l-6 2zM9 4v14M15 6v14",
  // An organization chart: one box above, two below, joined by one branch.
  hierarchy: [{ tag: "rect", x: "8.5", y: "3", width: "7", height: "5.5", rx: "1.6" }, { tag: "rect", x: "2.5", y: "15.5", width: "7", height: "5.5", rx: "1.6" },
    { tag: "rect", x: "14.5", y: "15.5", width: "7", height: "5.5", rx: "1.6" }, { tag: "path", d: "M12 8.5V12M6 15.5V14a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v1.5" }],
  chats: "M5 6h14v9H8l-3 3z",
  inspector: "M4 5h16v14H4zM14 5v14",
  waiting: "M8 13V5.5a1.5 1.5 0 0 1 3 0V12M11 11V4a1.5 1.5 0 0 1 3 0v8M14 12V6.5a1.5 1.5 0 0 1 3 0V15c0 4-2.5 6-6 6",
  phone: "M7 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM10 17h4",
  devices: "M3 5h13v9H3zM6.5 18h6M9.5 14v4M18 8h3v11h-3z",
  bell: "M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4",
  plus: "M12 5v14M5 12h14",
  more: "M5 12h.1M12 12h.1M19 12h.1",
  pen: "M4 16 16 4l4 4L8 20H4z",
  check: "M5 12.5l4.5 4.5L19 7",
  folder: "M3 7V4h7l2 3h9v13H3z",
  graph: "M6 3v12M18 3a3 3 0 1 0 0 6 3 3 0 1 0 0-6M6 15a3 3 0 1 0 0 6 3 3 0 1 0 0-6M18 9a9 9 0 0 1-9 9",
  users: "M9 8a3 3 0 1 0 0 .1M3 20c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5M16.5 6.5a2.5 2.5 0 1 1 0 5M17 14.5c2.4.4 4 2.2 4 5",
  send: "M4 12 20 4l-6 16-3-7z",
  minus: "M5 12h14",
  move: "M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3",
  bulb: LAMP,
  blueprint: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  document: "M6 3h9l3 3v15H6zM15 3v4h4",
  focus: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
  settings: "M4 7h10M18 7h2M4 12h2M10 12h10M4 17h12",
  look: "M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0M12 3v18",
  close: "M6 6l12 12M18 6 6 18",
  chevron: "M6 9l6 6 6-6",
  chevronRight: "M9 6l6 6-6 6",
  alert: "M12 4 3 19h18zM12 10v4M12 16h.1",
  crown: "M3 8l4 4 5-7 5 7 4-4-2 11H5z",
  stop: "M7 7h10v10H7z",
  play: "M8 5v14l11-7z",
  person: [{ tag: "circle", cx: "12", cy: "8", r: "4" }, { tag: "path", d: "M4 21c0-4.4 3.6-8 8-8s8 3.6 8 8" }],
  adjutant: [{ tag: "circle", cx: "9", cy: "8", r: "4" }, { tag: "path", d: "M2 21c0-4 3-7 7-7s7 3 7 7" }, { tag: "path", d: "M16 11l2 2 4-4" }],
  executor: [{ tag: "rect", x: "3", y: "4", width: "18", height: "16", rx: "2" }, { tag: "path", d: "M7 9l3 3-3 3M13 15h4" }],
  genesis: LAMP,
  executive: [{ tag: "path", d: "M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12" }, { tag: "circle", cx: "16", cy: "6", r: "2" }, { tag: "circle", cx: "10", cy: "12", r: "2" }, { tag: "circle", cx: "18", cy: "18", r: "2" }],
  // The glyphs a widget's container and the controls an agent picks for its title bar are drawn with. The first group is the
  // twenty host names (play, phone, plus, minus, settings and check are above); the second the container's own buttons.
  pause: "M9 6v12M15 6v12",
  refresh: "M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6",
  desktop: "M3 5h18v11H3zM8 20h8M12 16v4",
  filter: "M4 5h16l-6 8v6l-4-2v-4z",
  clear: "M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13",
  search: "M4 11a7 7 0 1 0 14 0a7 7 0 1 0-14 0M20 20l-3.6-3.6",
  download: "M12 4v11M7.5 11 12 15.5 16.5 11M5 20h14",
  copy: "M9 9h11v11H9zM5 15V4h11",
  next: "M6 6l9 6-9 6zM18 6v12",
  prev: "M18 6 9 12l9 6zM6 6v12",
  timer: "M12 9v4l3 2M9 3h6M12 21a8 8 0 1 0 0-16a8 8 0 1 0 0 16",
  list: "M9 6h11M9 12h11M9 18h11M4 6h1M4 12h1M4 18h1",
  grid: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  edit: "M4 16 16 4l4 4L8 20H4z",
  widget: "M4 4h16v16H4zM4 9h16",
  minimize: "M6 12h12",
  restore: "M6 15l6-6 6 6",
  detach: "M14 4h6v6M20 4l-9 9M18 13v7H4V6h7",
  attach: "M20 4l-8 8M12 7v5h5M10 4H4v16h16v-6",
  // The glyphs of the permission and export screens, drawn from the board: the internet, the internet turned off and a file.
  globe: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M3.5 9h17M3.5 15h17M12 3c-3 3.5-3 14.5 0 18M12 3c3 3.5 3 14.5 0 18",
  nonet: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M3.5 9h17M3.5 15h17M4 4l16 16",
  doc: "M6 3h8l4 4v14H6zM14 3v4h4",
};

// The names an agent may give a control of a widget's title bar; each one is drawn with the glyph of the same name above.
export const WIDGET_ICON_NAMES = Object.freeze(["play", "pause", "refresh", "desktop", "phone", "filter", "clear", "plus", "minus", "search",
  "settings", "download", "copy", "check", "next", "prev", "timer", "list", "grid", "edit"]);
export function hasIcon(name) {
  return Object.prototype.hasOwnProperty.call(ICONS, name);
}

export function element(document, tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (value == null) continue;
    if (key === "text") node.textContent = String(value);
    else if (key === "class") node.className = tag === "button" && value === "btn" ? "btn secondary" : String(value);
    else if (key === "onclick" && tag === "button" && typeof value === "function") node.addEventListener("click", withLoader(node, value));
    else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2).toLowerCase(), value);
    // The content policy blocks style attributes; a style set through the object model is allowed.
    else if (key === "style" && node.style) node.style.cssText = String(value);
    else node.setAttribute(key, String(value));
  }
  for (const child of children.flat()) appendChild(document, node, child);
  return node;
}

// A button that starts an action shows a loader while the action runs. The shell draws again many times meanwhile and
// replaces the button, so what is running is remembered by the button's action and name and shown again on its twin.
const running = new Map();

function busyKey(node) {
  return `${node.getAttribute("data-action") ?? ""}|${node.getAttribute("data-id") ?? ""}|${node.textContent ?? ""}`;
}

function markBusy(node, busy) {
  if (busy) {
    if (node.getAttribute("data-busy") === "true") return;
    node.setAttribute("data-busy", "true");
    node.setAttribute("data-busy-was", node.disabled ? "disabled" : "enabled");
    node.setAttribute("aria-busy", "true");
    node.disabled = true;
    return;
  }
  if (node.getAttribute("data-busy") !== "true") return;
  node.removeAttribute("data-busy");
  node.removeAttribute("aria-busy");
  node.disabled = node.getAttribute("data-busy-was") === "disabled";
  node.removeAttribute("data-busy-was");
}

function withLoader(node, handler) {
  return function guarded(event) {
    const result = handler.call(this, event);
    if (!result || typeof result.then !== "function") return result;
    const key = busyKey(node);
    const document = node.ownerDocument;
    markBusy(node, true);
    running.set(key, (running.get(key) ?? 0) + 1);
    const done = () => {
      const left = (running.get(key) ?? 1) - 1;
      if (left > 0) { running.set(key, left); return; }
      running.delete(key);
      markBusy(node, false);
      for (const twin of document.querySelectorAll?.("button") ?? []) if (twin.getAttribute("data-busy") === "true" && busyKey(twin) === key) markBusy(twin, false);
    };
    result.then(done, done);
    return result;
  };
}

// Called after the shell is drawn again: the buttons whose action is still running show their loader.
export function restoreRunning(root) {
  if (!running.size) return;
  for (const node of root.querySelectorAll?.("button") ?? []) if (running.has(busyKey(node))) markBusy(node, true);
}

// A 24 by 24 glyph drawn by one path, for the drawings that are not in the ICONS table.
export function pathIcon(document, d, className = "icon") {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", className);
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", d);
  svg.append(path);
  return svg;
}

export function icon(document, name) {
  const spec = ICONS[name];
  if (!spec) throw new Error(`Unknown icon: ${name}`);
  if (typeof spec === "string") return pathIcon(document, spec);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "icon");
  for (const part of spec) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", part.tag);
    for (const [key, value] of Object.entries(part)) {
      if (key !== "tag") node.setAttribute(key, value);
    }
    svg.append(node);
  }
  return svg;
}

export function progressMark(document, label, attributes = {}) {
  return element(document, "span", {
    class: "progress",
    role: "status",
    "aria-busy": "true",
    "aria-label": label,
    ...attributes,
  }, element(document, "span", { class: "spinner", "aria-hidden": "true" }), label);
}

// What is loading shows the shape of what will come instead of a sentence: rows for a list, bubbles for a conversation,
// lines for details. The sentence stays for assistive technology.
const SKELETON_SHAPES = {
  rows: [72, 54, 66, 48, 60, 40, 56],
  chat: [[false, 62], [true, 44], [false, 74], [true, 38], [false, 52]],
  details: [80, 64, 72, 50, 68],
};

export function skeletonMark(document, label, kind = "rows", attributes = {}) {
  const node = element(document, "div", { class: `skeleton skeleton-${kind}`, role: "status", "aria-busy": "true", "aria-label": label, ...attributes },
    element(document, "span", { class: "visually-hidden", text: label }));
  for (const shape of SKELETON_SHAPES[kind] ?? SKELETON_SHAPES.rows) {
    if (kind === "chat") node.append(element(document, "span", { class: `skeleton-bubble${shape[0] ? " is-own" : ""}`, "aria-hidden": "true", style: `width: ${shape[1]}%` }));
    else if (kind === "rows") node.append(element(document, "span", { class: "skeleton-row", "aria-hidden": "true" },
      element(document, "span", { class: "skeleton-dot" }), element(document, "span", { class: "skeleton-bar", style: `width: ${shape}%` })));
    else node.append(element(document, "span", { class: "skeleton-bar", "aria-hidden": "true", style: `width: ${shape}%` }));
  }
  return node;
}

export function runAction(bucket, key, { label, work, render, operation = null }) {
  const current = bucket.get(key);
  if (current?.phase === "pending") return current.promise;
  const record = {
    key,
    phase: "pending",
    label,
    operation: operation ?? current?.operation ?? null,
    error: null,
    result: null,
    promise: null,
  };
  const promise = Promise.resolve().then(() => work(record)).then((result) => {
    record.phase = "success";
    record.result = result;
    record.error = null;
    bucket.set(key, record);
    render?.(record);
    return result;
  }).catch((error) => {
    record.phase = "error";
    record.error = error;
    if (error?.operation) record.operation = error.operation;
    bucket.set(key, record);
    render?.(record);
    throw error;
  });
  record.promise = promise;
  bucket.set(key, record);
  render?.(record);
  return promise;
}

let dialogSerial = 0;
let fieldHintSerial = 0;

export function labelDialog(dialog, heading) {
  dialogSerial += 1;
  const id = `dialog-title-${dialogSerial}`;
  heading.setAttribute("id", id);
  dialog.setAttribute("aria-labelledby", id);
}

export function labeledField(document, label, hint, control) {
  fieldHintSerial += 1;
  const id = `field-hint-${fieldHintSerial}`;
  const describedBy = control.getAttribute("aria-describedby");
  control.setAttribute("aria-describedby", [describedBy, hint ? id : null].filter(Boolean).join(" "));
  return element(document, "label", { class: "field o-field" },
    element(document, "span", { class: "field-label o-fl", text: label }),
    control,
    hint ? element(document, "p", { class: "field-hint o-fh", id, text: hint }) : null,
  );
}

export function showDialog(document, { title, body, confirm, cancel, retry, onConfirm, error: initialError }) {
  const invoker = document.activeElement;
  const dialog = document.createElement("dialog");
  dialog.className = "dialog o-dialog";
  const heading = element(document, "h2", { class: "o-dt", text: title });
  labelDialog(dialog, heading);
  const copy = element(document, "p", { class: "o-pick-b", text: body ?? "" });
  const actions = element(document, "div", { class: "dialog-actions o-acts" });
  const cancelButton = element(document, "button", { type: "button", class: "btn ghost o-btn quiet", text: cancel });
  actions.append(cancelButton);
  if (confirm) {
    const confirmButton = element(document, "button", { type: "button", class: "btn primary o-btn", text: confirm });
    const showConfirm = (label) => {
      confirmButton.replaceChildren();
      confirmButton.append(document.createTextNode(label));
    };
    confirmButton.addEventListener("click", async () => {
      if (confirmButton.getAttribute("aria-busy") === "true") return;
      setBusy(confirmButton, true);
      confirmButton.replaceChildren(progressMark(document, confirm));
      const errorNode = dialog.querySelector("[data-dialog-error]");
      if (errorNode) errorNode.remove();
      try {
        await onConfirm?.();
        dialog.close();
      } catch (error) {
        setBusy(confirmButton, false);
        const language = document.documentElement?.lang === "es" ? "es" : "en";
        showConfirm(retry || text(language, "retry"));
        const note = element(document, "p", { class: "action-note", "data-dialog-error": "true", role: "alert", text: error?.message || text(language, "actionFailed") });
        if (error?.code) note.setAttribute("data-code", error.code);
        insertDialogError(dialog, actions, note);
      }
    });
    actions.append(confirmButton);
  }
  cancelButton.addEventListener("click", () => dialog.close());
  dialog.append(heading, copy);
  if (initialError) {
    const note = element(document, "p", { class: "action-note", "data-dialog-error": "true", role: "alert", text: initialError.message });
    if (initialError.code) note.setAttribute("data-code", initialError.code);
    insertDialogError(dialog, actions, note);
  }
  dialog.append(actions);
  dialog.addEventListener("close", () => {
    dialog.remove();
    const action = invoker?.getAttribute?.("data-action");
    const replacement = action && [...document.querySelectorAll("[data-action]")].find(node => node.getAttribute("data-action") === action);
    (replacement || invoker)?.focus?.();
  });
  dialog.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault(); dialog.close(); }
    else trapFocus(dialog, event);
  });
  document.body.append(dialog);
  dialog.showModal();
  cancelButton.focus();
  return dialog;
}

function insertDialogError(dialog, actions, note) {
  if (typeof dialog.insertBefore === "function") dialog.insertBefore(note, actions);
  else {
    const index = dialog.children.indexOf(actions);
    note.parent = dialog;
    dialog.children.splice(index < 0 ? dialog.children.length : index, 0, note);
  }
}

export function showError(document, { title, message, close }) {
  return showDialog(document, { title, body: message, cancel: close });
}

export function announce(host, message) {
  const document = host.ownerDocument;
  let region = host.querySelector("[data-announce]");
  if (!region) {
    region = element(document, "div", { class: "sr", "aria-live": "polite", "aria-atomic": "true", "data-announce": "true" });
    host.append(region);
  }
  if (region.textContent !== message) region.textContent = message;
}

export function setBusy(control, busy) {
  control.disabled = Boolean(busy);
  control.setAttribute("aria-busy", busy ? "true" : "false");
}

function appendChild(document, node, child) {
  if (child == null || child === false) return;
  if (typeof child === "string" || typeof child === "number") node.append(document.createTextNode(String(child)));
  else node.append(child);
}

export function trapFocus(dialog, event) {
  if (event.key !== "Tab") return;
  const controls = [...dialog.querySelectorAll("button, [href], input, select, textarea, summary")].filter((item) => !item.disabled
    && item.getAttribute("tabindex") !== "-1" && item.getAttribute("type") !== "hidden" && !item.closest("[hidden], [aria-hidden='true']")
    && !insideClosedDetails(item));
  if (!controls.length) return;
  const first = controls[0];
  const last = controls.at(-1);
  if (event.shiftKey && dialog.ownerDocument.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && dialog.ownerDocument.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

function insideClosedDetails(node) {
  let parent = node.parentElement ?? node.parentNode;
  while (parent) {
    if (parent.tagName === "DETAILS" && !parent.open && parent.getAttribute("open") === null
      && node !== parent.querySelector("summary")) return true;
    parent = parent.parentElement ?? parent.parentNode;
  }
  return false;
}

export function namedIconButton(document, glyph, label, onClick) {
  if (typeof label !== 'string' || !label.trim()) throw new TypeError('An icon button needs an accessible name.');
  return element(document, 'button', { type: 'button', class: 'icon-button', 'aria-label': label,
    title: label, onclick: onClick }, icon(document, glyph));
}

// The glyph of a cluster follows its link, as the boards draw it: a folder, a repository, or a cluster with no link.
export function clusterGlyph(kind) {
  return kind === 'repository' ? 'graph' : kind === 'folder' ? 'folder' : 'users';
}
