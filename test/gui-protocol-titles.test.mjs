import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROTOCOL_TITLES, protocolTitle, readableName } from '../gui/app/protocol-titles.mjs';
import { readProtocols } from '../engine/service/protocols.mjs';
import { planChatModel, renderChatPlan } from '../gui/app/plan-chat-view.mjs';
import { checkModel, renderCheck } from '../gui/app/checks-view.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';
import { document, nodes, copy } from './add-dom-fixture.mjs';

// P19 QA round 2: a protocol is shown by a title a person reads, in both languages (boards 7-7a, 9-1c to 9-2b); the agent and the records keep the name.
test('every protocol ONEM1ND ships has an English and a Spanish title, and the table holds no protocol that is gone', async t => {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const shipped = (await readProtocols({ ...fixture, paths: { ...fixture.paths, mind: root }, store: fixture.store })).map(protocol => protocol.name).sort();
  assert.equal(shipped.length, 42);
  assert.deepEqual(shipped.filter(name => !Object.hasOwn(PROTOCOL_TITLES, name)), [], 'a new protocol file needs a title in gui/app/protocol-titles.mjs');
  assert.deepEqual(Object.keys(PROTOCOL_TITLES).filter(name => !shipped.includes(name)), []);
  for (const name of shipped) {
    const title = PROTOCOL_TITLES[name];
    for (const language of ['en', 'es']) {
      assert.ok(title[language] && title[language].trim() === title[language], `${name} ${language}`);
      assert.ok(title[language].split(/\s+/).length <= 4, `${name} ${language} is short`);
      assert.doesNotMatch(title[language], /_/, `${name} ${language} is not a file name`); assert.notEqual(title[language], name, `${name} ${language} is not the file name`);
    }
    assert.equal(protocolTitle(name, 'en'), title.en); assert.equal(protocolTitle(name, 'es'), title.es);
  }
  assert.equal(new Set(shipped.map(name => PROTOCOL_TITLES[name].en)).size, 42, 'English titles are distinct');
  assert.equal(new Set(shipped.map(name => PROTOCOL_TITLES[name].es)).size, 42, 'Spanish titles are distinct');
});

test('a protocol that is not in the table shows its name made readable, the same in both languages', () => {
  assert.equal(readableName('my-own-check'), 'My own check'); assert.equal(readableName('nightly_build'), 'Nightly build'); assert.equal(readableName('  a--b '), 'A b');
  for (const language of ['en', 'es']) { assert.equal(protocolTitle('shared-package-window', language), 'Shared package window'); assert.equal(protocolTitle('own', language), 'Own'); }
  assert.equal(protocolTitle('access-control', 'en'), 'Access control'); assert.equal(protocolTitle('access-control', 'es'), 'Control de acceso');
  assert.equal(protocolTitle('supply-chain', 'es'), 'Cadena de suministro'); assert.equal(protocolTitle('constructor', 'en'), 'Constructor');
});

test('the plan card and the Check card show titles in both languages and keep the name for the agent and the records', () => {
  const assignment = { kind: 'unit', unitId: 'd', runsIn: {} };
  const plan = { id: 'p', title: 'x', approved: false, matched: true, tasks: [{ id: 'root:001', title: 'Dibujar', actorId: 'd', assignment, state: 'todo', protocols: [{ name: 'access-control', on: true }, { name: 'my-own-check', on: false }] }] };
  for (const [language, first] of [['en', 'Access control'], ['es', 'Control de acceso']]) {
    const card = renderChatPlan(document, planChatModel({ language, plan, nameOf: id => id }), {});
    assert.match(copy(card), new RegExp(first)); assert.match(copy(card), /My own check/); assert.doesNotMatch(copy(card), /access-control/);
    assert.deepEqual(nodes(card).filter(node => node.tagName === 'INPUT').map(node => node.getAttribute('data-protocol')), ['access-control', 'my-own-check']);
  }
  const offer = { id: 'c', unitId: 'u', state: 'offered', revision: 'r', runs: [], offer: { matches: [{ name: 'supply-chain', why: 'x', on: true }, { name: 'motion', why: 'y', on: true }] } };
  const run = (name, state) => ({ name, state, step: 0, steps: 2, verdicts: [], findings: state === 'findings' ? ['a', 'b'] : [] });
  const results = { ...offer, state: 'done', runs: [run('supply-chain', 'passed'), run('data-store', 'findings'), run('own-protocol', 'not-finished')] };
  const clicked = [];
  for (const [language, words] of [['en', ['Supply chain', 'Data store', 'Own protocol']], ['es', ['Cadena de suministro', 'Almacén de datos', 'Own protocol']]]) {
    const offerCard = renderCheck(document, checkModel({ language, check: offer }), { onTick: match => clicked.push(match.name) });
    assert.match(copy(offerCard), new RegExp(words[0])); assert.match(copy(offerCard), language === 'es' ? /Movimiento/ : /Motion/);
    const input = nodes(offerCard).find(node => node.tagName === 'INPUT'); assert.equal(input.getAttribute('data-protocol'), 'supply-chain'); input.listeners.change();
    const rows = renderCheck(document, checkModel({ language, check: results }), {});
    for (const word of words) assert.match(copy(rows), new RegExp(word));
    assert.deepEqual(nodes(rows).filter(node => node.getAttribute('data-protocol-run')).map(node => node.getAttribute('data-protocol-run')), ['supply-chain', 'data-store', 'own-protocol']);
  }
  assert.deepEqual(clicked, ['supply-chain', 'supply-chain'], 'a tick reports the name');
});
