import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { listRoleTemplates } from '../../engine/service/role-templates.mjs';
import { dispose, makeCoreFixture } from '../core-fixture.mjs';
import { deterministicUuid } from '../gui-data.mjs';
import { createGuiFixture } from '../gui-fixture.mjs';
import { Browser } from './chrome.mjs';
import { captureState } from './state-helpers.mjs';

// B08, moved into the chat by B21b: New conversation opens the setup of its first session (Provider, Model, Effort, Preset, Works in), and the permission card, at 1440x900 and 1024x768 in English and Spanish.
// The service the page talks to is the GUI fixture with a few answers replaced on their way: the real role templates, two agents that can
// run, a repository added, an Overseer that runs on Claude, and the creation request, which is answered here so each state can be forced.
// Nothing opens a window: Chrome runs headless and every request stays on the fixture's origin.

const DIRECT = deterministicUuid(['direct-chat', ['project:shop:executor-shop', 'root:master'].sort()]);
const PENDING = 'e80a0bf9-8fb4-4d64-9527-04524c9a2ecf', EXPIRED = 'e80a0bf9-8fb4-4d64-9527-04524c9a2ec4';
const META = { requestId: 'visual', readAt: '2026-11-11T12:00:00.000Z', eventCursor: '1', sync: 'local' };
const keep = (response, payload) => ({ fulfill: { status: response.status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) } });
const envelope = (data, status = 200) => ({ fulfill: { status, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contract: 'hivem1nd-gui-v3', data, meta: META }) } });
const refusal = (status, code, message) => ({ fulfill: { status, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contract: 'hivem1nd-gui-v3', error: { code, message }, meta: META }) } });

const model = (id, title) => ({ id, title, connected: true, scopeEnforced: true, boundary: 'confined', models: [{ id: 'strong', title: 'Strong', efforts: ['high'], modes: [] }],
  quota: { known: false, remainingPercent: null, period: null }, context: { known: false, compact: false } });
const repository = revision => ({ id: 'cluster-shop', title: 'shop', parentId: null, deleted: false, revision, members: [], chatId: null, link: { kind: 'repository', projectId: 'shop' }, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' });

async function settle(page) {
  await page.eval(async () => {
    await document.fonts.ready;
    await new Promise(resolve => setTimeout(resolve, 50));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

async function openPage(browser, fixture, templates, { language, width, height, repositories = true, creation = [], watchAnswer = false }) {
  const page = await browser.newPage();
  const mobile = width === 390, entry = mobile ? fixture.phoneUrl : fixture.desktopUrl;
  await page.setViewport(width, height, { language, mobile });
  const state = { posts: [], answers: [], clusterReads: 0, revision: 'revision-1', creation: [...creation] };
  await page.route(() => true, async request => {
    const url = new URL(request.url);
    if (url.origin !== new URL(entry).origin) return 'fail';
    const { pathname } = url;
    if (request.method === 'POST' && pathname === '/api/v1/conversations') {
      state.posts.push({ key: request.headers['Idempotency-Key'] ?? request.headers['idempotency-key'], body: JSON.parse(request.body) });
      const step = state.creation.shift() ?? 'ok';
      if (step === 'lost') return 'fail';
      if (step === 'stale') { state.revision = 'revision-2'; return refusal(409, 'revision_conflict', 'The repository changed since it was read.'); }
      return envelope({ unitId: 'project:shop:executor-shop', chatId: DIRECT, status: 'ready', repositoryId: state.posts.at(-1).body.repositoryId }, 201);
    }
    if (request.method === 'POST' && /^\/api\/v1\/units\/[^/]+\/session$/.test(pathname)) { state.starts = (state.starts ?? 0) + 1; return envelope({ requestId: '5f0b6c1e-2d3a-4b5c-8d9e-0f1a2b3c4d5e', unitId: 'project:shop:executor-shop', state: 'queued', sessionId: null, error: null }, 202); }
    // The first message starts the session by itself (session-view.mjs startFrom): it is counted, and goes on to the fixture.
    if (request.method === 'POST' && /^\/api\/v1\/chats\/[^/]+\/messages$/.test(pathname)) { state.messages = (state.messages ?? 0) + 1; return 'continue'; }
    if (request.method === 'POST' && pathname.startsWith('/api/v1/approvals/') && pathname.endsWith('/answer')) {
      state.answers.push({ id: pathname.split('/')[4], body: JSON.parse(request.body) });
      if (!watchAnswer) return 'continue';
      const response = await fetch(request.url, { method: 'POST', headers: request.headers, body: request.body }), payload = await response.json();
      state.answerId = payload.data?.answerId;
      return keep(response, payload);
    }
    if (mobile && language === 'es' && pathname === '/api/v1/tasks' && request.method === 'GET') {
      const response = await fetch(request.url, { headers: request.headers }), payload = await response.json();
      const examples = {
        '029': ['Entrega para revisión', 'El líder aceptó la entrega.'],
        '030': ['Entrega pendiente de aprobación', 'A la espera del líder.'],
      };
      payload.data.items = payload.data.items.map(task => {
        const example = examples[String(task.number).padStart(3, '0')];
        return example ? { ...task, title: example[0], report: task.report.replace(/^[^\r\n]*/, example[1]) } : task;
      });
      return keep(response, payload);
    }
    if (mobile && pathname !== '/api/v1/viewer' && pathname !== '/api/v1/settings') return 'continue';
    if (request.method !== 'GET') return 'continue';
    if (pathname === '/api/v1/role-templates') return envelope(templates);
    if (pathname === '/api/v1/settings/agents') {
      const response = await fetch(request.url, { headers: request.headers }), real = await response.json();
      return keep(response, { ...real, data: { ...real.data, connectedClients: [model('claude', 'Claude Code'), model('codex', 'Codex')] } });
    }
    if (pathname === '/api/v1/viewer' || pathname === '/api/v1/settings') {
      const response = await fetch(request.url, { headers: request.headers }), payload = await response.json();
      if (!response.ok) return keep(response, payload);
      if (pathname.endsWith('/viewer')) payload.data.language = language; else if (payload.data.settings) payload.data.settings.language = language;
      return keep(response, payload);
    }
    if (pathname === '/api/v1/clusters') {
      state.clusterReads += 1;
      const response = await fetch(request.url, { headers: request.headers }), payload = await response.json();
      payload.data.items = repositories ? [repository(state.revision)] : []; payload.data.total = payload.data.items.length; payload.data.nextCursor = null;
      return keep(response, payload);
    }
    if (pathname === '/api/v1/units') {
      const response = await fetch(request.url, { headers: request.headers }), payload = await response.json();
      for (const unit of payload.data.items ?? []) if (unit.id === 'root:overseer') unit.runsIn = { client: 'claude', model: 'strong', effort: 'high', mode: null };
      return keep(response, payload);
    }
    return 'continue';
  });
  await page.navigate(entry);
  if (mobile) await page.waitFor(() => Boolean(document.querySelector('[data-phone-list]')));
  else {
    await page.waitFor(() => Boolean(document.querySelector('.shell[data-boot="ready"]')));
    await page.waitFor(() => Boolean(document.querySelector('[data-action="new-conversation"]')));
  }
  await settle(page);
  return { page, state };
}

// B21b: New conversation opens the chat at once with the setup of its first session; the dialog's fields moved into it.
async function openDialog(page) {
  for (let attempt = 1; ; attempt++) {
    await page.click('[data-action="new-conversation"]');
    try { await page.waitFor(() => Boolean(document.querySelector('[data-draft-conversation] [data-setup-field="provider"] .o-sv')?.textContent), { timeout: 8000 }); break; }
    catch (error) { if (attempt === 4) throw error; }
  }
  // The Role field comes last of the three that wait for the templates (board 4-01a: Role, Provider, Model, Effort, Folders).
  await page.waitFor(() => Boolean(document.querySelector('[data-setup-field="role"] .o-sv')?.textContent), { timeout: 20000 });
  await settle(page);
}

const fieldTexts = page => page.eval(() => ['provider', 'model', 'effort', 'role'].map(key => document.querySelector(`[data-setup-field="${key}"] .o-sv`).textContent));
// The Folders box (board 4-02a): one row per folder, the project's own folder first, then "Add folder".
const folderRows = page => page.eval(() => [...document.querySelectorAll('[data-setup-folders] .ss-frow:not(.ss-fadd)')].map(node => node.querySelector('.ss-fname').textContent));
const active = page => page.eval(() => document.activeElement?.getAttribute('data-action') ?? document.activeElement?.tagName);
// The first message starts the conversation (board 4-01a: no Start button in the setup); the box is filled and the send button pressed.
const startDraft = async (page, text = 'Round each line first.') => { await page.fill('[data-first-message="draft"]', text); await page.click('[data-action="send-first"]'); };
const dialogOpen = page => page.eval(() => Boolean(document.querySelector('[data-draft-conversation]')));

const WORDS = {
  en: { title: 'New conversation', labels: ['Role', 'Provider', 'Model', 'Effort', 'Folders'], values: ['Claude', 'Strong', 'Auto', 'Executor'], first: 'Write the first message...', retry: 'Retry',
    permission: 'Permission to run a command', always: 'Always', deny: 'Deny', approve: 'Approve', expired: 'The approval expired.', ux: 'UX designer', unreachable: 'The service did not answer. Retry sends the same request, so nothing is created twice.',
    stale: 'The roles or repositories changed. The choices were refreshed; check them and create again.', none: 'None' },
  es: { title: 'Nueva conversación', labels: ['Rol', 'Proveedor', 'Modelo', 'Esfuerzo', 'Carpetas'], values: ['Claude', 'Strong', 'Auto', 'Executor'], first: 'Escribir el primer mensaje...', retry: 'Reintentar',
    permission: 'Permiso para ejecutar un comando', always: 'Siempre', deny: 'Denegar', approve: 'Aprobar', expired: 'La aprobación expiró.', ux: 'Diseñador UX', unreachable: 'El servicio no respondió. Reintentar envía la misma solicitud, por lo que nada se crea dos veces.',
    stale: 'Los roles o repositorios cambiaron. Se actualizaron las opciones; se deben revisar y volver a crear.', none: 'Ninguno' },
};

test('B08 and B21b: New conversation opens its setup in the chat, and the permission card, in English and Spanish at two sizes', { timeout: 600000 }, async t => {
  const core = await makeCoreFixture(); t.after(() => dispose(core));
  const templates = await listRoleTemplates({ store: core.store, paths: core.paths });
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  const browser = await Browser.launch(); t.after(() => browser.close());
  const output = path.resolve('.work/redesign-dialogs'); await mkdir(output, { recursive: true });
  for (const language of ['en', 'es']) {
    for (const failure of ['lost', 'stale']) {
      await t.test('creation ' + failure + ' ' + language, async context => {
        const { page } = await openPage(browser, fixture, templates, { language, width: 1440, height: 900, creation: [failure] });
        context.after(() => page.close());
        await openDialog(page); await startDraft(page);
        const expected = WORDS[language][failure === 'lost' ? 'unreachable' : 'stale'];
        await page.waitFor(message => document.querySelector('[data-setup-error]')?.textContent === message, { args: [expected] });
        await captureState(page, output, 'creation-' + failure, 1440, 900, language, '[data-setup-error]');
      });
    }
    await t.test('permission outcomes ' + language, async context => {
      const own = await createGuiFixture(); context.after(() => own.close());
      const { page } = await openPage(browser, own, templates, { language, width: 1440, height: 900 }); context.after(() => page.close());
      const capture = (name, selector, clicks = []) => captureState(page, output, name, 1440, 900, language, selector, { clicks });
      await capture('permission-expired', '[data-approval-status="expired"]', ['[data-conversation*="executor-shop"]']);
      await capture('permission-queued', '[data-approval-status="answering"]', ['[data-action="approve"]']);
    });
    await t.test('phone permission outcomes ' + language, async context => {
      const own = await createGuiFixture(); context.after(() => own.close());
      const { page } = await openPage(browser, own, templates, { language, width: 390, height: 844 }); context.after(() => page.close());
      const capture = (name, selector, clicks) => captureState(page, output, name, 390, 844, language, selector, { clicks });
      await capture('permission-expired', '[data-phone-card] [data-approval-status="expired"]', ['[data-conversation*="executor-shop"]']);
      await capture('permission-queued', '[data-phone-card] [data-approval-status="answering"]', ['[data-phone-card] [data-action="approve"]']);
    });
    for (const [decision, outcome] of [['approve', 'approved'], ['deny', 'denied']]) {
      for (const [width, height] of [[1440, 900], [390, 844]]) await t.test('permission ' + outcome + ' ' + width + ' ' + language, async context => {
        const own = await createGuiFixture(); context.after(() => own.close());
        const { page, state } = await openPage(browser, own, templates, { language, width, height, watchAnswer: true }); context.after(() => page.close());
        await page.click('[data-conversation*="executor-shop"]');
        const card = '[data-approval="' + PENDING + '"]';
        await page.waitFor(target => Boolean(document.querySelector(target)), { args: [card + ' [data-action="' + decision + '"]'], timeout: 30000 });
        await page.click(card + ' [data-action="' + decision + '"]');
        await page.waitFor(target => Boolean(document.querySelector(target)), { args: [card + ' [data-approval-status="answering"]'], timeout: 30000 });
        await own.control.settleAnswer(state.answerId, 'applied');
        await captureState(page, output, 'permission-' + outcome, width, height, language, card + ' [data-approval-status="' + outcome + '"]');
      });
    }
  }
  for (const [width, height] of [[1440, 900], [1024, 768]]) for (const language of ['en', 'es']) {
    const words = WORDS[language], size = `${width}-${language}`;
    await t.test(`new conversation, its setup and the preset list ${width}x${height} ${language}`, async context => {
      const { page } = await openPage(browser, fixture, templates, { language, width, height }); context.after(() => page.close());
      assert.equal(await dialogOpen(page), false);
      await page.screenshot(path.join(output, `dialog-closed-${size}.png`), [width, height]);
      await openDialog(page);
      assert.equal(await page.eval(() => document.querySelector('[data-conversation-header="draft"] .o-cn').textContent), words.title);
      assert.deepEqual(await page.eval(() => [...document.querySelectorAll('[data-session-setup] .o-fl')].map(node => node.childNodes[0].textContent)), words.labels);
      assert.deepEqual(await fieldTexts(page), words.values);
      assert.equal(await page.eval(() => document.querySelector('[data-action="send-first"]').getAttribute('aria-label')), words.first);
      assert.equal(await page.eval(() => document.querySelectorAll('dialog[open], [data-start-dialog]').length), 0, 'no window opens');
      assert.equal(await page.eval(() => document.querySelector('[data-conversation="draft:new"]').getAttribute('aria-selected')), 'true');
      // The block sits in the conversation column, its fields as wide as their half, nothing past the window.
      assert.deepEqual(await page.eval(() => {
        const chat = document.querySelector('[data-conversation-panel]').getBoundingClientRect(), block = document.querySelector('[data-session-setup]').getBoundingClientRect();
        return { inside: block.left >= chat.left && block.right <= chat.right, wide: document.documentElement.scrollWidth <= innerWidth };
      }), { inside: true, wide: true });
      await page.screenshot(path.join(output, `dialog-open-${size}.png`), [width, height]);
      // The Role list (board 4-01a: the field that was Preset): as wide as its field (the block's own padding stays outside both), inside the window, its chosen preset marked; Escape closes the list only.
      await page.click('[data-setup-field="role"]');
      await page.waitFor(() => Boolean(document.querySelector('[data-setup-list="role"]')));
      await settle(page);
      assert.deepEqual(await page.eval(() => {
        const list = document.querySelector('[data-setup-list="role"]').getBoundingClientRect(), block = document.querySelector('[data-setup-field="role"]').getBoundingClientRect();
        return { marked: document.querySelector('[data-setup-list="role"] [aria-selected="true"]').getAttribute('data-option'), left: Math.round(list.left - block.left), width: Math.round(list.width - block.width),
          inside: list.bottom <= innerHeight - 8 && list.top >= 0, expanded: document.querySelector('[data-setup-field="role"]').getAttribute('aria-expanded') };
      }), { marked: 'executor', left: 0, width: 0, inside: true, expanded: 'true' });
      await page.screenshot(path.join(output, `role-list-${size}.png`), [width, height]);
      await page.click('[data-setup-list="role"] [data-option="ux-designer"]');
      await page.waitFor(() => !document.querySelector('[data-setup-list]'));
      assert.equal((await fieldTexts(page))[3], words.ux);
      await page.click('[data-setup-field="role"]');
      await page.waitFor(() => Boolean(document.querySelector('[data-setup-list="role"]')));
      await page.press('Escape');
      await page.waitFor(() => !document.querySelector('[data-setup-list]'), { message: 'Escape closes the list' });
      assert.equal(await dialogOpen(page), true, 'and only the list');
      assert.deepEqual(page.errors, []); assert.deepEqual(page.failedRequests, []);
    });
    await t.test(`permission card ${width}x${height} ${language}`, async context => {
      const { page } = await openPage(browser, fixture, templates, { language, width, height }); context.after(() => page.close());
      await page.waitFor(() => Boolean(document.querySelector('[data-conversation*="executor-shop"]')));
      await page.click('[data-conversation*="executor-shop"]');
      await page.waitFor((pending, expired) => Boolean(document.querySelector(`.o-perm[data-approval="${pending}"]`)) && Boolean(document.querySelector(`.o-perm[data-approval="${expired}"]`)), { args: [PENDING, EXPIRED], timeout: 30000 });
      await settle(page);
      assert.deepEqual(await page.eval(id => {
        const card = document.querySelector(`.o-perm[data-approval="${id}"]`), box = card.querySelector('[data-action="approve-always"]');
        return { title: card.querySelector('.o-perm-t').textContent, code: Boolean(card.querySelector('.o-code').textContent), always: box.textContent, buttons: [...card.querySelectorAll('.o-acts .o-btn')].map(node => node.textContent),
          primary: [...card.querySelectorAll('.o-btn.primary')].map(node => node.getAttribute('data-action')), inside: card.getBoundingClientRect().right <= document.querySelector('[data-conversation-panel]').getBoundingClientRect().right };
      }, PENDING), { title: words.permission, code: true, always: words.always, buttons: [words.deny, words.always, words.approve], primary: ['approve'], inside: true });
      assert.deepEqual(await page.eval(id => { const card = document.querySelector(`.o-perm[data-approval="${id}"]`); return { state: card.getAttribute('data-approval-state'), status: card.querySelector('[data-approval-status]').textContent, buttons: card.querySelectorAll('button').length }; }, EXPIRED),
        { state: 'expired', status: words.expired, buttons: 0 });
      await page.eval(id => document.querySelector(`.o-perm[data-approval="${id}"]`).scrollIntoView({ block: 'center' }), PENDING);
      await settle(page);
      await page.screenshot(path.join(output, `permission-${size}.png`), [width, height]);
      // The grant review stays reachable from the same conversation: Details holds the grants with Revoke.
      await page.click('[data-action="session-details"]');
      await page.waitFor(() => Boolean(document.querySelector('[data-grant]')));
      assert.equal(await page.eval(() => document.querySelectorAll('[data-action="revoke-grant"]').length > 0), true);
      assert.deepEqual(page.errors, []); assert.deepEqual(page.failedRequests, []);
    });
  }
  await t.test('Start sends one request for a double click, and selects the real direct chat', async context => {
    const { page, state } = await openPage(browser, fixture, templates, { language: 'en', width: 1440, height: 900 }); context.after(() => page.close());
    await openDialog(page);
    await page.fill('[data-first-message="draft"]', 'Round each line first.');
    await page.eval(() => { const button = document.querySelector('[data-action="send-first"]'); button.click(); button.click(); });
    await page.waitFor(() => Boolean(document.querySelector('[data-conversation-header="project:shop:executor-shop"]')), { timeout: 30000 });
    assert.equal(state.posts.length, 1, 'one request');
    assert.deepEqual(Object.keys(state.posts[0].body).sort(), ['agentChoice', 'expectedRepositoryRevision', 'repositoryId', 'templateId', 'templateRevision']);
    assert.deepEqual({ ...state.posts[0].body, templateRevision: undefined }, { templateId: 'executor', templateRevision: undefined, repositoryId: 'shop', agentChoice: { client: 'claude', model: 'strong', effort: 'auto', mode: null }, expectedRepositoryRevision: 'revision-1' });
    for (let wait = 0; wait < 200 && !state.messages; wait++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(state.messages, 1, 'the first message is sent once and starts the session');
    assert.equal(state.starts ?? 0, 0, 'no second request starts it');
    assert.equal(await page.eval(() => document.querySelector('[data-conversation*="executor-shop"]')?.getAttribute('aria-selected')), 'true');
    assert.deepEqual(page.errors, []);
  });
  await t.test('a lost answer shows Retry and the retry sends the same request again', async context => {
    const { page, state } = await openPage(browser, fixture, templates, { language: 'en', width: 1440, height: 900, creation: ['lost'] }); context.after(() => page.close());
    await openDialog(page);
    await startDraft(page);
    await page.waitFor(() => Boolean(document.querySelector('[data-setup-error]')), { timeout: 30000 });
    await settle(page);
    assert.equal(await page.eval(() => document.querySelector('[data-setup-error]').textContent), WORDS.en.unreachable);
    assert.equal(await dialogOpen(page), true);
    await page.screenshot(path.join(output, 'failed-1440-en.png'), [1440, 900]);
    // The draft has no Start button (board 4-01a): the first message is sent again, and the request keeps its key.
    await startDraft(page);
    await page.waitFor(() => !document.querySelector('[data-draft-conversation]'), { timeout: 30000 });
    assert.equal(state.posts.length, 2); assert.ok(state.posts[0].key); assert.equal(state.posts[1].key, state.posts[0].key, 'the retry keeps the key of the first request');
  });
  await t.test('a stale repository revision refreshes the choices and the next request carries the new revision', async context => {
    const { page, state } = await openPage(browser, fixture, templates, { language: 'es', width: 1440, height: 900, creation: ['stale'] }); context.after(() => page.close());
    await openDialog(page);
    const reads = state.clusterReads;
    await startDraft(page);
    await page.waitFor(() => Boolean(document.querySelector('[data-setup-error]')), { timeout: 30000 });
    assert.equal(await page.eval(() => document.querySelector('[data-setup-error]').textContent), WORDS.es.stale);
    assert.ok(state.clusterReads > reads, 'the repositories were read again');
    assert.deepEqual(await fieldTexts(page), WORDS.es.values, 'the choices stay');
    await startDraft(page);
    await page.waitFor(() => !document.querySelector('[data-draft-conversation]'), { timeout: 30000 });
    assert.equal(state.posts.length, 2); assert.notEqual(state.posts[1].key, state.posts[0].key, 'a refused request is not retried as it was');
    assert.equal(state.posts[0].body.expectedRepositoryRevision, 'revision-1'); assert.equal(state.posts[1].body.expectedRepositoryRevision, 'revision-2');
  });
  await t.test('with no repository added Folders holds no row and the request has no repository', async context => {
    for (const language of ['en', 'es']) {
      const { page, state } = await openPage(browser, fixture, templates, { language, width: 1440, height: 900, repositories: false }); context.after(() => page.close());
      await openDialog(page);
      assert.deepEqual(await folderRows(page), [], 'no repository: the Folders box holds only its Add folder row');
      await page.screenshot(path.join(output, `dialog-no-repository-1440-${language}.png`), [1440, 900]);
      await startDraft(page);
      await page.waitFor(() => !document.querySelector('[data-draft-conversation]'), { timeout: 30000 });
      assert.equal(state.posts[0].body.repositoryId, null); assert.equal('expectedRepositoryRevision' in state.posts[0].body, false);
    }
  });
  await t.test('Deny, Approve and Approve always are sent as the three answers of the request', async context => {
    const sent = [];
    for (const [pick, expected] of [['deny', 'deny'], ['approve', 'approve'], ['always', 'approve-always']]) {
      // Each answer changes the fixture, so each starts from its own.
      const own = await createGuiFixture(); context.after(() => own.close());
      const { page, state } = await openPage(browser, own, templates, { language: 'en', width: 1440, height: 900 }); context.after(() => page.close());
      await page.waitFor(() => Boolean(document.querySelector('[data-conversation*="executor-shop"]')));
      await page.click('[data-conversation*="executor-shop"]');
      await page.waitFor(id => Boolean(document.querySelector(`.o-perm[data-approval="${id}"] [data-action="approve"]`)), { args: [PENDING], timeout: 30000 });
      // Always answers at once (board 12-4, 5-1a): there is no tick to keep and no second press.
      await page.click(`.o-perm[data-approval="${PENDING}"] [data-action="${pick === 'deny' ? 'deny' : pick === 'always' ? 'approve-always' : 'approve'}"]`);
      await page.waitFor(id => document.querySelector(`.o-perm[data-approval="${id}"]`)?.getAttribute('data-approval-state') !== 'pending', { args: [PENDING], timeout: 30000 });
      sent.push(...state.answers.map(answer => answer.body.decision));
      assert.deepEqual(state.answers.map(answer => answer.id), [PENDING]);
      assert.equal(await page.eval(id => document.querySelector(`.o-perm[data-approval="${id}"] .o-perm-s`)?.textContent ?? null, PENDING), 'Answer queued.');
      assert.equal(await page.eval(id => document.querySelectorAll(`.o-perm[data-approval="${id}"] button`).length, PENDING), 0);
      if (pick === 'deny') await page.screenshot(path.join(output, 'permission-answered-1440-en.png'), [1440, 900]);
      assert.equal(sent.at(-1), expected);
    }
    assert.deepEqual(sent, ['deny', 'approve', 'approve-always']);
  });
});

test('widget messages, floating windows and permissions on desktop and phone', { timeout: 1800000 }, async t => {
  const { captureWidgets } = await import('./widget-cover-helpers.mjs');
  await captureWidgets(t);
});
