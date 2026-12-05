import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { fillSetup, renderSetupBlock, renderSessionSummary, setupModel, setupWords } from '../gui/app/session-setup.mjs';
import { createThread } from '../gui/app/chats.mjs';
import { createDom } from './canvas-dom-fixture.mjs';
import { mount, renderShell, dispose } from '../gui/app/main.mjs';
import { placeCanvasFloating } from '../gui/app/map.mjs';
import { renderPhonePairing } from '../gui/app/phone-view.mjs';
import { renderSettings } from '../gui/app/settings.mjs';
import { renderPairCard } from '../gui/app/devices-view.mjs';
import { text } from '../gui/app/i18n.mjs';
import { renderWaitingAsks } from '../gui/app/ask-card.mjs';
import { sessionText } from '../gui/app/session-copy.mjs';

const plus = 'M12 5v14M5 12h14';
const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');
async function shell(t, language) {
  const { document, host } = createDom({ width: 1440, language });
  const create = document.createElement;
  document.createElement = tag => {
    const node = create(tag), append = node.append.bind(node);
    // The header's Check button is placed with insertBefore (a started conversation draws it, board 9-1b); the fixture's element has none.
    node.insertBefore = (kid, reference) => {
      kid.remove?.(); kid.parent = node;
      const at = reference ? node.children.indexOf(reference) : -1;
      if (at < 0) node.children.push(kid); else node.children.splice(at, 0, kid);
      return kid;
    };
    // The project form is a modal dialog; the fixture's element has no showModal.
    if (tag === 'dialog') Object.assign(node, { showModal() { this.setAttribute('open', ''); }, close() { this.removeAttribute('open'); this.fire('close'); } });
    node.append =(...children) => append(...children.map(child => typeof child === 'string' ? document.createTextNode(child) : child));
    return node;
  };
  document.body = host;
  document.documentElement.dataset = {};
  const app = await mount(host, { location: new URL('https://example.invalid/gui/fixture'), history: { replaceState() {} },
    fetch: async () => { throw new Error('Offline fixture'); } });
  t.after(() => dispose(app));
  Object.assign(app, { layout: 'desktop', language });
  app.api.token = 'fixture';
  Object.assign(app.store, { audience: 'desktop', capabilities: ['unit.create', 'layout.write', 'chat.manage', 'task.accept'],
    view: { mind: { machine: 'Desk' }, units: [{ id: 'root:one', unit: 'one', role: 'executor' }], settings: {}, counts: { waiting: 5 } } });
  app.store.indexes.units.set('root:one', app.store.view.units[0]);
  renderShell(app);
  return { app, document, host, menu: () => host.querySelectorAll('[role="menu"]').at(-1) };
}

for (const [i, language] of ['en', 'es'].entries()) {
  const word = (en, es) => [en, es][i];
  const t = (key, values) => text(language, key, values);
  function creation(menu, id, visible, accessible) {
    const item = menu.querySelector('[data-action="context-' + id + '"]');
    assert.equal(item.querySelector('path')?.getAttribute('d'), plus);
    assert.equal(item.children.find(child => child.tagName === '#TEXT')?.textContent, visible);
    assert.equal(item.getAttribute('aria-label'), accessible);
    return item;
  }
  test(language + ' map creation rows', async ctx => {
    const { app, menu } = await shell(ctx, language);
    app.mapState.onContextMenu({ kind: 'map', x: 20, y: 20 });
    creation(menu(), 'create-overseer', 'Overseer', 'Overseer');
    creation(menu(), 'new-agent', word('Agent', 'Agente'), word('New agent', 'Nuevo agente'));
    creation(menu(), 'new-cluster', word('Project', 'Proyecto'), word('New project', 'Proyecto nuevo'));
    assert.equal(menu().querySelector('[data-action="context-fit"]').textContent, word('Fit', 'Ajustar'));
  });
  test(language + ' hierarchy agent creates a subagent', async ctx => {
    const { app, menu } = await shell(ctx, language);
    app.mapState.onContextMenu({ kind: 'unit', id: 'root:one' });
    creation(menu(), 'new-report', word('Subagent', 'Subagente'), word('New agent reporting here...', 'Nuevo agente que reporte aquí...'));
  });
  test(language + ' hierarchy cluster creates an agent', async ctx => {
    const { app, menu } = await shell(ctx, language);
    app.store.indexes.groups.set('team', { id: 'team', title: 'Team', members: [] });
    app.mapState.onContextMenu({ kind: 'cluster', id: 'team' });
    creation(menu(), 'add-agent', word('Add agent', 'Agregar agente'), word('Add agent here', 'Agregar agente aquí'));
  });
  test(language + ' dropped connection offers marked roles in a cluster', async ctx => {
    const { app, menu } = await shell(ctx, language);
    app.store.indexes.groups.set('team', { id: 'team', title: 'Team', members: [] });
    app.mapState.onConnectDrop({ source: 'root:one', groupId: 'team', x: 20, y: 20 });
    creation(menu(), 'new-executor', 'Executor', word('New Executor', 'Nuevo Executor'));
  });
  test(language + ' dropping a connection without a cluster offers creation with a notice', async ctx => {
    const { app, menu } = await shell(ctx, language);
    app.mapState.onConnectDrop({ source: 'root:one', x: 20, y: 20 });
    const item = creation(menu(), 'new-cluster', word('Project', 'Proyecto'), word('New project', 'Proyecto nuevo'));
    // No frame draws this menu: the item is on (it is the only way here to make a project) and carries no line (a line only for a state or a fact).
    assert.equal(item.getAttribute('disabled'), null);
    assert.equal(item.querySelector('.context-hint'), null);
    // Opening it starts the project form.
    assert.equal(app.startDialog, undefined);
    for (const handler of item.listeners.get('click') ?? []) handler({ preventDefault() {}, stopPropagation() {}, target: item });
    assert.ok(app.startDialog, 'The project form did not open.');
    assert.equal(app.startDialog.dialog.getAttribute('data-start-dialog'), 'cluster');
  });
  test(language + ' canvas creation marks and resource names', async ctx => {
    const { app, menu } = await shell(ctx, language);
    app.mapState.controller.canvasMenu({ x: 0, y: 0 }, { x: 40, y: 40 });
    // Board 6-02a: Conversation, Note, Project, Paste and Fit, each with its own mark; no Group, Repository or Board.
    const mark = { 'new-conversation': 'M5 5h14v11H10l-5 4z', 'new-note': 'M6 3h9l3 3v15H6zM15 3v4h4', paste: 'M6 3h9l3 3v15H6zM15 3v4h4M9 12h6M9 16h6', fit: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5' };
    for (const [id, noun, phrase] of [
      ['new-conversation', word('Conversation', 'Conversación'), t('newConversation')],
      ['new-note', word('Note', 'Nota'), t('canvasNewNote')], ['paste', word('Paste', 'Pegar'), null], ['fit', word('Fit', 'Ajustar'), null],
    ]) {
      const item = menu().querySelector('[data-action="context-' + id + '"]');
      assert.equal(item.querySelector('path')?.getAttribute('d'), mark[id], id);
      assert.equal(item.children.find(child => child.tagName === '#TEXT')?.textContent, noun);
      assert.equal(item.getAttribute('aria-label'), phrase);
    }
    for (const id of ['new-group', 'add-repository', 'add-board']) assert.equal(menu().querySelector('[data-action="context-' + id + '"]'), null, id);
  });
  for (const kind of ['note', 'repository', 'board']) {
    test(language + ' ' + kind + ' removal names its effect', async ctx => {
      const { app } = await shell(ctx, language);
      const items = app.mapState.controller.menuItems({ id: 'sample', ref: kind + ':sample', kind });
      assert.equal(items.find(item => item.id === 'remove').label, kind === 'note' ? t('delete') : word('Remove', 'Quitar'));
      if (kind === 'board') assert.equal(items.find(item => item.id === 'delete').label, t('delete'));
    });
  }
  test(language + ' bar count comes from the open queue', async ctx => {
    const { app, host } = await shell(ctx, language);
    app.asks = { items: [], total: 0 };
    renderShell(app);
    assert.ok(!host.querySelector('[data-action="waiting"]'));
  });
  test(language + ' More has a separate accessible Pending count', async ctx => {
    const { app, host, menu } = await shell(ctx, language);
    app.asks = { items: [], total: 37 };
    renderShell(app);
    host.querySelector('[data-action="bar-more"]').fire('click');
    const item = menu().querySelector('[data-action="context-waiting"]');
    assert.equal(item.children.find(child => child.tagName === '#TEXT')?.textContent, word('Pending', 'Pendientes'));
    assert.equal(item.querySelector('.context-badge')?.textContent, '37');
    assert.equal(item.getAttribute('aria-label'), word('Pending 37', 'Pendientes 37'));
  });
  test(language + ' Settings excludes itself from More', async ctx => {
    const { app, host, menu } = await shell(ctx, language);
    app.mode = 'settings';
    renderShell(app);
    host.querySelector('[data-action="bar-more"]').fire('click');
    assert.ok(!menu().querySelector('[data-action="context-settings"]'));
  });
  test(language + ' draft deletion keeps its own verb', async ctx => {
    const { app, host } = await shell(ctx, language);
    app.store.selected.unitId = 'root:one';
    app.thread = createThread({ id: 'chat', kind: 'direct', members: ['root:master', 'root:one'], title: 'One' });
    app.planDraft = { empty: true, draft: { chatId: 'chat', title: 'Plan', branch: 'work',
      roles: Object.fromEntries(['coordinator', 'planner', 'builder', 'reviewer'].map(role => [role, {}])),
      tasks: [{ title: 'First', assignment: {} }, { title: 'Second', assignment: {} }] } };
    renderShell(app);
    const discard = host.querySelector('[data-action="remove-plan-task"]');
    assert.equal(discard.textContent, word('Discard', 'Descartar'));
    discard.fire('click');
    assert.deepEqual(app.planDraft.draft.tasks.map(task => task.title), ['Second']);
  });
  test(language + ' transcript dialog keeps its full title', async ctx => {
    const { app, host, document, menu } = await shell(ctx, language);
    const create = document.createElement;
    document.createElement = tag => {
      const node = create(tag);
      if (tag === 'dialog') node.showModal = () => node.setAttribute('open', '');
      return node;
    };
    app.store.selected.unitId = 'root:one';
    app.thread = createThread({ id: 'chat', kind: 'direct', members: ['root:master', 'root:one'], title: 'One' });
    // Board change (P13, P8 report section 5): the header's More is there only for a conversation that has started (P3's ruling).
    app.thread.chat.started = true;
    app.store.view.sessions = [{ id: 'session', unitId: 'root:one', state: 'stopped' }];
    renderShell(app);
    host.querySelector('[data-action="agent-more"]').fire('click');
    const transcript = menu().querySelector('[data-action="context-full-transcript"]');
    assert.equal(transcript.textContent, word('Transcript', 'Transcripción'));
    transcript.fire('click');
    assert.equal(host.querySelector('[data-full-transcript]').querySelector('h2').textContent, word('Full transcript', 'Transcripción completa'));
  });
  // Board change (P13, P8 report section 5): the premise of the old test is gone. Settings, Advanced lost its Projects block (P1, ruled), so no tab draws
  // the row with `settings-link-more` and its one-word menu; a project's folder is changed from the project panel. The test says there is no such row.
  test(language + ' Settings draws no Projects row with an editor menu', async ctx => {
    const { app, host } = await shell(ctx, language);
    app.settingsState = { tab: 'projects', machine: 'Desk', localMachine: 'Desk', loaded: true,
      projects: { clusterLinks: [{ clusterId: 'team', title: 'Team', kind: 'folder', available: true, localPath: 'C:/Team' }] } };
    app.mode = 'settings';
    renderShell(app);
    assert.equal(host.querySelector('[data-action="settings-link-more"]'), null, 'no tab draws the Projects row');
    assert.equal(app.activity?.get('editor:team'), undefined, 'and nothing opened an editor');
  });
  test(language + ' read-only setup retains the effort and repository descriptions', () => {
    const { document } = createDom();
    const words = setupWords({ provider: 'codex', effortMode: 'auto' }, { language });
    const summary = renderSessionSummary(document, { ordinal: 1 }, { language, words, open: true });
    assert.ok(summary.textContent.includes(word('Auto, chosen per task', 'Auto, elegido por tarea')));
    assert.ok(summary.textContent.includes(word('No repository', 'Ningún repositorio')));
  });
  test(language + ' a populated Devices page clears loading', async ctx => {
    const { document } = await shell(ctx, language);
    const page = renderSettings(document, { tab: 'devices', machine: 'Desk', localMachine: 'Desk', language, loading: true,
      devices: { language, items: [{ kind: 'computer', id: 'desk', name: 'Desk', state: 'online' }], counts: { computers: 1, phones: 0 } } }, t, {});
    assert.ok(page.querySelector('[data-device]'));
    assert.ok(!page.textContent.includes(t('loadingList')));
  });
  test(language + ' pairing card and toolbar keep their full titles', async ctx => {
    const { document, host } = await shell(ctx, language);
    const title = word('Add a phone', 'Agregar un teléfono');
    assert.equal(host.querySelector('[data-action="open-phone"]').getAttribute('aria-label'), title);
    assert.equal(renderPairCard(document, { language }).querySelector('.dv-ptt').textContent, title);
  });
  test(language + ' expired access points to the current Devices tab', async ctx => {
    const { app, host } = await shell(ctx, language);
    app.api.token = null;
    app.api.location.pathname = '/phone';
    app.layout = 'phone';
    app.phoneEnded = true;
    renderShell(app);
    assert.ok(host.textContent.includes(word('Settings, Devices, Add device', 'Ajustes, Dispositivos, Agregar dispositivo')));
  });
  test(language + ' a past deadline ends waiting even with a pending server state', async ctx => {
    const { app, host } = await shell(ctx, language);
    app.api.token = null;
    app.api.location.pathname = '/phone';
    app.layout = 'phone';
    app.phonePair = { state: 'waiting', host: 'Desk', verification: '123456', expiresAt: new Date(app.api.now() - 1).toISOString() };
    renderShell(app);
    assert.ok(host.querySelector('[data-phone-pair-end="expired"]'));
    assert.ok(!host.querySelector('[data-action="phone-pair-cancel"]'));
  });
  test(language + ' terminal pairing states have finished headings and retry', () => {
    const { document } = createDom();
    const active = renderPhonePairing(document, { language, host: 'Desk' }).querySelector('h1').textContent;
    for (const state of ['declined', 'cancelled']) {
      const gate = renderPhonePairing(document, { language, host: 'Desk', state });
      assert.notEqual(gate.querySelector('h1').textContent, active);
      assert.ok(gate.querySelector('[data-action="phone-pair-again"]'));
      assert.ok(gate.querySelector('[data-phone-pair-end="' + state + '"]'));
    }
  });
  test(language + ' queue and session menus use one-word names', () => {
    const { document } = createDom();
    assert.equal(renderWaitingAsks(document, { language }).querySelector('.ask-wt').textContent, word('Pending', 'Pendientes'));
    assert.equal(sessionText(language, 'addProvider'), word('Add', 'Agregar'));
    assert.equal(sessionText(language, 'linkFolder'), word('Folder', 'Carpeta'));
  });
}

test('at 64 percent the toolbar clears the label of the selected node', () => {
  const { document, host } = createDom({ width: 900, height: 500 });
  const card = document.createElement('button'), label = document.createElement('span');
  label.className = 'canvas-far-label';
  label.box = { left: 80, top: 54, width: 100, height: 16 };
  card.append(label);
  const bar = document.createElement('div');
  bar.className = 'canvas-tools'; bar.box = { left: 50, top: 0, width: 130, height: 34 };
  bar.setAttribute('data-anchor-bottom', '78'); bar.setAttribute('data-tools-for', 'agent:one');
  host.append(card, bar);
  placeCanvasFloating({ view: { y: 0, zoom: 0.64 }, canvasDom: { cards: new Map([['agent:one', card]]) } }, host);
  assert.equal(bar.getAttribute('data-below'), 'true');
  assert.ok(parseFloat(bar.style.top) * 0.64 >= label.getBoundingClientRect().bottom);
});


test('Spanish phone reviews localize instructions and the note prompt', async ctx => {
  const { app, host } = await shell(ctx, 'es');
  Object.assign(app, { layout: 'phone', mode: 'hierarchy', tab: 'chats', inspectorData: { unitId: 'root:one',
    tasks: [{ id: 'review', number: 1, title: 'Cart', status: 'review', reviewable: true, report: 'El líder aceptó la entrega.' }] } });
  app.store.selected.unitId = 'root:one';
  app.store.audience = 'phone';
  renderShell(app);
  const review = host.querySelector('[data-phone-card="review"]');
  assert.equal(review.querySelector('[data-review-checks]').textContent, 'El líder aceptó la entrega.');
  assert.equal(review.querySelector('.ask-purpose').textContent, 'Aceptar cierra la tarea. Devolver la reenvía con la nota.');
  assert.equal(review.querySelector('textarea').getAttribute('placeholder'), 'Qué cambiar, se envía con Devolver');
});

function deviceMenuAt1024() {
  const { document } = createDom({ width: 1024 });
  const model = { language: 'es', tab: 'devices', machine: 'Desk', localMachine: 'Desk',
    devices: { language: 'es', items: [{ kind: 'computer', id: 'studio', name: 'Studio', state: 'offline' }], counts: { computers: 1, phones: 0 }, menu: 'studio', canManage: true } };
  return renderSettings(document, model, key => text('es', key), {});
}

test('a long device status can wrap at 1024 px', () => {
  assert.ok(deviceMenuAt1024().querySelector('.dv-sub'));
  const css = read('../gui/app/styles.css').match(/\.settings-panel \.dv-sub\s*\{([^}]+)}/)[1];
  assert.doesNotMatch(css, /white-space:\s*nowrap/);
});

test('the Spanish device menu has a one-word Rename entry', () => {
  assert.equal(deviceMenuAt1024().querySelector('[data-action="device-rename"]').textContent, 'Renombrar');
});

async function installer(step) {
  const { document, host } = createDom({ width: 390, language: 'es' });
  const nodes = new Map(), frames = [], events = new Map();
  const make = document.createElement.bind(document);
  document.createElement = tag => {
    const element = make(tag);
    if (tag === 'template') element.content = { firstElementChild: make('svg') };
    if (tag === 'input') element.scrollWidth = 600;
    element.prepend = (...children) => element.append(...children);
    return element;
  };
  document.getElementById = id => {
    const field = host.querySelectorAll('input').find(input => input.id === id);
    if (field) return field;
    if (!nodes.has(id)) { const node = document.createElement('div'); nodes.set(id, node); host.append(node); }
    return nodes.get(id);
  };
  document.querySelector = () => document.getElementById('brand');
  document.querySelectorAll = selector => host.querySelectorAll(selector);
  await runInNewContext('(async () => {' + read('../gui/app.js') + '\n})()', {
    document, window: { addEventListener: (name, fn) => events.set(name, fn) }, location: { hash: '' },
    history: { replaceState() {} }, sessionStorage: { getItem: () => 'fixture' }, URLSearchParams,
    requestAnimationFrame: fn => frames.push(fn), fetch: async () => ({ ok: true, json: async () => ({ data: {
      number: 1, total: 2, language: 'es', ui: { stepOfTwo: 'Paso {step}', back: 'Volver' }, ...step,
    } }) }),
  });
  frames.forEach(fn => fn());
  return { host, events };
}

test('the installer reveals the chosen folder after layout and resize', async () => {
  const { host, events } = await installer({ id: 'location', values: { mindPath: 'C:/some/long/path/Selected' } });
  const input = host.querySelector('input');
  assert.equal(input.scrollLeft, input.scrollWidth);
  input.scrollWidth = 700;
  events.get('resize')();
  assert.equal(input.scrollLeft, 700);
});

test('a long installer step keeps its duration in the final column', async () => {
  const { host } = await installer({ id: 'ready', progress: [{ id: 'copy', state: 'done', label: 'Carpeta de la M1ND creada y protegida', elapsedSeconds: 1 }] });
  const row = host.querySelector('.progress-row');
  assert.deepEqual(row.children.map(node => node.className), ['progress-status', 'progress-copy', 'progress-time']);
  assert.equal(row.children[2].textContent, '1 s');
  const rule = read('../gui/styles.css').match(/\.progress-row\s*\{([^}]+)}/)[1];
  assert.match(rule, /grid-template-columns:\s*18px minmax\(0, 1fr\) auto/);
});

test('phone clock skew preserves the remaining time reported by the host', async ctx => {
  const { document, host } = createDom({ width: 390 });
  document.body = host;
  document.documentElement.dataset = {};
  const now = Date.parse('2026-11-25T12:00Z');
  const app = await mount(host, { location: new URL('https://example.invalid/phone'), history: { replaceState() {} }, clock: () => now,
    fetch: async () => Response.json({ contract: 'hivem1nd-gui-v3',
      meta: { requestId: 'fixture', readAt: '2026-11-25T09:00Z', eventCursor: '1', sync: 'local' },
      data: { id: 'request', poll: 'fixture', host: 'Desk', verification: '123456', expiresAt: '2026-11-25T09:10Z' } }) });
  ctx.after(() => dispose(app));
  await new Promise(setImmediate);
  assert.ok(host.querySelector('[data-phone-pairing="waiting"]'));
  assert.equal(Date.parse(app.phonePair.expiresAt) - now, 600000);
});

for (const language of ['en', 'es']) {
  const models = ['Opus 5', 'Sonnet 5', 'Haiku 5', 'Opus 4', 'Sonnet 4', 'Haiku 4'].map(title => ({
    id: title.replace(' ', '-').toLowerCase(), title, efforts: ['high', 'xhigh', 'max'],
  }));
  function setupList(key) {
    const { document } = createDom({ language });
    const model = fillSetup(setupModel({ language }), { items: [{ id: 'claude', found: true }],
      clients: [{ id: 'claude', title: 'Claude Code', connected: true, models }], templates: [], clusters: [] });
    model.open = key;
    return renderSetupBlock(document, model, {}).querySelector('[data-setup-list="' + key + '"]');
  }
  test(language + ' model menu names each section and separates the count', () => {
    const list = setupList('model');
    assert.equal(list.querySelector('.ss-gl').textContent, language === 'es' ? 'Recientes' : 'Latest');
    const others = list.querySelector('[data-action="other-models"]');
    assert.equal(others.getAttribute('aria-label'), language === 'es' ? 'Otros modelos, 3' : 'Other models, 3');
    assert.equal(others.querySelector('.context-badge'), null, 'a plain row: no count badge (M4.9)');
    assert.equal(others.textContent, language === 'es' ? 'Otros' : 'Others');
  });
  test(language + ' effort list has no heading (M4.11) and the intensive level', () => {
    const list = setupList('effort');
    assert.equal(list.querySelector('.ss-gl'), null);
    assert.equal(list.querySelector('[data-option="xhigh"]').querySelector('.ss-on').textContent, language === 'es' ? 'Intensivo' : 'Intensive');
  });
}
