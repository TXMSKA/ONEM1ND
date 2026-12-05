// A small document for the canvas tests: elements with attributes, selectors, closest, focus, listeners and boxes. No layout engine:
// an element has the box it is given, and the host of the canvas has the stage the test chooses.
const SIMPLE = /^([a-zA-Z][\w-]*)?((?:\.[\w-]+)*)((?:\[[^\]]+\])*)$/;

function matchesSimple(node, selector) {
  const found = SIMPLE.exec(selector.trim());
  if (!found) throw new Error(`Unsupported selector: ${selector}`);
  const [, tag, classes, attributes] = found;
  if (tag && String(node.tagName).toLowerCase() !== tag.toLowerCase()) return false;
  for (const name of (classes ?? '').split('.').filter(Boolean)) if (!String(node.className).split(/\s+/).includes(name)) return false;
  for (const part of (attributes ?? '').match(/\[[^\]]+\]/g) ?? []) {
    const [name, raw] = part.slice(1, -1).split('=');
    const value = node.getAttribute(name);
    if (value === null) return false;
    if (raw !== undefined && value !== raw.replace(/^["']|["']$/g, '')) return false;
  }
  return true;
}
export const matches = (node, selector) => selector.split(',').some(item => matchesSimple(node, item));

export class Element {
  constructor(document, tagName, namespace = null) {
    this.ownerDocument = document; this.tagName = String(tagName).toUpperCase(); this.namespace = namespace;
    this.children = []; this.parent = null; this.attributes = new Map(); this.listeners = new Map();
    this.className = ''; this.value = ''; this.box = null; this.isConnected = false; this.style = { setProperty(name, value) { this[name] = value; } };
    this.textValue = '';
  }
  get textContent() { return this.textValue || this.children.map(child => child.textContent ?? '').join(''); }
  set textContent(value) { this.textValue = String(value); this.children = []; }
  get dataset() { return new Proxy({}, { get: (_, key) => this.getAttribute(`data-${String(key).replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}`) ?? undefined }); }
  setAttribute(name, value) { this.attributes.set(name, String(value)); if (name === 'class') this.className = String(value); }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : name === 'class' && this.className ? this.className : null; }
  removeAttribute(name) { this.attributes.delete(name); }
  addEventListener(type, listener) { const list = this.listeners.get(type) ?? []; list.push(listener); this.listeners.set(type, list); }
  removeEventListener(type, listener) { this.listeners.set(type, (this.listeners.get(type) ?? []).filter(item => item !== listener)); }
  append(...nodes) { for (const node of nodes) { if (node == null) continue; node.parent = this; this.children.push(node); } this.#connect(this.isConnected); }
  replaceChildren(...nodes) { for (const child of this.children) child.#disconnect(); this.children = []; this.textValue = ''; this.append(...nodes); }
  remove() { if (!this.parent) return; this.parent.children = this.parent.children.filter(child => child !== this); this.#disconnect(); this.parent = null; }
  #connect(on) { for (const child of this.children) { child.isConnected = on; child.#connect(on); } }
  #disconnect() { this.isConnected = false; for (const child of this.children) child.#disconnect(); }
  contains(node) { for (let at = node; at; at = at.parent) if (at === this) return true; return false; }
  closest(selector) { for (let at = this; at; at = at.parent) if (at.tagName && matches(at, selector)) return at; return null; }
  querySelectorAll(selector) { const found = []; const walk = node => { for (const child of node.children) { if (child.tagName && matches(child, selector)) found.push(child); walk(child); } }; walk(this); return found; }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  getBoundingClientRect() { const box = this.box ?? { left: 0, top: 0, width: 0, height: 0 }; return { ...box, right: box.left + box.width, bottom: box.top + box.height }; }
  focus() { this.ownerDocument.setFocus(this); }
  blur() { if (this.ownerDocument.activeElement === this) { this.ownerDocument.activeElement = null; this.fire('blur', {}); } }
  select() { this.selected = true; }
  setSelectionRange() {}
  setPointerCapture(id) { this.captured = id; }
  releasePointerCapture() { this.captured = null; }
  fire(type, event = {}) { const full = { type, target: this, currentTarget: this, preventDefault() { full.defaultPrevented = true; }, stopPropagation() { full.stopped = true; }, ...event }; for (const listener of this.listeners.get(type) ?? []) listener(full); return full; }
  // The browser bubbles an event from its target up through the tree; the canvas listens on its host.
  dispatch(type, event = {}) {
    const full = { type, target: this, preventDefault() { full.defaultPrevented = true; }, stopPropagation() { full.stopped = true; }, ...event };
    for (let at = this; at && !full.stopped; at = at.parent) for (const listener of at.listeners.get(type) ?? []) listener({ ...full, currentTarget: at, target: event.target ?? this, preventDefault: full.preventDefault, stopPropagation: full.stopPropagation });
    return full;
  }
}

export function createDom({ width = 1000, height = 700, language = 'en', reduced = false } = {}) {
  const document = {
    activeElement: null, documentElement: { lang: language }, timers: [], frames: [], now: 0,
    createElement(tag) { return new Element(document, tag); },
    createElementNS(namespace, tag) { return new Element(document, tag, namespace); },
    createTextNode(text) { const node = new Element(document, '#text'); node.textValue = String(text); return node; },
    setFocus(node) { const before = document.activeElement; if (before === node) return; document.activeElement = node; before?.fire('blur', { relatedTarget: node }); node.fire('focus', {}); },
    addEventListener() {}, removeEventListener() {}, querySelector() { return null; },
  };
  document.defaultView = {
    performance: { now: () => document.now }, matchMedia: query => ({ matches: reduced && /reduce/.test(query) }),
    requestAnimationFrame: undefined, setTimeout, clearTimeout, getComputedStyle: () => ({ fontFamily: 'sans-serif' }),
  };
  const host = document.createElement('section');
  host.className = 'map'; host.box = { left: 0, top: 0, width, height }; host.isConnected = true;
  return { document, host };
}

// Timers the test runs by hand, in the order they are due.
export function fakeTimers() {
  let now = 0, next = 1;
  const queue = new Map();
  return {
    set(fn, ms) { const id = next++; queue.set(id, { fn, at: now + ms }); return id; },
    clear(id) { queue.delete(id); },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        const due = [...queue.entries()].filter(([, item]) => item.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        now = due[1].at; queue.delete(due[0]); due[1].fn();
      }
      now = target;
    },
    get pending() { return queue.size; },
  };
}
