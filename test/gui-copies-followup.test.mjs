import assert from 'node:assert/strict';
import test from 'node:test';
import { copy, document, nodes } from './add-dom-fixture.mjs';

// P20 follow-up: Ask lead only where the agents have a lead and the lead's row, the cause under a wait (E:9.3), and the joins in time order.
const view = () => import('../gui/app/copies-view.mjs');
const actionsOf = root => nodes(root).filter(node => node.tagName === 'BUTTON' && node.attributes['data-action']).map(node => node.attributes['data-action']);
const base = { askId: 'a1', id: 'ask:a1', kind: 'ask', shape: 'conflict', source: 'copy', state: 'pending', machine: 'DESKTOP' };
const row = (path, extra = {}) => ({ path, folderBy: 'project:plants:designer', choice: null, chosenBy: null, ...extra });
const names = id => id.split(':').at(-1).replace(/^./, letter => letter.toUpperCase());

test('E:9.4: without a lead only the two sides are offered, and the two choices share the row', async () => {
  const { renderCopyConflict } = await view();
  const none = renderCopyConflict(document, { ...base, leadId: null, rows: [row('src/app.js')] }, { language: 'en', copyName: 'Builder', nameOf: names });
  assert.deepEqual(actionsOf(none), ['copy-keep-copy', 'copy-keep-folder']);
  assert.match(nodes(none).find(node => node.className?.startsWith('copy-choices'))?.className, /two/);
  const lead = renderCopyConflict(document, { ...base, leadId: 'project:plants:reviewer', rows: [row('src/app.js')] }, { language: 'en', copyName: 'Builder', nameOf: names });
  assert.deepEqual(actionsOf(lead), ['copy-keep-copy', 'copy-keep-folder', 'copy-ask-lead']);
});

test('E:9.4: a file the lead decided stays on the card with who chose what; a file the person decided leaves it', async () => {
  const { renderCopyConflict } = await view();
  const item = { ...base, leadId: 'project:plants:reviewer', rows: [row('a.js', { choice: 'copy', chosenBy: 'project:plants:reviewer' }), row('b.js', { choice: 'folder' }), row('c.js')] };
  const en = renderCopyConflict(document, item, { language: 'en', copyName: 'Builder', nameOf: names });
  assert.equal(nodes(en).filter(node => node.attributes?.['data-copy-file']).length, 2);
  assert.match(copy(en), /Reviewer chose Builder/); assert.match(copy(en), /2 files/);
  assert.deepEqual(actionsOf(en), ['copy-keep-copy', 'copy-keep-folder', 'copy-ask-lead'], 'the open file keeps its choices');
  const es = renderCopyConflict(document, { ...item, rows: [{ ...item.rows[0], choice: 'folder' }] }, { language: 'es', copyName: 'Builder', nameOf: names });
  assert.match(copy(es), /Reviewer eligió Designer/);
  const folderSide = renderCopyConflict(document, { ...item, rows: [{ ...item.rows[0], choice: 'folder', folderBy: null }] }, { language: 'en', copyName: 'Builder', nameOf: names });
  assert.match(copy(folderSide), /Reviewer chose Folder/);
});

test('E:9.3: the hint under the wait says why no copy was made, in both languages, and names the writer when that is all there is', async () => {
  const { renderWriterWait } = await view();
  const folder = 'C:\\plants';
  const hint = (why, language) => copy(renderWriterWait(document, { kind: 'waiting-on', waitingOn: 'project:plants:builder', folder, why }, { language })).split('\n').at(-1);
  assert.equal(hint('uncommitted', 'en'), `${folder} has changes not saved in Git. One agent writes at a time.`);
  assert.equal(hint('uncommitted', 'es'), `${folder} tiene cambios sin guardar en Git. Escribe un agente por vez.`);
  assert.equal(hint('filters', 'en'), `${folder} has Git filters of its own. One agent writes at a time.`);
  assert.equal(hint('not_repository', 'es'), `${folder} no es un repositorio de Git. Escribe un agente por vez.`);
  assert.equal(hint('session_open', 'en'), `Its session is already open in ${folder}. One agent writes at a time.`);
  for (const why of ['git_missing', 'path_too_long', 'name_taken', 'copy_too_big', 'git_failed']) {
    for (const language of ['en', 'es']) assert.match(hint(why, language), /One agent writes at a time\.$|Escribe un agente por vez\.$/, `${why} ${language}`);
  }
  assert.equal(hint('one_writer', 'en'), `Builder is writing in ${folder}.`);
  assert.equal(hint(undefined, 'es'), `Builder está escribiendo en ${folder}.`);
});

test('each join sits in the conversation at its own time, among the messages', async () => {
  const { sessionTimeline } = await import('../gui/app/session-chat.mjs');
  const messages = [{ id: 'm1', timestamp: '2026-12-02T09:12:00.000Z' }, { id: 'm2', timestamp: '2026-12-02T09:40:00.000Z' }];
  const joins = [{ id: 'j1', at: '2026-12-02T09:20:00.000Z', state: 'joined', files: 6 }, { id: 'j2', at: '2026-12-02T09:50:00.000Z', state: 'joined', files: 2 }];
  assert.deepEqual(sessionTimeline({ messages, joins }).map(entry => entry.message?.id ?? entry.join?.id), ['m1', 'j1', 'm2', 'j2']);
  assert.deepEqual(sessionTimeline({ messages }).map(entry => entry.type), ['message', 'message'], 'no joins, nothing added');
});
