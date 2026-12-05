// The sketch an agent offers in the chat (boards 4-07a, 4-07b, 4-07c): a widget with two tools, Screen and Text. Screen is a canvas
// the person draws on with the pen; it becomes a Blueprint board with a hand sketch on it (pen vectors on one screen, contract 7).
// Text is a field; it becomes a Void text. Send makes the board or the text in the agent's project, attached to the agent, and
// sends the person's message "Sketch: <name>" carrying a part that names it. Nothing here reads the network: `onSend` does.
import { element, pathIcon } from "./components.mjs";

// The marks of the board (4-07a): a pen, a letter and the arrow of Send.
const GLYPHS = { sketch: "M4 5h16v14H4zM8 15l3-6 2 4 3-5", text: "M5 6h14M12 6v13M8 19h8", send: "M5 12h14M13 6l6 6-6 6" };

// The canvas is drawn in these units and the board's screen is twice as large.
export const SKETCH_CANVAS = Object.freeze({ width: 400, height: 300 });
const BOARD_SCALE = 2;
const STROKES_MAX = 500;
const POINTS_MAX = 1500;
const NAME_MAX = 120;
const MIN_STEP = 2;

const slug = (value) => String(value).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");

// The name the sketch goes by: what the agent asked to be sketched, else the word "Sketch".
export function sketchName(label, fallback = "Sketch") {
  const name = typeof label === "string" ? label.trim().slice(0, NAME_MAX) : "";
  return name || fallback;
}

// One stroke as the path of a pen vector: whole numbers in the board's units, a point only where it moved.
export function strokePath(points, scale = BOARD_SCALE) {
  const kept = [];
  for (const point of Array.isArray(points) ? points : []) {
    const x = Math.round(Number(point?.[0]) * scale), y = Math.round(Number(point?.[1]) * scale);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const last = kept.at(-1);
    if (last && Math.abs(last[0] - x) < MIN_STEP && Math.abs(last[1] - y) < MIN_STEP) continue;
    kept.push([x, y]);
    if (kept.length >= POINTS_MAX) break;
  }
  if (!kept.length) return "";
  // A dot is a line of no length, so it still draws.
  if (kept.length === 1) kept.push([kept[0][0] + 1, kept[0][1]]);
  return kept.map(([x, y], index) => `${index ? "L" : "M"}${x} ${y}`).join(" ");
}

// One stroke as a pen vector of the board's format: its box is the stroke's own bounding box, and the path is drawn in the 100 by 100 of that box
// (the way the format's own `penNode` writes it), so any reader of the format draws it where it was drawn. Null for a stroke with no point.
export function penVector(points, scale = BOARD_SCALE) {
  const kept = [];
  for (const point of Array.isArray(points) ? points : []) {
    const x = Number(point?.[0]) * scale, y = Number(point?.[1]) * scale;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const last = kept.at(-1);
    if (last && Math.abs(last[0] - x) < MIN_STEP && Math.abs(last[1] - y) < MIN_STEP) continue;
    kept.push([x, y]);
    if (kept.length >= POINTS_MAX) break;
  }
  if (!kept.length) return null;
  // A dot is a line of no length, so it still draws.
  if (kept.length === 1) kept.push([kept[0][0] + 1, kept[0][1]]);
  const xs = kept.map((point) => point[0]), ys = kept.map((point) => point[1]);
  const left = Math.min(...xs), top = Math.min(...ys), width = Math.max(...xs) - left, height = Math.max(...ys) - top;
  const tenth = (value) => Math.round(value * 10) / 10;
  const unit = (value, from, size) => (size > 0 ? Math.round(((value - from) / size) * 10000) / 100 : 50);
  const d = kept.map(([x, y], index) => `${index ? "L" : "M"}${unit(x, left, width)} ${unit(y, top, height)}`).join(" ");
  return { place: { x: tenth(left), y: tenth(top) }, w: Math.max(1, tenth(width)), h: Math.max(1, tenth(height)), d };
}

// The board of a drawn sketch: one screen whose root box holds one pen vector for each stroke. `ids` gives a new id each time it is
// called (a uuid), so the same function serves the page and the tests.
export function sketchBoard({ name, strokes, ids, requestId, size = null }) {
  const title = sketchName(name);
  // The screen is twice the canvas the person drew on, whatever its width was on their window.
  const width = Math.round((size?.width ?? SKETCH_CANVAS.width) * BOARD_SCALE), height = Math.round((size?.height ?? SKETCH_CANVAS.height) * BOARD_SCALE);
  const kids = [];
  for (const stroke of (Array.isArray(strokes) ? strokes : []).slice(0, STROKES_MAX)) {
    const pen = penVector(stroke);
    if (!pen) continue;
    kids.push({ id: ids(), name: "Pen stroke", t: "vector", kind: "pen", place: pen.place, w: pen.w, h: pen.h, d: pen.d, fill: "none", stroke: "#1f2933", strokeWidth: 4, opacity: 1 });
  }
  const pageId = ids(), screenId = ids();
  return { formatVersion: 4, id: `${slug(title) || "sketch"}-${String(requestId).slice(0, 8)}`, title, note: "",
    pages: [{ id: pageId, title: "Page 1", objects: [], order: [screenId] }],
    screens: [{ id: screenId, title, pageId, x: 0, y: 0, w: width, h: height,
      root: { id: ids(), name: title, t: "box", dir: "stack", place: { x: 0, y: 0 }, w: width, h: height, fill: "#ffffff", kids } }],
    links: [], components: [], fonts: [], threads: [] };
}

// The Void text of a written sketch: one page with the person's words, in the language they were written in.
export function sketchText({ name, text, language = "en", requestId }) {
  const title = sketchName(name);
  const lang = language === "es" ? "es" : "en";
  return { formatVersion: 1, id: `${slug(title) || "sketch"}-${String(requestId).slice(0, 8)}`, title, pages: [{ k: "Intro", [lang]: String(text ?? "") }] };
}

// What a sketch can be sent with: a drawing with a stroke, or words.
export function sketchReady(draft) {
  if (draft.busy) return false;
  return draft.mode === "text" ? String(draft.text ?? "").trim().length > 0 : (draft.strokes ?? []).some((stroke) => stroke.length > 0);
}

// The offers of a chat that nobody answered yet. An answer (a part sketch-board or sketch-text) names the offer message it answers in its
// "offer" id, and that offer closes (G5). An answer from before that id existed names what was sketched in its label, which is the label of
// the offer it answers; it closes the latest open offer with that label, and only that one. An answer whose label matches none (an offer
// with no label is answered as "Sketch" or "Boceto") closes the latest open offer.
export function openSketches(messages) {
  const open = [];
  const key = (label) => (typeof label === "string" ? label.trim().slice(0, NAME_MAX) : "");
  const unnamed = new Set(["", sketchWords("en", "sketchWidget"), sketchWords("es", "sketchWidget")]);
  for (const message of messages) {
    const parts = Array.isArray(message.attachments) ? message.attachments : [];
    const offer = parts.find((part) => part?.kind === "sketch" && part.path === "sketch");
    const answer = parts.find((part) => part?.kind === "sketch-board" || part?.kind === "sketch-text");
    if (offer) open.push({ id: message.id, name: key(offer.label) });
    else if (answer && open.length) {
      const named = typeof answer.offer === "string" ? open.findIndex((item) => item.id === answer.offer) : -1;
      if (named >= 0) { open.splice(named, 1); continue; }
      const name = key(answer.label);
      let at = open.findLastIndex((item) => item.name === name || (item.name === "" && unnamed.has(name)));
      if (at < 0) at = open.length - 1;
      open.splice(at, 1);
    }
  }
  return new Set(open.map((item) => item.id));
}

const SKETCH_COPY = {
  sketchScreen: ["Screen", "Pantalla"], sketchText: ["Text", "Texto"], sketchCancel: ["Cancel", "Cancelar"], sketchSend: ["Send", "Enviar"],
  sketchCanvas: ["Drawing area", "Área de dibujo"], sketchField: ["What the text says", "Lo que dice el texto"], sketchMessage: ["Sketch: {name}", "Boceto: {name}"],
  sketchWidget: ["Sketch", "Boceto"],
  sketchNoProject: ["This agent is not in a project, so the sketch has nowhere to go.", "Este agente no está en un proyecto, así que el boceto no tiene dónde guardarse."],
};
export function sketchWords(language, key, values = {}) {
  const pair = SKETCH_COPY[key];
  if (!pair) throw new Error(`Unknown sketch copy: ${key}`);
  return pair[language === "es" ? 1 : 0].replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? ""));
}

const SVG = "http://www.w3.org/2000/svg";
const pathOf = (points) => {
  const d = strokePath(points, 1);
  return d;
};

// The widget. `draft` is kept by the caller, so a redraw of the chat leaves what was drawn: {mode, strokes, text, busy, error}.
// onChange() asks for a redraw, onSend(draft) sends it, onCancel() closes the widget for now.
export function renderSketch(document, { language = "en", draft, onChange, onSend, onCancel }) {
  const t = (key, values) => sketchWords(language, key, values);
  const root = element(document, "div", { class: "chat-sketch", "data-chat-sketch": draft.mode, role: "group", "aria-label": t("sketchWidget") });
  const tool = (mode, label, glyph) => element(document, "button", {
    type: "button", class: `o-btn${draft.mode === mode ? " primary" : ""}`, "data-action": `sketch-${mode}`, "aria-pressed": String(draft.mode === mode),
    disabled: draft.busy ? "" : null, onclick: () => { draft.mode = mode; onChange(); },
  }, pathIcon(document, GLYPHS[glyph]), element(document, "span", { text: label }));
  root.append(element(document, "div", { class: "sketch-tools" }, tool("screen", t("sketchScreen"), "sketch"), tool("text", t("sketchText"), "text")));
  if (draft.mode === "text") {
    const field = element(document, "textarea", { class: "sketch-text", rows: "10", "aria-label": t("sketchField"), "data-sketch-field": "true", disabled: draft.busy ? "" : null });
    field.value = draft.text ?? "";
    field.addEventListener("input", () => { draft.text = field.value; syncSend(); });
    root.append(field);
  } else {
    // The canvas is 300 px high (boards 4-07a, 4-07b) and as wide as the widget; what is drawn is kept in those pixels.
    const size = () => draft.size ?? SKETCH_CANVAS;
    let { width, height } = size();
    const svg = document.createElementNS?.(SVG, "svg") ?? element(document, "svg", {});
    svg.setAttribute("class", "sketch-canvas");
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("preserveAspectRatio", "none");
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", t("sketchCanvas"));
    svg.setAttribute("data-sketch-canvas", "true");
    const drawn = [];
    const addPath = (points) => {
      const line = document.createElementNS?.(SVG, "path") ?? element(document, "path", {});
      line.setAttribute("class", "sketch-stroke");
      line.setAttribute("d", pathOf(points));
      svg.append(line);
      drawn.push(line);
      return line;
    };
    for (const stroke of draft.strokes) addPath(stroke);
    let current = null, line = null;
    const at = (event) => {
      const box = svg.getBoundingClientRect?.();
      const w = box?.width || width, h = box?.height || height;
      return [Math.max(0, Math.min(width, ((event.clientX - (box?.left ?? 0)) / w) * width)), Math.max(0, Math.min(height, ((event.clientY - (box?.top ?? 0)) / h) * height))];
    };
    svg.addEventListener("pointerdown", (event) => {
      if (draft.busy || (event.button !== undefined && event.button !== 0)) return;
      event.preventDefault?.();
      svg.setPointerCapture?.(event.pointerId);
      // The first stroke fixes the size of the canvas in pixels, as the window shows it.
      if (!draft.size) {
        const box = svg.getBoundingClientRect?.();
        draft.size = { width: Math.round(box?.width) || SKETCH_CANVAS.width, height: Math.round(box?.height) || SKETCH_CANVAS.height };
        ({ width, height } = draft.size);
        svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
      }
      current = [at(event)];
      line = addPath(current);
    });
    svg.addEventListener("pointermove", (event) => {
      if (!current || current.length >= POINTS_MAX) return;
      current.push(at(event));
      line.setAttribute("d", pathOf(current));
    });
    const finish = () => {
      if (!current) return;
      if (draft.strokes.length < STROKES_MAX) draft.strokes.push(current);
      current = null; line = null;
      syncSend();
    };
    svg.addEventListener("pointerup", finish);
    svg.addEventListener("pointercancel", finish);
    root.append(svg);
  }
  if (draft.error) root.append(element(document, "p", { class: "field-error", role: "alert", "data-sketch-error": "true", text: draft.error }));
  const send = element(document, "button", { type: "button", class: "o-btn primary", "data-action": "sketch-send", disabled: sketchReady(draft) ? null : "", "aria-busy": draft.busy ? "true" : null,
    onclick: () => { if (sketchReady(draft)) onSend(draft); } }, pathIcon(document, GLYPHS.send), element(document, "span", { text: t("sketchSend") }));
  function syncSend() { if (sketchReady(draft)) send.removeAttribute?.("disabled"); else send.setAttribute?.("disabled", ""); }
  root.append(element(document, "div", { class: "sketch-acts" },
    element(document, "button", { type: "button", class: "o-btn", "data-action": "sketch-cancel", disabled: draft.busy ? "" : null, onclick: () => onCancel() }, element(document, "span", { text: t("sketchCancel") })), send));
  return root;
}
