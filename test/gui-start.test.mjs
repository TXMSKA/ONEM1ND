import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createApi, createOperation, dispose as disposeApi, request } from '../gui/app/api.mjs';
import * as start from '../gui/app/start-api.mjs';
import { customRoleProblems, initialRunsIn, filterRepositories, repositorySelection, validRunsIn } from '../gui/app/clusters.mjs';
import { consumeStart, createNativeAdapter, stopSession } from '../engine/service/adapters.mjs';
import { legacyTreeInventory } from '../engine/legacy-copy.mjs';
import { composeCore } from '../engine/service/service.mjs';
import { STALE_CODES, accountFolder, agentOptions, defaultSelection, holdChoice, joinPending, offerCounts, readHeldChoice, releaseHeldChoice, renderFirstOpen, renderOffers } from '../gui/app/start-api.mjs';
import { copy, document as fakeDocument, nodes } from './add-dom-fixture.mjs';
import { startText } from '../gui/app/start-copy.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

async function world(t, repositories = true) {
  const fixture = await makeCoreFixture(), origin = path.join(fixture.root, 'origin');
  let core, api, adapter;
  t.after(async () => {
    if (api) disposeApi(api);
    try { await core?.http.close(); await adapter?.close(); }
    finally { await dispose(fixture); }
  });
  await mkdir(origin, { recursive: true });
  const directory = path.join(fixture.home, 'Web', 'shop');
  if (repositories) {
    await mkdir(directory, { recursive: true });
    const git = (...args) => new Promise((resolve, reject) => execFile('git', args, { cwd: directory, shell: false, windowsHide: true, signal: t.signal,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL', GIT_TERMINAL_PROMPT: '0' } }, error => error ? reject(error) : resolve()));
    await git('init', '-b', 'main'); await writeFile(path.join(directory, 'source.txt'), 'Retained source.\n');
    await git('add', 'source.txt'); await git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'Fixture');
    await git('worktree', 'add', '-b', 'review', path.join(fixture.home, 'Web', 'shop-work'));
  }
  adapter = createNativeAdapter('codex', { fixture: true, models: ['observed'], transcript: ['{"id":1,"result":{"thread":{"id":"owned"}}}'] });
  const launches = [], nativeCreate = adapter.create.bind(adapter);
  adapter.create = async input => { launches.push(input); return nativeCreate(input); };
  const options = { store: fixture.store, paths: { ...fixture.paths, origin }, now: () => fixture.clock.now, homeDir: fixture.home,
    env: fixture.env, projects: [], adapters: { codex: adapter }, ownedPids: new Set(), probeAgents: async () => ({}) };
  core = await composeCore(options);
  const address = `http://127.0.0.1:${core.http.port}`;
  const response = await fetch(`${address}/api/v1/auth/local`, { method: 'POST', headers: { origin: address, authorization: `Bearer ${core.bootstrap.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ embedded: false, hostOrigin: null, look: null, language: null }) });
  assert.equal(response.status, 201);
  const token = (await response.json()).data.token;
  api = createApi({ location: { origin: address, hash: '' }, fetch }); api.token = token;
  return { fixture, core, options, api, directory, launches };
}

test('browser discovery imports canonical repositories once, retains worktrees and every repository byte', async t => {
  const { api, fixture, launches } = await world(t);
  const before = await legacyTreeInventory(fixture.home);
  const report = (await request(api, 'GET', '/settings/projects')).data, offer = report.discoveryOffer;
  assert.equal((await start.getClusters(api)).data.total, 0);
  assert.equal(repositorySelection(offer).size, 1); assert.equal(offer.groups[0].repositories[0].worktrees.length, 2);
  const selected = repositorySelection(offer);
  assert.equal(filterRepositories(offer, 'review')[0].repositories.length, 1);
  assert.deepEqual(repositorySelection(offer), selected);
  const result = await start.answerRepositoryOffer(api, offer.id, { machine: fixture.machine, repositoryIds: [...selected], confirmed: true, expectedRevision: offer.revision });
  const replay = await start.answerRepositoryOffer(api, offer.id, {}, result.operation);
  assert.deepEqual(replay.data, result.data); assert.equal(replay.meta.replayed, true);
  const clusters = (await start.getClusters(api)).data.items;
  assert.equal(clusters.length, 2); assert.equal(clusters.filter(item => item.link.kind === 'repository').length, 1);
  assert.equal(clusters.find(item => item.link.kind === 'repository').parentId, clusters.find(item => item.link.kind === 'folder').id);
  assert.equal(clusters.every(item => !item.members.length), true); assert.deepEqual(launches, []);
  assert.deepEqual(await legacyTreeInventory(fixture.home), before);
});

test('Not now survives another read and never imports or launches; explicit Overseer creation stays closed', async t => {
  const { api, fixture, launches } = await world(t);
  const offer = (await request(api, 'GET', '/settings/projects')).data.discoveryOffer;
  await start.answerRepositoryOffer(api, offer.id, { machine: fixture.machine, repositoryIds: [], confirmed: false, expectedRevision: offer.revision });
  assert.equal((await request(api, 'GET', '/settings/projects')).data.discoveryOffer.dismissed, true);
  assert.equal((await start.getClusters(api)).data.total, 0); assert.equal(launches.length, 0);
  const clients = (await request(api, 'GET', '/settings/agents')).data.connectedClients;
  const runsIn = initialRunsIn(clients);
  const created = await start.createOverseer(api, { machine: fixture.machine, runsIn, fresh: true, expectedRevision: null });
  assert.equal(created.data.id, 'root:overseer'); assert.equal(created.data.fresh, true); assert.deepEqual(created.data.runsIn, runsIn);
  const replay = await start.createOverseer(api, {}, created.operation);
  assert.equal(replay.data.id, created.data.id); assert.equal(launches.length, 0);
});

test('New agent derives its identity and stored native choice; only explicit selection changes the default', async t => {
  const { api, fixture, launches, options, core } = await world(t, false);
  const cluster = (await start.createCluster(api, { title: 'Ideas', parentId: null, link: { kind: 'none' }, machine: fixture.machine })).data;
  const clients = (await request(api, 'GET', '/settings/agents')).data.connectedClients, runsIn = initialRunsIn(clients);
  assert.ok(validRunsIn(runsIn, clients));
  const created = await start.createClusterAgent(api, cluster.id, { machine: fixture.machine, role: 'executor', runsIn, useAsDefault: false, expectedRevision: cluster.revision });
  assert.equal(created.data.clusterId, cluster.id); assert.equal(created.data.machine, fixture.machine); assert.equal(created.data.role, 'executor');
  assert.equal((await request(api, 'GET', '/settings/agents')).data.defaultRunsIn, null); assert.equal(launches.length, 0);
  const changed = await start.setRunsIn(api, created.data.id, { machine: fixture.machine, runsIn, useAsDefault: true, expectedRevision: created.data.revision });
  assert.deepEqual((await request(api, 'GET', '/settings/agents')).data.defaultRunsIn, runsIn);
  const launch = createOperation({ method: 'POST', path: '/units/:unitId/session', params: { unitId: changed.data.id }, body: { runMode: 'chat', expectedRevision: changed.data.revision } });
  const started = await request(api, 'POST', launch.path, { operation: launch });
  assert.equal(started.data.state, 'queued');
  const context = { ...options, settingsOwner: core.runtime.settingsOwner, principal: { audience: 'desktop', unitId: 'root:master' } };
  const consumed = await consumeStart(context, started.data.requestId);
  assert.equal(consumed.result.state, 'started'); assert.equal(launches.length, 1);
  assert.deepEqual(launches[0].runsIn, runsIn); assert.equal(launches[0].model, runsIn.model); assert.equal(launches[0].effort, runsIn.effort);
  assert.deepEqual(launches[0].launchScope.writeRoots, []);
  await stopSession(context, consumed.result.sessionId, { confirmed: true });
});

test('Git facts, bounded Changes and the reviewed editor are read-only; link removal and Undo preserve files', async t => {
  const { api, fixture, directory, core } = await world(t);
  const report = (await request(api, 'GET', '/settings/projects')).data, offer = report.discoveryOffer;
  await start.answerRepositoryOffer(api, offer.id, { machine: fixture.machine, repositoryIds: [...repositorySelection(offer)], confirmed: true, expectedRevision: offer.revision });
  const cluster = (await start.getClusters(api)).data.items.find(item => item.link.kind === 'repository');
  await writeFile(path.join(directory, 'source.txt'), 'Uncommitted work.\n');
  const before = await legacyTreeInventory(fixture.home);
  const git = (await start.getClusterGit(api, cluster.id, fixture.machine)).data;
  assert.equal(git.branch, 'main'); assert.equal(git.dirtyCount, 1);
  const changes = (await start.getClusterChanges(api, cluster.id, fixture.machine, { limit: 1 })).data;
  assert.equal(changes.items[0].path, 'source.txt'); assert.equal(changes.total, 1);
  await assert.rejects(start.openClusterEditor(api, cluster.id, fixture.machine), { code: 'editor_unavailable' });
  let opened;
  core.runtime.settingsOwner.editorLauncher = { reviewed: true, open: async input => { opened = input; return { requestId: 'reviewed-editor' }; } };
  await start.openClusterEditor(api, cluster.id, fixture.machine); assert.equal(opened.path, directory); assert.equal(opened.shell, false);
  const detached = await start.removeClusterLink(api, cluster.id, { machine: fixture.machine, expectedRevision: cluster.revision });
  assert.equal((await start.getClusters(api)).data.items.find(item => item.id === cluster.id).link.kind, 'none');
  const undo = createOperation({ method: 'POST', path: '/changes/:changeId/undo', params: { changeId: detached.data.changeId }, body: {} });
  await request(api, 'POST', undo.path, { operation: undo });
  assert.equal((await start.getClusters(api)).data.items.find(item => item.id === cluster.id).link.kind, 'repository');
  assert.deepEqual(await legacyTreeInventory(fixture.home), before);
  assert.equal(await readFile(path.join(directory, 'source.txt'), 'utf8'), 'Uncommitted work.\n');
});

// ---- B07: first open and the offers after it

const client = (id, extra = {}) => ({ id, title: id, connected: true, scopeEnforced: true, boundary: 'confined', models: [{ id: 'm', title: 'M', efforts: ['high'], modes: [] }], quota: { known: false, remainingPercent: null, period: null }, ...extra });
const lyra = { ...client('lyra'), models: [{ id: 'local', title: 'Local', efforts: [], modes: ['normal'] }] };
const noteOf = (options, id) => options.find(option => option.id === id)?.note;

test('the agents on offer come from what was found: signed in, signed out, Lyra ready or unavailable, none', () => {
  const found = agentOptions({ clients: [client('claude'), client('codex'), lyra], items: [{ id: 'cursor', found: true }, { id: 'copilot', found: true }] });
  assert.deepEqual(found.map(option => [option.id, option.available, option.note]), [['claude', true, 'Signed in'], ['codex', true, 'Signed in'], ['cursor', false, 'Not signed in'], ['lyra', true, null]]);
  assert.deepEqual(found.find(option => option.id === 'claude').choice, { client: 'claude', model: 'm', effort: 'high', mode: null });
  assert.equal(found.find(option => option.id === 'lyra').choice.mode, 'normal');
  const unavailable = agentOptions({ clients: [client('codex')], items: [{ id: 'lyra', found: false }] });
  assert.equal(noteOf(unavailable, 'lyra'), 'Not available on this device'); assert.equal(unavailable.find(option => option.id === 'lyra').available, false);
  assert.deepEqual(agentOptions({ clients: [], items: [{ id: 'codex', found: false }] }), []);
  assert.equal(noteOf(agentOptions({ clients: [client('cursor', { scopeEnforced: false, boundary: null })], items: [] }), 'cursor'), 'This connection cannot enforce the selected write scope.');
  assert.equal(noteOf(agentOptions({ clients: [client('codex')], items: [], language: 'es' }), 'codex'), 'Sesión iniciada');
  assert.equal(noteOf(agentOptions({ clients: [lyra], items: [], language: 'es' }), 'lyra'), null);
});

test('the option marked at first open is the stored default when it can run, otherwise the first agent that can', () => {
  const options = agentOptions({ clients: [client('claude'), client('codex')], items: [{ id: 'cursor', found: true }] });
  assert.equal(defaultSelection(options), 'claude');
  assert.equal(defaultSelection(options, { client: 'codex' }), 'codex');
  assert.equal(defaultSelection(options, { client: 'cursor' }), 'claude', 'A signed-out agent is never marked.');
  assert.equal(defaultSelection(agentOptions({ clients: [], items: [{ id: 'cursor', found: true }] })), null);
});

test('a held choice stays on this computer, is read back, released, and a broken storage holds nothing', () => {
  const kept = new Map(), storage = { getItem: key => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value), removeItem: key => kept.delete(key) };
  const choice = { client: 'codex', model: 'm', effort: 'high', mode: null };
  assert.equal(readHeldChoice(storage, 'mind'), null);
  assert.equal(holdChoice(storage, 'mind', choice), true);
  assert.deepEqual(readHeldChoice(storage, 'mind'), { format: 'onboarding-overseer-v1', runsIn: choice, fresh: true });
  assert.equal(readHeldChoice(storage, 'other'), null);
  releaseHeldChoice(storage, 'mind'); assert.equal(readHeldChoice(storage, 'mind'), null);
  kept.set('hivem1nd:onboarding:mind', '{not json'); assert.equal(readHeldChoice(storage, 'mind'), null);
  const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  assert.equal(holdChoice(broken, 'mind', choice), false); assert.equal(readHeldChoice(broken, 'mind'), null); releaseHeldChoice(broken, 'mind');
  const plain = new Map(), noRemove = { getItem: key => plain.get(key) ?? null, setItem: (key, value) => plain.set(key, value) };
  holdChoice(noRemove, 'mind', choice); releaseHeldChoice(noRemove, 'mind'); assert.equal(readHeldChoice(noRemove, 'mind'), null);
  assert.equal(joinPending({ joinCandidate: true }), true); assert.equal(joinPending({}), false); assert.equal(joinPending(null), false);
});

const attributeOf = (root, name, value) => nodes(root).filter(node => node.attributes?.[name] === value);
const labelsOf = root => nodes(root).filter(node => node.tagName === 'BUTTON').map(node => node.textContent || node.attributes['data-action']);

test('the first-open card is a radio group with one choice marked, Start, and the states of the frame', () => {
  const noop = () => {};
  const options = agentOptions({ clients: [client('claude'), client('codex'), lyra], items: [{ id: 'cursor', found: true }] });
  const base = { language: 'en', options, selected: 'claude', busy: false, held: false, error: null };
  const card = renderFirstOpen(fakeDocument, base, { onSelect: noop, onStart: noop, onConnect: noop });
  assert.equal(attributeOf(card, 'role', 'radiogroup').length, 1);
  assert.deepEqual(attributeOf(card, 'role', 'radio').map(node => [node.attributes['data-onboarding-option'], node.attributes['aria-checked'], node.attributes.tabindex, node.attributes['aria-disabled'] ?? null]),
    [['claude', 'true', '0', null], ['codex', 'false', '-1', null], ['cursor', 'false', '-1', 'true'], ['lyra', 'false', '-1', null]]);
  assert.equal(attributeOf(card, 'data-action', 'start-overseer')[0].textContent, 'Start');
  assert.equal(nodes(card).filter(node => node.tagName === 'DIALOG').length, 0);
  const failed = renderFirstOpen(fakeDocument, { ...base, error: 'The Overseer was not started.' }, { onSelect: noop, onStart: noop });
  assert.equal(attributeOf(failed, 'role', 'alert')[0].textContent, 'The Overseer was not started.'); assert.equal(attributeOf(failed, 'data-action', 'start-overseer')[0].textContent, 'Retry');
  const held = renderFirstOpen(fakeDocument, { ...base, held: true }, { onSelect: noop, onStart: noop });
  assert.match(attributeOf(held, 'data-onboarding-held', 'true')[0].textContent, /saved on this device/); assert.equal(attributeOf(held, 'data-action', 'start-overseer').length, 0);
  const none = renderFirstOpen(fakeDocument, { ...base, options: [], selected: null }, { onSelect: noop, onStart: noop, onConnect: noop });
  assert.match(attributeOf(none, 'data-onboarding-empty', 'true')[0].textContent, /No agent was found/); assert.deepEqual(labelsOf(none), ['Continue setup']);
  const onlySignedOut = renderFirstOpen(fakeDocument, { ...base, options: agentOptions({ clients: [], items: [{ id: 'cursor', found: true }] }), selected: null }, { onSelect: noop, onStart: noop, onConnect: noop });
  assert.equal(attributeOf(onlySignedOut, 'data-action', 'start-overseer').length, 0); assert.equal(attributeOf(onlySignedOut, 'data-action', 'connect-agent').length, 1);
  const spanish = renderFirstOpen(fakeDocument, { ...base, language: 'es' }, { onSelect: noop, onStart: noop });
  assert.equal(attributeOf(spanish, 'data-action', 'start-overseer')[0].textContent, 'Iniciar'); assert.equal(nodes(spanish).find(node => node.className === 'o-pick-t').textContent, 'Agente del Overseer');
});

test('the offers are action cards: add all, choose, not now for the repositories, add or skip for an account, Retry only on a failure', () => {
  const noop = () => {}, offer = { id: 'o', revision: 'r', groups: [{ id: 'g', title: 'Web', repositories: [{ id: 'a', name: 'shop' }, { id: 'b', name: 'cart' }] }] };
  assert.deepEqual(offerCounts(offer), { count: 2, folders: 1 }); assert.equal(accountFolder({ home: 'C:\\Users\\me\\.codex-work' }), '.codex-work');
  const actions = { repository: { onAddAll: noop, onChoose: noop, onDismiss: noop, onToggle: noop, onAddSelected: noop, onBack: noop, onRetry: noop }, account: () => ({ onAdd: noop, onSkip: noop, onRetry: noop }) };
  const summary = renderOffers(fakeDocument, { language: 'en', repository: { offer, mode: 'summary', selected: new Set(), busy: false, error: null } }, actions);
  assert.deepEqual(labelsOf(summary), ['Add all 2', 'Choose', 'Not now']);
  const choose = renderOffers(fakeDocument, { language: 'en', repository: { offer, mode: 'choose', selected: new Set(['a']), busy: false, error: null } }, actions);
  // Board 3-2b: the chooser opens with its folders closed (one box per folder); Cancel and Add N close it.
  assert.equal(attributeOf(choose, 'type', 'checkbox').length, 1); assert.deepEqual(labelsOf(choose).filter(label => !['Add all 2', 'Choose', 'Not now'].includes(label) && !/^expand-/.test(label)), ['Cancel', 'Add 1']);
  const none = renderOffers(fakeDocument, { language: 'en', repository: { offer, mode: 'choose', selected: new Set(), busy: false, error: null } }, actions);
  assert.equal(attributeOf(none, 'data-action', 'offer-add-selected')[0].disabled, true);
  const failed = renderOffers(fakeDocument, { language: 'en', repository: { offer, mode: 'summary', selected: new Set(), busy: false, error: 'failed' } }, actions);
  assert.equal(attributeOf(failed, 'data-offer-error', 'failed')[0].textContent, 'The answer was not saved.'); assert.ok(labelsOf(failed).includes('Retry'));
  const account = renderOffers(fakeDocument, { language: 'es', accounts: [{ offer: { client: 'codex', home: 'C:\\Users\\me\\.codex-work', label: 'work' }, busy: false, error: null }], notes: [{ key: 'accountAdded', values: { name: 'work' } }] }, actions);
  assert.deepEqual(labelsOf(account), ['Agregar cuenta', 'Omitir']); assert.equal(attributeOf(account, 'data-offer-note', 'accountAdded')[0].textContent, 'Cuenta work agregada');
  assert.equal(renderOffers(fakeDocument, { language: 'en' }, actions), null);
  assert.deepEqual([...STALE_CODES].sort(), ['account_unavailable', 'cluster_changed', 'discovery_not_found', 'revision_conflict']);
});

test('a stale or unknown discovery offer is refused by the service and imports nothing', async t => {
  const { api, fixture } = await world(t);
  const offer = (await request(api, 'GET', '/settings/projects')).data.discoveryOffer, ids = [...repositorySelection(offer)];
  await assert.rejects(start.answerRepositoryOffer(api, offer.id, { machine: fixture.machine, repositoryIds: ids, confirmed: true, expectedRevision: 'old-revision' }), { code: 'revision_conflict' });
  await assert.rejects(start.answerRepositoryOffer(api, '00000000-0000-4000-8000-000000000000', { machine: fixture.machine, repositoryIds: ids, confirmed: true, expectedRevision: offer.revision }), { code: 'discovery_not_found' });
  assert.equal((await start.getClusters(api)).data.total, 0);
  await start.answerRepositoryOffer(api, offer.id, { machine: fixture.machine, repositoryIds: [], confirmed: false, expectedRevision: offer.revision });
  await assert.rejects(start.answerRepositoryOffer(api, offer.id, { machine: fixture.machine, repositoryIds: ids, confirmed: true, expectedRevision: offer.revision }), { code: 'revision_conflict' });
  assert.equal((await start.getClusters(api)).data.total, 0);
  assert.equal((await request(api, 'GET', '/settings/projects')).data.discoveryOffer.dismissed, true);
});

test('a worktree is never imported as a repository of its own', async t => {
  const { api, fixture } = await world(t);
  const offer = (await request(api, 'GET', '/settings/projects')).data.discoveryOffer;
  assert.equal(repositorySelection(offer).size, 1);
  await assert.rejects(start.answerRepositoryOffer(api, offer.id, { machine: fixture.machine, repositoryIds: [offer.groups[0].repositories[0].worktrees[0].id], confirmed: true, expectedRevision: offer.revision }), { code: 'invalid_body' });
  assert.equal((await start.getClusters(api)).data.total, 0);
});

test('extra accounts are offered once, added or skipped by answer, and neither comes back', async t => {
  const { api, fixture } = await world(t, false);
  for (const [folder, file] of [['.codex-work', 'auth.json'], ['.claude-old', '.credentials.json']]) { await mkdir(path.join(fixture.home, folder), { recursive: true }); await writeFile(path.join(fixture.home, folder, file), '{}'); }
  const first = (await start.getAccountOffers(api)).data;
  assert.deepEqual(first.pending.map(item => [item.client, item.label]), [['claude', 'old'], ['codex', 'work']]);
  const codex = first.pending.find(item => item.client === 'codex'), claude = first.pending.find(item => item.client === 'claude');
  const added = await start.answerAccountOffer(api, 'confirm', { client: 'codex', home: codex.home, label: 'work' });
  assert.equal(added.data.clients.codex.some(account => account.label === 'work'), true); assert.equal(added.data.pending.length, 1);
  await assert.rejects(start.answerAccountOffer(api, 'confirm', { client: 'codex', home: codex.home, label: 'work' }), { code: 'account_unavailable' });
  const skipped = await start.answerAccountOffer(api, 'skip', { client: 'claude', home: claude.home });
  assert.equal(skipped.data.pending.length, 0);
  assert.deepEqual((await start.getAccountOffers(api)).data.pending, []);
  assert.equal((await start.getAccountOffers(api)).data.clients.claude.length, 1, 'A skipped account is not added.');
});

test('Start creates the Overseer once through the owner and runtime checks, never restarts it and writes no client file', async t => {
  const { api, fixture, launches } = await world(t, false);
  const before = await legacyTreeInventory(fixture.home);
  const clients = (await request(api, 'GET', '/settings/agents')).data.connectedClients, runsIn = initialRunsIn(clients);
  await assert.rejects(start.createOverseer(api, { machine: fixture.machine, runsIn: { ...runsIn, model: 'not-a-model' }, fresh: true, expectedRevision: null }));
  assert.equal((await request(api, 'GET', '/units')).data.items.filter(unit => unit.role === 'overseer').length, 0);
  const created = await start.createOverseer(api, { machine: fixture.machine, runsIn, fresh: true, expectedRevision: null });
  assert.equal(created.data.id, 'root:overseer'); assert.deepEqual(created.data.runsIn, runsIn);
  await assert.rejects(start.createOverseer(api, { machine: fixture.machine, runsIn, fresh: true, expectedRevision: null }));
  assert.equal((await request(api, 'GET', '/units')).data.items.filter(unit => unit.role === 'overseer').length, 1);
  assert.equal(launches.length, 0);
  assert.deepEqual(await legacyTreeInventory(fixture.home), before);
});

// ---- B08: New conversation. Role, Agent and Works in in one small dialog; Create makes the unit and its direct chat in one request.

const loadDialog = () => import('../gui/app/conversation-dialog.mjs');
const ROLE_IDS = ['executor', 'overlord', 'ux-designer', 'ui-designer', 'writer', 'game-designer', 'security-consultant', 'qa', 'code-reviewer', 'product-manager', 'helper'];
const templateList = () => [{ id: 'blank', role: 'custom', title: 'Blank', description: 'No preset behavior.', revision: 'blank-revision' },
  ...ROLE_IDS.map(id => ({ id, role: id, title: id, description: `The ${id} role.`, revision: `${id}-revision` })),
  ...['adjutant', 'genesis', 'incubator', 'overseer'].map(id => ({ id, role: id, title: id, description: `The ${id} role.`, revision: `${id}-revision` }))];
const repository = (name, extra = {}) => ({ id: `cluster-${name}`, title: name, parentId: null, deleted: false, revision: `${name}-revision`, members: [], link: { kind: 'repository', projectId: name }, ...extra });
const overseerUnit = { id: 'root:overseer', role: 'overseer', machine: 'M', runsIn: { client: 'claude', model: 'm', effort: 'high', mode: null } };
const dialogInputs = (extra = {}) => ({ templates: templateList(), clusters: [repository('shop')], clients: [client('claude'), client('codex')], items: [], overseer: overseerUnit, machine: 'M', ...extra });
const press = (node, key) => { const event = { key, prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } }; node.listeners.keydown(event); return event; };
const noActions = () => ({ onToggle() {}, onChoose() {}, onActive() {}, onClose() {}, onRoleName() {}, onRoleDescription() {}, onCreate() {}, onCancel() {}, onConnect() {} });

test('B08 the Role list is built from the real role templates: Blank first, Custom last, services left out, both languages', async t => {
  const { api } = await world(t, false);
  const { roleChoices } = await loadDialog();
  const templates = (await start.getRoleTemplates(api)).data.items;
  assert.ok(['adjutant', 'genesis', 'incubator', 'overseer'].every(id => templates.some(item => item.id === id)), 'the service lists the services too');
  const roles = roleChoices(templates, 'en');
  assert.deepEqual(roles.map(item => item.id), ['blank', ...ROLE_IDS, 'custom']);
  assert.ok(roles.filter(item => !item.custom).every(item => typeof item.revision === 'string' && item.revision.length > 8 && item.templateId === item.id));
  assert.deepEqual(['blank', 'executor', 'custom'].map(id => roles.find(item => item.id === id).title), ['Blank', 'Executor', 'Custom']);
  assert.ok(roles.every(item => item.hint === undefined), 'a role carries no line under its name');
  const spanish = roleChoices(templates, 'es');
  assert.deepEqual([spanish[0].title, spanish.at(-1).title], ['Vacío', 'Personalizado']);
});

test('B08 the dialog has Role, Agent and Works in with the hint of the role, Cancel and Create, and none of the old form', async () => {
  const dialog = await loadDialog();
  for (const language of ['en', 'es']) {
    const model = dialog.fillConversationModel(dialog.newConversationModel(language), dialogInputs());
    const card = dialog.renderConversationDialog(fakeDocument, model, noActions());
    const fields = nodes(card).filter(node => node.tagName === 'BUTTON' && node.attributes['data-conversation-field']);
    assert.deepEqual(fields.map(node => node.attributes['data-conversation-field']), ['role', 'agent', 'works']);
    assert.deepEqual(fields.map(node => node.attributes['aria-expanded']), ['false', 'false', 'false']);
    const spoken = language === 'en' ? ['New conversation', ['Role', 'Agent', 'Works in'], ['Executor', 'As Overseer, Claude', 'Shop'], ['Cancel', 'Create']]
      : ['Nueva conversación', ['Rol', 'Agente', 'Trabaja en'], ['Executor', 'Como Overseer, Claude', 'Shop'], ['Cancelar', 'Crear']];
    assert.equal(nodes(card).find(node => node.tagName === 'H2').textContent, spoken[0]);
    assert.deepEqual(nodes(card).filter(node => node.className === 'o-fl').map(node => node.textContent), spoken[1]);
    assert.deepEqual(fields.map(node => nodes(node).find(item => item.className === 'o-sv').textContent), spoken[2]);
    assert.deepEqual(['cancel-conversation', 'create-conversation'].map(action => attributeOf(card, 'data-action', action)[0].textContent), spoken[3]);
    assert.equal(nodes(card).find(node => node.className === 'o-fh'), undefined, 'the role field has no line under it');
    assert.equal(attributeOf(card, 'data-action', 'choose-executor').length + attributeOf(card, 'data-action', 'open-runs-picker').length + attributeOf(card, 'name', 'clusterId').length, 0);
    assert.equal(nodes(card).filter(node => node.tagName === 'SELECT' || node.tagName === 'INPUT').length, 0);
  }
});

test('B08 the Role list opens in the window as a listbox: one option marked, arrows, Home, End, type-ahead, Enter and Escape that closes only the list', async () => {
  const dialog = await loadDialog();
  const model = dialog.fillConversationModel(dialog.newConversationModel('en'), dialogInputs());
  const calls = [], actions = { ...noActions(), onActive: index => calls.push(['active', index]), onChoose: (_field, id) => calls.push(['choose', id]), onClose: () => calls.push(['close']) };
  model.open = 'role'; model.active = model.roleItems.findIndex(item => item.id === model.roleId);
  const card = dialog.renderConversationDialog(fakeDocument, model, actions);
  assert.equal(attributeOf(card, 'data-conversation-field', 'role')[0].attributes['aria-expanded'], 'true');
  const menu = attributeOf(card, 'role', 'listbox')[0], options = attributeOf(card, 'role', 'option');
  assert.equal(options.length, 13);
  assert.equal(options.filter(option => option.attributes['aria-selected'] === 'true').length, 1);
  assert.equal(options.find(option => option.attributes['aria-selected'] === 'true').attributes['data-option'], 'executor');
  assert.equal(menu.attributes['aria-activedescendant'], options[1].attributes.id);
  assert.equal(menu.attributes.tabindex, '-1');
  const first = press(menu, 'ArrowDown');
  assert.equal(menu.attributes['aria-activedescendant'], options[2].attributes.id); assert.equal(first.prevented, true); assert.equal(first.stopped, true);
  press(menu, 'End'); assert.equal(menu.attributes['aria-activedescendant'], options[12].attributes.id);
  press(menu, 'ArrowDown'); assert.equal(menu.attributes['aria-activedescendant'], options[12].attributes.id, 'the list does not wrap');
  press(menu, 'Home'); assert.equal(menu.attributes['aria-activedescendant'], options[0].attributes.id);
  press(menu, 'ArrowUp'); assert.equal(menu.attributes['aria-activedescendant'], options[0].attributes.id);
  press(menu, 'q'); assert.equal(menu.attributes['aria-activedescendant'], options[ROLE_IDS.indexOf('qa') + 1].attributes.id);
  press(menu, 'Enter');
  const escape = press(menu, 'Escape');
  assert.deepEqual(calls.filter(call => call[0] !== 'active').map(call => call.join(':')), ['choose:qa', 'close']);
  assert.equal(escape.stopped, true, 'the dialog never sees the Escape that closes the list');
  options[3].listeners.click();
  assert.equal(calls.at(-1).join(':'), 'choose:ux-designer');
});

test('B08 Works in is None when no repository is added, the Agent says when nothing is connected, and Custom asks for its name and description', async () => {
  const dialog = await loadDialog();
  assert.deepEqual(dialog.worksInChoices([], 'en').map(item => [item.id, item.label]), [['none', 'None']]);
  assert.deepEqual(dialog.worksInChoices([repository('shop'), { ...repository('old'), deleted: true }, { ...repository('notes'), link: { kind: 'folder' } }], 'en').map(item => item.id), ['cluster-shop', 'none']);
  const empty = dialog.fillConversationModel(dialog.newConversationModel('en'), dialogInputs({ clusters: [], clients: [], overseer: null }));
  const card = dialog.renderConversationDialog(fakeDocument, empty, noActions());
  const works = attributeOf(card, 'data-conversation-field', 'works')[0];
  assert.equal(works.disabled, true); assert.equal(nodes(works).find(node => node.className === 'o-sv').textContent, 'None');
  assert.match(copy(card), /No repository has been added yet/);
  assert.equal(attributeOf(card, 'data-conversation-field', 'agent')[0].disabled, true);
  assert.match(copy(card), /No connected agent/); assert.equal(attributeOf(card, 'data-action', 'connect-agent').length, 1);
  assert.equal(attributeOf(card, 'data-action', 'create-conversation')[0].disabled, true);
  assert.equal(dialog.conversationRequest(empty), null);
  const custom = dialog.fillConversationModel(dialog.newConversationModel('en'), dialogInputs());
  custom.roleId = 'custom';
  const fields = dialog.renderConversationDialog(fakeDocument, custom, noActions());
  assert.deepEqual(['roleName', 'roleDescription'].map(name => attributeOf(fields, 'data-start-field', name).length), [1, 1]);
  assert.equal(attributeOf(fields, 'data-start-field', 'roleName')[0].attributes.maxlength, '60');
  assert.equal(dialog.conversationRequest(custom), null, 'Custom is created from its own name and description, not from a template');
  assert.deepEqual(Object.keys(customRoleProblems(custom.roleName, custom.roleDescription)), ['roleName', 'roleDescription']);
});

test('B08 the Agent defaults to the Overseer agent, lists the others that can run, and the same choice is sent as such', async () => {
  const dialog = await loadDialog();
  const model = dialog.fillConversationModel(dialog.newConversationModel('en'), dialogInputs({ items: [{ id: 'cursor', found: true }] }));
  assert.deepEqual(model.agentItems.map(item => item.id), ['same', 'claude', 'codex']);
  assert.equal(model.agentId, 'same');
  assert.equal(model.agentItems[0].label, 'As Overseer, Claude');
  assert.deepEqual(dialog.conversationRequest(model), { templateId: 'executor', templateRevision: 'executor-revision', repositoryId: 'shop', agentChoice: 'same-as-overseer', expectedRepositoryRevision: 'shop-revision' });
  model.agentId = 'codex'; model.worksId = 'none'; model.roleId = 'blank';
  assert.deepEqual(dialog.conversationRequest(model), { templateId: 'blank', templateRevision: 'blank-revision', repositoryId: null, agentChoice: model.agentItems[2].value });
  assert.equal(model.agentItems[2].value.client, 'codex');
  const away = dialog.fillConversationModel(dialog.newConversationModel('en'), dialogInputs({ overseer: { ...overseerUnit, machine: 'OTHER' } }));
  assert.deepEqual(away.agentItems.map(item => item.id), ['claude', 'codex']); assert.equal(away.agentId, 'claude');
  const spanish = dialog.fillConversationModel(dialog.newConversationModel('es'), dialogInputs());
  assert.equal(spanish.agentItems[0].label, 'Como Overseer, Claude');
});

test('B08 Create makes the unit and its direct chat in one request, names it on the server and selects the real chat; a replay creates nothing twice', async t => {
  const { api, fixture } = await world(t);
  const dialog = await loadDialog();
  const offer = (await request(api, 'GET', '/settings/projects')).data.discoveryOffer;
  await start.answerRepositoryOffer(api, offer.id, { machine: fixture.machine, repositoryIds: [...repositorySelection(offer)], confirmed: true, expectedRevision: offer.revision });
  const clients = (await request(api, 'GET', '/settings/agents')).data.connectedClients, runsIn = initialRunsIn(clients);
  await start.createOverseer(api, { machine: fixture.machine, runsIn, fresh: true, expectedRevision: null });
  const inputs = async () => ({ templates: (await start.getRoleTemplates(api)).data.items, clusters: (await start.getClusters(api)).data.items, clients, items: [],
    overseer: (await request(api, 'GET', '/units/:unitId', { params: { unitId: 'root:overseer' } })).data, machine: fixture.machine });
  const model = dialog.fillConversationModel(dialog.newConversationModel('en'), await inputs());
  assert.equal(model.worksId, model.worksItems.find(item => item.cluster?.link.projectId).id, 'the first repository is chosen');
  model.roleId = 'qa';
  const body = dialog.conversationRequest(model);
  const unitsBefore = (await request(api, 'GET', '/units')).data.total, chatsBefore = (await request(api, 'GET', '/chats')).data.total;
  const made = await start.createConversation(api, body);
  assert.equal(made.status, 201); assert.equal(made.data.status, 'ready');
  assert.match(made.data.unitId, /^project:[a-z0-9-]+:qa-[0-9a-f]{32}$/);
  assert.equal((await request(api, 'GET', '/units')).data.total, unitsBefore + 1); assert.equal((await request(api, 'GET', '/chats')).data.total, chatsBefore + 1);
  const opened = await dialog.openCreatedConversation(api, made.data);
  assert.equal(opened.chat.id, made.data.chatId); assert.equal(opened.unit.id, made.data.unitId); assert.equal(opened.unit.role, 'qa');
  assert.equal(opened.chat.kind, 'direct'); assert.deepEqual([...opened.chat.members].sort(), ['root:master', made.data.unitId].sort());
  assert.deepEqual(opened.unit.runsIn, runsIn, 'the Overseer agent is the default');
  const both = await Promise.all([start.createConversation(api, body, made.operation), start.createConversation(api, body, made.operation)]);
  assert.deepEqual(both.map(item => item.data.unitId), [made.data.unitId, made.data.unitId]);
  assert.equal((await request(api, 'GET', '/units')).data.total, unitsBefore + 1, 'a double submit creates one conversation');
  const rootBody = dialog.conversationRequest({ ...model, worksId: 'none', roleId: 'blank' });
  assert.equal(rootBody.repositoryId, null);
  const root = await start.createConversation(api, rootBody);
  assert.match(root.data.unitId, /^root:agent-[0-9a-f]{32}$/);
  assert.equal((await dialog.openCreatedConversation(api, root.data)).chat.id, root.data.chatId);
  await assert.rejects(dialog.openCreatedConversation(api, { ...root.data, chatId: made.data.chatId }), error => error.code === 'conversation_mismatch');
});

test('B08 with no repository added the conversation is a root agent; a stale repository revision is refused, refreshed and then accepted', async t => {
  const { api, fixture } = await world(t);
  const dialog = await loadDialog();
  const clients = (await request(api, 'GET', '/settings/agents')).data.connectedClients, runsIn = initialRunsIn(clients);
  await start.createOverseer(api, { machine: fixture.machine, runsIn, fresh: true, expectedRevision: null });
  const read = async () => ({ templates: (await start.getRoleTemplates(api)).data.items, clusters: (await start.getClusters(api)).data.items, clients, items: [],
    overseer: (await request(api, 'GET', '/units/:unitId', { params: { unitId: 'root:overseer' } })).data, machine: fixture.machine });
  const none = dialog.fillConversationModel(dialog.newConversationModel('en'), await read());
  assert.deepEqual(none.worksItems.map(item => item.id), ['none']); assert.equal(none.worksId, 'none');
  const root = await start.createConversation(api, dialog.conversationRequest(none));
  assert.match(root.data.unitId, /^root:executor-[0-9a-f]{32}$/); assert.equal(root.data.repositoryId, null);
  const offer = (await request(api, 'GET', '/settings/projects')).data.discoveryOffer;
  await start.answerRepositoryOffer(api, offer.id, { machine: fixture.machine, repositoryIds: [...repositorySelection(offer)], confirmed: true, expectedRevision: offer.revision });
  const model = dialog.fillConversationModel(none, await read());
  assert.equal(model.worksItems.length, 2, 'the new repository appears after a refresh');
  model.worksId = model.worksItems[0].id;
  const total = (await request(api, 'GET', '/units')).data.total;
  await assert.rejects(start.createConversation(api, { ...dialog.conversationRequest(model), expectedRepositoryRevision: '0'.repeat(64) }), error => {
    assert.equal(error.code, 'revision_conflict'); assert.equal(dialog.isStaleConversation(error), true); assert.equal(dialog.conversationErrorKey(error), 'conversationStale'); return true;
  });
  assert.equal((await request(api, 'GET', '/units')).data.total, total, 'a refused request creates nothing');
  const fresh = dialog.fillConversationModel(model, await read());
  assert.equal(fresh.worksId, model.worksItems[0].id, 'the choice survives the refresh');
  const made = await start.createConversation(api, dialog.conversationRequest(fresh));
  assert.equal(made.data.repositoryId, 'shop');
});

test('B08 a failed creation says so in the language of the person and offers Retry; an unanswered one retries the same request', async t => {
  const { api, fixture } = await world(t, false);
  const dialog = await loadDialog();
  const clients = (await request(api, 'GET', '/settings/agents')).data.connectedClients, runsIn = initialRunsIn(clients);
  await start.createOverseer(api, { machine: fixture.machine, runsIn, fresh: true, expectedRevision: null });
  const failure = await start.createConversation(api, { templateId: 'qa', repositoryId: null, agentChoice: { ...runsIn, model: 'missing' } }).then(() => null, error => error);
  assert.ok(failure && failure.status >= 400 && failure.status < 500);
  assert.equal(dialog.conversationErrorKey(failure), 'conversationAgent');
  assert.equal(dialog.conversationErrorKey(Object.assign(new Error('x'), { code: 'template_not_found', status: 404 })), 'conversationFailed');
  assert.equal(dialog.conversationErrorKey(Object.assign(new Error('x'), { operation: { id: 'x' } })), 'conversationUnreachable');
  const model = dialog.fillConversationModel(dialog.newConversationModel('en'), dialogInputs());
  assert.equal(attributeOf(dialog.renderConversationDialog(fakeDocument, model, noActions()), 'data-action', 'create-conversation')[0].textContent, 'Create');
  model.failed = true;
  assert.equal(attributeOf(dialog.renderConversationDialog(fakeDocument, model, noActions()), 'data-action', 'create-conversation')[0].textContent, 'Retry');
  model.language = 'es';
  assert.equal(attributeOf(dialog.renderConversationDialog(fakeDocument, model, noActions()), 'data-action', 'create-conversation')[0].textContent, 'Reintentar');
  assert.deepEqual(['en', 'es'].map(language => startText(language, 'conversationFailed')), ['The conversation was not created.', 'No se creó la conversación.']);
});
