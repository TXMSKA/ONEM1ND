import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseProtocol, readProtocols, protocolIndex, checkProtocolNames } from '../engine/service/protocols.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

const SAMPLE = (name, scope = 'any rendered page') => `name: ${name}\npurpose: Check ${name}.\nscope: ${scope}\ntrigger: manual\nrepeat: once\nstop: never\nreport: the table\n\n## Steps\n\n1. First step.\n   Task: do it.\n   Time: 1 minute.\n   Result: it is done.\n\n2. Second step.\n   Task: do it again.\n   Time: 1 minute.\n   Result: it is done again.\n\n## Reference\n\n1. not a step of the protocol\n`;
const put = async (fixture, parts, text) => { const file = path.join(fixture.paths.mind, ...parts); await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, text); };
const context = fixture => ({ ...fixture, paths: fixture.paths, store: fixture.store });

test('a protocol file is read with its frontmatter and its numbered steps, CRLF included', () => {
  const protocol = parseProtocol(SAMPLE('accessibility').replace(/\n/g, '\r\n'), { file: 'accessibility.md', module: 'design' });
  assert.deepEqual([protocol.name, protocol.module, protocol.source, protocol.purpose, protocol.scope, protocol.trigger, protocol.repeat], ['accessibility', 'design', 'module', 'Check accessibility.', 'any rendered page', 'manual', 'once']);
  assert.deepEqual(protocol.steps.map(step => [step.n, step.title]), [[1, 'First step.'], [2, 'Second step.']]);
  assert.equal(parseProtocol('# just notes\n\nnothing here\n'), null);
  assert.equal(parseProtocol('name: x\n\n## Steps\n\nno numbered line\n'), null);
  assert.equal(parseProtocol('name: Bad Name\n\n## Steps\n\n1. one\n'), null);
});

test('the catalogue holds the module, global and project protocols, a local name winning over a global one and a global over a module', async t => {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  await put(fixture, ['knowledge', 'design', 'protocols', 'accessibility.md'], SAMPLE('accessibility', 'a rendered page'));
  await put(fixture, ['knowledge', 'design', 'protocols', 'motion.md'], SAMPLE('motion'));
  await put(fixture, ['knowledge', 'design', 'protocols', 'notes.md'], '# not a protocol\n');
  await put(fixture, ['user', 'knowledge', 'mine', 'protocols', 'house-style.md'], SAMPLE('house-style'));
  await put(fixture, ['user', 'protocols', 'motion.md'], SAMPLE('motion', 'the global one'));
  await put(fixture, ['user', 'projects', 'plants', 'protocols', 'motion.md'], SAMPLE('motion', 'the plants one'));
  await put(fixture, ['user', 'projects', 'other', 'protocols', 'other-only.md'], SAMPLE('other-only'));
  const names = list => list.map(protocol => `${protocol.name}:${protocol.source}`);
  assert.deepEqual(names(await readProtocols(context(fixture))), ['accessibility:module', 'motion:global', 'house-style:module']);
  const plants = await readProtocols(context(fixture), { project: 'plants' });
  assert.deepEqual(names(plants), ['accessibility:module', 'motion:project', 'house-style:module']);
  assert.equal(plants.find(protocol => protocol.name === 'motion').scope, 'the plants one');
  assert.deepEqual(protocolIndex(plants)[0], { name: 'accessibility', module: 'design', source: 'module', purpose: 'Check accessibility.', scope: 'a rendered page', trigger: 'manual', steps: 2 });
  assert.deepEqual((await readProtocols(context(fixture), { project: '../etc' })).length, 3);
});

test('names are checked against the catalogue: unknown, repeated and malformed names are refused', async t => {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  await put(fixture, ['knowledge', 'design', 'protocols', 'accessibility.md'], SAMPLE('accessibility'));
  assert.deepEqual((await checkProtocolNames(context(fixture), ['accessibility'])).map(protocol => protocol.name), ['accessibility']);
  assert.deepEqual(await checkProtocolNames(context(fixture), []), []);
  for (const bad of [['nothing'], ['accessibility', 'accessibility'], ['Bad Name'], [1], 'accessibility', null]) await assert.rejects(checkProtocolNames(context(fixture), bad), { code: 'invalid_protocol' });
});

test('the 42 protocols the product ships all parse', async t => {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const shipped = await readProtocols({ ...fixture, paths: { ...fixture.paths, mind: root }, store: fixture.store });
  assert.equal(shipped.length, 42);
  assert.deepEqual([...new Set(shipped.map(protocol => protocol.module))].sort(), ['copy', 'design', 'product', 'security']);
  for (const protocol of shipped) { assert.ok(protocol.purpose, protocol.name); assert.ok(protocol.steps.length >= 2, protocol.name); }
});
