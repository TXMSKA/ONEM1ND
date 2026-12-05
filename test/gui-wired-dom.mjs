// Helpers of the wiring tests (package P13): the fake DOM of gui-shell.test.mjs, copied whole (that file runs its tests when imported, so it cannot be imported), and the few helpers the tests use.
import { mount } from '../gui/app/main.mjs';

export function createTestDocument(width = 390) {
  const document = {
    documentElement: null,
    body: null,
    activeElement: null,
    defaultView: null,
    createElement(tag) { return make(tag, null); },
    createElementNS(namespace, tag) { return make(tag, namespace); },
    createTextNode(value) { return make("#text", null, String(value)); },
    createDocumentFragment() { return make("#fragment", null); },
  };
  const view = {
    parent: null,
    innerWidth: width,
    innerHeight: 844,
    getComputedStyle() { return { getPropertyValue: (name) => ({ "--text": "#f5f1f6", "--accent": "#bdcd79", "--waiting": "#e6c06f", "--card": "#211a27" })[name] ?? "" }; },
    btoa, URL, setTimeout, clearTimeout,
    listeners: new Map(),
    addEventListener(type, handler) {
      const list = this.listeners.get(type) ?? [];
      list.push(handler);
      this.listeners.set(type, list);
    },
    removeEventListener() {},
    requestAnimationFrame() { return 0; },
    postMessage() {},
  };
  document.defaultView = view;
  function make(tag, namespace, text = "") {
    const node = {
      tag,
      tagName: tag.startsWith("#") ? "" : String(tag).toUpperCase(),
      namespace,
      children: [],
      get childNodes() { return this.children; },
      attributes: new Map(),
      listeners: new Map(),
      className: "",
      textContent: text,
      value: "",
      disabled: false,
      tabIndex: 0,
      scrollTop: 0,
      clientWidth: width,
      clientHeight: 640,
      get offsetHeight() {
        if (Number.isFinite(this._offsetHeight)) return this._offsetHeight;
        if (this.getAttribute?.("data-message")) return 48;
        return 0;
      },
      get offsetTop() {
        if (Number.isFinite(this._offsetTop)) return this._offsetTop;
        const parent = this.parent;
        if (!parent?.children) return 0;
        let top = 0;
        for (const child of parent.children) {
          if (child === this) return top;
          top += child.offsetHeight || 0;
        }
        return 0;
      },
      get scrollHeight() {
        if (Number.isFinite(this._scrollHeight)) return this._scrollHeight;
        return (this.children ?? []).reduce((sum, child) => sum + (child.offsetHeight || 0), 0);
      },
      isConnected: true,
      style: {},
      dataset: {},
      contentWindow: tag === "iframe" ? {} : null,
      getContext() { return { measureText: (value) => ({ width: String(value).length * 8 }) }; },
      set src(url) {
        this._src = url;
        if (tag !== "iframe") return;
        const frame = this;
        Promise.resolve().then(async () => {
          const html = await (await fetch(url)).text();
          const scriptUrl = html.match(/<script type="module" src="([^"]+)"/)[1];
          const script = await (await fetch(scriptUrl)).text();
          const prior = globalThis.document;
          globalThis.document = document;
          try {
            const parent = { postMessage(data) { for (const handler of view.listeners.get("message") ?? []) handler({ source: frame.contentWindow, data }); } };
            await new Function("parent", `return (async () => { ${script} })()`)(parent);
          } finally { if (prior === undefined) delete globalThis.document; else globalThis.document = prior; }
        });
      },
      ownerDocument: document,
      setAttribute(name, value) {
        this.attributes.set(name, String(value));
        if (name === "class") this.className = String(value);
        if (name.startsWith("data-")) {
          const key = name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
          this.dataset[key] = String(value);
        }
      },
      getAttribute(name) { return this.attributes.get(name) ?? null; },
      insertBefore(kid, reference) {
        kid.parent = this; kid.parentNode = this;
        const at = reference ? this.children.indexOf(reference) : -1;
        if (at < 0) this.children.push(kid); else this.children.splice(at, 0, kid);
        return kid;
      },
      append(...kids) { for (const kid of kids) this.appendChild(kid && typeof kid === "object" ? kid : document.createTextNode(String(kid))); },
      appendChild(kid) {
        if (kid == null) return;
        kid.parent = this;
        kid.parentNode = this;
        this.children.push(kid);
      },
      replaceChildren(...kids) {
        this.children = [];
        this.append(...kids);
      },
      addEventListener(type, handler) {
        const list = this.listeners.get(type) ?? [];
        list.push(handler);
        this.listeners.set(type, list);
      },
      removeEventListener() {},
      querySelector(selector) { return find(this, selector, false); },
      querySelectorAll(selector) { return find(this, selector, true); },
      focus() { this.ownerDocument.activeElement = this; },
      setSelectionRange(start, end, direction = "none") {
        this.selectionStart = start;
        this.selectionEnd = end;
        this.selectionDirection = direction;
      },
      contains(node) {
        let current = node;
        while (current) {
          if (current === this) return true;
          current = current.parent;
        }
        return false;
      },
      showModal() { this.setAttribute("open", ""); },
      close() {
        this.removeAttribute("open");
        for (const handler of this.listeners.get("close") ?? []) handler();
      },
      remove() {
        const parent = this.parentNode ?? this.parent;
        if (!parent?.children) return;
        parent.children = parent.children.filter((child) => child !== this);
        this.parent = null;
        this.parentNode = null;
      },
      removeAttribute(name) {
        this.attributes.delete(name);
        if (name.startsWith("data-")) {
          const key = name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
          delete this.dataset[key];
        }
      },
      closest(selector) {
        let current = this;
        while (current) {
          if (selectorMatches(current, selector)) return current;
          current = current.parent;
        }
        return null;
      },
      getBoundingClientRect() { return { left: 0, top: 0, width, height: 700 }; },
    };
    // A failed assertion prints its node with depth 1000 and getters; links back up the tree would print the whole document,
    // which once exhausted the machine's memory. Only the node's own subtree stays enumerable.
    for (const key of ["parent", "parentNode", "ownerDocument", "listeners"]) {
      Object.defineProperty(node, key, { value: node[key] ?? null, writable: true, enumerable: false, configurable: true });
    }
    return node;
  }
  function find(node, selector, all) {
    const found = [];
    const visit = (current) => {
      for (const child of current.children ?? []) {
        if (selectorMatches(child, selector)) found.push(child);
        visit(child);
      }
    };
    visit(node);
    return all ? found : (found[0] ?? null);
  }
  document.documentElement = make("html");
  document.body = make("body");
  document.documentElement.append(document.body);
  const root = make("div");
  document.body.append(root);
  document.querySelector = (selector) => find(document.documentElement, selector, false);
  document.querySelectorAll = (selector) => find(document.documentElement, selector, true);
  return { document, root, view };
}

function selectorMatches(node, selector) {
  return selector.split(",").some((part) => selectorPart(node, part.trim()));
}

function selectorPart(node, selector) {
  if (!node || node.tag === "#text") return false;
  let rest = selector;
  if (/^[A-Za-z]/.test(rest)) {
    const tag = /^[A-Za-z][\w-]*/.exec(rest)[0];
    if (node.tag !== tag) return false;
    rest = rest.slice(tag.length);
  }
  while (rest.startsWith(".")) {
    const name = /^[\w-]+/.exec(rest.slice(1))?.[0];
    if (!name || !String(node.className ?? "").split(/\s+/).includes(name)) return false;
    rest = rest.slice(1 + name.length);
  }
  while (rest.startsWith("[")) {
    const end = rest.indexOf("]");
    if (end < 0) return false;
    const body = rest.slice(1, end);
    const eq = body.indexOf("=");
    const name = eq === -1 ? body : body.slice(0, eq);
    const expected = eq === -1 ? null : body.slice(eq + 1).replace(/^["']|["']$/g, "");
    const actual = node.getAttribute?.(name);
    if (actual == null || (expected != null && actual !== expected)) return false;
    rest = rest.slice(end + 1);
  }
  return rest.length === 0;
}


export const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
export const nodeText = node => [node.textContent, ...(node.children ?? []).map(nodeText)].filter(Boolean).join(' ');
export const deepText = node => node ? String(node.textContent ?? '') + (node.children ?? []).map(deepText).join('') : node;

// A press on a control: every click listener of the node itself.
export function click(node) {
  for (const handler of node?.listeners?.get('click') ?? []) handler({ preventDefault() {}, target: node });
}

export async function patient(check, label, limit = 30000) {
  for (const deadline = Date.now() + limit; Date.now() < deadline; await delay(25)) if (check()) return;
  throw new Error(label);
}
export const waitFor = (check, label) => patient(check, label);

// The app on a throwaway service at 1440 wide. `host` is what the desktop shell lends (window.hivem1nd): a fake in these tests.
export async function bootDesktop(url, { host = null, onFetch = null, transform = null, width = 1440 } = {}) {
  const { document, root, view } = createTestDocument(width);
  const parsed = new URL(url);
  const app = await mount(root, {
    location: { origin: parsed.origin, pathname: parsed.pathname, search: parsed.search, hash: parsed.hash },
    history: { replaceState() {} },
    ...(host ? { hivem1nd: host } : {}),
    fetch: async (input, init) => { if (onFetch) await onFetch(input, init); const response = await fetch(input, init); return transform ? transform(input, response) : response; },
  });
  app.slowNoticeAfterS = 0;
  await waitFor(() => app.layout === 'desktop', 'The desktop shell did not open.');
  return { app, root, view, document };
}

// The Map draws an agent only inside a project: a fixture holds its agents in one (or more) projects.
export const PROJECT_AGENTS = ['project:shop:executor-shop', 'env:web:overlord-web', 'project:blog:executor-shop', 'root:adjutant', 'root:executive', 'root:genesis', 'root:incubator', 'root:captain', 'root:tester', 'root:plain'];
export const projectsSeed = (projects = [{ id: 'plants', title: 'Plants', members: PROJECT_AGENTS }]) => async context => {
  const { mkdir, writeFile } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const dir = join(context.tree.user, 'gui', 'groups');
  await mkdir(dir, { recursive: true });
  for (const project of projects) {
    await writeFile(join(dir, `${project.id}.json`), JSON.stringify({ format: 'hivem1nd-cluster-v1', id: project.id, chatId: project.id, title: project.title, members: project.members ?? [],
      createdAt: '2026-11-01T09:00:00.000Z', deleted: false, parentId: null, link: { kind: 'folder', path: `C:\${project.id}` } }));
  }
};
