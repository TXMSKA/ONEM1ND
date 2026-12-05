import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { copy, document, nodes } from './add-dom-fixture.mjs';
import { createNativeAdapter } from '../engine/service/adapters.mjs';
import { CLAUDE_MODEL_ALIASES, confirmsModel, launchArgs } from '../engine/service/native-launch.mjs';
import { validateRunsIn } from '../engine/service/runs-in.mjs';
import { connectedClients } from '../engine/service/settings.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

// Package G7: an alias row and a pinned row per family (M4.9), "Others" as a plain row, the list's height, the effort list in flow (M4.11).
const setupModule = () => import('../gui/app/session-setup.mjs');
const byAttr = (root, name, value) => nodes(root).filter(node => node.attributes?.[name] !== undefined && (value === undefined || node.attributes[name] === value));
const has = (node, name) => new RegExp(`\\b${name}\\b`).test(node.className ?? node.attributes?.class ?? '');

const levels = ['low', 'medium', 'high', 'xhigh', 'max'];
const entry = ([id, title]) => ({ id, title, efforts: levels, modes: [] });
// What the probe lists for Claude Code: each family's alias beside the exact model, and older models.
const WITH_ALIASES = { id: 'claude', title: 'Claude', connected: true, models: [['opus', 'Opus'], ['claude-opus-5-5', 'Opus 5.5'], ['sonnet', 'Sonnet'], ['claude-sonnet-5-5', 'Sonnet 5.5'],
  ['haiku', 'Haiku'], ['claude-haiku-5-5', 'Haiku 5.5'], ['claude-opus-4-1', 'Opus 4.1'], ['claude-sonnet-4-5', 'Sonnet 4.5']].map(entry) };
const NO_ALIASES = { id: 'codex', title: 'Codex', connected: true, models: [['gpt-5-5', 'GPT-5.5'], ['gpt-5-4', 'GPT-5.4'], ['gpt-5-mini', 'GPT-5 mini']].map(entry) };
const TEMPLATES = [{ id: 'executor', role: 'executor', title: 'Builder', description: 'Carry out the tasks.', revision: 'r1' }];
const ACTIONS = { onToggle() {}, onChoose() {}, onSearch() {}, onOthers() {} };
const fill = async (clients, { language = 'en', base = null, modelId = null } = {}) => {
  const { fillSetup, setupModel } = await setupModule();
  const model = setupModel({ kind: 'agent', ordinal: 1, language, unit: { folders: ['C:\\plants'], runsIn: base } });
  if (modelId) model.modelId = modelId;
  return fillSetup(model, { items: clients.map(client => ({ id: client.id, found: true })), clients, templates: TEMPLATES, clusters: [], defaultRunsIn: base });
};
const field = (block, key) => copy(byAttr(block, 'data-setup-field', key)[0]);

for (const language of ['en', 'es']) {
  test(`${language}: the list has an alias row and a pinned row per family, "Others" is a plain row, and the tick marks the one stored`, async () => {
    const { renderSetupBlock, setupChoice } = await setupModule();
    const model = await fill([WITH_ALIASES], { language });
    model.open = 'model';
    const block = renderSetupBlock(document, model, ACTIONS);
    const list = byAttr(block, 'data-setup-list', 'model')[0];
    const rows = byAttr(list, 'data-option');
    assert.deepEqual(rows.map(row => copy(row)), ['Opus', 'Opus 5.5', 'Sonnet', 'Sonnet 5.5', 'Haiku', 'Haiku 5.5'], 'M4.9: Opus, Opus 5.5, Sonnet, Sonnet 5.5, Haiku, Haiku 5.5');
    assert.deepEqual(rows.map(row => row.attributes['data-option']), ['opus', 'claude-opus-5-5', 'sonnet', 'claude-sonnet-5-5', 'haiku', 'claude-haiku-5-5']);
    assert.ok(rows.every(row => row.attributes.title === undefined && has(row, 'one')), 'one line each, no tooltip needed: each row reads as what it is');
    assert.equal(copy(nodes(list).find(node => has(node, 'ss-gl'))), language === 'es' ? 'Recientes' : 'Latest');
    const others = byAttr(list, 'data-action', 'other-models')[0];
    assert.equal(copy(others), language === 'es' ? 'Otros' : 'Others', 'a plain row: no count, no chevron');
    assert.equal(nodes(others).filter(node => has(node, 'context-badge') || has(node, 'ss-chev')).length, 0);
    assert.equal(others.getAttribute('aria-label'), language === 'es' ? 'Otros modelos, 2' : 'Other models, 2');
    // Nothing stored yet: the first row (the alias) is chosen; the field reads "Opus"; the tick is on that row only.
    assert.equal(model.modelId, 'opus');
    assert.equal(field(block, 'model'), 'Opus');
    assert.deepEqual(rows.filter(row => row.attributes['aria-selected'] === 'true').map(row => row.attributes['data-option']), ['opus']);
    assert.equal(setupChoice(model).runsIn.model, 'opus', 'the alias is what is stored');
  });

  test(`${language}: choosing the pinned row stores the exact model, and the field reads "Opus 5.5"; the older models stay under Others`, async () => {
    const { renderSetupBlock, setupChoice } = await setupModule();
    const model = await fill([WITH_ALIASES], { language, modelId: 'claude-opus-5-5' });
    model.open = 'model';
    const chosen = [];
    const block = renderSetupBlock(document, model, { ...ACTIONS, onChoose: (key, value) => chosen.push([key, value]) });
    byAttr(block, 'data-option', 'claude-opus-5-5')[0].listeners.click({ target: { closest: () => null } });
    byAttr(block, 'data-option', 'haiku')[0].listeners.click({ target: { closest: () => null } });
    assert.deepEqual(chosen, [['model', 'claude-opus-5-5'], ['model', 'haiku']]);
    assert.equal(field(block, 'model'), 'Opus 5.5');
    assert.deepEqual(byAttr(byAttr(block, 'data-setup-list', 'model')[0], 'data-option').filter(row => row.attributes['aria-selected'] === 'true').map(row => row.attributes['data-option']), ['claude-opus-5-5']);
    assert.equal(setupChoice(model).runsIn.model, 'claude-opus-5-5');
    // An older model opens Others in place and reads by its own name.
    const oldModel = await fill([WITH_ALIASES], { language, modelId: 'claude-sonnet-4-5' }); oldModel.open = 'model';
    const old = renderSetupBlock(document, oldModel, ACTIONS);
    assert.equal(field(old, 'model'), 'Sonnet 4.5');
    assert.deepEqual(byAttr(byAttr(old, 'data-setup-list', 'model')[0], 'data-option').map(row => copy(row)).slice(-2), ['Opus 4.1', 'Sonnet 4.5']);
  });

  test(`${language}: a saved alias stays the alias; a saved exact id stays exact; a search finds both rows`, async () => {
    const { renderSetupBlock, setupChoice, modelGroups } = await setupModule();
    const saved = await fill([WITH_ALIASES], { language, base: { client: 'claude', model: 'sonnet', effort: 'high', mode: null } });
    assert.equal(saved.modelId, 'sonnet');
    assert.equal(field(renderSetupBlock(document, saved, ACTIONS), 'model'), 'Sonnet');
    assert.equal(setupChoice(saved).runsIn.model, 'sonnet');
    const pinned = await fill([WITH_ALIASES], { language, base: { client: 'claude', model: 'claude-sonnet-5-5', effort: 'high', mode: null } });
    assert.equal(pinned.modelId, 'claude-sonnet-5-5');
    assert.equal(field(renderSetupBlock(document, pinned, ACTIONS), 'model'), 'Sonnet 5.5');
    assert.deepEqual(modelGroups(WITH_ALIASES.models, { query: 'sonnet' }).items.map(item => item.id), ['sonnet', 'claude-sonnet-5-5', 'claude-sonnet-4-5']);
  });
}

test('a provider without aliases shows its models as before: the family for the latest, the exact name as the tooltip', async () => {
  const { renderSetupBlock, modelGroups, isAliasModel } = await setupModule();
  assert.ok(NO_ALIASES.models.every(model => !isAliasModel(model)));
  const model = await fill([NO_ALIASES]);
  model.open = 'model';
  const block = renderSetupBlock(document, model, ACTIONS);
  const rows = byAttr(byAttr(block, 'data-setup-list', 'model')[0], 'data-option');
  assert.deepEqual(rows.map(row => [copy(row), row.attributes.title]), [['GPT', 'GPT-5.5'], ['GPT mini', 'GPT-5 mini']]);
  assert.equal(modelGroups(NO_ALIASES.models).items.length, 2);
  assert.equal(field(block, 'model'), 'GPT');
  // An alias with no model of its own family beside it is a row by itself.
  assert.deepEqual(modelGroups([entry(['opus', 'Opus']), entry(['x-1', 'X 1'])]).items.map(item => item.id), ['opus', 'x-1']);
});

test('the effort list is in flow, with its note above it (M4.11), no heading, rows as the model list', async () => {
  const { renderSetupBlock } = await setupModule();
  for (const language of ['en', 'es']) {
    const model = await fill([WITH_ALIASES], { language });
    model.open = 'effort';
    const block = renderSetupBlock(document, model, ACTIONS);
    const grid = nodes(block).find(node => has(node, 'ss-grid'));
    const list = byAttr(block, 'data-setup-list', 'effort')[0];
    const note = byAttr(block, 'data-setup-note', 'effort')[0];
    assert.deepEqual(grid.children.map(child => child.attributes['data-setup-row'] ?? (child === note ? 'note' : child === list ? 'list' : '?')), ['model', 'effort', 'note', 'list'], 'the note, then the list, after the two fields');
    assert.equal(byAttr(grid.children[1], 'data-setup-list').length, 0, 'not drawn inside the Effort field');
    assert.ok(has(list, 'ss-inline') && has(list, 'ss-flow'), String(list.className));
    assert.match(copy(note), language === 'es' ? /^Con Auto, el agente o el Overseer/ : /^With Auto, the agent or the Overseer sets the effort for each task it gives\./);
    assert.equal(nodes(list).filter(node => has(node, 'ss-gl') || has(node, 'ss-foot')).length, 0, 'no heading and no foot in the list');
    assert.deepEqual(byAttr(list, 'data-option').map(row => copy(row)), language === 'es' ? ['Auto', 'Bajo', 'Medio', 'Alto', 'Intensivo', 'Máximo'] : ['Auto', 'Low', 'Medium', 'High', 'Intensive', 'Max']);
    assert.deepEqual(byAttr(list, 'data-option').filter(row => row.attributes['aria-selected'] === 'true').map(row => row.attributes['data-option']), ['auto']);
    const order = block.children.map(child => child.attributes?.['data-setup-row'] ?? (has(child, 'ss-grid') ? 'grid' : ''));
    assert.deepEqual(order.filter(Boolean), ['role', 'provider', 'grid', 'folders']);
    model.open = null;
    assert.deepEqual(nodes(renderSetupBlock(document, model, ACTIONS)).find(node => has(node, 'ss-grid')).children.map(child => child.attributes['data-setup-row']), ['model', 'effort']);
  }
  // The Role list stays as it was: a layer over the card, its own search row.
  const model = await fill([WITH_ALIASES]);
  model.open = 'role';
  const role = byAttr(renderSetupBlock(document, model, ACTIONS), 'data-setup-list', 'role')[0];
  assert.ok(role && !has(role, 'ss-flow') && !has(role, 'ss-inline'));
});

test('the list stops at 308 px, has no bottom fade, and the note is the board\'s (M4.9, M4.11)', async () => {
  const css = await readFile(new URL('../gui/app/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.ss-flow \.ss-scroll \{ max-height: 308px; \}/);
  assert.match(css, /\.ss-flow \.ss-scroll\.fade-t, \.ss-flow \.ss-scroll\.fade-b, \.ss-flow \.ss-scroll\.fade-t\.fade-b \{ -webkit-mask-image: none; mask-image: none; \}/);
  assert.match(css, /\.ss-flow \.ss-more \{ margin-top: 0; border-top: 0; \}/);
  assert.match(css, /\.ss-effort-note \{ grid-column: 1 \/ -1; margin: 0; color: var\(--mute\); font-size: 12\.5px; line-height: 17px; \}/);
});

test('the alias names of the engine and of the setup are the same three, and the launch passes the alias as it is', async () => {
  const { MODEL_ALIASES } = await setupModule();
  assert.deepEqual([...MODEL_ALIASES], [...CLAUDE_MODEL_ALIASES]);
  assert.deepEqual([...CLAUDE_MODEL_ALIASES], ['opus', 'sonnet', 'haiku']);
  const args = launchArgs('claude', { runsIn: { client: 'claude', model: 'opus', effort: 'high', mode: null }, nativeSessionId: randomUUID() });
  assert.equal(args[args.indexOf('--model') + 1], 'opus', 'the alias, not the id it resolves to now');
  assert.equal(confirmsModel('opus', 'claude-opus-5-5'), true);
  assert.equal(confirmsModel('opus', 'claude-opus-4-1-20250805'), true);
  assert.equal(confirmsModel('sonnet', 'claude-opus-5-5'), false);
  assert.equal(confirmsModel('claude-opus-5-5', 'claude-opus-5-5'), true);
  assert.equal(confirmsModel('claude-opus-5-5', 'claude-opus-4-1'), false, 'an exact id is still confirmed exactly');
  assert.equal(confirmsModel('opus', undefined), false);
  assert.equal(confirmsModel('gpt-5-5', 'opus'), false, 'only the three aliases are resolved');
  // The launch choice is checked against the catalog: the alias is accepted where the probe listed it, refused where it did not.
  const catalog = [{ id: 'claude', connected: true, models: WITH_ALIASES.models }];
  assert.equal(validateRunsIn({ client: 'claude', model: 'haiku', effort: 'low', mode: null }, catalog).model, 'haiku');
  assert.throws(() => validateRunsIn({ client: 'claude', model: 'haiku', effort: 'low', mode: null }, [{ id: 'claude', connected: true, models: WITH_ALIASES.models.filter(item => item.id !== 'haiku') }]), { code: 'unsupported_launch_choice' });
});

function child(onMessage) {
  const proc = new EventEmitter(); proc.stdout = new EventEmitter(); proc.stderr = new EventEmitter(); proc.pid = 5151; proc.exitCode = null; proc.writes = [];
  proc.stdin = { write(line) { const message = JSON.parse(line); proc.writes.push(message); queueMicrotask(() => onMessage(message, value => proc.stdout.emit('data', `${JSON.stringify(value)}\n`))); }, end() {} };
  proc.kill = () => { proc.killed = true; proc.exitCode = 0; proc.emit('exit', 0); };
  return proc;
}

test('the probe of Claude Code lists each alias beside the exact model it resolves to, once, and nothing else changes', async t => {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  const effort = { supportsEffort: true, supportedEffortLevels: ['low', 'high'] };
  const native = child((message, send) => {
    const response = message.request.subtype === 'initialize' ? { account: { apiKeySource: 'fixture-provider' }, models: [
      { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default', ...effort },
      { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5', ...effort },
      { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5', ...effort },
      { value: 'claude-haiku-5-5', displayName: 'Haiku 5.5', ...effort },
      { value: 'opus[1m]', resolvedModel: 'claude-opus-5-5-1m', displayName: 'Opus 5.5 (1M)', ...effort },
    ] } : { rate_limits_available: false };
    send({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response } });
  });
  const adapter = createNativeAdapter('claude', { command: 'known-client', spawn: () => native, timeoutMs: 1000 }); t.after(() => adapter.close());
  const reports = await connectedClients({ paths: fixture.paths, store: fixture.store, adapters: { claude: adapter } });
  assert.deepEqual(reports[0].models.map(item => [item.id, item.title]), [['claude-opus-5-5', 'Default'], ['opus', 'Opus'], ['claude-opus-5-5', 'Opus 5.5'], ['sonnet', 'Sonnet'],
    ['claude-sonnet-5-5', 'Sonnet 5.5'], ['claude-haiku-5-5', 'Haiku 5.5'], ['claude-opus-5-5-1m', 'Opus 5.5 (1M)']]);
});

test('an agent saved with an alias launches with the alias and is confirmed by the model the program runs; another family is refused', async t => {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  const report = { id: 'claude', title: 'Claude', connected: true, scopeEnforced: true, models: [{ id: 'opus', title: 'Opus', efforts: ['high'], modes: [] }, { id: 'claude-opus-5-5', title: 'Opus 5.5', efforts: ['high'], modes: [] }],
    quota: { remainingPercent: null, period: null, known: false } };
  for (const [runs, reported, accepted] of [['opus', 'claude-opus-5-5', true], ['opus', 'claude-sonnet-5-5', false], ['claude-opus-5-5', 'claude-opus-5-5', true]]) {
    const launches = [];
    const native = child((message, send) => { if (message.type === 'user') send({ type: 'system', subtype: 'init', session_id: native.nativeId, model: reported }); });
    const spawn = (command, args, options) => { launches.push({ command, args, options }); native.nativeId = args[args.indexOf('--session-id') + 1]; return native; };
    const adapter = createNativeAdapter('claude', { command: 'known-client', describe: async () => report, timeoutMs: 1000,
      enforceScope: async launch => ({ verified: true, spawn: () => spawn(launch.command, launch.args, launch.options) }) });
    t.after(() => adapter.close());
    const runsIn = { client: 'claude', model: runs, effort: 'high', mode: null };
    const start = adapter.create({ unitId: 'root:worker', cwd: fixture.root, model: runsIn.model, effort: runsIn.effort, runsIn, launchScope: { id: randomUUID(), writeRoots: [] } });
    if (accepted) await start; else await assert.rejects(start, { code: 'unsupported_launch_choice' });
    assert.equal(launches[0].args[launches[0].args.indexOf('--model') + 1], runs, `launched with ${runs}`);
  }
});
