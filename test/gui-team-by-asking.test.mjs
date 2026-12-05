import assert from 'node:assert/strict';
import test from 'node:test';
import { createGroup } from '../gui/app/actions.mjs';
import { messageParts } from '../gui/app/chat-media.mjs';
import { postMessage } from '../gui/app/chats.mjs';
import { dispose, renderShell } from '../gui/app/main.mjs';
import { copy, document, nodes } from './add-dom-fixture.mjs';
import { createGuiFixture } from './gui-fixture.mjs';
import { bootDesktop, click, nodeText, projectsSeed, waitFor } from './gui-wired-dom.mjs';

// Package P18, boards 6-09a (A team by asking) and 6-09b (A named provider not connected): the Overseer's answer carries the team it made as a card
// of its agents, the lead first with its tag, and, when a client the person named is not connected, the two answers under the refusal.
const A = 'project:blog:executor-shop', B = 'project:shop:executor-shop', C = 'env:web:overlord-web';
const view = () => import('../gui/app/room-view.mjs');
const byAttr = (root, name, value) => nodes(root).filter(node => node.attributes?.[name] !== undefined && (value === undefined || node.attributes[name] === value));
const ID = '5c977c77-c49b-4050-bf27-f6700c90a6f5';
const unit = (id, name, role, client) => ({ id, unit: id.split(':')[1], alias: name, role, scope: { kind: 'root' }, runsIn: { client } });
const DESIGNER = unit('root:designer', 'Designer', 'overlord', 'claude'), BUILDER = unit('root:builder', 'Builder', 'executor', 'codex'), REVIEWER = unit('root:reviewer', 'Reviewer', 'qa', 'codex');
const TEAM = { id: ID, chatId: ID, title: 'Plant screens', members: [BUILDER.id, DESIGNER.id, REVIEWER.id], link: { kind: 'none' }, deleted: false, leaderId: DESIGNER.id };

test('the parts of a team and of a refusal are read; any other shape is left out', () => {
  const parts = messageParts([{ kind: 'team', path: ID, label: 'Plant screens' }, { kind: 'use-client', path: 'codex', label: 'cursor' }, { kind: 'open-settings', path: 'agents', label: 'cursor' },
    { kind: 'team', path: 'not-an-id' }, { kind: 'use-client', path: 'gemini' }, { kind: 'open-settings', path: 'elsewhere' }]);
  assert.deepEqual(parts.teams, [{ id: ID, label: 'Plant screens' }]);
  assert.deepEqual(parts.offers, [{ kind: 'use-client', client: 'codex', missing: 'cursor' }, { kind: 'open-settings', missing: 'cursor' }]);
  assert.deepEqual(messageParts([]).teams, []);
});

test('6-09a: the card has one row for each agent, the lead first with its tag, the provider under each name; a row opens its agent', async () => {
  const { renderTeamCard } = await view();
  const opened = [];
  for (const [language, lead] of [['en', 'Lead'], ['es', 'Líder']]) {
    const card = renderTeamCard(document, { language, group: TEAM, units: [DESIGNER, BUILDER, REVIEWER], onOpen: item => opened.push(item.id) });
    const rows = byAttr(card, 'data-team-member');
    assert.deepEqual(rows.map(row => row.attributes['data-team-member']), [DESIGNER.id, BUILDER.id, REVIEWER.id], 'the lead first, the others as the group holds them');
    assert.equal(byAttr(card, 'data-lead-tag').length, 1);
    assert.match(copy(rows[0]), new RegExp(`Designer[\\s\\S]*Claude[\\s\\S]*${lead}`));
    assert.match(copy(rows[1]), /Builder[\s\S]*OpenAI/);
    assert.equal(rows[0].className, 'o-row rm-team-row');
  }
  const card = renderTeamCard(document, { language: 'en', group: TEAM, units: [DESIGNER, BUILDER, REVIEWER], onOpen: item => opened.push(item.id) });
  byAttr(card, 'data-team-member', REVIEWER.id)[0].listeners.click({});
  assert.deepEqual(opened, [REVIEWER.id]);
});

test('6-09b: Use {client} and Open Settings, in English and Spanish', async () => {
  const { renderProviderOffer } = await view();
  const calls = [];
  const offers = [{ kind: 'use-client', client: 'codex', missing: 'cursor' }, { kind: 'open-settings', missing: 'cursor' }];
  for (const [language, use, open] of [['en', 'Use OpenAI', 'Open Settings'], ['es', 'Usar OpenAI', 'Abrir Ajustes']]) {
    const row = renderProviderOffer(document, { language, offers, onUse: offer => calls.push(['use', offer.client]), onSettings: () => calls.push(['settings']) });
    const buttons = nodes(row).filter(node => node.tagName === 'BUTTON');
    assert.deepEqual(buttons.map(button => copy(button)), [use, open]);
    assert.match(buttons[1].className, /primary/);
    buttons[0].listeners.click({}); buttons[1].listeners.click({});
  }
  assert.deepEqual(calls, [['use', 'codex'], ['settings'], ['use', 'codex'], ['settings']]);
});

test('in the app: the answer with a team part draws its card; Use OpenAI writes to the Overseer in the person\'s name; Open Settings opens Agents', async t => {
  const writes = [];
  const fixture = await createGuiFixture({ seed: projectsSeed() }); t.after(() => fixture.close());
  const desktop = await bootDesktop(fixture.desktopUrl, { onFetch: (input, init) => { if (init?.method === 'POST' && /\/chats\/[^/]+\/messages$/.test(String(input))) writes.push(JSON.parse(init.body)); } });
  t.after(() => dispose(desktop.app));
  const made = (await createGroup(desktop.app.api, 'Plant screens', [A, B, C])).data;
  await waitFor(() => desktop.app.store.indexes.groups.get(made.id), 'The group did not reach the app.');
  await waitFor(() => desktop.root.querySelector('[data-room-members]'), 'The group has no row.');
  click(desktop.root.querySelector('[data-room-members]'));
  await waitFor(() => desktop.app.thread?.chat?.id === made.chatId, 'The chat did not open.');
  // A message that carries the parts the service gives an Overseer's answer.
  await postMessage(desktop.app.api, desktop.app.thread, { body: 'Done.', attachments: [{ kind: 'team', path: made.id, label: 'Plant screens' }, { kind: 'use-client', path: 'codex', label: 'cursor' }, { kind: 'open-settings', path: 'agents', label: 'cursor' }] });
  writes.length = 0;
  renderShell(desktop.app);
  await waitFor(() => desktop.root.querySelector('[data-team-card]'), 'The team card was not drawn.');
  const card = desktop.root.querySelector('[data-team-card]');
  assert.equal(card.getAttribute('data-team-members'), '3');
  assert.equal(card.querySelectorAll('[data-lead-tag]').length, 1);
  click(desktop.root.querySelector('[data-action="offer-use-client"]'));
  await waitFor(() => writes.length === 1, 'Use OpenAI did not write.');
  assert.equal(writes[0].body, 'Use OpenAI instead of Cursor.');
  click(desktop.root.querySelector('[data-action="offer-open-settings"]'));
  await waitFor(() => desktop.app.mode === 'settings', 'Open Settings did not open Settings.');
  assert.match(nodeText(desktop.root), /Agents/);
});
