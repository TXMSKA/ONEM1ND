// A hand-written page for the widget view tests: nodes that know their parent, a window with a clock the test moves, listeners of
// any type and a storage. The same page the floating tests use, with what the page of a detached window also needs.
export function dom({ storage = 'ok' } = {}) {
  const win = { innerWidth: 1440, innerHeight: 900, screenX: 0, screenY: 0, listeners: {}, timers: [], now: 0, next: 1, vars: { '--bg': '#191c19' }, store: new Map() };
  const document = { activeElement: null, defaultView: win, hasFocus: () => true, listeners: {}, ids: new Map() };
  class Node {
    constructor(tag, value = '') {
      this.tagName = tag.toUpperCase(); this.attributes = {}; this.children = []; this.listeners = {}; this.style = {}; this.own = value; this.className = '';
      this.parentNode = null; this.ownerDocument = document; this.value = ''; this.rect = null;
      if (tag === 'iframe') { this.posted = []; this.contentWindow = { postMessage: (message) => this.posted.push(message) }; }
    }
    setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'value') this.value = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    append(...kids) {
      for (const kid of kids) {
        const node = typeof kid === 'object' ? kid : new Node('#text', String(kid));
        node.remove?.(); node.parentNode = this; this.children.push(node);
      }
    }
    remove() { if (!this.parentNode) return; this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1); this.parentNode = null; }
    addEventListener(type, handler) { (this.listeners[type] ??= []).push(handler); }
    removeEventListener(type, handler) { this.listeners[type] = (this.listeners[type] ?? []).filter((item) => item !== handler); }
    fire(type, event = {}) { for (const handler of this.listeners[type] ?? []) handler({ target: this, type, preventDefault() {}, ...event }); }
    getBoundingClientRect() { return this.rect; }
    setPointerCapture(id) { this.captured = id; }
    releasePointerCapture() { this.captured = null; }
    get textContent() { return this.own + this.children.map((child) => child.textContent).join(''); }
    set textContent(value) { for (const child of this.children) child.parentNode = null; this.children = []; this.own = String(value); }
    // What the menu, the dialog and the notice of the permission screens need: a small selector (tags, classes and attributes, no
    // combinators), the way up the tree, focus, and a dialog that opens and closes.
    get parentElement() { return this.parentNode; }
    get disabled() { return this.attributes.disabled !== undefined || this.off === true; }
    set disabled(value) { this.off = Boolean(value); }
    removeAttribute(name) { delete this.attributes[name]; }
    contains(node) { for (let at = node; at; at = at.parentNode) if (at === this) return true; return false; }
    closest(selector) { for (let at = this; at; at = at.parentNode) if (matches(at, selector)) return at; return null; }
    querySelectorAll(selector) { return all(this).slice(1).filter((node) => matches(node, selector)); }
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
    focus() { document.activeElement = this; }
    click() { this.fire('click'); }
    showModal() { this.open = true; this.modal = true; }
    close() { if (!this.open) return; this.open = false; this.fire('close'); }
  }
  const html = new Node('html');
  const matches = (node, selector) => String(selector).split(',').some((part) => {
    const found = /^\s*([a-z0-9]+)?((?:\.[\w-]+)*)((?:\[[^\]]+\])*)\s*$/i.exec(part);
    if (!found || node.tagName === '#TEXT') return false;
    const [, tag, names, attributes] = found;
    if (tag && node.tagName !== tag.toUpperCase()) return false;
    if (names.split('.').filter(Boolean).some((name) => !classes(node).includes(name))) return false;
    return (attributes.match(/\[[^\]]+\]/g) ?? []).every((one) => {
      const [, name, value] = /^\[([\w-]+)(?:=["']?([^"'\]]*)["']?)?\]$/.exec(one) ?? [];
      return name !== undefined && (value === undefined ? node.attributes[name] !== undefined : node.attributes[name] === value);
    });
  });
  html.style = { props: {}, setProperty(name, value) { this.props[name] = value; } };
  Object.assign(document, {
    createElement: (tag) => new Node(tag), createElementNS: (_space, tag) => new Node(tag), createTextNode: (value) => new Node('#text', String(value)),
    body: new Node('body'), documentElement: html,
    querySelector: (selector) => document.body.querySelector(selector),
    querySelectorAll: (selector) => document.body.querySelectorAll(selector),
    getElementById: (id) => document.ids.get(id) ?? null,
    addEventListener: (type, handler) => (document.listeners[type] ??= []).push(handler),
    removeEventListener: (type, handler) => { document.listeners[type] = (document.listeners[type] ?? []).filter((item) => item !== handler); },
    fire: (type, event = {}) => { for (const handler of document.listeners[type] ?? []) handler({ type, ...event }); },
  });
  Object.assign(win, {
    document,
    addEventListener: (type, handler) => (win.listeners[type] ??= []).push(handler),
    removeEventListener: (type, handler) => { win.listeners[type] = (win.listeners[type] ?? []).filter((item) => item !== handler); },
    setTimeout: (fn, ms) => { const id = win.next++; win.timers.push({ id, fn, at: win.now + ms }); return id; },
    clearTimeout: (id) => { win.timers = win.timers.filter((timer) => timer.id !== id); },
    advance: (ms) => { win.now += ms; const due = win.timers.filter((timer) => timer.at <= win.now); win.timers = win.timers.filter((timer) => timer.at > win.now); for (const timer of due) timer.fn(); },
    getComputedStyle: () => ({ getPropertyValue: (name) => html.style.props[name] ?? win.vars[name] ?? '' }),
    MutationObserver: class { observe() {} disconnect() {} },
    emit: (source, data) => { for (const handler of [...(win.listeners.message ?? [])]) handler({ source, data }); },
    resizeTo: (width, height) => { win.innerWidth = width; win.innerHeight = height; for (const handler of [...(win.listeners.resize ?? [])]) handler({}); },
  });
  const storageObject = storage === 'throws'
    ? { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } }
    : { getItem: (key) => win.store.get(key) ?? null, setItem: (key, value) => win.store.set(key, String(value)) };
  return { win, document, storage: storage === 'getter' ? null : storageObject, Node };
}

export const all = (root) => [root, ...root.children.flatMap(all)];
export const find = (root, test) => all(root).find(test) ?? null;
export const byAction = (root, name) => find(root, (node) => node.attributes['data-widget-action'] === name);
export const classes = (node) => String(node.className || node.attributes.class || '').split(/\s+/);
export const tick = () => new Promise((resolve) => setImmediate(resolve));
