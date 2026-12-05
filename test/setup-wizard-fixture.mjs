// Shared by the installer-screen tests (setup-location-states, setup-additionals, setup-installing-states): a throwaway kit, home and
// folders under TEMP, the real setup session and wizard server, and the wizard's own client (gui/app.js) run on a small fake document.
// Nothing here touches the person's profile, mind folder or accounts.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createSetupSession } from '../engine/setup.mjs';
import { stubAclRunner } from '../engine/service/security.mjs';
import { createWizardServer } from '../gui/server.mjs';

export const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
export const runAnimationFrame = (callback) => callback(performance.now());
export const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

const MODULES = ['security', 'design', 'copy', 'product'];

// A kit with the four knowledge modules, a mind folder name that does not exist yet, and the folders the location states need.
export async function engineWorld(context, { sessionOptions = {} } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-p6-test-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const kitPath = path.join(root, 'kit'), homeDir = path.join(root, 'home'), mindPath = path.join(root, 'mind');
  await mkdir(kitPath); await mkdir(homeDir);
  await writeFile(path.join(kitPath, 'package.json'), JSON.stringify({ name: 'onem1nd', version: '1.0.0-beta.1', files: ['rules.md', 'files.md', 'knowledge/'] }));
  await writeFile(path.join(kitPath, 'rules.md'), 'Rules.\n');
  await writeFile(path.join(kitPath, 'files.md'), 'Formats.\n');
  for (const name of MODULES) {
    await mkdir(path.join(kitPath, 'knowledge', name), { recursive: true });
    await writeFile(path.join(kitPath, 'knowledge', name, 'INDEX.md'), `module: ${name}\n`);
  }
  const folders = { missing: path.join(root, 'missing'), empty: path.join(root, 'empty'), same: path.join(root, 'same'), other: path.join(root, 'other'), exists: path.join(root, 'exists'),
    unusable: path.parse(root).root };
  await mkdir(folders.empty);
  for (const [folder, version] of [[folders.same, 'onem1nd 1.0.0-beta.1'], [folders.other, '3.0.0']]) {
    await mkdir(path.join(folder, 'user'), { recursive: true });
    await writeFile(path.join(folder, 'rules.md'), 'Existing rules.\n'); await writeFile(path.join(folder, 'files.md'), 'Existing formats.\n');
    await writeFile(path.join(folder, 'user', 'VERSION'), `${version}\n`);
  }
  await mkdir(folders.exists); await writeFile(path.join(folders.exists, 'rules.md'), 'Written by someone else.\n');
  const language = sessionOptions.language ?? 'en';
  const options = { kitPath, mindPath, homeDir, cosmicPath: path.join(root, 'Cosmic'), hostname: 'TESTBOX', env: { PATH: '' }, language, oneScreenInstall: true,
    aclRunner: stubAclRunner(), serviceProtect: false, shortcuts: true, folderIconPlatform: 'win32', shortcutFolders: { desktop: null, startMenu: null }, attribRunner: async () => {},
    resume: false, ...sessionOptions };
  const session = await createSetupSession(options);
  return { root, kitPath, homeDir, mindPath, folders, session, options, modules: MODULES };
}

// The wizard server on the session, and a client for it: the real gui/app.js on a fake document, calling the server over HTTP.
export async function connectWizard(context, world, { browseFolder = async () => null, openCompletedViewer = async () => {}, bridge } = {}) {
  // The session is already started as the one-screen installer; the server must not start it again (that would send a step in progress back to the folder).
  world.session.useOneScreenInstall = async () => {};
  const server = await createWizardServer({ session: world.session, browseFolder, openCompletedViewer });
  context.after(() => server.close());
  const headers = { Authorization: `Bearer ${server.token}`, Origin: server.origin, 'Content-Type': 'application/json' };
  const call = async (route, body) => (await fetch(`${server.origin}/api/v1/${route}`, { method: body === undefined ? 'GET' : 'POST', headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
  const calls = [];
  const wizard = await openWizard(null, {}, { bridge, fetcher: async (url, options = {}) => {
    calls.push({ route: String(url).split('/api/v1/')[1], body: options.body ? JSON.parse(options.body) : undefined });
    return fetch(server.origin + url, { ...options, headers: { ...options.headers, Origin: server.origin } });
  }, token: server.token, sleep: 250 });
  return { ...wizard, server, call, calls };
}

// Starts the client on a stated step (each API path answers from `routes`) or, with `fetcher`, on a real server.
export async function openWizard(step, routes = {}, { bridge, fetcher, token = 'test-token', sleep = 0, holder = {} } = {}) {
  const document = createWizardDocument();
  holder.document = document;
  const session = new Map([['hivem1nd.session', token]]); // Compatibility: browser storage and desktop bridge names remain stable.
  const calls = [];
  const assigned = [];
  const window = Object.assign(new EventTarget(), { hivem1nd: bridge }); // Compatibility: the wizard reads the installed desktop bridge.
  const source = await readFile(new URL('../gui/app.js', import.meta.url), 'utf8');
  const start = new AsyncFunction('document', 'location', 'sessionStorage', 'history', 'fetch', 'window', 'CSS', 'setTimeout', 'requestAnimationFrame', source);
  const stated = async (url, options = {}) => {
    const route = String(url).split('/api/v1/')[1];
    calls.push({ route, body: options.body ? JSON.parse(options.body) : undefined });
    const handler = routes[route];
    const reply = handler ? await handler(options) : { data: step };
    return { ok: reply.error === undefined, status: reply.error ? 501 : 200, json: async () => reply };
  };
  await start(document, { hash: `#session=${token}`, assign(url) { assigned.push(url); } },
    { getItem: (key) => session.get(key) ?? null, setItem: (key, value) => session.set(key, String(value)) }, { replaceState() {} },
    fetcher ?? stated, window, { escape: (value) => String(value) }, (fn, ms) => setTimeout(fn, ms ? sleep : 0), runAnimationFrame);
  return { document, window, calls, assigned };
}

export const text = (document, selector) => document.querySelector(selector)?.textContent ?? null;
export const submit = (document) => document.getElementById('step-form').listeners.get('submit')[0]({ preventDefault() {} });
export const fire = (node, type = 'change') => node.listeners.get(type)[0]();

export function createWizardDocument() {
  const nodes = new Map();
  const tags = { progress: 'ol', 'step-form': 'form', fields: 'div', preview: 'div', 'step-title': 'h1', 'step-description': 'p', 'status-message': 'div', 'live-status': 'p',
    'back-button': 'button', 'continue-button': 'button', 'mode-dialog': 'dialog', 'mode-dialog-title': 'h2', 'mode-dialog-copy': 'p', 'mode-dialog-close': 'button', 'step-card': 'section', 'language-panel': 'div' };
  function make(tag) {
    const node = {
      tag, className: '', hidden: false, disabled: false, open: false, children: [], parent: null, attributes: new Map(), dataset: {}, listeners: new Map(),
      setAttribute(name, value) {
        this.attributes.set(name, String(value));
        if (name === 'class') this.className = String(value);
        if (name === 'id') { this.id = String(value); nodes.set(this.id, this); }
      },
      getAttribute(name) { return this.attributes.get(name) ?? null; },
      addEventListener(type, fn) { const list = this.listeners.get(type) ?? []; list.push(fn); this.listeners.set(type, list); },
      append(...kids) { for (const kid of kids) { if (kid) { kid.parent = this; this.children.push(kid); } } },
      prepend(...kids) { for (const kid of kids) { if (kid) { kid.parent = this; this.children.unshift(kid); } } },
      replaceChildren(...kids) { this.children = []; this.append(...kids); },
      after(kid) { const list = this.parent?.children; if (!list) return; kid.parent = this.parent; list.splice(list.indexOf(this) + 1, 0, kid); },
      focus() {}, showModal() { this.open = true; }, close() { this.open = false; }, remove() {},
      querySelector(selector) { return find(this, selector)[0] ?? null; },
      querySelectorAll(selector) { return find(this, selector); },
    };
    Object.defineProperty(node, 'textContent', {
      get() { return this.children.length ? this.children.map((child) => child.textContent ?? '').join('') : this.ownText ?? ''; },
      set(value) { this.ownText = String(value); this.children = []; },
    });
    Object.defineProperty(node, 'id', { get() { return this.ownId ?? ''; }, set(value) { this.ownId = String(value); if (value) nodes.set(this.ownId, this); } });
    Object.defineProperty(node, 'firstElementChild', { get() { return this.children.find((child) => child.tag !== '#text') ?? null; } });
    return node;
  }
  // Class, tag, a comma list and a descendant (a space) are all the client and these tests ask for.
  function descendants(root, token) {
    const found = [];
    const visit = (current) => { for (const child of current.children ?? []) { if (matches(child, token)) found.push(child); visit(child); } };
    visit(root);
    return found;
  }
  function find(node, selector) {
    const found = new Set();
    for (const group of selector.split(',')) {
      let scope = [node];
      for (const token of group.trim().split(/\s+/)) scope = scope.flatMap((root) => descendants(root, token));
      for (const item of scope) found.add(item);
    }
    return [...found];
  }
  function matches(node, token) {
    if (token.startsWith('.')) return String(node.className).split(/\s+/).includes(token.slice(1));
    return node.tag === token;
  }
  const document = {
    documentElement: null, title: '', body: null,
    createElement(tag) {
      if (tag !== 'template') return make(tag);
      const node = make('template'); const content = make('#fragment');
      Object.defineProperty(node, 'innerHTML', { set() { content.replaceChildren(make('svg')); } });
      Object.defineProperty(node, 'content', { get() { return content; } });
      return node;
    },
    createTextNode(value) { const node = make('#text'); node.textContent = String(value); return node; },
    getElementById(id) { return nodes.get(id) ?? null; },
    querySelector(selector) { return find(document.documentElement, selector)[0] ?? null; },
    querySelectorAll(selector) { return find(document.documentElement, selector); },
  };
  document.documentElement = make('html');
  document.body = make('body');
  document.documentElement.append(document.body);
  for (const [id, tag] of Object.entries(tags)) { const node = make(tag); node.id = id; nodes.set(id, node); document.body.append(node); }
  const brand = make('div'); brand.className = 'brand-lockup'; document.body.append(brand);
  nodes.get('step-form').reportValidity = () => true;
  return document;
}

// Words of the board, per language, copied from .work\board\frames\dev-r1.mjs (the frames the screens are built from).
export const BOARD = {
  en: {
    location: 'Install location', step1: 'Step 1 of 2', step2: 'Step 2 of 2', folder: 'Folder', browse: 'Browse', continue: 'Continue', install: 'Install', back: 'Back',
    created: 'The folder will be created.', filled: 'The M1ND will be created in this folder.', join: 'This computer will join the M1ND.', refused: 'This folder holds a different version.',
    invalid: 'This folder cannot be used.', invalidDetail: 'Choose an accessible folder without symbolic links.', picker: 'The folder picker is not available. Type the path instead.',
    relay: 'Relay+ is turned on later in Settings, under Account.',
    additionals: 'Additionals', knowledge: 'Knowledge modules', localAi: 'Local AI', ollamaLine: 'Runs AI models on this computer.', ollamaIncluded: 'Included with Lyra.',
    lyraLine: 'A local assistant for Cosmic apps. Installed without its app; includes Ollama.', shortcut: 'Create desktop shortcut', share: 'Share data with Cosmic',
    shareHint: 'Shares anonymous usage data to help improve Cosmic products.',
    modules: [['Security', 'Security checks for web applications.'], ['Design', 'Interface design, from tokens to whole pages.'], ['Copy', 'Writing text, from a button label to an agent prompt.'], ['Product', 'The product document: what it is, for whom, what it must do.']],
    count: (n) => `${n} of 4`,
    installing: 'Installing', rows: ['Folder created and protected', 'Service registered for this user', 'Starting the service', 'Opening the Map'],
    preparing: 'Getting the service ready.', publishing: 'Publishing to the shared folder: 1 of 2.', exists: 'A file already exists at this path.', keep: 'Keep existing', replace: 'Replace',
    serviceFailed: 'The service did not start.', serviceFailedDetail: 'Agent configuration is unchanged. Setup resumes at this step.', retry: 'Retry',
    running: 'ONEM1ND is running', addDevice: 'To add a device, install ONEM1ND there and choose this folder.', notOpened: 'The app did not open.', openMap: 'Open Map',
    downloading: 'Downloading files from OneDrive', files: '12 of 148 files', cancel: 'Cancel',
  },
  es: {
    location: 'Ubicación de instalación', step1: 'Paso 1 de 2', step2: 'Paso 2 de 2', folder: 'Carpeta', browse: 'Examinar', continue: 'Continuar', install: 'Instalar', back: 'Volver',
    created: 'Se creará la carpeta.', filled: 'La M1ND se creará en esta carpeta.', join: 'Esta computadora se unirá a la M1ND.', refused: 'Esta carpeta tiene otra versión.',
    invalid: 'No se puede usar esta carpeta.', invalidDetail: 'Elegir una carpeta accesible y sin enlaces simbólicos.', picker: 'El selector de carpetas no está disponible. Escribir la ruta.',
    relay: 'Relay+ se activa después en Ajustes, en Cuenta.',
    additionals: 'Additionals', knowledge: 'Módulos de conocimiento', localAi: 'IA local', ollamaLine: 'Ejecuta modelos de IA en esta computadora.', ollamaIncluded: 'Incluido con Lyra.',
    lyraLine: 'Un asistente local para las apps de Cosmic. Se instala sin su app e incluye Ollama.', shortcut: 'Crear acceso directo', share: 'Compartir datos con Cosmic',
    shareHint: 'Comparte datos de uso anónimos para mejorar los productos de Cosmic.',
    modules: [['Seguridad', 'Controles de seguridad para aplicaciones web.'], ['Diseño', 'Diseño de interfaz, de los tokens a páginas enteras.'], ['Textos', 'Redacción, de una etiqueta de botón a un prompt de agente.'], ['Producto', 'El documento de producto: qué es, para quién y qué debe hacer.']],
    count: (n) => `${n} de 4`,
    installing: 'Instalando', rows: ['Carpeta creada y protegida', 'Servicio registrado para este usuario', 'Iniciando el servicio', 'Abriendo el Mapa'],
    preparing: 'Preparando el servicio.', publishing: 'Publicando en la carpeta compartida: 1 de 2.', exists: 'Ya existe un archivo en esta ruta.', keep: 'Conservar', replace: 'Reemplazar',
    serviceFailed: 'El servicio no inició.', serviceFailedDetail: 'La configuración de agentes no cambió. La instalación sigue en este paso.', retry: 'Reintentar',
    running: 'ONEM1ND está en marcha', addDevice: 'Para agregar un dispositivo, instalar ONEM1ND ahí y elegir esta carpeta.', notOpened: 'La app no abrió.', openMap: 'Abrir Mapa',
    downloading: 'Descargando archivos de OneDrive', files: '12 de 148 archivos', cancel: 'Cancelar',
  },
};

assert.ok(BOARD.en && BOARD.es);
