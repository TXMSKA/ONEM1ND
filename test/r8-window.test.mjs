import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { renderAskRecord, renderJoinAsk } from '../gui/app/ask-card.mjs';
import { renderGallery, renderAttachDialog } from '../gui/app/chat-media.mjs';
import { fillSetup, renderSetupBlock, setupModel } from '../gui/app/session-setup.mjs';
import { renderRepositoryOffer } from '../gui/app/clusters.mjs';
import { conversationRows } from '../gui/app/conversation-list.mjs';
import { openContextMenu } from '../gui/app/hierarchy.mjs';
import { text } from '../gui/app/i18n.mjs';
import { createMap, renderMap } from '../gui/app/map.mjs';
import { mount, dispose, renderShell } from '../gui/app/main.mjs';
import { renderOffers } from '../gui/app/start-api.mjs';
import { AGENT_ROLES, roleLabel } from '../gui/app/start-copy.mjs';
import { paintHead } from '../gui/app/widget-chrome.mjs';
import { createDom } from './canvas-dom-fixture.mjs';

const css = readFileSync(new URL('../gui/app/styles.css', import.meta.url), 'utf8');
const rule = selector => css.split(selector + ' {')[1]?.split('}')[0] ?? '';

test('19 join approval names the current Devices section', () => {
  const { document } = createDom();
  for (const [language, ending] of [['en', 'in Devices.'], ['es', 'en Dispositivos.']]) {
    const card = renderJoinAsk(document, { id: 'studio', machine: 'STUDIO', verification: '482913' }, { language });
    assert.ok(card.querySelector('.ask-purpose').textContent.endsWith(ending));
  }
});

test('21 gallery status, arrows and thumbnails have space for their own content', () => {
  const { document } = createDom({ width: 390 });
  for (const failed of [true, false]) {
    const gallery = renderGallery(document, { images: [{ id: 'a' }, { id: 'b' }], state: { index: 0, view: 'carousel' },
      imageFor: () => ({ failed }), t: key => text('es', key), onChange() {} });
    assert.equal(gallery.querySelector('.gallery-picture').textContent, text('es', failed ? 'galleryFailed' : 'galleryLoading'));
    assert.ok(gallery.querySelector('[data-action="gallery-previous"]'));
    assert.ok(gallery.querySelector('[data-action="gallery-next"]'));
    assert.equal(gallery.querySelector('.gallery-thumb').textContent, gallery.querySelector('.gallery-picture').textContent);
    assert.match(rule('.gallery-stage .gallery-placeholder'), /grid-column: 1 \/ -1/);
    assert.match(rule('.gallery-stage:has(.gallery-placeholder) :is(.gallery-step, .gallery-count)'), /position: static/);
    assert.match(rule('.gallery-cell:has(.gallery-placeholder)'), /height: auto/);
  }
});

test('22 a failed phone read has one retry instruction and a notice in the shell flow', async context => {
  const { document, host } = createDom({ width: 390 });
  document.documentElement.dataset = {};
  document.body = host;
  const make = document.createElement.bind(document);
  document.createElement = tag => {
    const node = make(tag), append = node.append.bind(node);
    node.append = (...children) => append(...children.map(child => typeof child === 'string' ? document.createTextNode(child) : child));
    return node;
  };
  const app = await mount(host, { location: new URL('https://example.invalid/gui/test'), history: { replaceState() {} },
    fetch: async () => { throw new Error('Offline fixture'); } });
  context.after(() => dispose(app));
  Object.assign(app, { language: 'en', layout: 'phone' });
  app.api.token = 'fixture';
  app.store.view = { mind: { machine: 'Desk' }, units: [], settings: {}, counts: {} };
  app.activity = new Map();
  app.activity.set('chat-load:issue', { key: 'chat-load:issue', phase: 'error', action: 'Loading the conversation', error: { code: 'request_failed' } });
  renderShell(app);
  const notice = host.querySelector('[data-activity-count]');
  assert.equal(notice.querySelector('strong').textContent, 'Loading the conversation failed. Try again.');
  assert.ok(notice.querySelector('[data-action="retry-activity"]'));
  assert.match(rule('.shell[data-layout="phone"] .notice-area.nb-toasts'), /position: static/);
});

test('26 the primary menu hint has 4.5 to 1 contrast on each theme', () => {
  const { document, host } = createDom();
  document.body = host;
  openContextMenu(document, { items: [{ id: 'new-cluster', label: 'Cluster', accessibleLabel: 'New cluster', primary: true, glyph: 'plus', hint: 'Create a cluster first' }] });
  assert.ok(host.querySelector('.context-item.is-primary').querySelector('.context-hint'));
  const token = rule('.context-item.is-primary .context-hint').match(/color: var\((--[\w-]+)\)/)?.[1];
  assert.ok(token);
  const lum = hex => hex.match(/../g).map(pair => parseInt(pair, 16) / 255)
    .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  for (const selector of [':where(.look-preview)', '[data-look="high-contrast"]']) {
    const hex = key => rule(selector).match(new RegExp(key + ': #([a-f0-9]{6})'))[1];
    const [light, dark] = [lum(hex('--accent')), lum(hex(token))].sort((a, b) => b - a);
    assert.ok((light + 0.05) / (dark + 0.05) >= 4.5);
  }
});

test('27 the translated attach label activates the original multiple-file input', () => {
  const { document } = createDom();
  let selected;
  const dialog = renderAttachDialog(document, { t: key => text('es', key), onImages: files => { selected = files; } });
  dialog.close = () => {};
  const picker = dialog.querySelector('.attach-image-picker'), input = dialog.querySelector('[data-attach-images]');
  assert.equal(picker?.querySelector('.field-label').textContent, 'Elegir imágenes');
  assert.equal(picker.querySelector('input'), input);
  assert.match(rule('.attach-image-picker input[type="file"]'), /opacity: 0/);
  input.files = [{ name: 'shop.png' }, { name: 'cart.jpg' }];
  input.fire('change');
  assert.deepEqual(selected, input.files);
});

test('27 narrow widget chrome keeps the title and controls on separate rows', () => {
  const { document, host } = createDom({ width: 390 });
  paintHead(document, host, { key: 'log', label: 'Registro de pruebas', controls: [{ id: 'pause', kind: 'button', text: 'Pausar' }],
    states: new Map([['pause', { text: 'Pausar' }]]), buttons: [], post() {} });
  assert.equal(host.querySelector('.w-name').textContent, 'Registro de pruebas');
  assert.ok(host.querySelector('.w-ctl').textContent.includes('Pausar'));
  assert.match(rule('.w-tb .w-ctl:not(:empty)'), /grid-row: 2/);
  assert.match(rule('.w-tb:has(.w-ctl:not(:empty)) .w-name'), /white-space: normal/);
});

test('28 and 28b the preset list translates all twelve options and preserves unit names', () => {
  const templates = ['blank', ...AGENT_ROLES.filter(id => id !== 'custom')].map(id => ({ id, role: id }));
  for (const [language, names] of [
    ['en', ['Blank','Executor','Overlord','UX designer','UI designer','Writer','Game designer','Security consultant','QA','Code reviewer','Product manager','Helper']],
    ['es', ['Vacío','Executor','Overlord','Diseñador UX','Diseñador UI','Redactor','Diseñador de videojuegos','Consultor de ciberseguridad','Control de calidad','Revisor de código','Responsable de producto','Ayudante']],
  ]) {
    const { document } = createDom({ language });
    const model = fillSetup(setupModel({ language }), { templates });
    // The card's list is the Role list now (session-setup.mjs, key 'role'); it held the same twelve choices when it was called preset.
    model.open = 'role';
    const block = renderSetupBlock(document, model, {});
    const list = block.querySelector('[data-setup-list="role"]');
    assert.deepEqual(list.querySelectorAll('.ss-on').map(option => option.textContent), names);
    for (const name of ['Overseer','Overlord','Executor','Adjutant','Genesis','Incubator']) assert.equal(roleLabel(language, name.toLowerCase()), name);
  }
});

test('29 canvas activity translates the built-in ready status and preserves authored text', () => {
  const { document, host } = createDom({ language: 'es' });
  const units = ['Ready.', 'Ready for review.'].map((context, i) => ({ id: 'root:worker' + i, unit: 'worker' + i, role: 'executor', status: 'idle', context }));
  const map = createMap({ snapshot: { units, groups: [{ id: 'team', title: 'Team', members: units.map(unit => unit.id), link: { kind: 'none' } }] } });
  map.view = { x: 0, y: 0, zoom: 1 };
  renderMap(document, host, map);
  assert.deepEqual(host.querySelectorAll('.canvas-activity').map(node => node.textContent).sort(), ['Listo.', 'Ready for review.']);
  const rows = conversationRows({ units, language: 'es' });
  assert.equal(rows.find(row => row.id === units[0].id).preview, 'Listo.');
});

test('29 the repository answer record reads naturally with missing times or machine', () => {
  const { document } = createDom();
  const record = { kind: 'offer', what: 'Repositories found on this device', who: 'Overseer', answer: { decision: 'dismiss' } };
  const bare = renderAskRecord(document, record, { language: 'es' });
  assert.equal(bare.querySelector('.ask-rl').textContent, 'Se descartaron los repositorios encontrados en este dispositivo');
  assert.equal(bare.querySelector('.ask-rs').textContent, 'Pedido por Overseer');
  const answered = renderAskRecord(document, { ...record, machine: 'DESKTOP', answeredAt: '2026-11-20T16:00:00Z' }, { language: 'es' });
  assert.match(answered.querySelector('.ask-rs').textContent, /^Pedido por Overseer en DESKTOP, respondido a las \d{1,2}:\d{2}$/);
});

test('31 repository and folder counts inflect independently on the offer card', () => {
  const { document } = createDom();
  for (const [language, count, folders, phrase] of [
    ['en', 1, 1, '1 repository was found on this device, in 1 folder.'],
    ['en', 2, 1, '2 repositories were found on this device, in 1 folder.'],
    ['es', 1, 1, 'Se encontró 1 repositorio en este dispositivo, en 1 carpeta.'],
    ['es', 2, 2, 'Se encontraron 2 repositorios en este dispositivo, en 2 carpetas.'],
  ]) {
    const groups = Array.from({ length: folders }, () => ({ repositories: [] }));
    for (let i = 0; i < count; i++) groups[i % folders].repositories.push({ id: String(i) });
    const panel = renderOffers(document, { language, repository: { offer: { id: 'offer', groups } } }, { repository: {} });
    assert.ok(panel.querySelector('.ask-title').textContent.startsWith(phrase));
    if (count === 1) assert.equal(panel.querySelector('[data-action="offer-add-all"]').textContent, language === 'es' ? 'Agregar repositorio' : 'Add repository');
    const offer = { groups: groups.map((group, i) => ({ id: 'folder-' + i, title: 'Folder ' + i, repositories: group.repositories.map(repo => ({ ...repo, name: repo.id, worktrees: [] })) })) };
    const discovery = renderRepositoryOffer(document, { language, offer, selected: new Set(), expanded: new Set() }, {});
    if (count === 1) assert.equal(discovery.querySelector('h2').textContent, language === 'es' ? '1 repositorio encontrado en este dispositivo' : '1 repository found on this device');
    if (folders === 1) assert.match(discovery.querySelector('.start-hint').textContent, /1 (?:folder|carpeta)\./);
  }
});
